// 검수에서 병합된 이름을 존치 노드 key(와 이름)로 돌려 쓴다(WD-1832·WD-1909).
// 왜: 표 투영·문서 적재·엔티티 승인은 이름으로 key 를 다시 만들기 때문에, 돌려 쓰지 않으면 합쳐 없앤 노드가 되살아난다.
// 표 투영은 key 만 돌리면 되고, 이름으로 key 를 또 만드는 길(적재·승인)은 존치 노드의 이름까지 받아 쓴다.
// 병합 기록은 따로 없고 존치 노드의 aliases(synonym-merge.ts 가 남긴 것)가 그 근거다.
// aliases 는 loader.ts·entity-add.ts 도 쓰지만, 그쪽이 적는 표기는 정규화한 key 가 그 노드 key 와 같아 loadMergeRedirects 가 뺀다.
// (예외는 돌려 쓴 옛 이름이다 — 표 투영과 엔티티 승인은 돌려 쓸 때마다, 문서 적재는 존치 이름을 못 쓰는 옛 노드일 때만 적는다.
// 이미 병합이 남긴 것이라 가리키는 곳이 같다.)
import type { Session } from 'neo4j-driver';
import { getSession } from './neo4j-client.js';
import { VerifiedOntologyId, ontologyIdParam } from './verified-ontology-id.js';
import { safeAliasesCypher } from './aliases-cypher.js';
import { WriteTargetGoneError } from './graph-write.js';
import { entityKey, entityKeyTypeId, type ResolvedEntity, type ResolvedGraph } from './resolver.js';

/** 사라진 key → 존치 key. */
export type MergeRedirects = ReadonlyMap<string, string>;

/** 돌려 쓰기 표와 존치 노드 이름(존치 key → 노드 name). name 이 문자열이 아닌 옛 노드는 names 에 없다. */
export interface NamedMergeRedirects {
  redirects: MergeRedirects;
  names: ReadonlyMap<string, string>;
}

/** 조회만 하면 되므로 session 과 transaction 을 모두 받는다. */
type QueryRunner = { run: Session['run'] };

/**
 * 한 온톨로지의 노드 aliases 에서 돌려 쓰기 표를 만든다. alias 로 만든 key 가 노드 key 와 다른 것만 담는다 —
 * 같은 것(대소문자·공백만 다른 표기)은 이미 같은 노드로 모인다.
 * 타입 id 는 노드 key 접두어에서 읽고, 접두어가 정수가 아닌 옛 형식 key 는 건너뛴다.
 * 문자열 리스트가 아닌 옛 aliases 는 safeAliasesCypher 가 빈 리스트로 걸러 준다.
 * timeoutMs 를 주면 Neo4j 가 그 시간을 넘긴 질의를 끊는다(확인 주기만큼 늦을 수 있다).
 * 부르는 쪽의 session·transaction 으로 읽는다 — 쓰기 트랜잭션 안에서 읽으면 재시도 때 다시 읽힌다.
 */
export async function readNamedMergeRedirects(
  runner: QueryRunner, ontologyId: VerifiedOntologyId, timeoutMs?: number,
): Promise<NamedMergeRedirects> {
  // ORDER BY: 두 노드가 같은 alias 를 가진 경우에도 매번 같은 결과가 나오게 한다.
  const res = await runner.run(
    `MATCH (n:Entity) WHERE n.ontologyId = $ontologyId AND size(${safeAliasesCypher('n')}) > 0 `
      + `RETURN n.key AS key, n.name AS name, ${safeAliasesCypher('n')} AS aliases ORDER BY n.key`,
    { ontologyId: ontologyIdParam(ontologyId) },
    timeoutMs === undefined ? undefined : { timeout: timeoutMs },
  );
  const redirects = new Map<string, string>();
  const names = new Map<string, string>();
  for (const record of res.records) {
    const key = record.get('key') as string;
    const typeId = entityKeyTypeId(key);
    if (typeId === undefined) continue;
    for (const alias of record.get('aliases') as string[]) {
      const aliasKey = entityKey(typeId, alias);
      if (aliasKey === key) continue;
      redirects.set(aliasKey, key);
      // 존치 쪽이 되는 노드의 이름만 담는다. 연쇄(A→B→C)의 끝 노드 C 도 alias B 를 가지므로 여기 들어온다.
      const name: unknown = record.get('name');
      if (typeof name === 'string') names.set(key, name);
    }
  }
  return { redirects, names };
}

