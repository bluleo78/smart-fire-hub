import { describe, expect, it } from 'vitest';

import { hasVisibleText } from './text-rules';

/** hasVisibleText — 웹·서버 TextRules 와 같은 「보이는 글자」 판정 (WD-2073) */
describe('hasVisibleText', () => {
  it.each(['', '   ', '\u200B', '\u2060\uFEFF', '\u0085', '\u3164', '\u2800', '\u0301', '\uD800', '\u{E0000}', null, undefined])(
    '보이는 글자가 없으면 false: %j',
    (v) => {
      expect(hasVisibleText(v)).toBe(false);
    },
  );

  it.each(['a', ' 가 ', '홍\u200B길동', '😀', 'e\u0301'])('보이는 글자가 하나라도 있으면 true: %j', (v) => {
    expect(hasVisibleText(v)).toBe(true);
  });
});
