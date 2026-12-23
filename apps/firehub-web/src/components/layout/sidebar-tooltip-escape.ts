/**
 * 사이드바(모바일 서랍) 툴팁이 쓴 Escape 표시(WD-1736).
 *
 * 왜: 툴팁도 Escape 를 preventDefault 로 소비하지만 닫을 겹이 아니라 서랍은 그 누름에도 닫혀야 한다.
 * 「툴팁이 화면에 있는가」로는 누가 썼는지 알 수 없다(대화상자 밑에 남은 툴팁, 닫히는 중인 툴팁) — Radix 는 툴팁이 맨 위 겹일 때만
 * onEscapeKeyDown 을 부르므로 그때의 이벤트를 적어 둔다. 표시는 SidebarTooltipContent 가 단다.
 */
const consumedByTooltip = new WeakSet<Event>();

/** SidebarTooltipContent 의 onEscapeKeyDown — 툴팁 동작은 바꾸지 않는다. */
export function markSidebarTooltipEscape(e: KeyboardEvent) {
  consumedByTooltip.add(e);
}

/** 이 Escape 를 사이드바 툴팁이 썼는가 */
export function isSidebarTooltipEscape(e: KeyboardEvent) {
  return consumedByTooltip.has(e);
}
