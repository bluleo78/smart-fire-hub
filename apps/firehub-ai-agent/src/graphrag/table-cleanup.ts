// 표를 다시 투영한 뒤 원본에서 사라진 노드·관계를 찾아 정리한다(WD-1832).
// 「이 데이터셋 출처인데 이번에 쓰지 않은 것」에서 이 데이터셋 출처를 빼고, 다른 출처가 없으면 지운다.
// 출처는 sourceDatasetIds(표)와 sourceChunkIds(문서·검수 승인)다. sourceChunkIds 는 빈 목록이어도 출처다 —
// 청크 없이 승인하면 addEntity·addRelation 이 []를 남긴다.
// 이번에 쓴 노드라도 비운 칸·매핑에서 뺀 속성의 옛 값은 지운다(WD-1833). 값의 출처는 속성마다 남지 않으므로 이 데이터셋만의 노드에서만 한다.
// 지식 모델에서 이름을 바꾸거나 뺀 속성(타입의 온톨로지 속성도 예약 속성도 아닌 이름)도 같은 조건에서 지운다.
// 연결을 바꾸기 전 온톨로지(WD-1880)는 「쓴 것 없음」으로 같은 두 함수를 부른다.
// 언제 정리해도 되는지(두 번 읽어 같은지 등)는 호출부가 판단한다.
import neo4j, { type ManagedTransaction } from 'neo4j-driver';
import { getSession } from './neo4j-client.js';
import { writeGraph } from './graph-write.js';
import { VerifiedOntologyId, ontologyIdParam } from './verified-ontology-id.js';
import { safeStringListCypher } from './aliases-cypher.js';
import { LOCK_AND_READ } from './property-cleanup.js';
import { RESERVED_NODE_KEYS } from './reserved-node-keys.js';
import { isUndecidable } from './undecidable-nodes.js';
import type { WrittenEdge } from './relation-reconcile.js';

/** 이번 투영이 쓴 것 — 노드 key 와 edgeIdsOf 가 만든 간선 이름. */
export interface WrittenItems { nodeKeys: ReadonlySet<string>; edgeIds: ReadonlySet<string> }
/** 후보 노드 — revision 은 찾은 때의 병합 표시다. 지울 때 달라져 있으면 그사이 다른 노드가 합쳐진 것이다. */
export interface StaleNode { key: string; revision: string }
/** 후보 간선 — 양 끝 노드의 찾은 때 병합 표시를 함께 담는다. */
export interface StaleEdge extends WrittenEdge { subjectRevision: string; objectRevision: string }
/** 이번에 쓴 노드 하나와, 그 타입의 온톨로지 속성 중 이번에 아무 행도 값을 쓰지 않은 이름들(WD-1833, 없으면 빈 목록). */
export interface UnwrittenProperties { key: string; names: string[] }
/**
 * 그중 그래프에 옛 값이 남아 있어 지울 후보 — revision 은 StaleNode 와 같다.
 * type 은 찾은 때의 노드 타입이다 — 이름 판단이 타입별 속성 기준이라, 지울 때 타입이 달라져 있으면 지우지 않는다.
 */
export interface StaleProperties extends UnwrittenProperties { revision: string; type: string }
/**
 * 이 데이터셋 출처인데 이번에 쓰지 않은 것. 간선은 MERGE 키(주어, 타입, 목적어)로 지목한다.
 * properties 는 이번에 쓴 노드에 남은 옛 속성값이다.
 */
export interface StaleItems { nodes: StaleNode[]; edges: StaleEdge[]; properties: StaleProperties[] }
/**
 * 정리 결과 — detached 는 다른 출처가 있어 이 데이터셋 출처만 뺀 수, nodesKept 는 다른 출처가 없지만
 * 다른 출처의 관계가 붙어 있어 그대로 둔 노드 수(사라진 행의 노드가 남았음을 알려야 한다).
 * mergeSkipped 는 찾은 뒤 다른 노드가 합쳐져 건너뛴 노드·간선과 속성을 비울 노드 수 — 0 이면 싣지 않는다. 다시 투영해야 정리된다.
 * propertiesCleared 는 비운 칸·매핑에서 뺀 속성의 옛 값을 지운 수(WD-1833) — 0 이면 싣지 않는다.
 * nodesHeld 는 삭제한 데이터셋의 내용이 남았는지 가릴 수 없어(isUndecidable) 출처를 떼지 않은 노드 수(WD-2041) — 0 이면 싣지 않는다.
 */
