import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { useWindowedRows, VIRTUALIZE_THRESHOLD } from './useWindowedRows';

/**
 * useWindowedRows 단위 테스트 (WD-1415 리뷰 후속).
 * 임계 이하(기본 10·20·25행 화면)는 가상화 없이 모든 행을 그대로 그려야 한다 — spacer 여백 0, 행마다 index 순서대로.
 * 임계를 넘으면 가상화 모드로 켜진다.
 */
describe('useWindowedRows', () => {
  it('25행이면 가상화하지 않고 모든 행을 순서대로 돌려주며 여백이 없다', () => {
    const { result } = renderHook(() => useWindowedRows(25, null));
    expect(result.current.virtual).toBe(false);
    expect(result.current.items).toHaveLength(25);
    expect(result.current.items.map((i) => i.index)).toEqual(Array.from({ length: 25 }, (_, i) => i));
    expect(result.current.items.every((i) => i.gapBefore === 0)).toBe(true);
    expect(result.current.padTop).toBe(0);
    expect(result.current.padBottom).toBe(0);
  });

  it('임계 행 수 정확히는 가상화하지 않고, 하나 넘으면 가상화한다', () => {
    expect(renderHook(() => useWindowedRows(VIRTUALIZE_THRESHOLD, null)).result.current.virtual).toBe(false);
    expect(renderHook(() => useWindowedRows(VIRTUALIZE_THRESHOLD + 1, null)).result.current.virtual).toBe(true);
  });
});
