import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useNextPageFailure } from './useNextPageFailure';

/** 다음 쪽 실패를 언제 적고 언제 잊는지 (WD-1878) — 화면의 안내·초점은 각 화면 시험이 본다 */
describe('useNextPageFailure', () => {
  const E1 = new Error('첫 실패');
  const E2 = new Error('다시 실패');
  const FAILED = {
    isFetchNextPageError: true, settled: true, error: E1 as Error | null, errorUpdatedAt: 1, pageCount: 1, hasNextPage: true, resetKey: 'a',
  };
  const render = (initialProps: typeof FAILED) => renderHook((props: typeof FAILED) => useNextPageFailure(props), { initialProps });

  it('전체 재조회가 시작되고 성공해도 남기고, 다시 실패하면 새 오류로 바꾼다', () => {
    const { result, rerender } = render(FAILED);
    expect(result.current).toMatchObject({ error: E1, errorUpdatedAt: 1 });

    rerender({ ...FAILED, isFetchNextPageError: false, settled: false });
    expect(result.current).toMatchObject({ error: E1, errorUpdatedAt: 1 });
    rerender({ ...FAILED, isFetchNextPageError: false, error: null });
    expect(result.current).toMatchObject({ error: E1, errorUpdatedAt: 1 });

    rerender({ ...FAILED, error: E2, errorUpdatedAt: 2 });
    expect(result.current).toMatchObject({ error: E2, errorUpdatedAt: 2 });
  });

  it('조회가 도는 동안의 실패 표시는 앞 조회의 것이라 적지 않고, 끝난 뒤에 적는다', () => {
    const { result, rerender } = render({ ...FAILED, settled: false });
    expect(result.current).toBeNull();

    rerender({ ...FAILED, error: E2, errorUpdatedAt: 2 });
    expect(result.current).toMatchObject({ error: E2 });
  });

  it.each([
    { name: '다음 쪽이 붙으면', change: { pageCount: 2 } },
    { name: '조회 조건이 바뀌면', change: { resetKey: 'b' } },
    { name: '더 받을 쪽이 없어지면', change: { hasNextPage: false } },
  ])('$name 잊는다', ({ change }) => {
    const { result, rerender } = render(FAILED);
    rerender({ ...FAILED, isFetchNextPageError: false, error: null, ...change });
    expect(result.current).toBeNull();
  });

  it('실패 표시가 남은 채 더 받을 쪽이 없어져도 다시 적지 않는다', () => {
    const { result, rerender } = render(FAILED);
    // 지운 것을 다시 적으면 렌더가 끝나지 않아 여기서 오류가 난다
    rerender({ ...FAILED, hasNextPage: false });
    expect(result.current).toBeNull();
  });
});
