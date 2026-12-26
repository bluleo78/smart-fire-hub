import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { NARROW_CHART_WIDTH, useCartesianFit } from './cartesian-fit';

// WD-2048: 그림 폭에 따라 직교 좌표 차트의 여백·Y축 폭이 바뀌는 판정을 고정한다.
const WIDE_MARGIN = { top: 8, right: 16, left: 8, bottom: 8 };
const NARROW_MARGIN = { top: 8, right: 4, left: 0, bottom: 8 };

describe('useCartesianFit (WD-2048)', () => {
  it('폭을 알기 전에는 넓은 모양이다', () => {
    const { result } = renderHook(() => useCartesianFit());
    expect(result.current.margin).toEqual(WIDE_MARGIN);
    expect(result.current.yAxisWidth).toBe(80);
  });

  it('200px 미만이면 좁은 여백과 자동 Y축 폭을 준다', () => {
    const { result } = renderHook(() => useCartesianFit());
    act(() => result.current.onResize(NARROW_CHART_WIDTH - 1));
    expect(result.current.margin).toEqual(NARROW_MARGIN);
    expect(result.current.yAxisWidth).toBe('auto');
  });

  it('정확히 200px 은 넓은 모양이다', () => {
    const { result } = renderHook(() => useCartesianFit());
    act(() => result.current.onResize(142));
    act(() => result.current.onResize(200));
    expect(result.current.margin).toEqual(WIDE_MARGIN);
    expect(result.current.yAxisWidth).toBe(80);
  });

  it('반올림해 200px 로 그려지는 폭(199.6)은 넓은 모양이다', () => {
    const { result } = renderHook(() => useCartesianFit());
    act(() => result.current.onResize(142));
    act(() => result.current.onResize(199.6));
    expect(result.current.margin).toEqual(WIDE_MARGIN);
    expect(result.current.yAxisWidth).toBe(80);
  });

  it('표로 보기처럼 폭 0 이 알려지면 직전 판정을 유지한다', () => {
    const { result } = renderHook(() => useCartesianFit());
    act(() => result.current.onResize(142));
    act(() => result.current.onResize(0));
    expect(result.current.margin).toEqual(NARROW_MARGIN);
    expect(result.current.yAxisWidth).toBe('auto');
  });

  it('margin 과 onResize 는 렌더가 반복돼도 같은 참조다', () => {
    const { result, rerender } = renderHook(() => useCartesianFit());
    const { margin, onResize } = result.current;
    rerender();
    expect(result.current.margin).toBe(margin);
    expect(result.current.onResize).toBe(onResize);
  });
});
