import { toast } from 'sonner';

import { extractApiError, isUserSwitchedError } from '../../lib/api-error';

/**
 * 늦게 끝난 필드 작업의 실패를 필드 이름을 넣어 알린다 (WD-1870) — 요청한 창을 이미 떠난 뒤라 어느 필드가 왜 실패했는지
 * 알림만으로 알 수 있어야 한다. 필드 창(추가·수정)과 삭제가 같은 문구 규칙을 쓴다.
 * 사용자 전환으로 끝난 요청은 알리지 않는다.
 * @param action 실패한 작업 이름(예: '필드 수정', '필드 삭제')
 */
export function toastColumnFailure(error: unknown, columnName: string, action: string): void {
  if (isUserSwitchedError(error)) return;
  const failure = `「${columnName}」 ${action}에 실패했습니다`;
  const reason = extractApiError(error, '');
  toast.error(reason ? `${failure} — 사유: ${reason}` : `${failure}.`);
}
