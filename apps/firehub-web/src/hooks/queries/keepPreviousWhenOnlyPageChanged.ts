import { hashKey } from '@tanstack/react-query';

/**
 * 조회 조건에서 page 를 뺀 해시 — 필터·size 가 같은지 비교하는 기준 (WD-932).
 * TanStack Query 의 hashKey 로 비교한다 — 객체 키를 정렬해 직렬화하므로 키 순서에 좌우되지 않고,
 * undefined 값은 빠져 {a: undefined} 와 {} 가 같게 취급된다(queryKey 해시와 같은 기준).
 */
export function hashWithoutPage(o: Record<string, unknown>): string {
  return hashKey([{ ...o, page: undefined }]);
}

/**
 * page 와 호출부가 고른 키를 뺀 해시 — 「page·그 키들만 바뀌었는지」 보는 기준 (WD-932·WD-1186).
 * 무시할 키가 없으면 hashWithoutPage 와 같다.
 */
function hashWithout(o: Record<string, unknown>, ignoreKeys: readonly string[]): string {
  const stripped: Record<string, unknown> = { ...o };
  for (const key of ignoreKeys) stripped[key] = undefined;
  return hashWithoutPage(stripped);
}

/** keepPreviousWhenOnlyPageChanged 의 선택 옵션 */
export interface KeepPreviousOptions {
  /**
   * page 말고도 바뀌어도 이전 데이터를 유지할 조회 조건 키 (WD-1186 리뷰 후속).
   * 대상 집합은 그대로이고 순서나 받는 건수만 바꾸는 키(예: 서버 정렬 `sortBy`·`sortDir`, 「더 보기」의 `limit`)만 넣는다 — 필터처럼 결과 집합을 바꾸는 키를 넣으면
   * 다른 조건의 결과가 새 조건의 결과처럼 잠깐 보인다. 기본은 비어 있어 page 만 본다.
   */
  ignoreKeys?: readonly string[];
}

/**
 * page 만 바뀔 때만(옵션 ignoreKeys 를 주면 그 키도) 이전 페이지 데이터를 유지하는 placeholderData 콜백을 만든다 (WD-932).
 *
 * 왜: 페이지 이동 중 data 가 undefined 가 되면 화면이 SimplePagination 을 언마운트했다 다시 그려,
 * 방향 버튼(처음·이전·다음·마지막)에 있던 키보드 포커스가 body 로 떨어진다. 이전 페이지 데이터를 유지해 nav 를 그대로 둔다.
 * 서버 정렬을 쓰는 목록은 정렬 키를 ignoreKeys 로 넘겨, 정렬을 누를 때마다 표가 스켈레톤으로 비워졌다 차는 깜빡임을 막는다(WD-1186).
 * 무시할 키는 호출부가 고른다 — 헬퍼가 정렬 이름을 말없이 무시하면, 정렬 이름을 다른 뜻으로 쓰는 목록에서 옛 결과가 새 결과처럼 보일 수 있다(WD-1186 리뷰 후속).
 * 그 밖의 조건(필터·size)이 바뀌면 이전 데이터를 보여 주지 않는다 —
 * 다른 조건의 결과가 새 조건의 결과처럼 잠깐이라도 보이면 안 되기 때문이다(keepPreviousWithinEntity 와 같은 꼴).
 * 현재 조건 쪽 해시는 팩토리를 만들 때 한 번만 계산하고, 콜백은 이전 쿼리 쪽만 계산한다.
 * 계약: 쿼리 키의 마지막 원소가 조회 조건 객체다 (`[이름…, params]`).
 */
export function keepPreviousWhenOnlyPageChanged<T>(
  currentParams: Record<string, unknown>,
  { ignoreKeys = [] }: KeepPreviousOptions = {},
) {
  const currentHash = hashWithout(currentParams, ignoreKeys);
  return (
    previousData: T | undefined,
    previousQuery: { queryKey: readonly unknown[] } | undefined,
  ): T | undefined => {
    const prev = previousQuery?.queryKey.at(-1);
    if (!prev || typeof prev !== 'object') return undefined;
    return hashWithout(prev as Record<string, unknown>, ignoreKeys) === currentHash ? previousData : undefined;
  };
}
