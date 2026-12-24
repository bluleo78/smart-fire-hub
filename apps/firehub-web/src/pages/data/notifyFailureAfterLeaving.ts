import { toast } from 'sonner';

import { extractApiError, isUserSwitchedError } from '../../lib/api-error';

/**
 * 요청을 보낸 화면을 떠난 뒤 실패를 알린다 (WD-1894).
 * 왜: 떠난 화면에는 창·칸 오류를 띄울 곳이 없고, 다른 화면 위의 토스트라 무엇이 실패했는지(summary)를 스스로 말해야 한다.
 * @param summary 어느 대상의 무엇이 실패했는지 — 마침표 없이 넘긴다(뒤에 사유가 이어질 수 있다)
 * @param reason 호출부가 정한 사유 — 없으면 서버 문구를 쓰고, 그것도 없으면 summary 만 보인다
 */
export function notifyFailureAfterLeaving(error: unknown, summary: string, reason?: string): void {
  // 사용자 전환으로 끝난 요청은 화면이 곧 다시 열리므로 알리지 않는다 (WD-1894)
  if (isUserSwitchedError(error)) return;
  const detail = reason ?? extractApiError(error, '');
  toast.error(detail ? `${summary} — 사유: ${detail}` : `${summary}.`);
}
