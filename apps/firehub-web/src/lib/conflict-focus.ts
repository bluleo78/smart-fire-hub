/**
 * 설정 화면의 편집 충돌 창이 닫힌 뒤 포커스를 옮긴다(WD-1985·WD-2011) — 창을 연 버튼은 요청 중 disabled 가 되며 포커스를
 * 잃어 Radix 가 돌려줄 곳이 없다. 그 버튼을 다시 누를 수 있으면 그 버튼, 아니면(비활성이거나 사라졌으면) 대신할 칸이다.
 */
export function focusAfterConflictClose(
  event: Event,
  button: HTMLButtonElement | null,
  fallback: HTMLElement | null,
): void {
  event.preventDefault();
  if (button && !button.disabled) button.focus();
  else fallback?.focus();
}
