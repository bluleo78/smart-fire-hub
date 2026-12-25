import type { KeyboardEvent } from 'react';

/**
 * Enter 를 누르고 있을 때의 반복 입력으로 버튼이 또 눌리지 않게 한다 (WD-1975).
 * 누르면 그 자리에서 반대 동작으로 바뀌는 버튼(재활성화 → 비활성화)은 초점이 남으므로, 막지 않으면 길게 누른 Enter 가
 * 바뀐 버튼까지 이어 눌러 뜻하지 않은 확인 창을 연다.
 */
export function preventEnterRepeat(event: KeyboardEvent) {
  if (event.key === 'Enter' && event.repeat) event.preventDefault();
}
