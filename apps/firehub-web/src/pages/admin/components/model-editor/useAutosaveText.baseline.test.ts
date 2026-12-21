import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useAutosaveText } from './useAutosaveText';

// WD-1671: onCommit 에 넘기는 기준값(baseline) — 이 칸에서 사용자가 마지막으로 본 서버 값이어야 한다.
describe('useAutosaveText 기준값', () => {
  it('입력하지 않았을 때(clean) 서버 값이 바뀌면 기준값이 따라간다', async () => {
    const onCommit = vi.fn(() => Promise.resolve('ok'));
    const { result, rerender } = renderHook(({ server }) => useAutosaveText(server, onCommit), {
      initialProps: { server: 'A' },
    });
    rerender({ server: 'B' });
    act(() => result.current.onChange('B2'));
    await act(async () => result.current.onBlur());
    expect(onCommit).toHaveBeenCalledWith('B2', expect.objectContaining({ baseline: 'B' }));
  });

  it('입력 중(dirty) 서버 값이 바뀌어도 기준값은 처음 본 값 그대로다', async () => {
    const onCommit = vi.fn(() => Promise.resolve('ok'));
    const { result, rerender } = renderHook(({ server }) => useAutosaveText(server, onCommit), {
      initialProps: { server: 'A' },
    });
    act(() => result.current.onChange('A2'));
    // 남이 B 로 저장했고 재조회가 닿았지만 사용자는 아직 B 를 보지 못했다.
    rerender({ server: 'B' });
    await act(async () => result.current.onBlur());
    expect(onCommit).toHaveBeenCalledWith('A2', expect.objectContaining({ baseline: 'A' }));
  });

  it('reset 은 draft·committed·기준값을 최신 서버 값으로 맞춘다', async () => {
    const onCommit = vi.fn(() => Promise.resolve(undefined));
    const { result, rerender } = renderHook(({ server }) => useAutosaveText(server, onCommit), {
      initialProps: { server: 'A' },
    });
    act(() => result.current.onChange('A2'));
    await act(async () => result.current.onBlur());
    const ctx = (onCommit.mock.calls[0] as unknown[])[1] as { reset: () => void };
    rerender({ server: 'B' });
    act(() => ctx.reset());
    // draft 가 서버 값으로 맞춰지고 dirty 가 사라진다.
    expect(result.current.value).toBe('B');
    expect(result.current.isDirty).toBe(false);
    // 같은 값 재입력은 committed 가 B 로 맞춰졌기에 저장 요청이 나가지 않고, 새 입력은 기준값 B 로 나간다.
    onCommit.mockClear();
    act(() => result.current.onChange('B'));
    await act(async () => result.current.onBlur());
    expect(onCommit).not.toHaveBeenCalled();
    act(() => result.current.onChange('B2'));
    await act(async () => result.current.onBlur());
    expect(onCommit).toHaveBeenCalledWith('B2', expect.objectContaining({ baseline: 'B' }));
  });
});
