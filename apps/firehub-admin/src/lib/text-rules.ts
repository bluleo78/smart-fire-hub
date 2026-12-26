/**
 * 화면에 보이는 글자가 하나라도 있는지 판정한다 (WD-2074).
 *
 * 왜: String.trim() 은 폭 없는·안 보이는 문자(U+200B 등)를 남겨, 그런 값만인 이름이 「값 있음」으로 통과한다.
 * 서버(TextRules.HAS_TEXT)·웹(firehub-web `lib/text-rules.ts` 의 hasVisibleText)과 같은 집합이다 — 바꾸면 함께 바꾼다.
 * 어떤 문자를 「글자 아님」으로 보는지의 설명은 웹 쪽 주석에 있다. 값 자체는 바꾸지 않고 「비었는지」 판정에만 쓴다.
 */
export function hasVisibleText(value: string | null | undefined): boolean {
  return (
    value != null &&
    /[^\s\u0085\p{Cf}\p{Cc}\p{Mn}\p{Me}\u115F\u1160\u3164\uFFA0\u2800\p{Cs}\u2065\uFFF0-\uFFF8\u{E0000}-\u{E0FFF}]/u.test(value)
  );
}

/**
 * 앞뒤 유니코드 공백을 걷어낸다 (WD-1132) — 서버 {@code TextRules.strip}·웹 stripEdgeSpace 와 같은 기준(유니코드 White_Space: NBSP·전각 공백·U+0085 포함).
 *
 * 왜: JS String.trim() 은 U+FEFF 를 걷고 U+0085 는 못 걷는 반면 Java String.trim() 은 U+0020 이하만 걷는다. 확인 이름 입력을 한쪽만 다르게
 * 걷으면 저장 이름 "Acme"+U+3000 와 입력 "Acme" 의 판정이 콘솔·서버에서 갈린다. 양쪽이 같은 집합(\p{White_Space})을 쓰게 한다.
 */
export function stripEdgeSpace(value: string): string {
  return value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
}
