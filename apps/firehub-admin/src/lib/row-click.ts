/**
 * 목록 행 클릭 분류.
 *
 * 행 전체에 onClick 을 걸면 글자 선택(드래그)이나 Ctrl/Cmd/Shift/가운데 클릭 같은
 * 브라우저 기본 동작(새 탭 열기)까지 가로챈다. 그래서 어떤 동작이어야 하는지 판정만
 * 순수 함수로 분리해, 호출 쪽이 결과에 따라 이동·새 탭·무시를 고르게 한다.
 */
/**
 * 행 클릭 이동을 미루는 시간(ms). 더블클릭 간격 안의 두 번째 클릭을 기다리기 위함(WD-1294).
 * 운영체제 기본 더블클릭 간격(약 500ms)에 맞춘다 — 더 짧으면 보통 속도의 더블클릭도 첫 클릭 이동이 앞서 단어를 고르지 못한다.
 * (사용자가 간격을 더 길게 설정한 경우까지는 막지 못한다 — 시간으로 첫 클릭을 가르는 방식의 한계.)
 * 페이지와 E2E 가 같은 값을 쓰도록 여기서 내보낸다.
 */
export const ROW_NAVIGATE_DELAY_MS = 500;

export type RowClickAction = 'ignore' | 'new-tab' | 'navigate';

/** 분류에 필요한 마우스 이벤트 필드만 받는다(React·DOM 이벤트 모두 호환, 테스트도 쉬움). */
export interface RowClickEvent {
  button: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  /** 연속 클릭 횟수(MouseEvent.detail). 더블클릭이면 2, 트리플클릭이면 3. 생략하면 1 로 본다. */
  detail?: number;
}

/**
 * 새 탭 수정키가 눌렸는지. macOS 에서 Ctrl+클릭은 컨텍스트 메뉴(우클릭)라 새 탭 의도가 아니므로
 * Apple 플랫폼에서는 Cmd(metaKey)만, 그 밖에서는 Ctrl·Meta 를 새 탭 수정키로 본다.
 * Shift 는 포함하지 않는다 — Shift+클릭은 브라우저가 mousedown 때 글자 선택을 넓히는 동작이라
 * 이동도 새 탭도 하지 않고 무시한다(classifyRowClick 참고).
 * (Apple 의 Ctrl+클릭은 이동도 새 탭도 아닌 무시로 처리한다 — classifyRowClick 참고.)
 */
function hasNewTabModifier(e: RowClickEvent, apple: boolean): boolean {
  return apple ? e.metaKey : e.ctrlKey || e.metaKey;
}

/** 지금 브라우저가 Apple 플랫폼(macOS·iOS)인지. 서버 렌더링이 없는 SPA 라 navigator 를 바로 읽는다. */
export function isApplePlatform(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

/**
 * 행 클릭 이벤트와 현재 선택된 글자로 동작을 정한다. 위에서부터 처음 맞는 규칙을 적용한다.
 * - 가운데 버튼 → 새 탭
 * - 그 밖의 비(非)왼쪽 버튼(우클릭 등) → 무시
 * - 새 탭 수정키(Ctrl/Cmd — 위 hasNewTabModifier) → 새 탭 (글자가 선택돼 있어도 수정키 의도를 우선)
 * - Apple 플랫폼의 Ctrl+클릭 → 무시 (컨텍스트 메뉴가 뜨는 동작이라 이동하면 메뉴와 겹친다)
 * - Shift+클릭 → 늘 무시 (실제 브라우저는 mousedown 에서 선택을 넓혀 click 때 선택 유무가 불확실하므로,
 *   선택 판정에 맡기지 않고 처음부터 무시로 정한다)
 * - 연속 클릭의 두 번째 이후(detail >= 2) → 무시 (더블·트리플 클릭은 브라우저가 단어·문단을 고르는
 *   글자 선택 동작이라, 두 번째 click 이 이동으로 이어지면 선택하려던 사용자가 상세로 튕긴다.
 *   새 탭 수정키 규칙 뒤에 두어 Ctrl+더블클릭 같은 수정키 의도는 그대로 둔다)
 * - 공백이 아닌 글자가 선택돼 있음 → 무시 (복사하려는 드래그·Shift+클릭 선택 넓히기가 이동으로 바뀌지 않게)
 * - 그 밖 → 같은 탭 이동
 * @param apple 테스트에서 플랫폼을 고정하려는 용도. 기본값은 실제 브라우저 판정.
 */
export function classifyRowClick(
  e: RowClickEvent,
  selectedText: string,
  apple: boolean = isApplePlatform(),
): RowClickAction {
  if (e.button === 1) return 'new-tab';
  if (e.button !== 0) return 'ignore';
  if (hasNewTabModifier(e, apple)) return 'new-tab';
  if (apple && e.ctrlKey) return 'ignore';
  if (e.shiftKey) return 'ignore';
  if ((e.detail ?? 1) >= 2) return 'ignore';
  if (selectedText.trim() !== '') return 'ignore';
  return 'navigate';
}
