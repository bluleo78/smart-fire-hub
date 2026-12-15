import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { type Extension, Prec } from '@codemirror/state';
import { oneDark } from '@codemirror/theme-one-dark';
import { tags } from '@lezer/highlight';

/**
 * 어두운 CodeMirror 편집기 글자 대비 공용 모듈 (WD-1558)
 * - oneDark 의 흐린 글자색(#7d8799)은 배경 #282c34 에서 3.86:1 이라 WCAG AA(4.5:1)에 못 미친다.
 * - SQL 편집기 주석과 파이프라인 스크립트 편집기 다크 줄번호가 같은 값을 쓰도록 한 곳에 둔다(WD-1552 JSON 편집기 줄번호와 같은 색).
 */

/** 어두운 편집기 배경 #282c34 위에서 5.65:1, 파이프라인 다크 줄번호 칸 위에서 7.95:1 인 흐린 글자색. */
export const EDITOR_DARK_MUTED_TEXT = '#9da5b4';

/**
 * 주석(comment 하위 포함)·메타 토큰만 읽을 수 있는 색으로 올리는 강조 스타일. 다른 토큰은 건드리지 않는다.
 * themeType 'dark' — 어두운 테마에서만 적용해, 라이트 편집기에 넣어도 흰 배경에 흐린 회색 주석이 생기지 않게 한다.
 */
export const readableCommentStyle = HighlightStyle.define(
  [{ tag: [tags.comment, tags.meta], color: EDITOR_DARK_MUTED_TEXT }],
  { themeType: 'dark' },
);

/**
 * oneDark 바로 뒤에 넣는 주석 색 덮어쓰기 확장.
 * Prec.high 면 이 스타일 모듈이 oneDark 강조 스타일보다 뒤에 붙어(같은 특정도에서 나중 규칙이 이긴다) 주석 색만 바뀐다.
 */
export const oneDarkReadableComments: Extension = Prec.high(syntaxHighlighting(readableCommentStyle));

/** oneDark 테마에 주석 대비 보정을 더한 묶음 — oneDark 를 쓰는 편집기는 oneDark 대신 이것을 넣어 보정이 빠지지 않게 한다. */
export const readableOneDark: Extension = [oneDark, oneDarkReadableComments];
