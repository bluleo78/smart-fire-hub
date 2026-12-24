import { useRef } from 'react';
import { useLocation } from 'react-router-dom';

/** 탭 목록에서 Radix 가 초점을 옮기는 키 */
const TAB_MOVE_KEYS = ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'];

/** from 이 든 탭 목록에서 value 탭으로 초점을 옮긴다 */
function focusTab(from: Element, value: string) {
  const tabs = from.closest('[role="tablist"]')?.querySelectorAll<HTMLElement>('[data-tab-value]') ?? [];
  [...tabs].find((tab) => tab.dataset.tabValue === value)?.focus({ preventScroll: true });
}

/**
 * 탭 값이 주소에서 오는 화면에서 누른 탭을 직접 반영한다(WD-1757·WD-1823).
 * 주소는 바로 바뀌어도 렌더 값(탭)은 라우터 transition 뒤에 바뀌는데, 그 사이에 옛 탭을 다시 고르면 Radix 가
 * 「지금 값과 같다」며 버린다.
 * 키보드는 Radix 가 타이머에서 초점을 옮기므로(뗌이 먼저 올 수 있다 — WD-1632) 탭 이동 키를 누른 뒤의 초점만 반영한다.
 * 코드가 돌려준 초점은 방금 한 이동을 되돌릴 수 있어 반영하지 않고, Alt+화살표는 이력 이동이라 대기를 켜지 않는다.
 *
 * 이미 그 탭에 있으면 옮기지 않는다 — Radix 의 onValueChange 가 먼저 옮긴 뒤 같은 누름이 또 와도 이력이 두 칸 쌓이지 않는다(WD-1768).
 * 렌더 값은 옛 것일 수 있어 실제 주소(window.location)로 가린다.
 * 다른 화면으로 떠나는 중(주소만 먼저 바뀜)에는 Radix 가 알린 누름(다른 탭)만 옮긴다 — 지금 선택된 탭의 누름까지
 * 옮기면 떠나는 이동이 취소된다.
 *
 * 탭 목록 밖에서 탭으로 돌아온 초점으로는 탭을 고르지 않는다(WD-1779·WD-1850).
 * 토스트(sonner)는 눌리거나 사라질 때 초점을 누르기 전 자리로 되돌리는데, 그 자리가 다른 탭이면 Radix 가 그 탭을 골라
 * 방금 옮겨 간 탭에서 튕겨 나간다. 화살표 키(앞 탭에서 온 초점)로 고르는 것은 그대로다.
 * 막은 초점은 지금 탭으로 옮긴다 — 고르지 않은 탭에 남으면 화살표 키가 옛 자리에서 움직이고, 토스트에 초점이 있을 때 탭을
 * 누른 경우에는 Radix 의 클릭 표시가 지워지지 않아 다음 Tab 진입이 탭 목록 상자에서 멈춘다.
 * 이 화면에 있고 주소가 이미 그 탭이면 막지 않는다 — 마우스로 누르면 mousedown 이 주소를 먼저 바꾼 뒤 초점이 오는데,
 * 이것까지 막으면 같은 일이 난다.
 * 다른 화면으로 떠나는 중에는 새 주소에 탭 표시가 없어 기본 탭으로 읽히므로 경로부터 본다 — 안 그러면 돌아온 초점이
 * 기본 탭을 골라 떠나는 이동을 취소한다(WD-1823 리뷰 후속).
 *
 * @param select 누른 탭으로 옮긴다
 * @param tabOf 주소의 쿼리에서 탭을 푼다(화면의 렌더 값과 같은 규칙). 탭이 쿼리에 없는 화면은 빼고, select 가 직접 가린다.
 *   그때는 liveTab 을 꼭 준다 — 둘 다 없으면 지금 탭을 몰라 마우스로 누른 초점까지 막는다
 * @param liveTab 지금 실제 주소가 가리키는 탭(이 화면을 떠났으면 null). 탭이 경로에 있는 화면이 준다.
 *   빼면 tabOf 와 pathname 비교로 정한다
 */
export function useTabReselect<T extends string>(
  select: (value: T) => void,
  tabOf?: (params: URLSearchParams) => string,
  liveTab?: () => T | null,
): {
  /** Tabs 의 onValueChange 에 단다 */
  selectTab: (value: string) => void;
  /** TabsList 에 단다 */
  onListKeyDown: (e: React.KeyboardEvent) => void;
  /** TabsTrigger 마다 편다 */
  tabReselectProps: (value: T) => {
    'data-tab-value': T;
    onFocus: (e: React.FocusEvent) => void;
    onClick: (e: React.MouseEvent) => void;
  };
} {
  const { pathname } = useLocation();
  const isLeaving = () => window.location.pathname !== pathname;
  // 지금 실제 주소의 탭(떠났으면 null) — 화면이 주지 않으면 쿼리에서 푼다
  const currentTab =
    liveTab ?? (() => (!tabOf || isLeaving() ? null : tabOf(new URLSearchParams(window.location.search))));
  const selectTab = (value: string) => {
    if (tabOf && !isLeaving() && tabOf(new URLSearchParams(window.location.search)) === value) return;
    select(value as T);
  };
  // Radix 가 버린 누름을 살린다
  const reselect = (value: T) => {
    if (tabOf && isLeaving()) return;
    selectTab(value);
  };
  // 대기는 해제 타이머의 id 로 든다(null = 꺼짐) — 키를 잇달아 누르면 앞 타이머를 거둬 뒤 키의 대기를 끄지 않게 한다.
  const tabKeyMoveRef = useRef<number | null>(null);
  // TabsList 에 단다 — TabsTrigger 에 달면 Radix 의 초점 예약보다 먼저 돌아 대기가 초점 이동 전에 꺼진다.
  const onListKeyDown = (e: React.KeyboardEvent) => {
    if (!TAB_MOVE_KEYS.includes(e.key)) return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (tabKeyMoveRef.current !== null) window.clearTimeout(tabKeyMoveRef.current);
    tabKeyMoveRef.current = window.setTimeout(() => {
      tabKeyMoveRef.current = null;
    });
  };
  const tabReselectProps = (value: T) => ({
    // 렌더 값은 옛 것일 수 있어 aria-selected 대신 이 표시로 지금 탭을 찾는다(focusTab)
    'data-tab-value': value,
    // Radix 는 탭 자신의 onFocus 에서 preventDefault 된 것만 건너뛰므로 목록이 아니라 탭마다 붙인다
    onFocus: (e: React.FocusEvent) => {
      const fromList = e.currentTarget.closest('[role="tablist"]')?.contains(e.relatedTarget);
      const current = currentTab();
      if (!fromList && current !== value) {
        e.preventDefault();
        // 떠나는 중(null)이면 곧 사라질 화면이라 옮길 곳이 없다
        if (current !== null) focusTab(e.currentTarget, current);
        return;
      }
      if (tabKeyMoveRef.current !== null) reselect(value);
    },
    // Ctrl+누름은 Radix 처럼 무시한다
    onClick: (e: React.MouseEvent) => {
      if (!e.ctrlKey) reselect(value);
    },
  });
  return { selectTab, onListKeyDown, tabReselectProps };
}
