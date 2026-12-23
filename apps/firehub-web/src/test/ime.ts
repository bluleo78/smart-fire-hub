import { fireEvent } from '@testing-library/react';

/**
 * 한글 조합 중에 누른 Escape 의 두 형태(WD-1751) — isComposing 없이 keyCode 229 로만 오는 브라우저도 있어 둘 다 시험한다.
 * `it.each(COMPOSING_ESCAPES)('… Esc($form) …', ({ event }) => fireEvent.keyDown(input, event))` 로 쓴다.
 */
export const COMPOSING_ESCAPES = [
  { form: 'isComposing', event: { key: 'Escape', isComposing: true } },
  { form: 'keyCode 229', event: { key: 'Escape', keyCode: 229 } },
];

/** 조합 확정용 Enter 와 보통 Enter 의 keydown 모양(WD-1755) — fireEvent.keyDown(input, …) 에 넘긴다. */
export const COMPOSING_ENTER = { key: 'Enter', keyCode: 229, isComposing: true };
export const PLAIN_ENTER = { key: 'Enter', keyCode: 13 };

/**
 * 조합 중 Enter 한 번을 Chrome 순서로 흉내 낸다(WD-1755) — 조합 시작 → keydown(Enter, 229, isComposing)
 * → 마지막 글자 확정(change 없이 DOM 값만) → 조합 끝 → 뒤따르는 keydown(Enter, 13). keyup 은 보내지 않는다.
 */
export function pressEnterWhileComposing(input: HTMLInputElement, finalValue: string) {
  const enter = (init: KeyboardEventInit) =>
    fireEvent(input, new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  fireEvent.compositionStart(input);
  enter(COMPOSING_ENTER);
  input.value = finalValue;
  fireEvent.compositionEnd(input);
  enter(PLAIN_ENTER);
}
