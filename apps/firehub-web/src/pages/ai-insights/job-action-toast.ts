import { toast } from 'sonner';

import { extractApiError, handleApiError, isUserSwitchedError } from '@/lib/api-error';

/**
 * 스마트 작업·리포트 양식 버튼 요청의 결과 알림 — 작업 목록·상세와 양식 상세가 함께 쓴다 (WD-1895, WD-1904, WD-1903).
 * away 는 누른 화면을 떠났는가다. 떠남의 판정 기준은 화면마다 달라 호출부가 정한다.
 */

/** 요청 실패를 알린다. 떠난 화면에서는 어느 대상인지 알 수 없어 이름을 붙이고, 서버 사유는 설명 줄로 보인다 */
export function notifyActionFailure(err: unknown, name: string, message: string, away: boolean): void {
  if (!away) {
    handleApiError(err, message);
    return;
  }
  // 사용자가 바뀐 경우는 앞 사용자의 대상을 알리지 않는다 — handleApiError 와 같은 규칙 (WD-1895)
  if (isUserSwitchedError(err)) return;
  toast.error(`「${name}」 ${message}`, { description: extractApiError(err, '') || undefined });
}

/**
 * 이미 실행 중(409) 안내 — 실행이 도는 중이라 실패로 알리지 않고 「실행 이력」 바로가기를 붙인다(WD-368).
 * 떠났으면 이름만 붙인다 (WD-1895)
 */
export function notifyJobAlreadyRunning(err: unknown, jobName: string, away: boolean, openExecutions: () => void): void {
  const running = extractApiError(err, '이미 실행 중인 작업입니다.');
  toast.error(away ? `「${jobName}」 ${running}` : running, {
    action: { label: '실행 이력', onClick: openExecutions },
  });
}
