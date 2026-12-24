// 관계 정의의 삭제·이름 바꾸기(WD-1662/1672)를 Neo4j 간선 `[:REL]` 에 반영한다.
// 관계는 api(PG)가 소유하지만 적재된 간선은 여기(Neo4j)에만 있어, 관계를 지우거나 이름을 바꾸면 이 함수들이 간선을 따라가야
// 그래프 탐색에 유령 관계·옛 이름이 남지 않는다. 간선은 `relationId`(관계 정의 id)로 정의를 가리키고, id 없는 옛 간선은
// 「옛 이름 + 양 끝 key 의 타입 id 접두」 트리플로 폴백해 찾는다. 두 함수 모두 멱등이고 best-effort(실패는 `failed: true`)다.
import neo4j from 'neo4j-driver';
import type { Integer, Session } from 'neo4j-driver';
import { getSession } from './neo4j-client.js';
import { writeGraph } from './graph-write.js';
import { VerifiedOntologyId, ontologyIdParam } from './verified-ontology-id.js';
import { affectedCount } from './graph-mutation-guard.js';
// key 형식(`<typeId>:<name>`)의 정본은 resolver.ts 다 — 접두어를 여기서 다시 만들지 않는다.
import { entityKeyPrefix, type ResolvedRelation } from './resolver.js';
import { findRelationById, type Ontology, type RelationDef } from './ontology.js';

/** 관계 하나 맞추기가 Cypher 한 번에 처리하는 간선 수(이슈 지정) — 한 트랜잭션이 너무 커지지 않게 나눈다. */
export const RELATION_RECONCILE_BATCH = 1000;

/**
 * 한 단계(삭제·이름 바꾸기)를 반복하는 상한. 정상이면 영향 건수가 매번 줄어 곧 끝나지만, 비정상 응답이 계속
 * 한 묶음을 가득 채우면 무한 루프가 되므로 끊는다(상한 × batchSize 개 간선이면 사실상 모두 처리한 것).
 */
const MAX_BATCH_ITERATIONS = 10_000;

/** 관계 하나 맞추기의 결과 — failed 는 묶음 도중 실패(그때까지의 건수만 정확, 다음 호출이 이어 맞춘다). */
export interface RelationReconcileCounts { deleted: number; renamed: number; failed?: true }

/** 이번 적재가 쓴 간선 하나 — relationId 가 없는(옛 정의에 속한) 항목은 맞추기 대상이 아니다. */
export interface WrittenEdge { subjectKey: string; type: string; objectKey: string; relationId?: number }

/** 간선 맞추기(reconcileIngestedEdges) 결과 — failed 는 묶음 도중 실패(그때까지의 건수만 정확). */
export interface EdgeReconcileCounts { edgesDeleted: number; edgesRenamed: number; failed?: true }

/**
 * 이번 적재가 쓴 관계 r 을 간선 수집 맵에 담는다 — 키 `subject|type|object` 로 중복을 없애고 먼저 온 항목을 남긴다.
 * ingest·표 투영이 같은 규칙으로 모으도록 한 곳에 둔다(맵 크기가 곧 요약의 간선 수다). relationId 는 있을 때만 싣는다.
 */
export function collectWrittenEdge(map: Map<string, WrittenEdge>, r: ResolvedRelation): void {
  const edgeKey = `${r.subjectKey}|${r.type}|${r.objectKey}`;
  if (map.has(edgeKey)) return;
  map.set(edgeKey, {
    subjectKey: r.subjectKey, type: r.type, objectKey: r.objectKey,
    ...(r.relationId !== undefined ? { relationId: r.relationId } : {}),
  });
}

/**
 * 맞출 간선 술어(MATCH (a)-[x:REL]->(b) 뒤에 붙는다).
 * - `x.relationId = $relationId`: id 가 박힌 간선 — 이름이 무엇이든 그 관계의 간선이다.
 * - 폴백: id 없는 옛 간선은 옛 이름이고 시작·끝 노드 key 가 관계의 주체·객체 타입 접두일 때만 그 관계로 본다.
 *   같은 이름의 다른 관계(다른 타입 쌍) 간선을 건드리지 않게 하는 안전장치다(이름만으로 지우면 남의 관계를 지운다).
 * ontologyId 술어는 남의 온톨로지 간선을 보호한다 — 삭제는 되돌릴 수 없다.
 */
function targetPredicate(edge: string, from: string, to: string): string {
  return `${edge}.ontologyId = $ontologyId AND (${edge}.relationId = $relationId OR (${edge}.relationId IS NULL AND ${edge}.type = $oldName `
    + `AND ${from}.key STARTS WITH $subjectPrefix AND ${to}.key STARTS WITH $objectPrefix))`;
}
const TARGET_PREDICATE = targetPredicate('x', 'a', 'b');

