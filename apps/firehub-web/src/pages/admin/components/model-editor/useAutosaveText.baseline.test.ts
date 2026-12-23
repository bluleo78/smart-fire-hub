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

  /** 저장마다 결과를 시험이 정하는 입력 칸. fail(n)·succeed(n) 은 n 번째 저장을 실패·성공시키고, saved(n) 은 그 저장의 onSaved 를 부른다 */
  function renderPending() {
    const finishes: ((result: string | undefined) => void)[] = [];
    const onCommit = vi.fn<(value: string, ctx: { options: { onSaved?: () => void } }) => Promise<string | undefined>>(
      () => new Promise((resolve) => finishes.push(resolve)),
    );
    const { result, rerender } = renderHook(({ server }) => useAutosaveText(server, onCommit), {
      initialProps: { server: 'A' },
    });
    const save = async (value: string) => {
      act(() => result.current.onChange(value));
      await act(async () => result.current.onBlur());
    };
    const fail = (n: number) => act(async () => finishes[n](undefined));
    const succeed = (n: number) => act(async () => finishes[n]('ok'));
    const saved = (n: number) => act(() => onCommit.mock.calls[n][1].options.onSaved!());
    const server = (value: string) => rerender({ server: value });
    const blur = () => act(async () => result.current.onBlur());
    return { result, onCommit, save, blur, fail, succeed, saved, server };
  }

  // WD-1750: 뒤 저장의 기준값은 앞 저장의 값이다 — 둘 다 실패하면 서버에 있는 것은 처음 본 값이다.
  it.each([
    ['앞 저장이 먼저', [0, 1]],
    ['뒤 저장이 먼저', [1, 0]],
  ])('겹친 두 저장이 차례로 실패하면 기준값은 처음 본 서버 값이다(%s 실패)', async (_name, order) => {
    const { onCommit, save, fail } = renderPending();
    await save('B');
    await save('C');
    for (const n of order) await fail(n);
    await save('D');
    expect(onCommit).toHaveBeenLastCalledWith('D', expect.objectContaining({ baseline: 'A' }));
  });

  // WD-1750: 마지막 저장이 실패한 뒤, 앞 저장이 아직 나가 있는 동안 낸 저장도 그 값을 기준으로 한 것이다.
  it('마지막 저장이 먼저 실패한 뒤 낸 저장까지 모두 실패해도 기준값은 처음 본 서버 값이다', async () => {
    const { onCommit, save, fail } = renderPending();
    await save('B');
    await save('C');
    await fail(1);
    await save('D');
    await fail(0);
    await fail(2);
    await save('E');
    expect(onCommit).toHaveBeenLastCalledWith('E', expect.objectContaining({ baseline: 'A' }));
  });

  // WD-1750: 같은 값이 두 번 나가 있을 수 있다(B → C → B) — 뒤의 B 가 끝나도 앞의 B 는 아직 나가 있다.
  it('같은 값의 뒤 저장이 먼저 실패해도 남아 있는 앞 저장에 기댄 것으로 본다', async () => {
    const { onCommit, save, fail } = renderPending();
    await save('B');
    await save('C');
    await save('B');
    await fail(2);
    await fail(1);
    await save('E');
    await fail(0);
    await fail(3);
    await save('F');
    expect(onCommit).toHaveBeenLastCalledWith('F', expect.objectContaining({ baseline: 'A' }));
  });

  // WD-1750: 같은 값이 저장됐으면 서버에 그 값이 있다 — 그 값의 앞 저장이 실패해도 기준값을 내리지 않는다.
  it('같은 값의 뒤 저장이 성공했으면 앞 저장이 실패해도 기준값은 그 값이다', async () => {
    const { onCommit, save, fail, succeed } = renderPending();
    await save('B');
    await save('C');
    await save('B');
    await succeed(2);
    await save('E');
    await fail(0);
    await fail(3);
    await save('F');
    expect(onCommit).toHaveBeenLastCalledWith('F', expect.objectContaining({ baseline: 'B' }));
  });

  // WD-1750: 성공한 저장보다 나중에 낸 같은 값의 저장은 아직 성패를 모른다 — 그것에 기댄 저장이 실패하면 거슬러 올라가야 한다.
  it('앞 저장의 성공이 나중에 낸 같은 값의 저장까지 빼지 않는다', async () => {
    const { onCommit, save, fail, succeed } = renderPending();
    await save('B');
    await save('C');
    await save('B');
    await succeed(0);
    await save('E');
    await succeed(1);
    await fail(2);
    await fail(3);
    await save('F');
    expect(onCommit).toHaveBeenLastCalledWith('F', expect.objectContaining({ baseline: 'C' }));
  });

  // WD-1791: 겹친 저장 중 되돌린 저장이 503 이면, 앞 저장이 저장한 값이 서버에 있다 — 되돌린 입력은 남아야 한다.
  it.each([
    ['성공', false],
    ['실패', true],
  ])('앞 저장이 성공하고 되돌린 저장이 실패하면 되돌린 값이 남는다(%s 먼저)', async (_name, failFirst) => {
    const { result, onCommit, save, blur, fail, succeed, saved, server } = renderPending();
    await save('X');
    await save('A');
    if (failFirst) await fail(1);
    await saved(0);
    await succeed(0);
    server('X');
    if (!failFirst) await fail(1);
    expect(result.current.value).toBe('A');
    expect(result.current.isDirty).toBe(true);
    await blur();
    expect(onCommit).toHaveBeenLastCalledWith('A', expect.objectContaining({ baseline: 'X' }));
  });

  it('되돌린 저장도 앞 저장도 실패하면 처음 서버 값으로 돌아가 편집이 없다', async () => {
    const { result, save, fail } = renderPending();
    await save('X');
    await save('A');
    await fail(1);
    await fail(0);
    expect(result.current.value).toBe('A');
    expect(result.current.isDirty).toBe(false);
  });

  it.each([
    ['저장', false],
    ['실패', true],
  ])('재시도로 앞 값이 저장되고 새 저장이 실패하면 기준값은 재시도로 저장된 값이다(%s 먼저)', async (_name, failFirst) => {
    const { onCommit, save, fail, saved, server } = renderPending();
    await save('B');
    await fail(0);
    await save('C');
    if (failFirst) await fail(1);
    await saved(0);
    server('B');
    if (!failFirst) await fail(1);
    await save('D');
    expect(onCommit).toHaveBeenLastCalledWith('D', expect.objectContaining({ baseline: 'B' }));
  });

  it('재시도 저장 뒤 겹친 저장 둘이 모두 실패해도 기준값은 재시도로 저장된 값이다', async () => {
    const { onCommit, save, fail, saved } = renderPending();
    await save('B');
    await fail(0);
    await save('C');
    await save('D');
    await saved(0);
    await fail(1);
    await fail(2);
    await save('E');
    expect(onCommit).toHaveBeenLastCalledWith('E', expect.objectContaining({ baseline: 'B' }));
  });

  it('내 저장이 성공한 뒤 남이 바꾼 값으로는 기준값을 올리지 않는다', async () => {
    const { result, onCommit, save, blur, fail, succeed, saved, server } = renderPending();
    await save('X');
    await save('A');
    await saved(0);
    await succeed(0);
    server('X');
    server('T');
    await fail(1);
    await blur();
    expect(onCommit).toHaveBeenLastCalledWith('A', expect.objectContaining({ baseline: 'X' }));
    expect(result.current.value).toBe('A');
  });
});
