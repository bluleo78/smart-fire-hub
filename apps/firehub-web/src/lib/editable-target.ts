/** 입력 요소(input·textarea·select·contenteditable) 안이면 true — 글자 입력 중 키를 가로채지 않으려는 판정 */
export function isEditableTarget(t: EventTarget | null): boolean {
  if (!(t instanceof Element)) return false;
  return t.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !== null;
}
