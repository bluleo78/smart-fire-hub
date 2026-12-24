import { useState } from 'react';

/** 기억해 둔 「다음 쪽」 조회 실패 */
export interface NextPageFailure {
  /** 실패한 때의 오류 — 안내의 문구·역할·버튼을 정한다 */
  error: unknown;
  /** 실패한 때의 errorUpdatedAt — 다시 실패했을 때만 바뀌어 재낭독 키로 쓴다 */
  errorUpdatedAt: number;
}

/**
 * 무한 쿼리의 「다음 쪽」 조회 실패를 다음 쪽이 붙거나 조건이 바뀔 때까지 기억한다 (WD-1878).
 *
 * 왜: `isFetchNextPageError` 는 마지막 조회가 다음 쪽일 때만 참이라, 60초 폴링·알림 무효화 같은 일반 재조회가 시작되면
 * 바로 거짓이 된다. 그대로 그리면 실패 안내가 「더 보기」·sentinel 로 바뀌어 안내에 있던 초점이 body 로 떨어지고,
 * sentinel 은 다음 쪽을 저절로 다시 불러 같은 안내를 또 낭독시킨다. limit 을 늘리는 화면(useLoadMoreLimit)과 같은 규칙이다.
 *
 * 조회가 도는 동안에는 새로 적지 않는다: `isFetchNextPageError` 는 「마지막 조회가 오류 + 방향이 다음 쪽」이라, 전체 재조회가 실패한 뒤에는
 * 다음 쪽을 부르자마자 참이 된다. 그대로 적으면 아직 응답이 오지 않은 다음 쪽이 실패한 것으로 보인다.
 *
 * 렌더 중 setState(파생 상태 패턴)라 반환값은 그 커밋의 화면에 바로 반영된다.
 *
 * @param settled 도는 조회가 없는지(fetchStatus 가 idle — 오프라인으로 멈춘 것도 도는 것으로 본다)
 * @param resetKey 조회 조건(필터·탭) — 바뀌면 앞 조건의 실패를 버린다
 * @returns 안내를 보여야 하면 그 실패, 아니면 null
 */
export function useNextPageFailure({ isFetchNextPageError, settled, error, errorUpdatedAt, pageCount, hasNextPage, resetKey }: {
  isFetchNextPageError: boolean;
  settled: boolean;
  error: unknown;
  errorUpdatedAt: number;
  pageCount: number;
  hasNextPage: boolean;
  resetKey: string;
}): NextPageFailure | null {
  const [memory, setMemory] = useState<(NextPageFailure & { pageCount: number; resetKey: string }) | null>(null);
  let next = memory;
  // 조건이 바뀌었거나, 다음 쪽이 붙었거나, 더 받을 쪽이 없어지면 잊는다
  if (next && (next.resetKey !== resetKey || pageCount > next.pageCount || !hasNextPage)) next = null;
  // 더 받을 쪽이 없을 때는 적지 않는다 — 위에서 지우고 여기서 다시 적으면 렌더가 끝나지 않는다
  if (isFetchNextPageError && settled && hasNextPage && next?.errorUpdatedAt !== errorUpdatedAt) {
    next = { error, errorUpdatedAt, pageCount, resetKey };
  }
  if (next !== memory) setMemory(next);
  return next;
}