/** 표와 존치 이름을 새 세션으로 읽는다. timeoutMs 는 readNamedMergeRedirects 참고. */
export async function loadNamedMergeRedirects(
  ontologyId: VerifiedOntologyId, timeoutMs?: number,
): Promise<NamedMergeRedirects> {
  const session = getSession();
  try {
    return await readNamedMergeRedirects(session, ontologyId, timeoutMs);
  } finally {
    await session.close();
  }
}

/** key 만 돌려 쓰는 길(표 투영·병합·대상 확인)이 쓰는 표. timeoutMs 는 readNamedMergeRedirects 참고. */
export async function loadMergeRedirects(ontologyId: VerifiedOntologyId, timeoutMs?: number): Promise<MergeRedirects> {
  return (await loadNamedMergeRedirects(ontologyId, timeoutMs)).redirects;
}

/**
 * 쓴 뒤 같은 트랜잭션에서 표를 다시 읽어, 방금 쓴 key 가 다른 노드로 돌아가면 처음부터 다시 하도록 던진다(WD-1909).
 * 왜: 표를 읽은 뒤 쓰기 전에 커밋된 병합은 기다릴 락이 없어, 없앤 노드를 MERGE 가 말없이 새로 만든다.
 * keys 는 실제로 쓴(돌린 뒤의) key 여야 한다 — 돌리기 전 key 를 주면 매번 걸린다.
 */
export async function assertNotRedirected(
  runner: QueryRunner, ontologyId: VerifiedOntologyId, keys: Iterable<string>,
): Promise<void> {
  const { redirects } = await readNamedMergeRedirects(runner, ontologyId);
  for (const key of keys) {
    if (redirectKey(redirects, key) !== key) throw new WriteTargetGoneError('쓰던 노드가 그사이 승인된 병합으로 합쳐졌습니다.');
  }
}

/**
 * key 를 존치 key 로 바꾼다. 병합이 이어진 경우(A→B, B→C)는 끝까지 따라간다.
 * 순환(A→B, B→A)이면 어느 쪽이 존치인지 알 수 없으므로 원래 key 를 그대로 둔다.
 */
export function redirectKey(redirects: MergeRedirects, key: string): string {
  const seen = new Set([key]);
  let current = key;
  let next = redirects.get(current);
  while (next !== undefined) {
    if (seen.has(next)) return key;
    seen.add(next);
    current = next;
    next = redirects.get(current);
  }
  return current;
}

/**
 * 다른 두 key 가 병합으로 같은 노드에 모였는지 본다(WD-1888) — 다시 승인한 병합을 「대상 없음」과 가른다.
 * 둘 다 다른 노드로 합쳐진 경우(A→C, B→C)도 포함한다.
 * 단, 지금 그래프에 있는(present) key 가 다른 노드로 돌아가면 아니다 — 합쳐 없앤 이름이 다시 자기 노드로 생긴 것이라
 * 성공이라 하면 그 노드가 조용히 따로 남는다. 적재·엔티티 승인도 이 표로 돌려 쓰지만(WD-1909), 그 전에 되살아난 노드나
 * 표 투영이 표를 읽은 뒤 승인된 병합 때문에 생긴 노드가 있을 수 있다.
 */
export function alreadyMerged(
  redirects: MergeRedirects, keyA: string, keyB: string, present: { has(key: string): boolean },
): boolean {
  if (keyA === keyB) return false;
  if ([keyA, keyB].some((k) => present.has(k) && redirectKey(redirects, k) !== k)) return false;
  return redirectKey(redirects, keyA) === redirectKey(redirects, keyB);
}

/**
 * 그래프의 노드 key 와 관계 양 끝을 존치 key 로 돌린 새 그래프를 만든다(입력은 바꾸지 않는다).
 * 병합된 두 이름이 주어·목적어였던 관계는 돌리면 자기 자신을 가리키게 되므로 뺀다.
 * 원래부터 자기 참조였던 관계는 데이터가 말한 것이라 남긴다.
 */
