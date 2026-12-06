import { useEffect, useRef } from 'react';

import { handleApiError } from '../../lib/api-error';

/**
 * 상세 화면의 「데이터가 있는 재조회 실패」를 1회성 토스트로 알린다 (WD-1233, 원래 대시보드 상세의 effect — #566).
 *
 * - 받아 둔 데이터가 화면에 남아 있으면 재조회가 실패해도 화면상 변화가 없어 실패가 완전히 조용해진다 → error 객체 참조가
 *   바뀔 때만(=새 실패 발생 시) 알린다.
 * - 그릴 데이터가 없으면(첫 조회 실패) 404 든 500·네트워크 등이든 화면 안 안내(「찾을 수 없음」 또는 「불러오지 못했습니다」+사유)가
 *   이미 이유를 보이므로 같은 내용의 토스트를 겹쳐 띄우지 않는다 (WD-581, WD-1228).
 *   판정은 isLoadingError 가 아니라 화면이 실제로 안내를 그리는 조건(데이터 없음)과 같게 둔다 — 나중에 placeholderData 가 붙어
 *   이전 데이터가 남는 첫 조회 실패가 생겨도 안내도 토스트도 없이 조용해지지 않게.
 * - 데이터 있고 없음만 의존성으로 둔다 — 데이터 내용이 바뀔 때마다 같은 실패를 다시 알리지 않게(새 실패는 error 참조로 알린다).
 *
 * @param result useQuery 결과 중 data·isError·error
 * @param message 토스트에 보일 문구(예: '대시보드 정보를 불러오지 못했습니다.')
 */
export function useRefetchErrorToast(
  result: { data: unknown; isError: boolean; error: unknown },
  message: string,
): void {
  const { data, isError, error } = result;
  const hasData = data != null;
  // 문구는 의존성에 두지 않고 ref 로 늘 최신 값을 읽는다 — 문구만 바뀌어 같은 실패를 다시 알리지 않으면서,
  // 호출처가 문구를 데이터로 만들어도 알릴 때는 그 순간의 문구를 쓰게. 아래 effect 보다 먼저 선언해 먼저 갱신된다.
  const messageRef = useRef(message);
  useEffect(() => {
    messageRef.current = message;
  }, [message]);
  useEffect(() => {
    if (!isError || !error || !hasData) return;
    handleApiError(error, messageRef.current);
  }, [isError, error, hasData]);
}