/**
 * 이름을 바꾸면 중복 간선이 되는 경우 — 지워야 할 x 의 조건(간선 MERGE 키 (a,b,type) 를 지키려는 것이다).
 * 1) 같은 (a,b) 에 새 이름 간선이 이미 있다.
 * 2) 같은 (a,b) 에 새 이름이 아닌 다른 대상 간선 z 가 더 있고 그 쪽이 먼저(elementId 가 작다)다 — 한 쌍에 옛 이름이 둘
 *    (실패한 맞추기 뒤 또 이름을 바꾼 경우)이면 둘 다 새 이름으로 바뀌어 같은 키가 둘이 되므로 하나만 남긴다.
 *    남기는 쪽은 항상 같은 간선(가장 작은 elementId)이라 묶음 사이에도 일관되고 지우면 곧 끝난다.
 */
const COLLIDES_AFTER_RENAME =
  `(EXISTS { (a)-[y:REL {type: $newName}]->(b) WHERE y.ontologyId = $ontologyId } `
  + `OR EXISTS { (a)-[z:REL]->(b) WHERE ${targetPredicate('z', 'a', 'b')} AND z.type <> $newName AND elementId(z) < elementId(x) })`;

/**
 * 한 Cypher 를 batchSize 개씩 영향 건수가 batchSize 미만이 될 때까지 되풀이한다(LIMIT 로 매번 그만큼만 처리하므로,
 * 처리된 간선이 다음 라운드 대상에서 빠져야 끝난다 — 삭제는 사라지고 이름 바꾸기는 `x.type <> $newName` 에서 빠진다).
 * 건수는 묶음마다 onBatch 로 넘긴다 — 중간에 던져도 호출부가 그때까지의 건수를 보고할 수 있게 하려는 것이다.
 * @returns 끝까지 처리했으면 true, 반복 상한에 걸려 남았을 수 있으면 false
 */
async function drain(
  session: Session, cypher: string, params: Record<string, unknown>, field: string, batchSize: number,
  onBatch: (n: number) => void,
): Promise<boolean> {
  for (let i = 0; i < MAX_BATCH_ITERATIONS; i++) {
    // LIMIT 는 INTEGER 여야 한다 — plain number 는 FLOAT 로 직렬화돼 거절된다(#308).
    const n = affectedCount(await writeGraph(session, (tx) => tx.run(cypher, { ...params, batchSize: neo4j.int(batchSize) })), field);
    onBatch(n);
    if (n < batchSize) return true;
  }
  return false;
}

/**
 * 지금 온톨로지의 관계 정의를 믿고 "id 가 없으면 삭제됨"으로 판정해도 되는가.
 * 관계가 있는데 id 를 가진 것이 하나도 없으면(구버전 api·id 를 떨군 응답 → deserializeOntology 가 id 를 undefined 로 만든다)
 * 살아 있는 관계도 findRelationById 에 안 잡혀 "삭제됨"으로 오판해 간선을 되돌릴 수 없이 지운다 — 그래서 믿지 않는다.
 * 관계가 아예 없는 온톨로지는 정말 다 지워진 것이라 믿는다.
 */
function hasReliableRelationIds(current: Ontology): boolean {
  return current.relations.length === 0 || current.relations.some((r) => r.id !== undefined);
}

/**
 * 관계 하나(relationId)의 간선을 지금 온톨로지(current)에 맞춘다 — api 가 관계를 지우거나 이름을 바꾼 뒤 호출한다.
 * - 정의가 없다(삭제): 대상 간선을 지운다. 같은 이름이라도 다른 relationId·다른 타입 쌍 간선은 남는다.
 * - 정의가 있다: 간선 type 을 지금 이름으로 바꾸고 relationId 도 박는다(id 없는 폴백 간선이 이때 채워진다).
 *   같은 (a,b) 에 새 이름 간선이 이미 있으면 옛 간선만 지운다(카운트는 deleted) — 안 그러면 한 쌍에 같은 이름 간선이 둘이 된다.
 *   충돌 삭제를 먼저 모두 끝낸 뒤 이름을 바꾼다(섞으면 아직 안 지운 충돌 간선이 이름을 바꿔 중복이 생긴다).
 * 멱등이다 — 다시 불러도 대상이 이미 없거나 이름이 같아 {0,0}. 묶음 실패는 던지지 않고 그때까지의 건수에 failed 를 싣는다.
 */
