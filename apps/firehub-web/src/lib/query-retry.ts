import {
  isEmptyResponseError,
  isForbiddenError,
  isTooManyRequestsError,
  isUnauthorizedError,
  isUserSwitchedError,
  ListLimitExceededError,
} from '@/lib/api-error';

/**
 * 조회 실패를 다시 시도할지 — 전역 쿼리 기본값(lib/query-client.ts)과, 쿼리를 거치지 않고 API 를 직접 부르는 조회(WD-1723)가 함께 쓴다.
 */
// 권한 부족(403)은 다시 시도해도 같다 — 재시도 없이 바로 권한 안내를 보이게 한다 (WD-122·WD-126).
// 요청이 너무 많음(429, 동시 실행 상한)도 곧바로 다시 하면 같은 상한에 걸리고 부하만 더한다 — 재시도 없이 화면 안내로 넘긴다(WD-686).
// 성공 응답인데 본문이 없음(WD-693)도 곧바로 다시 받아도 같기 쉬워 재시도 없이 화면 안내(「다시 시도」)로 넘긴다.
// 인증 만료 401 도 다시 시도하지 않는다 (WD-1082) — 인터셉터는 401 을 받으면 refresh 로 한 번 갱신해
// 원래 요청을 스스로 다시 보내므로, 조회에 401 이 도달한 것은 refresh 까지 실패했거나(세션 만료)
// 갱신 뒤 재발송도 401 이거나 테넌트 강등이라 첫 401 을 그대로 reject 한 경우다. 셋 다 재시도해도
// 결과가 같다. 재시도는 1초 뒤 다시 401 → refresh 401 을 만들어 만료 이동을 한 번 더 일으키고,
// 떠나기 확인을 취소한 사용자에게 확인 창을 다시 띄웠다.
// 다른 사용자 전환(UserSwitchedError, 그것을 감싼 TokenRefreshError)도 재시도하지 않는다 (WD-1122) —
// 이미 홈으로 하드 이동 중이고, 재시도는 같은 거절만 되풀이하며 이동을 한 번 더 건다.
// 목록 상한 초과(ListLimitExceededError)도 다시 읽으면 같은 상한까지 쪽을 또 읽을 뿐이라 재시도하지 않는다 (WD-1321).
// 그 밖은 1회 재시도.
export function shouldRetryQuery(failureCount: number, error: unknown): boolean {
  return (
    !(error instanceof ListLimitExceededError) &&
    !isForbiddenError(error) &&
    !isTooManyRequestsError(error) &&
    !isEmptyResponseError(error) &&
    !isUnauthorizedError(error) &&
    !isUserSwitchedError(error) &&
    failureCount < 1
  );
}