export interface CleanupCounts {
  nodesDeleted: number; nodesDetached: number; nodesKept: number; edgesDeleted: number; edgesDetached: number;
  mergeSkipped?: number;
  propertiesCleared?: number;
  nodesHeld?: number;
}

/** 정리가 Cypher 한 번에 처리하는 항목 수 — 한 트랜잭션이 너무 커지지 않게 나눈다. */
const CLEANUP_BATCH = 1000;

/**
 * 간선 하나를 지키는 이름들: `주어|타입|목적어`, relationId 가 있으면 `주어|#relationId|목적어` 도.
 * 뒤의 것은 투영 도중 관계 이름이 바뀌어 간선 타입이 달라져도 이번에 쓴 간선으로 알아보려는 것이다.
 */
export function edgeIdsOf(e: WrittenEdge): string[] {
  const ids = [`${e.subjectKey}|${e.type}|${e.objectKey}`];
  if (e.relationId !== undefined) ids.push(`${e.subjectKey}|#${e.relationId}|${e.objectKey}`);
  return ids;
}

/** items 의 노드·간선에서 이번에 쓴 것을 뺀다. */
export function withoutWritten(items: StaleItems, written: WrittenItems): StaleItems {
  return {
    ...items,
    nodes: items.nodes.filter((node) => !written.nodeKeys.has(node.key)),
    edges: items.edges.filter((edge) => !edgeIdsOf(edge).some((id) => written.edgeIds.has(id))),
  };
}

// 변수 v 가 $datasetId 출처인가. 리스트가 아닌 옛 값은 무엇인지 알 수 없어 건드리지 않는다(IN 은 타입 오류를 낸다).
function fromDataset(v: string): string {
  return `CASE WHEN ${v}.sourceDatasetIds IS :: LIST<ANY> THEN $datasetId IN ${v}.sourceDatasetIds ELSE false END`;
}

// 노드 v 의 병합 표시(mergeEntities 가 병합할 때마다 새로 쓴다) — 합쳐진 적이 없거나 글자로 바꿀 수 없는 옛 값이면 빈 문자열.
function mergeRevisionCypher(v: string): string {
  return `coalesce(toStringOrNull(${v}.mergeRevision), '')`;
}

// 노드 v 의 출처가 $datasetId 하나뿐인가. sourceChunkIds 는 빈 목록이어도 다른 출처다(맨 위 주석).
function onlyFromDataset(v: string): string {
  return `${v}.sourceChunkIds IS NULL AND CASE WHEN ${v}.sourceDatasetIds IS :: LIST<ANY> `
    + `THEN $datasetId IN ${v}.sourceDatasetIds AND all(d IN ${v}.sourceDatasetIds WHERE d = $datasetId) ELSE false END`;
}

// 노드 v 의 타입이 $known(타입 → 온톨로지 속성 이름)에 있는데 그 목록에도 예약 속성에도 없는 key 가 있는가(WD-1833).
function hasUnknownNames(v: string): string {
  return `$known[${v}.type] IS NOT NULL AND any(p IN keys(${v}) WHERE NOT p IN $known[${v}.type] AND NOT p IN $reserved)`;
}

// 목록 list 중 노드 v 에 값이 있고 예약 속성도 검수로 정정한 것도 아닌 이름 — 찾을 때와 지울 때 같은 조건을 쓴다.
function clearableNames(v: string, list: string): string {
  return `[p IN ${list} WHERE ${v}[p] IS NOT NULL AND NOT p IN $reserved `
    + `AND NOT p IN ${safeStringListCypher(v, 'correctedProperties')}]`;
}

