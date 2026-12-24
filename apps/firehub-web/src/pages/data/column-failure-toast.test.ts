import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { UserSwitchedError } from '../../lib/api-error';
import { toastColumnFailure } from './column-failure-toast';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));

describe('toastColumnFailure — 사용자 바뀜 (WD-1870)', () => {
  afterEach(() => vi.clearAllMocks());

  // 화면이 곧 다시 열리므로 실패 알림을 띄우지 않는다 — 감싼 오류(cause)도 같다
  it.each([
    { how: '그대로', error: new UserSwitchedError() },
    { how: '감싼', error: new Error('갱신 실패', { cause: new UserSwitchedError() }) },
  ])('사용자가 바뀌어 끝난 요청($how)은 알리지 않는다', ({ error }) => {
    toastColumnFailure(error, 'amount', '필드 삭제');

    expect(toast.error).not.toHaveBeenCalled();
  });
});
