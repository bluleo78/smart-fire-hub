import { renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { handleApiError } from '../../lib/api-error';
import { useRefetchErrorToast } from './useRefetchErrorToast';

vi.mock('../../lib/api-error', () => ({ handleApiError: vi.fn() }));

const MSG = '대상 정보를 불러오지 못했습니다.';

describe('useRefetchErrorToast', () => {
  beforeEach(() => vi.mocked(handleApiError).mockClear());

  it('데이터가 있는 재조회 실패는 토스트를 1회 띄운다', () => {
    const e1 = new Error('e1');
    renderHook(() => useRefetchErrorToast({ data: { a: 1 }, isError: true, error: e1 }, MSG));
    expect(handleApiError).toHaveBeenCalledTimes(1);
    expect(handleApiError).toHaveBeenCalledWith(e1, MSG);
  });

  it('같은 error 로 data 만 바뀌면 다시 띄우지 않고, 새 error 면 띄운다', () => {
    const e1 = new Error('e1');
    const e2 = new Error('e2');
    const { rerender } = renderHook(
      ({ data, error }) => useRefetchErrorToast({ data, isError: true, error }, MSG),
      { initialProps: { data: { a: 1 } as unknown, error: e1 as unknown } },
    );
    rerender({ data: { a: 2 }, error: e1 });
    expect(handleApiError).toHaveBeenCalledTimes(1);
    rerender({ data: { a: 2 }, error: e2 });
    expect(handleApiError).toHaveBeenCalledTimes(2);
    expect(handleApiError).toHaveBeenLastCalledWith(e2, MSG);
  });

  it('데이터가 없으면(첫 조회 실패) 띄우지 않는다', () => {
    renderHook(() => useRefetchErrorToast({ data: undefined, isError: true, error: new Error('x') }, MSG));
    expect(handleApiError).not.toHaveBeenCalled();
  });
});
