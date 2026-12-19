// 엔티티 타입 삭제·이름 바꾸기(WD-1646)를 Neo4j 노드에 반영한다.
// 타입은 api(PG)가 소유하지만 적재된 노드는 여기(Neo4j)에만 있어, api 가 타입을 지우거나 이름을 바꾸면
// 이 함수들이 노드를 따라가게 해야 그래프 탐색에 유령 타입·옛 이름이 남지 않는다.
import { getSession } from './neo4j-client.js';
import { VerifiedOntologyId, ontologyIdParam } from './verified-ontology-id.js';
import { affectedCount } from './graph-mutation-guard.js';
// key 형식(`<typeId>:<name>`)의 정본은 resolver.ts 다 — 접두어를 여기서 다시 만들지 않는다.
import { entityKeyPrefix } from './resolver.js';

/**
 * 타입 노드 삭제·이름 바꾸기의 Neo4j 트랜잭션 timeout(ms, WD-1646 리뷰 후속).
 * api 는 이 호출을 PG 트랜잭션(행 잠금) 안에서 10초(GraphMutationClient.TYPE_EDIT_TIMEOUT)만 기다린다. Neo4j 쪽이 그보다 먼저
 * 스스로 끝나게(넘으면 서버가 트랜잭션을 통째로 버림) 해 두어야, api 가 포기하고 PG 를 롤백한 뒤에 노드 삭제·이름 바꾸기가 늦게
 * 커밋되는 일(타입은 남았는데 노드만 지워짐, 또는 보상보다 늦게 커밋돼 새 이름이 남음)이 없다. 네트워크 여유로 2초를 둔다.
 */
export const TYPE_EDIT_TX_TIMEOUT_MS = 8_000;

/**
 * 온톨로지 ontologyId 안에서 entityTypeId 타입으로 적재된 노드를 관계째(DETACH) 지우고 지운 수를 돌려준다.
 * 대상이 0개여도 오류가 아니다 — 적재 전인 타입을 지우는 정상 흐름이다(GraphTargetMissing 을 던지지 않는다).
 * ontologyId 술어는 남의 온톨로지의 같은 key 접두어 노드를 건드리지 않게 하며, 되돌릴 수 없는 연산이라 필수다.
 * 건수는 지운 행 수(count(*))다 — 집계라 대상이 없어도 0 인 행 하나가 나온다. collect 로 모든 노드를 한 목록에 모으지 않아
 * 노드가 많은 타입에서도 메모리가 목록 크기만큼 늘지 않는다.
 */
export async function deleteEntityTypeNodes(ontologyId: VerifiedOntologyId, entityTypeId: number): Promise<number> {
  const session = getSession();
  try {
    const result = await session.run(
      'MATCH (n:Entity) WHERE n.ontologyId = $ontologyId AND n.key STARTS WITH $prefix '
        + 'DETACH DELETE n RETURN count(*) AS deleted',
      { ontologyId: ontologyIdParam(ontologyId), prefix: entityKeyPrefix(entityTypeId) },
      { timeout: TYPE_EDIT_TX_TIMEOUT_MS },
    );
    return affectedCount(result, 'deleted');
  } finally {
    await session.close();
  }
}

/**
 * 온톨로지 ontologyId 안에서 entityTypeId 타입 노드의 type 속성을 새 이름으로 맞추고 바꾼 수를 돌려준다.
 * key 는 타입 id 기반이라 바뀌지 않는다(이름 바꾸기는 순수 라벨 변경). 대상 0개도 성공(0)이다.
 *
 * expectedType 이 있으면 조건부 쓰기다(WD-1646 리뷰 후속) — type 이 지금 그 값인 노드만 바꾼다. api 의 롤백 보상(새 이름 → 옛 이름)이
 * 늦게 도착해 그사이 커밋된 다른 이름 바꾸기를 덮지 않게 한다. 없으면(옛 api) 예전처럼 그 타입 노드를 모두 바꾼다.
 */
export async function renameEntityTypeNodes(
  ontologyId: VerifiedOntologyId, entityTypeId: number, newType: string, expectedType?: string,
): Promise<number> {
  const session = getSession();
  try {
    // 쿼리는 하나로 고정한다 — expectedType 이 null 이면 type 조건이 풀린다(무조건 쓰기).
    const result = await session.run(
      'MATCH (n:Entity) WHERE n.ontologyId = $ontologyId AND n.key STARTS WITH $prefix '
        + 'AND ($expectedType IS NULL OR n.type = $expectedType) '
        + 'SET n.type = $newType RETURN count(n) AS updated',
      {
        ontologyId: ontologyIdParam(ontologyId), prefix: entityKeyPrefix(entityTypeId), newType,
        expectedType: expectedType ?? null,
      },
      { timeout: TYPE_EDIT_TX_TIMEOUT_MS },
    );
    return affectedCount(result, 'updated');
  } finally {
    await session.close();
  }
}
