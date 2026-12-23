/**
 * 한글 조합 중에 누른 Escape 의 두 형태(WD-1751) — isComposing 없이 keyCode 229 로만 오는 브라우저도 있어 둘 다 시험한다.
 * `it.each(COMPOSING_ESCAPES)('… Esc($form) …', ({ event }) => fireEvent.keyDown(input, event))` 로 쓴다.
 */
export const COMPOSING_ESCAPES = [
  { form: 'isComposing', event: { key: 'Escape', isComposing: true } },
  { form: 'keyCode 229', event: { key: 'Escape', keyCode: 229 } },
];
