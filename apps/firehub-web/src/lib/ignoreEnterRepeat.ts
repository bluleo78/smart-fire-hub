import type { KeyboardEvent } from 'react';

/**
 * (WD-1855·WD-1867) Enter 를 누르고 있을 때의 자동 반복이 동작을 또 일으키는 버튼에 단다 — 진행 중에도 포커스가 남는 버튼은 결과가
 * 온 직후 같은 요청을 또 보내고, 창을 여는 버튼은 만들기에 성공해 초점이 돌아온 직후 창을 다시 연다.
 * Enter 반복만 버린다(Tab 반복까지 막으면 포커스가 버튼에 갇힌다).
 */
export function ignoreEnterRepeat(event: KeyboardEvent<HTMLElement>): void {
  if (event.repeat && event.key === 'Enter') event.preventDefault();
}
