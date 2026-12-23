import { isImeComposing } from '@/hooks/useOverlayEscape';

/**
 * 길게 누른 Escape 의 자동 반복 keydown 을 삼킨다(WD-1736).
 *
 * 왜: Escape 한 번 누름은 맨 위 겹 하나만 닫아야 하는데, 누르고 있으면 반복 keydown 이 이어져 다음 겹까지 닫힌다.
 * window 캡처 단계에서 듣는다 — Radix 는 document 캡처에서 Escape 를 받으므로 그보다 먼저 막으려면 window 여야 한다.
 * IME 조합 중 Escape 는 조합 취소용이라 손대지 않는다(WD-54).
 *
 * @returns 리스너를 해제하는 함수.
 */
export function installEscapeRepeatGuard(): () => void {
  function handleKeyDown(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !e.repeat || isImeComposing(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  window.addEventListener('keydown', handleKeyDown, true);
  return () => window.removeEventListener('keydown', handleKeyDown, true);
}
