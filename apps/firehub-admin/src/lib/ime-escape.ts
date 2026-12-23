// 출처: apps/firehub-web/src/hooks/useOverlayEscape.ts 중 admin 이 쓰는 부분(조합 판정)만 옮겼다(WD-1772).
// 한쪽을 고치면 다른 쪽도 함께 본다.

/**
 * 한글 등 IME 조합 중에 눌린 키인지 — 조합 중 Escape 는 조합 취소용이라 창을 닫는 데 쓰지 않는다(WD-1772).
 * isComposing 이 없는 브라우저·조합 처리 단계는 keyCode 229 로 온다.
 */
export function isImeComposing(e: KeyboardEvent): boolean {
  return e.isComposing || e.keyCode === 229;
}

/**
 * Radix 겹의 `onEscapeKeyDown` 에서 부르는 처리기 — 조합 중 Escape 에는 겹을 닫지 않는다.
 * Radix 는 document 캡처 단계에서 입력의 onKeyDown 보다 먼저 닫으므로 입력 쪽에서는 막을 수 없고 여기서 막아야 한다.
 * 보통 Escape 는 건드리지 않아 Radix 가 onOpenChange(false) 로 닫는다.
 * 다만 자기 onEscapeKeyDown 에서 직접 창을 닫는 호출처는 이것으로 막지 못하므로, 입력 칸이 있으면 isImeComposing 을 스스로 거른다.
 */
export function keepOpenOnImeEscape(e: KeyboardEvent): void {
  if (isImeComposing(e)) e.preventDefault();
}