export async function reconcileRelation(
  ontologyId: VerifiedOntologyId,
  target: { relationId: number; oldName: string; subjectTypeId: number; objectTypeId: number },
  current: Ontology,
  batchSize = RELATION_RECONCILE_BATCH,
): Promise<RelationReconcileCounts> {
  const counts: RelationReconcileCounts = { deleted: 0, renamed: 0 };
  if (!hasReliableRelationIds(current)) {
    console.warn(`[reconcile] 지금 온톨로지의 관계에 id 가 하나도 없어 관계 ${target.relationId} 맞추기를 건너뜁니다 — 간선을 지우지 않습니다.`);
    return { ...counts, failed: true };
  }
  const def = findRelationById(current, target.relationId);
  const params: Record<string, unknown> = {
    ontologyId: ontologyIdParam(ontologyId),
    relationId: neo4j.int(target.relationId),
    oldName: target.oldName,
    subjectPrefix: entityKeyPrefix(target.subjectTypeId),
    objectPrefix: entityKeyPrefix(target.objectTypeId),
  };
  const match = 'MATCH (a:Entity)-[x:REL]->(b:Entity) WHERE ';

  const session = getSession();
  try {
    let complete: boolean;
    if (def === undefined) {
      complete = await drain(
        session, `${match}${TARGET_PREDICATE} WITH x LIMIT $batchSize DELETE x RETURN count(*) AS deleted`,
        params, 'deleted', batchSize, (n) => { counts.deleted += n; },
      );
    } else {
      const renameParams = { ...params, newName: def.relation };
      const stale = `${TARGET_PREDICATE} AND x.type <> $newName`;
      complete = await drain(
        session, `${match}${stale} AND ${COLLIDES_AFTER_RENAME} WITH x LIMIT $batchSize DELETE x RETURN count(*) AS deleted`,
        renameParams, 'deleted', batchSize, (n) => { counts.deleted += n; },
      ) && await drain(
        session, `${match}${stale} WITH x LIMIT $batchSize SET x.type = $newName, x.relationId = $relationId RETURN count(x) AS renamed`,
        renameParams, 'renamed', batchSize, (n) => { counts.renamed += n; },
      );
    }
    // 상한에 걸리면 남은 간선이 있을 수 있다 — 조용히 성공으로 보고하지 않고 failed 로 알린다(다음 호출이 이어 맞춘다).
    return complete ? counts : { ...counts, failed: true };
  } catch (err) {
    console.warn('[reconcile] 관계 맞추기 — 묶음 실패, 그때까지 맞춘 수만 보고:', err);
    return { ...counts, failed: true };
  } finally {
    await session.close();
  }
}

/**
 * 이번 적재가 쓴 간선(edges)을 지금 온톨로지(current)에 맞춘다 — 적재 도중 관계가 지워지거나 이름이 바뀐 경우를 마무리에서 바로잡는다.
 * relationId 있는 항목만 대상이다(id 없는 항목은 어느 관계 소속인지 몰라 건드리지 않는다).
 * - 정의가 없다: 그 간선(`(a)-[x:REL {type}]->(b)`)을 지운다.
 * - 정의가 있고 이름이 간선 type 과 다르다: 새 이름으로 바꾸되, 같은 (a,b) 에 새 이름 간선이 이미 있으면 옛 간선을 지운다.
 * 간선의 relationId 가 항목과 다른(다른 관계가 덮어쓴) 경우는 건드리지 않는다. 항목은 RELATION_RECONCILE_BATCH 개씩 UNWIND 한다.
 * 목록이 빈 쪽은 Cypher 를 보내지 않는다. 묶음 실패는 던지지 않고 그때까지의 건수에 failed 를 싣는다.
 * onBatch(선택, WD-1833)는 묶음 하나를 커밋할 때마다 부른다 — 던지면 다음 묶음은 쓰지 않고 failed 로 돌려준다.
 */
