/** 이름 검색어 다듬기(WD-1748) — 판정이 무시하는 앞뒤 공백·대소문자를 없앤다. 결과가 같으면 검색 결과도 같다. */
export function normalizeNameSearch(search: string): string {
  return search.trim().toLowerCase();
}

/**
 * 그래프 이름 검색 판정(WD-1748) — 앞뒤 공백을 걷고 대소문자를 무시한 부분일치, 빈 검색어면 늘 참.
 * InstanceGraph 의 캔버스 필터와 「숨겨진 노드」 까닭 판정이 함께 써서 두 판정이 어긋나지 않게 한다.
 * 검색어 정규화는 한 번만 하고 노드마다 돌릴 판정 함수를 돌려준다(노드 수천 개).
 */
export function createNameMatcher(search: string): (name: string) => boolean {
  const lower = normalizeNameSearch(search);
  return (name) => lower === '' || name.toLowerCase().includes(lower);
}
