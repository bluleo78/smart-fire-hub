import { afterEach, describe, expect, it, vi } from 'vitest';

import { createTextMeasurer, ellipsize } from './text-fit';

afterEach(() => vi.restoreAllMocks());

describe('ellipsize', () => {
  it('폭을 넘으면 들어가는 만큼만 남기고 … 를 붙인다', () => {
    expect(ellipsize('abcdef', 4, (s) => s.length)).toBe('abc…');
  });
  it('들어가면 원문 그대로다', () => {
    expect(ellipsize('abcdef', 6, (s) => s.length)).toBe('abcdef');
  });
});

describe('createTextMeasurer', () => {
  it('canvas 가 없으면 글자 코드로 폭을 어림한다', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    expect(createTextMeasurer(10)('가a')).toBeCloseTo(16);
  });
});
