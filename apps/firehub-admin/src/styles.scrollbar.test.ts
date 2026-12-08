/// <reference types="node" />
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

// 전역 스크롤바 CSS 의 상속 구조를 검증한다. ?raw 는 tailwind 플러그인이 컴파일해 버리므로
// 원문 규칙 모양을 보려면 파일을 직접 읽는다.
// 주석 속 'html'·'body' 같은 글자가 선택자로 오인되지 않도록 주석을 걷어내고 검사한다.
const css = readFileSync(resolve(__dirname, 'index.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

describe('스크롤바 전역 스타일', () => {
  it('스크롤바 색은 * 에 직접 주고 html 에는 주지 않는다 (WD-1303)', () => {
    // scrollbar-color 는 상속된다. html 한 곳에 주면 [data-scrolling] 강조가 자손 전체로 상속돼
    // 스크롤마다 전체 스타일 재계산이 난다. 그래서 폭·색을 * 에 직접 줘 상속을 끊는다.
    // WD-1304 로 표준 속성 규칙이 @supports not selector(::-webkit-scrollbar) 안(들여쓰기)으로 옮겨져 줄 앞 공백을 허용한다.
    const star = css.match(/(?:^|\n)\s*\*\s*\{([^}]*scrollbar-width[^}]*)\}/)?.[1] ?? '';
    expect(star).toMatch(/scrollbar-width:\s*thin/);
    expect(star).toMatch(/scrollbar-color:\s*var\(--scrollbar-thumb\)\s+transparent/);
    // html·:root·body 어느 조상 선택자로 색을 주어도 상속이 되살아나므로 모두 막는다.
    expect(css).not.toMatch(/(?:html|:root|body)[^{}]*\{[^}]*scrollbar-color/);
    // 스크롤 중 강조 규칙은 그대로 남아 있어야 한다.
    expect(css).toMatch(
      /\[data-scrolling='true'\][^{]*\{[^}]*scrollbar-color:\s*var\(--scrollbar-thumb-active\)\s+transparent/,
    );
  });
});
