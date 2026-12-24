import { type FocusEvent, type RefObject, useLayoutEffect, useRef } from 'react';

import { isFocusDropped } from '@/lib/focus-lost';

interface Options {
  /** 컨테이너 안 항목 선택자 */
  selector: string;
  /** 남은 항목이 없을 때 초점을 둘 자리. 화면 상태마다 자리가 다르면 옮기는 순간 고르는 함수를 준다 */
  fallbackFocusRef?: RefObject<HTMLElement | null> | (() => HTMLElement | null);
  /** 초점 항목이 사라졌는데 컨테이너 안 어디로도 못 옮길 때(대체 자리로 가든 아니든) */
  onLeave?: () => void;
  /** 초점만 옮기고 스크롤은 그대로 둔다 — 기다리는 사이 사용자가 스크롤한 자리를 잃지 않아야 할 때 */
  preventScroll?: boolean;
}

/** 초점이 있던 항목의 기억 — 컨테이너, 그 항목, 항목들 사이의 순번 */
interface FocusedItem {
  container: HTMLElement;
  item: Element;
  index: number;
}

/** 컨테이너 안에서 그 항목의 순번(없으면 -1) */
const indexOfItem = (container: HTMLElement, selector: string, item: Element) =>
  Array.from(container.querySelectorAll(selector)).indexOf(item);

/**
 * 초점을 가진 목록 항목이 사라지면 같은 순번의 이웃(없으면 새 마지막 항목)으로 초점을 옮긴다(WD-1785).
 *
 * 왜: 필터·다른 세션의 삭제로 초점 항목의 노드가 없어지면 브라우저가 초점을 body 로 떨어뜨려 키보드 사용자가 위치를 잃는다.
 * 반환한 onFocus/onBlur 를 항목들을 감싸는 컨테이너에 단다(컨테이너는 onFocus 의 currentTarget 으로 얻는다).
 */
export function useRemovedItemFocus({ selector, fallbackFocusRef, onLeave, preventScroll }: Options) {
  const focusedRef = useRef<FocusedItem | null>(null);

  // 매 커밋 확인한다 — 항목이 사라지는 계기(props·내부 상태)를 호출부마다 의존성으로 나열할 수 없고,
  // 기억이 없으면 바로 끝나 비용이 거의 없다.
  useLayoutEffect(() => {
    const focused = focusedRef.current;
    if (!focused) return;
    const { container, item, index } = focused;
    if (item.isConnected) {
      // 앞 항목이 늘거나 줄면 순번이 바뀌므로, 사라지기 전에 최신 순번을 적어 둔다.
      const current = indexOfItem(container, selector, item);
      if (current >= 0) focused.index = current;
      return;
    }
    // focus() 가 onFocus 를 바로 불러 새 이웃을 기억하므로, 옮기기 전에 먼저 비운다.
    focusedRef.current = null;
    const active = document.activeElement;
    // 초점이 갈 곳 없이 떨어졌을 때만 옮긴다(본문 main 등 다른 자리는 빼앗지 않는다).
    // 제거된 노드가 activeElement 로 남는 환경도 있어 연결이 끊긴 것도 떨어진 것으로 본다.
    // 제거로 생긴 blur 는 React 가 전달하지 않으므로, 컨테이너를 떠난 것은 onLeave 로 여기서 알린다.
    if (!isFocusDropped(active) && active?.isConnected) {
      if (!container.contains(active)) onLeave?.();
      return;
    }
    const items = container.querySelectorAll<HTMLElement>(selector);
    const nextIndex = Math.min(index, items.length - 1);
    const next = items[nextIndex];
    next?.focus({ preventScroll });
    if (next && document.activeElement === next) {
      // 비활성 창에서는 focus() 가 초점 이벤트를 보내지 않아 onFocus 가 오지 않으므로 여기서도 기억한다.
      focusedRef.current = { container, item: next, index: nextIndex };
      return;
    }
    const fallback = typeof fallbackFocusRef === 'function' ? fallbackFocusRef() : fallbackFocusRef?.current;
    fallback?.focus({ preventScroll });
    onLeave?.();
  });

  const onFocus = (e: FocusEvent<HTMLElement>) => {
    const container = e.currentTarget;
    const item = e.target.closest(selector);
    const index = item ? indexOfItem(container, selector, item) : -1;
    focusedRef.current = item && index >= 0 ? { container, item, index } : null;
  };

  const onBlur = (e: FocusEvent<HTMLElement>) => {
    // 컨테이너 안에서의 이동은 뒤이은 onFocus 가 갱신한다.
    if (e.currentTarget.contains(e.relatedTarget)) return;
    // 사라지는 요소에서 온 blur 는 사용자가 나간 게 아니므로 기억을 남긴다.
    if (!e.target.isConnected) return;
    // 창이 초점을 잃은 것이면 요소가 activeElement 로 남는다 — 다른 창에 가 있는 동안(다른 세션의 삭제 등)
    // 사라져도 옮길 수 있게 기억을 남긴다. 실제 이동·blur() 는 이 시점에 activeElement 가 그 요소가 아니다.
    if (document.activeElement === e.target) return;
    focusedRef.current = null;
  };

  return { onFocus, onBlur };
}
