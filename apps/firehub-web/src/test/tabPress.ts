import { act, fireEvent } from '@testing-library/react';

/**
 * 마우스 한 번 누름을 브라우저 순서(누름 → 초점 → 뗌 → 클릭)대로 보낸다(WD-1757). act 는 부르는 쪽이 감싼다 —
 * 여러 누름을 act 하나에 묶어야 라우터 transition 이 끝나기 전(화면은 옛 탭)에 다음 누름이 온다.
 */
export function pressTab(tab: HTMLElement): void {
  fireEvent.mouseDown(tab);
  tab.focus();
  fireEvent.mouseUp(tab);
  fireEvent.click(tab);
}

/** 누른 탭에서 키를 누르고 뗀다 — Radix 가 초점을 타이머에서 옮기므로 부르는 쪽이 await act 안에서 타이머를 기다린다 */
export function tapKey(tab: HTMLElement, key: string): void {
  fireEvent.keyDown(tab, { key });
  fireEvent.keyUp(tab, { key });
}

/**
 * 토스트에 초점이 있을 때 탭을 누른 것처럼 보낸다(WD-1902) — 탭 목록 밖(outside)에 초점을 두고 pressed 를 누른 뒤,
 * sonner 처럼 누르기 전 탭(previous)으로 초점을 되돌린다. 브라우저는 누름이 그려진 뒤 초점을 옮기므로 act 를 나눠 여기서 감싼다.
 */
export function pressTabThenReturnFocus(outside: HTMLElement, pressed: HTMLElement, previous: HTMLElement): void {
  act(() => outside.focus());
  act(() => {
    fireEvent.mouseDown(pressed, { button: 0 });
  });
  act(() => previous.focus());
}
