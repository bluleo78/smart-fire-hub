import { isFocusLost } from '@/lib/focus-lost';

/** 키보드로 옮겨 온 초점이 제목에서도 보이게 하는 윤곽 클래스 — 초점을 받을 제목에 tabIndex={-1} 과 함께 단다 (WD-1975) */
export const HEADING_FOCUS_RETURN_CLASS =
  'rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

/**
 * 떼어지는 요소가 초점을 가졌으면, 실제로 빠진 뒤 초점을 되돌린다 (WD-1393 목록 재시도 훅에서 뽑음, WD-1975).
 * effect 는 요소가 DOM 에서 빠진 뒤(초점이 이미 body)에 돌아 누가 초점을 가졌는지 모르므로, 노드를 떼기 직전의 ref 정리 함수에서 부른다.
 * StrictMode 는 ref 를 한 번 떼었다 다시 붙이므로(노드는 그대로) 커밋 뒤(마이크로태스크) 노드가 실제로 빠졌고 초점이 잃어졌을 때만 옮긴다.
 */
export function restoreFocusAfterRemoval(node: HTMLElement, restoreFocus: () => void) {
  if (document.activeElement !== node) return;
  queueMicrotask(() => {
    if (!node.isConnected && isFocusLost()) restoreFocus();
  });
}
