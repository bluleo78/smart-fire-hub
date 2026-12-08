import { describe, expect, it } from 'vitest';

import { truncateUtf16 } from './utf16';

describe('truncateUtf16 (WD-1143)', () => {
  it('상한 이내면 그대로 돌려준다', () => {
    expect(truncateUtf16('abc', 3)).toBe('abc');
  });

  it('상한을 넘으면 UTF-16 코드 단위로 자른다', () => {
    expect(truncateUtf16('abcdef', 4)).toBe('abcd');
  });

  it('끝이 서로게이트 쌍의 앞 반쪽이면 그 반쪽까지 버린다', () => {
    // '😀' 는 2 코드 단위 — 3 단위로 자르면 쌍이 갈리므로 'a😀' 대신 'a' 만 남아야 한다
    expect(truncateUtf16('a😀b', 2)).toBe('a');
    expect(truncateUtf16('a😀b', 3)).toBe('a😀');
  });

  it('상한이 0 이하면 빈 문자열', () => {
    expect(truncateUtf16('abc', 0)).toBe('');
  });
});
