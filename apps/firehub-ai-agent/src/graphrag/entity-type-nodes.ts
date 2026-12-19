// 엔티티 타입 삭제·이름 바꾸기(WD-1646)를 Neo4j 노드에 반영한다.
// 타입은 api(PG)가 소유하지만 적재된 노드는 여기(Neo4j)에만 있어, api 가 타입을 지우거나 이름을 바꾸면
// 이 함수들이 노드를 따라가게 해야 그래프 탐색에 유령 타입·옛 이름이 남지 않는다.
import { getSession } from './neo4j-client.js';
import { VerifiedOntologyId, ontologyIdParam } from './verified-ontology-id.js';
import { affectedCount } from './graph-mutation-guard.js';
// key 형식(`<typeId>:<name>`)의 정본은 resolver.ts 다 — 접두어를 여기서 다시 만들지 않는다.
import { entityKeyPrefix } from './resolver.js';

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
    );
    return affectedCount(result, 'deleted');
  } finally {
    await session.close();
  }
}

/**
 * 온톨로지 ontologyId 안에서 entityTypeId 타입 노드의 type 속성을 새 이름으로 맞추고 바꾼 수를 돌려준다.
 * key 는 타입 id 기반이라 바뀌지 않는다(이름 바꾸기는 순수 라벨 변경). 대상 0개도 성공(0)이다.
 */
export async function renameEntityTypeNodes(
  ontologyId: VerifiedOntologyId, entityTypeId: number, newType: string,
): Promise<number> {
  const session = getSession();
  try {
    const result = await session.run(
      'MATCH (n:Entity) WHERE n.ontologyId = $ontologyId AND n.key STARTS WITH $prefix '
        + 'SET n.type = $newType RETURN count(n) AS updated',
      { ontologyId: ontologyIdParam(ontologyId), prefix: entityKeyPrefix(entityTypeId), newType },
    );
    return affectedCount(result, 'updated');
  } finally {
    await session.close();
  }
}
