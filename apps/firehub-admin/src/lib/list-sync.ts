/**
 * 목록 화면 체류 중 동기화 주기 (WD-1612).
 * 목록을 연 채 머물면 다른 세션의 생성·정지·비활성화가 반영되지 않으므로, React Query `refetchInterval` 로
 * 60초마다 다시 조회한다. 숨긴 탭은 React Query 기본(refetchIntervalInBackground 꺼짐)대로 조회하지 않는다.
 */
import { isClientError } from '@/lib/http-errors';

/** 체류 중 다시 조회하는 주기(ms). 웹 앱과 별개로 admin 앱 안에 둔다. */
export const LIST_SYNC_INTERVAL_MS = 60_000;

/**
 * `refetchInterval` 에 넘길 함수를 만든다.
 * 실패 상태에서 (보일 행이 없거나 4xx) 이면 멈춘다 — 보일 행 없는 실패는 오류 행·다시 시도 버튼이 맡고,
 * 4xx(401·403·404 등)는 되풀이해도 결과가 같기 때문이다(main.tsx 의 retry 와 같은 기준). 받은 행이 보이는 일시 실패(500 등)는 계속 돌아 다음 주기에 회복한다.
 * @param hasRows 받은 데이터에 보일 행이 있는지 판정하는 함수
 */
export function listSyncInterval<T>(hasRows: (data: T | undefined) => boolean) {
  return (query: {
    state: { status: string; data: T | undefined; error: unknown };
  }): number | false => {
    const { status, data, error } = query.state;
    if (status === 'error' && (!hasRows(data) || isClientError(error))) return false;
    return LIST_SYNC_INTERVAL_MS;
  };
}