export async function reconcileIngestedEdges(
  ontologyId: VerifiedOntologyId, edges: readonly WrittenEdge[], current: Ontology, onBatch?: () => void,
): Promise<EdgeReconcileCounts> {
  // relationId 는 UNWIND 항목 안의 값이라 INTEGER 로 미리 감싼다(plain number 는 FLOAT 로 가 relationId 비교가 거짓이 된다 #308).
  // 위 reconcileRelation 과 같은 이유로, id 를 믿을 수 없는 온톨로지로는 간선을 지우지 않는다(맞출 항목이 있을 때만 알린다).
  if (!hasReliableRelationIds(current) && edges.some((e) => e.relationId !== undefined)) {
    console.warn('[reconcile] 지금 온톨로지의 관계에 id 가 하나도 없어 적재 간선 맞추기를 건너뜁니다 — 간선을 지우지 않습니다.');
    return { edgesDeleted: 0, edgesRenamed: 0, failed: true };
  }
  type Item = { s: string; o: string; type: string; relationId: Integer; newType?: string };
  const deleteItems: Item[] = [];
  const renameItems: Item[] = [];
  const seen = new Set<string>();
  const collapsed = new Set<string>();
  // 지금 정의를 id 로 한 번만 색인한다 — 간선마다 relations 를 훑지 않으려는 것이다.
  const defById = new Map<number, RelationDef>();
  for (const d of current.relations) if (d.id !== undefined && !defById.has(d.id)) defById.set(d.id, d); // 같은 id 면 먼저 것(find 와 동일)
  for (const e of edges) {
    if (e.relationId === undefined) continue;
    // 같은 간선이 겹쳐 들어와도 한 번만 다룬다 — 한 UNWIND 안에서 이미 지운 간선을 다시 잡지 않게 한다.
    const dedupeKey = JSON.stringify([e.subjectKey, e.type, e.objectKey, e.relationId]);
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const item: Item = { s: e.subjectKey, o: e.objectKey, type: e.type, relationId: neo4j.int(e.relationId) };
    const def = defById.get(e.relationId);
    if (def === undefined) deleteItems.push(item);
    else if (def.relation !== e.type) {
      // 한 (s,o) 에 서로 다른 옛 이름 둘이 같은 새 이름으로 가면 이름 바꾸기 뒤 같은 (a,b,type) 간선이 둘이 된다 —
      // 먼저 온 항목만 이름을 바꾸고 나머지는 옛 간선을 지운다(새 이름 간선이 하나 남는다).
      const collapseKey = JSON.stringify([e.subjectKey, e.objectKey, def.relation]);
      if (collapsed.has(collapseKey)) deleteItems.push(item);
      else { collapsed.add(collapseKey); renameItems.push({ ...item, newType: def.relation }); }
    }
  }

  const counts: EdgeReconcileCounts = { edgesDeleted: 0, edgesRenamed: 0 };
  if (deleteItems.length === 0 && renameItems.length === 0) return counts;

  // 항목이 가리키는 간선 — 키·이름 + ontologyId 로 좁히고, relationId 가 항목과 다른 간선(다른 관계가 덮어씀)은 제외한다.
  const match = 'UNWIND $items AS it MATCH (a:Entity {key: it.s})-[x:REL {type: it.type}]->(b:Entity {key: it.o}) '
    + 'WHERE x.ontologyId = $ontologyId AND (x.relationId IS NULL OR x.relationId = it.relationId)';
  const params = (items: Item[]) => ({ ontologyId: ontologyIdParam(ontologyId), items });

  const session = getSession();
  try {
    // 묶음마다 따로 커밋해 앞 묶음은 뒤 묶음이 실패해도 남는다(멱등이라 다음 적재가 이어 맞춘다) — 그래서 도중 실패는
    // 던지지 않고 그때까지 실제로 맞춘 수에 failed 를 실어 돌려준다.
    for (let i = 0; i < deleteItems.length; i += RELATION_RECONCILE_BATCH) {
      const result = await writeGraph(session, (tx) => tx.run(
        `${match} DELETE x RETURN count(*) AS deleted`, params(deleteItems.slice(i, i + RELATION_RECONCILE_BATCH)),
      ));
      counts.edgesDeleted += affectedCount(result, 'deleted');
      onBatch?.();
    }
    // 이름 바꾸기는 충돌(새 이름 간선이 이미 있음) 삭제를 먼저 끝낸 뒤 바꾼다 — 섞으면 안 지운 충돌 간선이 이름을 바꿔 중복이 생긴다.
    for (let i = 0; i < renameItems.length; i += RELATION_RECONCILE_BATCH) {
      const result = await writeGraph(session, (tx) => tx.run(
        `${match} AND EXISTS { (a)-[y:REL {type: it.newType}]->(b) WHERE y.ontologyId = $ontologyId } DELETE x RETURN count(*) AS deleted`,
        params(renameItems.slice(i, i + RELATION_RECONCILE_BATCH)),
      ));
      counts.edgesDeleted += affectedCount(result, 'deleted');
      onBatch?.();
    }
    for (let i = 0; i < renameItems.length; i += RELATION_RECONCILE_BATCH) {
      const result = await writeGraph(session, (tx) => tx.run(
        `${match} SET x.type = it.newType, x.relationId = it.relationId RETURN count(x) AS renamed`,
        params(renameItems.slice(i, i + RELATION_RECONCILE_BATCH)),
      ));
      counts.edgesRenamed += affectedCount(result, 'renamed');
      onBatch?.();
    }
  } catch (err) {
    console.warn('[reconcile] 적재 간선 맞추기 — 묶음 실패, 그때까지 맞춘 수만 보고:', err);
    return { ...counts, failed: true };
  } finally {
    await session.close();
  }
  return counts;
}
