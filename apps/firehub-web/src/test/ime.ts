import { fireEvent } from '@testing-library/react';
import { expect } from 'vitest';

/**
 * 한글 조합 중에 누른 Escape 의 두 형태(WD-1751) — isComposing 없이 keyCode 229 로만 오는 브라우저도 있어 둘 다 시험한다.
 * `it.each(COMPOSING_ESCAPES)('… Esc($form) …', ({ event }) => fireEvent.keyDown(input, event))` 로 쓴다.
 */
export const COMPOSING_ESCAPES = [
  { form: 'isComposing', event: { key: 'Escape', isComposing: true } },
  { form: 'keyCode 229', event: { key: 'Escape', keyCode: 229 } },
];

/**
 * 입력 칸에 글자를 친 뒤 조합 중 Escape 를 보내, 칸(을 담은 팝오버)과 친 글자가 그대로인지 확인한다(WD-1754).
 * 팝오버마다 여는 법과 덧붙일 확인이 달라, 열기와 이어 누르는 보통 Escape 는 부르는 시험이 한다.
 */
export function expectKeptOnComposingEscape(input: HTMLElement, event: (typeof COMPOSING_ESCAPES)[number]['event']) {
  fireEvent.change(input, { target: { value: '화재 출' } });
  fireEvent.keyDown(input, event);
  expect(input).toBeInTheDocument();
  expect(input).toHaveValue('화재 출');
}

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