export function redirectGraph(graph: ResolvedGraph, redirects: MergeRedirects): ResolvedGraph {
  return {
    entities: graph.entities.map((e) => ({ ...e, key: redirectKey(redirects, e.key) })),
    relations: graph.relations.flatMap((r) => {
      const subjectKey = redirectKey(redirects, r.subjectKey);
      const objectKey = redirectKey(redirects, r.objectKey);
      if (subjectKey === objectKey && r.subjectKey !== r.objectKey) return [];
      return [{ ...r, subjectKey, objectKey }];
    }),
  };
}

/**
 * 같은 key 로 모인 두 엔티티를 하나로 만든다(입력은 바꾸지 않는다). base 가 이름·타입·겹치는 속성의 우선권을 가진다.
 * 신뢰도는 큰 쪽을 그 사유와 함께 쓰고, 미신고는 1(고신뢰)로 본다 — 적재의 전역 집계와 같은 기준이다.
 */
function combineEntities(base: ResolvedEntity, other: ResolvedEntity): ResolvedEntity {
  const baseConfidence = base.confidence ?? 1;
  const otherConfidence = other.confidence ?? 1;
  const winner = otherConfidence > baseConfidence ? other : base;
  const merged: ResolvedEntity = { key: base.key, type: base.type, name: base.name };
  if (base.properties || other.properties) merged.properties = { ...other.properties, ...base.properties };
  if (base.sourceChunkIds || other.sourceChunkIds) {
    merged.sourceChunkIds = [...new Set([...(base.sourceChunkIds ?? []), ...(other.sourceChunkIds ?? [])])];
  }
  // 둘 다 미신고면 미신고로 둔다.
  if (base.confidence !== undefined || other.confidence !== undefined) {
    merged.confidence = Math.max(baseConfidence, otherConfidence);
  }
  if (winner.reason !== undefined) merged.reason = winner.reason;
  return merged;
}

/**
 * 돌려 쓴 key 에 붙일 존치 노드 이름. 이름이 없거나 그 이름으로 만든 key 가 존치 key 와 다른 옛 노드면 undefined —
 * 그 이름을 쓰면 뒤에서 이름으로 key 를 다시 만들 때 새 노드가 생긴다. 적재와 엔티티 승인이 같은 규칙을 쓴다.
 */
export function keptNameOf(merge: NamedMergeRedirects, key: string): string | undefined {
  const name = merge.names.get(key);
  const typeId = entityKeyTypeId(key);
  return name !== undefined && typeId !== undefined && entityKey(typeId, name) === key ? name : undefined;
}

/**
 * 추출 결과를 존치 노드로 돌린 새 그래프를 만든다(입력은 바꾸지 않는다). key·관계 규칙은 redirectGraph 그대로이고,
 * 여기서는 이름까지 존치 것으로 바꾸고 같은 key 로 모인 엔티티를 하나로 합친다.
 * 입력 엔티티 key 는 그래프 안에서 유일하다고 본다. 겹치는 속성은 청크 안에서는 존치 이름 쪽이, 청크 사이에서는 뒤 청크가 이긴다.
 * 쓸 존치 이름이 없으면(keptNameOf) 원래 이름을 둔다(key 는 돌린다).
 * 이 경우 원래 이름의 key 는 합쳐 없앤 key 이므로, 부르는 쪽도 name 으로 key 를 다시 만들지 말고 돌려준 key 를 써야 한다.
 */
export function redirectResolvedGraph(graph: ResolvedGraph, merge: NamedMergeRedirects): ResolvedGraph {
  const { entities, relations } = redirectGraph(graph, merge.redirects);
  // redirectGraph 는 엔티티의 순서·개수를 지키므로 같은 자리의 원래 key 로 돌렸는지 가른다.
  const byKey = new Map<string, { entity: ResolvedEntity; moved: boolean }>();
  entities.forEach((redirected, i) => {
    const moved = redirected.key !== graph.entities[i].key;
    const name = moved ? keptNameOf(merge, redirected.key) : undefined;
    const entity = name === undefined ? redirected : { ...redirected, name };
    const prev = byKey.get(entity.key);
    if (!prev) {
      byKey.set(entity.key, { entity, moved });
    } else if (prev.moved && !moved) {
      // 돌리지 않은(존치 이름으로 나온) 쪽이 뒤에 와도 그 값을 우선한다.
      byKey.set(entity.key, { entity: combineEntities(entity, prev.entity), moved });
    } else {
      prev.entity = combineEntities(prev.entity, entity);
    }
  });
  return { entities: [...byKey.values()].map((v) => v.entity), relations };
}