// 비운 칸 후보 찾기 — 값은 읽어 오지 않고 key 와 속성 이름만 돌려준다.
// orphans(WD-1833): $known(타입 → 온톨로지 속성 이름)에 타입이 있는 노드의, 그 목록에 없는 이름(바꾸기 전의 옛 이름).
// 타입이 $known 에 없으면 keys(n) 을 거르는 조건이 거짓이라 건드리지 않는다.
const FIND_PROPERTIES =
  'UNWIND $items AS it MATCH (n:Entity {key: it.key}) '
  + `WHERE n.ontologyId = $ontologyId AND ${onlyFromDataset('n')} `
  + 'WITH n, it, [p IN keys(n) WHERE $known[n.type] IS NOT NULL AND NOT p IN $known[n.type]] AS unknown '
  + `WITH n, ${clearableNames('n', 'it.names')} AS blank, ${clearableNames('n', 'unknown')} AS orphans `
  + 'WITH n, blank, [p IN orphans WHERE NOT p IN blank] AS extra '
  + 'WITH n, blank + extra AS names WHERE size(names) > 0 '
  + `RETURN n.key AS key, names, ${mergeRevisionCypher('n')} AS revision, n.type AS type`;

// items 를 size 개씩 묶는다 — 후보가 표의 노드 수만큼일 수 있어 한 번에 보내거나 배열로 펼치지 않는다.
function* batchesOf<T>(items: Iterable<T>, size: number): Generator<T[]> {
  let batch: T[] = [];
  for (const item of items) {
    batch.push(item);
    if (batch.length === size) {
      yield batch;
      batch = [];
    }
  }
  if (batch.length > 0) yield batch;
}

// 속성을 물어야 하는 항목만 내준다 — 비운 칸이 있거나 withUnknown 에 든 노드.
function* askable(items: Iterable<UnwrittenProperties>, withUnknown: ReadonlySet<string>): Generator<UnwrittenProperties> {
  for (const item of items) if (item.names.length > 0 || withUnknown.has(item.key)) yield item;
}

/**
 * 이 온톨로지의 $datasetId 출처 노드·간선 중 이번에 쓰지 않은 것을 돌려준다.
 * 쓴 key 전체를 파라미터로 보내지 않고 출처로 읽은 뒤 여기서 뺀다. 간선의 온톨로지는 양 끝 노드로 판정한다(옛 간선엔 스탬프가 없다).
 * unwritten(WD-1833)은 이번에 쓴 노드의 쓰지 않은 속성이다 — batchSize 노드씩 물어 옛 값이 남은 것만 properties 로 돌려준다.
 * onBatch(선택)는 노드 조회·간선 조회 뒤와 속성 묶음 하나를 물을 때마다 부른다 — 큰 그래프에서 진행을 알리고, 던지면 다음을 묻지 않는다.
 * propertyNames(선택)는 타입 → 온톨로지 속성 이름(속성 없는 타입 포함)이다. 주면 unwritten 노드의 목록에 없는 이름도 후보가 된다.
 */
