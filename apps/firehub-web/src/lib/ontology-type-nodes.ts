import type { EntityTypeDef, GraphData, Triple } from '@/types/ontology';

/**
 * 엔티티 타입 하나에 적재된 인스턴스 노드 수를 이미 받아 둔 그래프에서 센다(WD-1646).
 *
 * 노드 key 는 `<entityTypeId>:<정규화 이름>` 이다. 타입 id 1 이 '12:x' 를 세지 않도록 콜론까지 포함한 접두어로 비교한다 —
 * 서버가 지우는 범위(`key STARTS WITH '<id>:'`)와 같은 기준이라 확인 창의 숫자가 실제 삭제 수와 어긋나지 않는다.
 * 그래프를 아직 못 받았거나(불러오는 중·오류·읽기 제한) 알 수 없으면 null — 0 으로 단정해 「노드 없음」으로 오인시키지 않는다.
 */
export function countTypeNodes(graph: GraphData | undefined, entityTypeId: number): number | null {
  if (!graph) return null;
  const prefix = `${entityTypeId}:`;
  return graph.nodes.filter((n) => n.key.startsWith(prefix)).length;
}

/**
 * 관계(트리플) 하나에 적재된 인스턴스 간선 수를 이미 받아 둔 그래프에서 센다(WD-1674).
 *
 * 간선은 `type === relation.relation` 이고 주어 key 가 `<주어 타입 id>:`, 목적어 key 가 `<목적어 타입 id>:` 로 시작하는 것이다.
 * 접두어는 콜론까지 포함해 비교한다(1 이 '12:x' 를 세지 않게) — 서버가 관계를 지울 때 지우는 범위와 같은 기준이라
 * 확인 창의 숫자가 실제 삭제 수와 어긋나지 않는다.
 * 끝점 타입 id 는 triple 의 subjectTypeId/objectTypeId 를 우선하고, 없으면 타입 이름으로 entities 에서 찾는다.
 * 그래프를 못 받았거나 어느 한 끝점 id 라도 못 찾으면 null — 0 으로 단정해 「간선 없음」으로 오인시키지 않는다.
 */
export function countRelationEdges(
  graph: GraphData | undefined,
  relation: Triple,
  entities: EntityTypeDef[],
): number | null {
  if (!graph) return null;
  const subjectId = relation.subjectTypeId ?? entities.find((e) => e.type === relation.subject)?.id;
  const objectId = relation.objectTypeId ?? entities.find((e) => e.type === relation.object)?.id;
  if (subjectId == null || objectId == null) return null;
  const subjectPrefix = `${subjectId}:`;
  const objectPrefix = `${objectId}:`;
  return graph.edges.filter(
    (e) => e.type === relation.relation && e.subjectKey.startsWith(subjectPrefix) && e.objectKey.startsWith(objectPrefix),
  ).length;
}
