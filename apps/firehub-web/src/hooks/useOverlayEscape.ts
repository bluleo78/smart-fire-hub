import { type RefObject, useCallback, useEffect } from 'react';

import { isEditableTarget } from '@/lib/editable-target';

/**
 * 한글 등 IME 조합 중에 눌린 키인지 — 조합 중 Escape 는 조합 취소용이라 레이어를 닫는 데 쓰지 않는다(WD-54).
 * isComposing 이 없는 브라우저·조합 처리 단계는 keyCode 229 로 온다. Escape 로 닫히는 레이어들이 이 판정을 함께 쓴다.
 */
export function isImeComposing(e: KeyboardEvent): boolean {
  return e.isComposing || e.keyCode === 229;
}

/**
 * Radix 겹의 `onEscapeKeyDown` 에 다는 처리기 — 조합 중 Escape 에는 겹을 닫지 않는다.
 * 입력 칸이 든 팝오버는 쓰는 곳에서 단다(WD-1754). 공용 DialogContent·AlertDialogContent 는 안에 이미 달려 있어 따로 달지 않는다(WD-1767).
 * 다만 자기 onEscapeKeyDown 에서 직접 창을 닫는 호출처는 이것으로 막지 못하므로, 입력 칸이 있으면 isImeComposing 을 스스로 거른다.
 * Radix 는 document 캡처 단계에서 입력의 onKeyDown 보다 먼저 닫으므로 입력 쪽에서는 막을 수 없고 여기서 막아야 한다.
 * 보통 Escape 는 건드리지 않아 Radix 가 onOpenChange(false) 로 닫는다.
 */
export function keepOpenOnImeEscape(e: KeyboardEvent): void {
  if (isImeComposing(e)) e.preventDefault();
}

/** 요소가 inert 영역에 가려졌는지 — 가려진 겹은 Escape 를 쓰지 않고 위 겹에 남긴다(WD-1725·WD-1736). */
export function isCoveredByInert(el: Element | null | undefined): boolean {
  return !!el?.closest('[inert]');
}

/**
 * 화면을 덮는 오버레이(AI 전체 화면 WD-61, 모바일 AI 오버레이 WD-649)를 Escape 로 닫는 공용 훅.
 * 본문 옆에 붙는 도킹 패널은 아래 useDockedPanelEscape 를 쓴다.
 *
 * - 포커스 위치와 무관하게(body 여도) 받도록 window 의 버블 단계에서 듣는다.
 * - 열린 다이얼로그·드롭다운·팝오버(Radix)는 document 캡처 단계에서 Escape 를 받아 자기 레이어만 닫고 preventDefault 한다.
 *   버블 단계의 window 리스너는 그 뒤에 실행되므로, 이미 소비된(defaultPrevented) Escape 는 무시한다.
 *   규칙: Radix 가 아닌 직접 만든 레이어(AINotificationPanel, AIStatusChip 드롭다운 등)도 Escape 로 닫을 때
 *   반드시 preventDefault 해야 레이어와 오버레이가 함께 닫히지 않는다.
 * - 이 훅도 Escape 를 쓰면 preventDefault 한다 — 훅을 쓰는 레이어가 둘 이상 열려 있어도(예: AI 오버레이와 도킹 패널) 리스너가 걸린
 *   순서와 상관없이 Escape 한 번에 하나만 닫힌다(WD-1725). 건너뛴 Escape 는 소비하지 않아 다음 리스너나 입력란이 그대로 받는다.
 * - 한글 등 IME 조합 중 Escape(isComposing, 또는 조합 처리 중 keyCode 229)는 조합 취소용이라 무시한다(WD-54 와 같은 이유).
 *
 * @param enabled 듣기 여부 — false 면 리스너를 걸지 않는다(예: 데스크탑 사이드 패널·닫힌 패널).
 * @param onEscape 닫기 동작. 바뀔 때마다 리스너를 다시 걸므로 호출부에서 useCallback 등으로 안정적으로 넘긴다.
 * @param shouldSkip 이 Escape 가 다른 곳의 몫인지 — true 면 닫지도 소비하지도 않는다. onEscape 와 같이 안정적인 참조로 넘긴다.
 */
export function useOverlayEscape(enabled: boolean, onEscape: () => void, shouldSkip?: () => boolean) {
  useEffect(() => {
    if (!enabled) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      if (e.defaultPrevented) return;
      if (isImeComposing(e)) return;
      if (shouldSkip?.()) return;
      e.preventDefault();
      onEscape();
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enabled, onEscape, shouldSkip]);
}

/**
 * 본문 옆 도킹 패널(타입 상세 WD-1680, 노드 인스펙터 WD-1725)을 Escape 로 닫는 훅 — useOverlayEscape 의 규칙에 둘을 더한다.
 * - 입력란에 초점이 있으면 Escape 는 그 입력란의 몫(입력 취소·목록 닫기)이라 닫지 않는다.
 * - AI 오버레이 등이 본문을 inert 로 덮어 패널이 가려져 있으면 Escape 는 그 오버레이의 몫이라 닫지 않는다.
 *
 * @param panelRef 패널 요소 — inert 로 가려졌는지 판정하는 데 쓴다.
 * @param enabled 듣기 여부(닫혀 있거나 Radix 모달로 뜬 동안은 false).
 * @param onEscape 닫기 동작. useOverlayEscape 와 같이 안정적인 참조로 넘긴다.
 */
export function useDockedPanelEscape(panelRef: RefObject<HTMLElement | null>, enabled: boolean, onEscape: () => void) {
  const shouldSkip = useCallback(
    () => isEditableTarget(document.activeElement) || isCoveredByInert(panelRef.current),
    [panelRef],
  );
  useOverlayEscape(enabled, onEscape, shouldSkip);
}