export async function findStale(
  ontologyId: VerifiedOntologyId, datasetId: number, written: WrittenItems,
  unwritten: Iterable<UnwrittenProperties> = [], batchSize = CLEANUP_BATCH, onBatch?: () => void,
  propertyNames: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
): Promise<StaleItems> {
  const params = { ontologyId: ontologyIdParam(ontologyId), datasetId: neo4j.int(datasetId) };
  const propertyParams = {
    ...params, reserved: [...RESERVED_NODE_KEYS],
    known: Object.fromEntries([...propertyNames].map(([type, names]) => [type, [...names]])),
  };
  const session = getSession();
  try {
    const nodeRes = await session.run(
      `MATCH (n:Entity) WHERE n.ontologyId = $ontologyId AND ${fromDataset('n')} `
        + `RETURN n.key AS key, ${mergeRevisionCypher('n')} AS revision, ${hasUnknownNames('n')} AS unknown`,
      propertyParams,
    );
    onBatch?.();
    const edgeRes = await session.run(
      'MATCH (a:Entity)-[x:REL]->(b:Entity) '
        + `WHERE a.ontologyId = $ontologyId AND b.ontologyId = $ontologyId AND ${fromDataset('x')} `
        + 'RETURN a.key AS subjectKey, x.type AS type, b.key AS objectKey, x.relationId AS relationId, '
        + `${mergeRevisionCypher('a')} AS subjectRevision, ${mergeRevisionCypher('b')} AS objectRevision`,
      params,
    );
    onBatch?.();
    const nodes = nodeRes.records.map((r): StaleNode => ({ key: r.get('key'), revision: r.get('revision') }));
    const edges = edgeRes.records.map((r): StaleEdge => {
      // relationId 는 INTEGER 객체이거나 옛 FLOAT 값이다 — Number 는 둘 다 수로 바꾼다.
      const relationId = r.get('relationId');
      return {
        subjectKey: r.get('subjectKey'), type: r.get('type'), objectKey: r.get('objectKey'),
        subjectRevision: r.get('subjectRevision'), objectRevision: r.get('objectRevision'),
        ...(relationId != null ? { relationId: Number(relationId) } : {}),
      };
    });
    const properties: StaleProperties[] = [];
    // 비운 칸도 없고 온톨로지에 없는 이름도 없는 노드는 다시 묻지 않는다 — 흔한 경우에 쓴 노드 전부를 되묻지 않게.
    const withUnknown = new Set<string>();
    for (const r of nodeRes.records) if (r.get('unknown') === true) withUnknown.add(r.get('key'));
    for (const items of batchesOf(askable(unwritten, withUnknown), batchSize)) {
      const res = await session.run(FIND_PROPERTIES, { ...propertyParams, items });
      for (const r of res.records) {
        properties.push({ key: r.get('key'), revision: r.get('revision'), names: r.get('names'), type: r.get('type') });
      }
      onBatch?.();
    }
    return withoutWritten({ nodes, edges, properties }, written);
  } finally {
    await session.close();
  }
}

// 아래 세 문장(REMOVE_EDGES·REMOVE_NODES·CLEAR_PROPERTIES)의 공통 규칙:
// - 먼저 써서 쓰기 락을 잡고, 그 뒤에 출처를 읽어 판단한다. 읽고 나서 쓰면 그 사이에 다른 데이터셋·문서가 더한 출처를
//   못 보고 지우게 된다. 표시 속성은 바로 지운다(락은 커밋까지 남는다).
// - 병합 표시가 찾은 때와 다르면 건너뛰고 changed 로만 센다(WD-1832) — 찾은 뒤 승인된 병합으로 살아 있는
//   행의 노드·간선이 이 후보로 합쳐졌을 수 있다. 다음 반영에서 다시 판단한다.
// - $deletedIds(WD-2041)는 함께 삭제한 다른 데이터셋이다 — 남은 출처가 모두 여기 들면 다른 출처가 없는 것과 같다(보통은 빈 목록).
// - RETURN 은 집계만 둔다 — 상수 열은 묶음 기준이 되어, 모두 후보에서 빠지면 결과 행이 없어진다.

// 후보 간선: 다른 출처가 없으면 지우고, 있으면 이 데이터셋만 뺀다(비면 속성을 없앤다).
const REMOVE_EDGES =
  'UNWIND $items AS it '
  + 'MATCH (a:Entity {key: it.subjectKey})-[x:REL {type: it.type}]->(b:Entity {key: it.objectKey}) '
  + 'WHERE a.ontologyId = $ontologyId AND b.ontologyId = $ontologyId '
  + 'SET x._cleanupLock = true REMOVE x._cleanupLock '
  + `WITH DISTINCT x, a, b, it WHERE ${fromDataset('x')} `
  + 'WITH x, [d IN x.sourceDatasetIds WHERE d <> $datasetId] AS rest, '
  + `${mergeRevisionCypher('a')} = it.subjectRevision AND ${mergeRevisionCypher('b')} = it.objectRevision AS same `
  + 'WITH x, rest, same, same AND all(d IN rest WHERE d IN $deletedIds) AND x.sourceChunkIds IS NULL AS gone '
  + 'FOREACH (_ IN CASE WHEN same AND NOT gone THEN [1] ELSE [] END | '
  + 'SET x.sourceDatasetIds = CASE WHEN size(rest) = 0 THEN null ELSE rest END) '
  + 'FOREACH (_ IN CASE WHEN gone THEN [1] ELSE [] END | DELETE x) '
  + 'RETURN sum(CASE WHEN gone THEN 1 ELSE 0 END) AS deleted, sum(CASE WHEN same AND NOT gone THEN 1 ELSE 0 END) AS detached, '
  + 'sum(0) AS kept, sum(CASE WHEN same THEN 0 ELSE 1 END) AS changed';

