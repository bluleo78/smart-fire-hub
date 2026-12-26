import { DEFAULT_TRUNCATE_LENGTH } from './constants.js';

export function truncate(text: string, maxLen = DEFAULT_TRUNCATE_LENGTH): string {
  if (text.length <= maxLen) return text;
  return text.slice(0, maxLen) + '...';
}

export function timestamp(): string {
  return new Date().toLocaleTimeString('ko-KR', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

/** 양의 정수인지 판정하는 타입 가드 — 요청 바디처럼 검증되지 않은 값(대행 사용자 id, 최대 턴 수·응답 토큰 등)에 쓴다. */
export function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/**
 * 화면에 보이는 글자가 하나라도 있는지 판정한다(WD-2072) — trim() 은 폭 없는 문자(U+200B)·한글 채움 문자를 글자로 남긴다.
 * 서버 TextRules.NON_VISIBLE 과 같은 집합이다. 서버 집합을 바꾸면 웹 src/lib/text-rules.ts 와 함께 여기도 바꾼다.
 */
export function hasVisibleText(value: string): boolean {
  return /[^\s\u0085\p{Cf}\p{Cc}\p{Mn}\p{Me}\u115F\u1160\u3164\uFFA0\u2800\p{Cs}\u2065\uFFF0-\uFFF8\u{E0000}-\u{E0FFF}]/u.test(value);
}
