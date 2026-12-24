// 검수에서 병합된 이름을 존치 노드 key 로 돌려 쓴다(WD-1832).
// 왜: 표 투영은 행의 이름으로 key 를 다시 만들기 때문에, 돌려 쓰지 않으면 합쳐 없앤 노드가 투영할 때마다 되살아난다.
// 병합 기록은 따로 없고 존치 노드의 aliases(synonym-merge.ts 가 남긴 것)가 그 근거다.
// aliases 는 loader.ts·entity-add.ts 도 쓰지만, 그쪽이 적는 표기는 정규화한 key 가 그 노드 key 와 같아 loadMergeRedirects 가 뺀다.
// (예외는 표 투영이 돌려 쓴 행의 옛 이름인데, 이미 병합이 남긴 것이라 가리키는 곳이 같다.)
import { getSession } from './neo4j-client.js';
import { VerifiedOntologyId, ontologyIdParam } from './verified-ontology-id.js';
import { safeAliasesCypher } from './aliases-cypher.js';
import { entityKey, entityKeyTypeId, type ResolvedGraph } from './resolver.js';

/** 사라진 key → 존치 key. */
export type MergeRedirects = ReadonlyMap<string, string>;

/**
 * 한 온톨로지의 노드 aliases 에서 돌려 쓰기 표를 만든다. alias 로 만든 key 가 노드 key 와 다른 것만 담는다 —
 * 같은 것(대소문자·공백만 다른 표기)은 이미 같은 노드로 모인다.
 * 타입 id 는 노드 key 접두어에서 읽고, 접두어가 정수가 아닌 옛 형식 key 는 건너뛴다.
 * 문자열 리스트가 아닌 옛 aliases 는 safeAliasesCypher 가 빈 리스트로 걸러 준다.
 * timeoutMs 를 주면 Neo4j 가 그 시간을 넘긴 질의를 끊는다(확인 주기만큼 늦을 수 있다).
 */
export async function loadMergeRedirects(ontologyId: VerifiedOntologyId, timeoutMs?: number): Promise<MergeRedirects> {
  const session = getSession();
  try {
    // ORDER BY: 두 노드가 같은 alias 를 가진 경우에도 매번 같은 결과가 나오게 한다.
    const res = await session.run(
      `MATCH (n:Entity) WHERE n.ontologyId = $ontologyId AND size(${safeAliasesCypher('n')}) > 0 `
        + `RETURN n.key AS key, ${safeAliasesCypher('n')} AS aliases ORDER BY n.key`,
      { ontologyId: ontologyIdParam(ontologyId) },
      timeoutMs === undefined ? undefined : { timeout: timeoutMs },
    );
    const redirects = new Map<string, string>();
    for (const record of res.records) {
      const key = record.get('key') as string;
      const typeId = entityKeyTypeId(key);
      if (typeId === undefined) continue;
      for (const alias of record.get('aliases') as string[]) {
        const aliasKey = entityKey(typeId, alias);
        if (aliasKey !== key) redirects.set(aliasKey, key);
      }
    }
    return redirects;
  } finally {
    await session.close();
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
 * 단, 지금 그래프에 있는(present) key 가 다른 노드로 돌아가면 아니다 — 합쳐 없앤 이름이 다시 자기 노드로 생긴 것이라(적재·엔티티
 * 승인은 이 표를 보지 않는다) 성공이라 하면 그 노드가 조용히 따로 남는다.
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