// 후보 노드: 다른 출처가 있으면 이 데이터셋만 뺀다. 없으면 지우되, 관계가 남아 있으면(다른 출처의 관계)
// 출처까지 그대로 둔다. DETACH 를 쓰지 않는다 — 판단 뒤 관계가 끼어들면 조용히 끊지 않고 실패해야 한다.
const REMOVE_NODES =
  'UNWIND $items AS it '
  + 'MATCH (n:Entity {key: it.key}) WHERE n.ontologyId = $ontologyId '
  + 'SET n._cleanupLock = true REMOVE n._cleanupLock '
  + `WITH DISTINCT n, it WHERE ${fromDataset('n')} `
  + 'WITH n, [d IN n.sourceDatasetIds WHERE d <> $datasetId] AS rest, '
  + `${mergeRevisionCypher('n')} = it.revision AS same `
  + 'WITH n, rest, same, same AND all(d IN rest WHERE d IN $deletedIds) AND n.sourceChunkIds IS NULL AS orphan '
  + 'WITH n, rest, same, orphan, orphan AND NOT EXISTS { (n)--() } AS gone '
  + 'FOREACH (_ IN CASE WHEN same AND NOT orphan THEN [1] ELSE [] END | '
  + 'SET n.sourceDatasetIds = CASE WHEN size(rest) = 0 THEN null ELSE rest END) '
  + 'FOREACH (_ IN CASE WHEN gone THEN [1] ELSE [] END | DELETE n) '
  + 'RETURN sum(CASE WHEN gone THEN 1 ELSE 0 END) AS deleted, sum(CASE WHEN same AND NOT orphan THEN 1 ELSE 0 END) AS detached, '
  + 'sum(CASE WHEN orphan AND NOT gone THEN 1 ELSE 0 END) AS kept, sum(CASE WHEN same THEN 0 ELSE 1 END) AS changed';

// 비운 칸·옛 이름(WD-1833): 락을 잡은 뒤에도 이 데이터셋만의 노드이고 타입이 찾은 때와 같으며 예약·정정 속성이 아닐 때만 값을 지운다.
// 타입이 달라 건너뛴 노드는 changed(mergeSkipped)로 세지 않는다 — 타입 이름 변경은 온톨로지 버전을 올리고 api 가 매핑을 고치며
// 다시 반영을 등록한다. 세면 「다른 이름이 합쳐졌다」는 틀린 사유로 RETRY 가 된다. 노드·관계·출처는 그대로 둔다.
const CLEAR_PROPERTIES =
  'UNWIND $items AS it '
  + 'MATCH (n:Entity {key: it.key}) WHERE n.ontologyId = $ontologyId '
  + 'SET n._cleanupLock = true REMOVE n._cleanupLock '
  + `WITH DISTINCT n, it WHERE ${fromDataset('n')} `
  + `WITH n, it, ${mergeRevisionCypher('n')} = it.revision AS same `
  + `WITH n, same, CASE WHEN same AND n.type = it.type AND ${onlyFromDataset('n')} `
  + `THEN ${clearableNames('n', 'it.names')} ELSE [] END AS names `
  + 'FOREACH (p IN names | SET n[p] = null) '
  + 'RETURN sum(size(names)) AS deleted, sum(0) AS detached, sum(0) AS kept, sum(CASE WHEN same THEN 0 ELSE 1 END) AS changed';

