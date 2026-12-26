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
  it('받은 글꼴로 재고, 생략하면 sans-serif 다 (WD-2075)', () => {
    // 잴 때의 ctx.font 를 기록하는 가짜 canvas 컨텍스트
    const fonts: string[] = [];
    const ctx = {
      font: '',
      measureText() {
        fonts.push(this.font);
        return { width: 0 };
      },
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    createTextMeasurer(16, 'Inter, sans-serif')('가');
    createTextMeasurer(16)('가');
    expect(fonts).toEqual(['16px Inter, sans-serif', '16px sans-serif']);
  });
  it('canvas 가 없으면 글자 코드로 폭을 어림한다', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    expect(createTextMeasurer(10)('가a')).toBeCloseTo(16);
  });
});
