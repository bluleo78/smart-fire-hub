import { type RefObject, useCallback } from 'react';

import { restoreFocusAfterRemoval } from '@/lib/focus-after-removal';

/**
 * 사라질 수 있는 버튼에 다는 콜백 ref — 초점을 가진 채 사라지면 target 으로 초점을 옮긴다 (WD-1975).
 * 화면째 사라지면 target 도 비어 아무 일도 하지 않는다.
 */
export function useFocusTargetAfterRemoval(target: RefObject<HTMLElement | null>) {
  return useCallback(
    (node: HTMLButtonElement | null) => {
      if (!node) return;
      // 스크롤 위치가 튀지 않게 초점만 옮긴다
      return () => restoreFocusAfterRemoval(node, () => target.current?.focus({ preventScroll: true }));
    },
    [target],
  );
}