/**
 * findStale 이 찾은 것을 정리한다. 지우는 순간에 조건(데이터셋 출처·다른 출처·남은 관계·정정한 속성)을 다시 확인한다.
 * 간선을 먼저 처리해야 함께 사라지는 노드에 관계가 남지 않는다. 묶음마다 커밋하며, 실패하면 던진다(다시 투영하면 이어 정리된다).
 * onBatch(선택, WD-1833)는 묶음 하나를 커밋할 때마다 부른다 — 던지면 다음 묶음은 지우지 않는다.
 * otherDeletedIds(선택, WD-2041)는 이 데이터셋 자체를 삭제해 정리할 때만 준다(없으면 빈 목록) — 함께 삭제돼 정리를 기다리는 다른 데이터셋이다.
 * 주면 내용을 가릴 수 없는 노드의 출처를 떼지 않는다. 그 판단은 지우는 트랜잭션 안에서 잠근 뒤에 한다 — 판단한 뒤 다른 쓰기가 끼지 못한다.
 */
export async function removeStale(
  ontologyId: VerifiedOntologyId, datasetId: number, stale: StaleItems, batchSize = CLEANUP_BATCH,
  onBatch?: () => void, otherDeletedIds?: readonly number[],
): Promise<CleanupCounts> {
  const scope = {
    ontologyId: ontologyIdParam(ontologyId), datasetId: neo4j.int(datasetId), reserved: [...RESERVED_NODE_KEYS],
    deletedIds: (otherDeletedIds ?? []).map((id) => neo4j.int(id)),
  };
  const session = getSession();
  // 항목을 batchSize 개씩 나눠 보내고 지운 수·출처만 뺀 수·그대로 둔 수·건너뛴 수를 더한다.
  // select(선택)는 같은 트랜잭션에서 묶음 중 실제로 처리할 것만 고른다 — 뺀 수는 held 로 센다.
  const drain = async <T>(
    cypher: string, items: readonly T[], select?: (tx: ManagedTransaction, batch: T[]) => Promise<T[]>,
  ) => {
    const total = { deleted: 0, detached: 0, kept: 0, changed: 0, held: 0 };
    for (let i = 0; i < items.length; i += batchSize) {
      // writeGraph: 동시 적재와 락 순서가 엇갈려 교착이 나면 그 묶음을 다시 한다.
      const batch = items.slice(i, i + batchSize);
      const { result, held } = await writeGraph(session, async (tx) => {
        const chosen = select ? await select(tx, batch) : batch;
        return { result: await tx.run(cypher, { ...scope, items: chosen }), held: batch.length - chosen.length };
      });
      total.held += held;
      total.deleted += Number(result.records[0].get('deleted'));
      total.detached += Number(result.records[0].get('detached'));
      total.kept += Number(result.records[0].get('kept'));
      total.changed += Number(result.records[0].get('changed'));
      onBatch?.();
    }
    return total;
  };
  // 붙잡을 노드를 뺀다. 락 순서가 겹치는 정리끼리 같게 key 를 정렬해 보낸다. 기다리는 사이 지워진 노드는 key 가 null 이라 넘어간다.
  const deleted = new Set([datasetId, ...(otherDeletedIds ?? [])]);
  const withoutHeld = otherDeletedIds && (async (tx: ManagedTransaction, batch: StaleNode[]) => {
    const locked = await tx.run(LOCK_AND_READ, { ...scope, keys: batch.map((n) => n.key).sort() });
    const held = new Set(locked.records
      .filter((r) => r.get('key') != null && isUndecidable(r.get('key'), r.get('type'), r.get('props'), deleted))
      .map((r): string => r.get('key')));
    return batch.filter((n) => !held.has(n.key));
  });
  try {
    const edges = await drain(REMOVE_EDGES, stale.edges);
    const nodes = await drain(REMOVE_NODES, stale.nodes, withoutHeld);
    const properties = await drain(CLEAR_PROPERTIES, stale.properties);
    const mergeSkipped = nodes.changed + edges.changed + properties.changed;
    return {
      nodesDeleted: nodes.deleted, nodesDetached: nodes.detached, nodesKept: nodes.kept,
      edgesDeleted: edges.deleted, edgesDetached: edges.detached,
      ...(mergeSkipped > 0 ? { mergeSkipped } : {}),
      ...(properties.deleted > 0 ? { propertiesCleared: properties.deleted } : {}),
      ...(nodes.held > 0 ? { nodesHeld: nodes.held } : {}),
    };
  } finally {
    await session.close();
  }
}
