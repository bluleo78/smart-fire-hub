import type { GraphData } from '@/types/ontology';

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
