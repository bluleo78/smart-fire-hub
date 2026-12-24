/** from 이 든 탭 목록에서 value 탭을 찾는다 — 그 탭이 목록에 없으면 undefined */
function findTab(from: Element, value: string) {
  const tabs = from.closest('[role="tablist"]')?.querySelectorAll<HTMLElement>('[data-tab-value]') ?? [];
  return [...tabs].find((tab) => tab.dataset.tabValue === value);
}

/**
 * 탭 목록 밖에서 탭으로 돌아온 초점으로는 탭을 고르지 않는다(WD-1779·WD-1850·WD-1902).
 * 토스트(sonner)는 눌리거나 사라질 때 초점을 누르기 전 자리로 되돌리는데, 그 자리가 다른 탭이면 Radix 가 그 탭을 골라
 * 방금 옮겨 간 탭에서 튕겨 나간다. 화살표 키(앞 탭에서 온 초점)로 고르는 것은 그대로다.
 * 막은 초점은 지금 탭으로 옮긴다 — 고르지 않은 탭에 남으면 화살표 키가 옛 자리에서 움직이고, 토스트에 초점이 있을 때 탭을
 * 누른 경우에는 Radix 의 클릭 표시가 지워지지 않아 다음 Tab 진입이 탭 목록 상자에서 멈춘다.
 * 지금 탭에 온 초점은 막지 않는다 — 마우스로 누르면 mousedown 이 지금 탭을 먼저 바꾼 뒤 초점이 오는데,
 * 이것까지 막으면 같은 일이 난다.
 * 지금 탭이 목록에 없으면(공간 열이 없는 데이터셋을 ?tab=map 으로 연 경우) 막지 않는다 — 튕겨 나갈 탭이 없고,
 * 막으면 초점만 온 채 아무 탭도 선택되지 않은 빈 화면이 남는다.
 *
 * 상태로 탭을 정하는 화면은 이 훅만 쓰고, 주소로 정하는 화면은 useTabReselect 가 함께 쓴다.
 *
 * @param currentTab 지금 탭(떠나는 중이면 null) — 초점이 올 때마다 부른다.
 *   초점이 올 때 이미 새로 누른 탭을 돌려줘야 한다 — 탭을 늦게(전환 등) 그리는 화면은 ref 를 준다
 * @returns TabsTrigger 마다 편다. 초점을 막았으면 e.defaultPrevented 다
 */
export function useTabFocusGuard<T extends string>(
  currentTab: () => string | null,
): (value: T) => {
  'data-tab-value': T;
  onFocus: (e: React.FocusEvent) => void;
} {
  return (value: T) => ({
    // 렌더 값은 옛 것일 수 있어 aria-selected 대신 이 표시로 지금 탭을 찾는다(findTab)
    'data-tab-value': value,
    // Radix 는 탭 자신의 onFocus 에서 preventDefault 된 것만 건너뛰므로 목록이 아니라 탭마다 붙인다
    onFocus: (e: React.FocusEvent) => {
      if (e.currentTarget.closest('[role="tablist"]')?.contains(e.relatedTarget)) return;
      const current = currentTab();
      if (current === value) return;
      // 떠나는 중(null)이면 곧 사라질 화면이라 막기만 하고 옮기지 않는다
      const currentEl = current === null ? null : findTab(e.currentTarget, current);
      if (currentEl === undefined) return;
      e.preventDefault();
      currentEl?.focus({ preventScroll: true });
    },
  });
}
