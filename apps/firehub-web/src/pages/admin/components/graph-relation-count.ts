/**
 * 노드별 관계 수 세기 — 지식 모델·그래프 탐색의 키보드·화면 읽기용 대체 목록이 「관계 N개」를 알릴 때 쓴다.
 *
 * 왜 따로 두나: 두 화면이 같은 셈을 해야 하고, 양끝이 같은 관계(자기 관계)를 두 번 세면 실제 관계 수보다
 * 크게 읽힌다(WD-1998). 양끝이 다른 관계는 양쪽에 1씩, 양끝이 같은 관계는 그 노드에 1.
 *
 * @param relations 셀 관계 목록
 * @param endsOf 관계의 양끝 노드 키를 돌려주는 함수(화면마다 관계 모양이 다르다)
 * @returns 노드 키 → 관계 수. 관계가 없는 노드는 담지 않는다
 */
export function countRelationsByNode<T>(
  relations: readonly T[],
  endsOf: (relation: T) => readonly [string, string],
): Map<string, number> {
  const degree = new Map<string, number>();
  for (const relation of relations) {
    const [from, to] = endsOf(relation);
    degree.set(from, (degree.get(from) ?? 0) + 1);
    if (to !== from) degree.set(to, (degree.get(to) ?? 0) + 1);
  }
  return degree;
}
