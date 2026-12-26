import { describe, expect, it } from 'vitest';

import { stripEdgeSpace } from './text-rules.js';

describe('stripEdgeSpace', () => {
  it('앞뒤 유니코드 공백만 걷고 안쪽 공백은 둔다 (WD-2070)', () => {
    expect(stripEdgeSpace('\u3000\u00A0\t a b \u0085\u202F')).toBe('a b');
    expect(stripEdgeSpace('a')).toBe('a');
    expect(stripEdgeSpace(' \u3000')).toBe('');
    expect(stripEdgeSpace('')).toBe('');
  });

  it('서버가 공백으로 보지 않는 U+FEFF 는 남긴다 (WD-2070)', () => {
    expect(stripEdgeSpace('\uFEFFa ')).toBe('\uFEFFa');
  });

  it('가운데 긴 공백이 있어도 짧은 시간에 끝난다 (WD-2070)', () => {
    const value = 'a' + ' '.repeat(200_000) + 'b';
    const started = performance.now();
    expect(stripEdgeSpace(value)).toBe(value);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});
