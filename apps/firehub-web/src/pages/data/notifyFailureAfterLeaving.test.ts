/** 떠난 뒤 실패 알림 도우미 시험 (WD-1894) — 화면 시험이 닿지 않는 사용자 전환 갈래와 사유 고르기만 본다 */
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { UserSwitchedError } from '../../lib/api-error';
import { notifyFailureAfterLeaving } from './notifyFailureAfterLeaving';

describe('notifyFailureAfterLeaving', () => {
  afterEach(() => vi.restoreAllMocks());

  it('사용자 전환으로 끝난 요청은 화면이 곧 다시 열리므로 알리지 않는다', () => {
    const error = vi.spyOn(toast, 'error');
    notifyFailureAfterLeaving(new UserSwitchedError(), '저장에 실패했습니다', '사유');
    expect(error).not.toHaveBeenCalled();
  });

  it('사유가 없으면 요약만, 호출부가 준 사유가 있으면 덧붙여 알린다', () => {
    const error = vi.spyOn(toast, 'error');
    notifyFailureAfterLeaving(new Error('내부 오류 문구'), '저장에 실패했습니다');
    notifyFailureAfterLeaving(new Error('내부 오류 문구'), '저장에 실패했습니다', '먼저 변경되었습니다.');
    expect(error.mock.calls.map(([message]) => message)).toEqual([
      '저장에 실패했습니다.',
      '저장에 실패했습니다 — 사유: 먼저 변경되었습니다.',
    ]);
  });
});
