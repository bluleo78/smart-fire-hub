import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAfterPaint } from './useAfterPaint';

describe('useAfterPaint — 다음 페인트 뒤에 켜지는 값(WD-1741)', () => {
  // 프레임은 시험이 직접 흘린다 — 「페인트 전」 상태를 확실히 붙잡기 위해서다
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrameId = 0;

  beforeEach(() => {
    frames.clear();
    vi.useFakeTimers();
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      frames.set(++nextFrameId, cb);
      return nextFrameId;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      frames.delete(id);
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** 예약된 프레임을 돌리고 그 뒤의 타이머(setTimeout 0)까지 흘린다 */
  const paint = () =>
    act(() => {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach((cb) => cb(0));
      vi.runAllTimers();
    });

  const renderAfterPaint = (active: boolean) =>
    renderHook((props: { active: boolean }) => useAfterPaint(props.active), { initialProps: { active } });

  it('active 가 참인 첫 렌더는 false 이고 다음 페인트 뒤에 true 가 된다', () => {
    const { result } = renderAfterPaint(true);
    expect(result.current).toBe(false);
    paint();
    expect(result.current).toBe(true);
  });

  it('active 가 거짓이면 예약하지 않고 false 다', () => {
    const { result } = renderAfterPaint(false);
    expect(frames.size).toBe(0);
    expect(result.current).toBe(false);
  });

  it('켜진 뒤 active 가 거짓이 되면 같은 렌더에서 false, 다시 참이면 false 에서 시작한다', () => {
    const seen: boolean[] = [];
    const { result, rerender } = renderHook(
      (props: { active: boolean }) => {
        const ready = useAfterPaint(props.active);
        seen.push(ready);
        return ready;
      },
      { initialProps: { active: true } },
    );
    paint();
    expect(result.current).toBe(true);
    seen.length = 0;
    rerender({ active: false });
    expect(seen).not.toContain(true);
    rerender({ active: true });
    expect(seen).not.toContain(true);
    paint();
    expect(result.current).toBe(true);
  });

  it('페인트 전에 active 가 거짓이 되면 예약을 취소한다', () => {
    const { result, rerender } = renderAfterPaint(true);
    rerender({ active: false });
    expect(frames.size).toBe(0);
    paint();
    expect(result.current).toBe(false);
  });

  it('언마운트하면 예약을 취소한다', () => {
    const { unmount } = renderAfterPaint(true);
    unmount();
    expect(frames.size).toBe(0);
  });
});
