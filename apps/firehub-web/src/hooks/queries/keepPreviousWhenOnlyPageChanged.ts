import { hashKey } from '@tanstack/react-query';

/**
 * 조회 조건에서 page 를 뺀 해시 — 필터·size 가 같은지 비교하는 기준 (WD-932).
 * TanStack Query 의 hashKey 로 비교한다 — 객체 키를 정렬해 직렬화하므로 키 순서에 좌우되지 않고,
 * undefined 값은 빠져 {a: undefined} 와 {} 가 같게 취급된다(queryKey 해시와 같은 기준).
 */
export function hashWithoutPage(o: Record<string, unknown>): string {
  return hashKey([{ ...o, page: undefined }]);
}

/** 정렬 조건 키 — URL `sort`·`order` 와 쿼리 `sortBy`·`sortDir` 두 이름을 다 다룬다. */
const SORT_PARAM_KEYS = ['sort', 'order', 'sortBy', 'sortDir'] as const;

/**
 * page 와 정렬을 뺀 해시 — 필터·size 가 같은 동안 정렬만 바뀌었는지 보는 기준 (WD-932·WD-1186).
 * 왜: 정렬은 대상 집합이 아니라 순서만 바꾸므로(서버가 같은 조건으로 다시 짜 준다) 다른 조건의 결과가 아니다.
 * 정렬을 누를 때마다 표를 스켈레톤으로 비웠다 차우면 예전(클라이언트 정렬)엔 없던 깜빡임이 생긴다.
 */
function hashWithoutPageAndSort(o: Record<string, unknown>): string {
  const stripped: Record<string, unknown> = { ...o };
  for (const key of SORT_PARAM_KEYS) stripped[key] = undefined;
  return hashWithoutPage(stripped);
}

/**
 * page 만 바뀔 때만 이전 페이지 데이터를 유지하는 placeholderData 콜백을 만든다 (WD-932).
 *
 * 왜: 페이지 이동 중 data 가 undefined 가 되면 화면이 SimplePagination 을 언마운트했다 다시 그려,
 * 방향 버튼(처음·이전·다음·마지막)에 있던 키보드 포커스가 body 로 떨어진다. 이전 페이지 데이터를 유지해 nav 를 그대로 둔다.
 * 정렬만 바뀌어도 이전 데이터를 유지한다 — 정렬은 서버 조회 조건이라 순서만 바뀌고, 받는 동안 표를 비우면 스켈레톤 깜빡임이 생긴다(WD-1186 리뷰 반영).
 * 단 필터나 size 가 바뀌면 이전 데이터를 보여 주지 않는다 —
 * 다른 조건의 결과가 새 조건의 결과처럼 잠깐이라도 보이면 안 되기 때문이다(keepPreviousWithinEntity 와 같은 꼴).
 * 현재 조건 쪽 해시는 팩토리를 만들 때 한 번만 계산하고, 콜백은 이전 쿼리 쪽만 계산한다.
 * 계약: 쿼리 키의 마지막 원소가 조회 조건 객체다 (`[이름…, params]`).
 */
export function keepPreviousWhenOnlyPageChanged<T>(
  currentParams: Record<string, unknown>,
) {
  const currentHash = hashWithoutPageAndSort(currentParams);
  return (
    previousData: T | undefined,
    previousQuery: { queryKey: readonly unknown[] } | undefined,
  ): T | undefined => {
    const prev = previousQuery?.queryKey.at(-1);
    if (!prev || typeof prev !== 'object') return undefined;
    return hashWithoutPageAndSort(prev as Record<string, unknown>) === currentHash ? previousData : undefined;
  };
}
