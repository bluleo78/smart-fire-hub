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

  // 409 로 실패한 저장을 「내 변경으로 덮어쓰기」가 성공시키면 서버 값이 내 값이 된다 — 그 뒤 같은 칸 재편집은 덮어쓴 값을 기준으로 해야 한다.
  it('저장이 실패해 dirty 인 채로 서버 값이 내 입력값이 되면 기준값이 그 값으로 올라간다', async () => {
    const onCommit = vi.fn(() => Promise.resolve(undefined));
    const { result, rerender } = renderHook(({ server }) => useAutosaveText(server, onCommit), {
      initialProps: { server: 'A' },
    });
    act(() => result.current.onChange('A2'));
    await act(async () => result.current.onBlur()); // 409 → 실패(undefined) → dirty 로 되돌아간다
    rerender({ server: 'A2' }); // 덮어쓰기가 성공해 서버 값이 내 값이 됐다
    onCommit.mockClear();
    act(() => result.current.onChange('A3'));
    await act(async () => result.current.onBlur());
    expect(onCommit).toHaveBeenCalledWith('A3', expect.objectContaining({ baseline: 'A2' }));
  });

  it('reset 은 draft·committed·기준값을 최신 서버 값으로 맞춘다', async () => {
    const onCommit = vi.fn(() => Promise.resolve(undefined));
    const { result, rerender } = renderHook(({ server }) => useAutosaveText(server, onCommit), {
      initialProps: { server: 'A' },
    });
    act(() => result.current.onChange('A2'));
    await act(async () => result.current.onBlur());
    const ctx = (onCommit.mock.calls[0] as unknown[])[1] as { options: { onReload: () => void } };
    rerender({ server: 'B' });
    act(() => ctx.options.onReload());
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

  // WD-1734: 저장 중에는 committed 를 미리 올려 둬 clean 처럼 보인다 — 그 사이 온 서버 값이 저장 중인 입력을 지우면 안 된다.
  it.each([
    ['실패하면 입력이 남고 처음 본 값이 기준값이다', undefined, 'A2', 'A'],
    ['성공하면 그 뒤의 서버 값을 따른다', 'ok', 'B', 'B'],
  ])('저장이 나가 있는 동안 서버 값이 바뀌어도 입력을 지키고, %s', async (_name, response, value, baseline) => {
    let finish!: (result: string | undefined) => void;
    const onCommit = vi.fn(() => new Promise<string | undefined>((resolve) => (finish = resolve)));
    const { result, rerender } = renderHook(({ server }) => useAutosaveText(server, onCommit), {
      initialProps: { server: 'A' },
    });
    act(() => result.current.onChange('A2'));
    await act(async () => result.current.onBlur());
    rerender({ server: 'B' });
    expect(result.current.value).toBe('A2');
    await act(async () => finish(response));
    expect(result.current.value).toBe(value);
    onCommit.mockClear();
    act(() => result.current.onChange('A3'));
    await act(async () => result.current.onBlur());
    expect(onCommit).toHaveBeenCalledWith('A3', expect.objectContaining({ baseline }));
  });
});
