import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useProgressiveReveal } from './useProgressiveReveal';

describe('useProgressiveReveal', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const tick = () => act(() => { vi.advanceTimersByTime(0); });

  it('120개는 25개로 시작해 매 타이머마다 25개씩 늘어 120에서 끝난다', () => {
    const { result } = renderHook(() => useProgressiveReveal(120));
    expect(result.current).toEqual({ visibleCount: 25, done: false });
    for (const n of [50, 75, 100]) {
      tick();
      expect(result.current).toEqual({ visibleCount: n, done: false });
    }
    tick();
    expect(result.current).toEqual({ visibleCount: 120, done: true });
  });

  it('batch 이하(10개)는 처음부터 전부 공개된다', () => {
    const { result } = renderHook(() => useProgressiveReveal(10));
    expect(result.current).toEqual({ visibleCount: 10, done: true });
  });

  it('공개가 끝난 뒤 1개 늘면(편집 추가) 즉시 반영된다', () => {
    const { result, rerender } = renderHook(({ t }) => useProgressiveReveal(t), { initialProps: { t: 120 } });
    for (let i = 0; i < 4; i++) tick();
    rerender({ t: 121 });
    expect(result.current).toEqual({ visibleCount: 121, done: true });
  });

  it('120에서 3으로 줄면 즉시 3이 된다', () => {
    const { result, rerender } = renderHook(({ t }) => useProgressiveReveal(t), { initialProps: { t: 120 } });
    for (let i = 0; i < 4; i++) tick();
    rerender({ t: 3 });
    expect(result.current).toEqual({ visibleCount: 3, done: true });
  });

  it('공개 도중 total 이 130 으로 바뀌어도 계속 늘어 130 에서 멈춘다', () => {
    const { result, rerender } = renderHook(({ t }) => useProgressiveReveal(t), { initialProps: { t: 120 } });
    tick();
    expect(result.current.visibleCount).toBe(50);
    rerender({ t: 130 });
    expect(result.current.visibleCount).toBeGreaterThanOrEqual(50);
    for (let i = 0; i < 6; i++) tick();
    expect(result.current).toEqual({ visibleCount: 130, done: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('공개가 끝난 뒤 120에서 160으로 크게 늘어도 보이던 노드를 숨기지 않고 이어서 공개한다', () => {
    const { result, rerender } = renderHook(({ t }) => useProgressiveReveal(t), { initialProps: { t: 120 } });
    for (let i = 0; i < 4; i++) tick();
    expect(result.current).toEqual({ visibleCount: 120, done: true });
    rerender({ t: 160 });
    expect(result.current.visibleCount).toBeGreaterThanOrEqual(120);
    expect(result.current.done).toBe(false);
    for (let i = 0; i < 2; i++) tick();
    expect(result.current).toEqual({ visibleCount: 160, done: true });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('paused 인 동안에는 멈추고, 풀리면 보이던 개수에서 이어 공개한다(WD-1742)', () => {
    const { result, rerender } = renderHook(({ paused }) => useProgressiveReveal(45, 8, { paused }), { initialProps: { paused: false } });
    tick();
    expect(result.current.visibleCount).toBe(16);
    rerender({ paused: true });
    expect(vi.getTimerCount()).toBe(0);
    tick();
    expect(result.current).toEqual({ visibleCount: 16, done: false });
    rerender({ paused: false });
    for (let i = 0; i < 4; i++) tick();
    expect(result.current).toEqual({ visibleCount: 45, done: true });
  });

  it('공개 도중 unmount 하면 타이머가 남지 않는다', () => {
    const { unmount } = renderHook(() => useProgressiveReveal(120));
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
