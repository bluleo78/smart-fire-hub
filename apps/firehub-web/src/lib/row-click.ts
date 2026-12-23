/**
 * 목록 행 클릭 분류 + 행 속성 도우미.
 *
 * 행 전체에 onClick 을 걸면 글자 선택(드래그)이나 Ctrl/Cmd/Shift/가운데 클릭 같은
 * 브라우저 기본 동작(새 탭 열기)까지 가로챈다. 그래서 어떤 동작이어야 하는지 판정만
 * 순수 함수로 분리하고, 행에 펼칠 속성(rowClickProps)이 결과에 따라 이동·새 탭·무시를 고른다.
 * admin 과 같은 규칙(WD-1275·WD-1294). 지연 이동은 admin 페이지 조립에 속해 web 에는 두지 않음(WD-1290).
 */
import type React from 'react';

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

/**
 * 행 안에서 자체 동작을 갖는 상호작용 요소. 이런 요소 위의 클릭은 행 판정을 하지 않는다.
 * 링크·버튼·메뉴 항목·폼 컨트롤·포털 콘텐츠 등 모든 상호작용 하위 요소는 자기 동작이 우선이므로 행 판정에서 빼며,
 * 일부가 onClick 에서만 stopPropagation 하여 auxclick·mousedown 이 행까지 올라오는 경우도 함께 막는다(WD-1290).
 */
const INTERACTIVE_SELECTOR =
  'a, button, input, textarea, select, label, [role="menuitem"], [role="checkbox"], [role="switch"]';

/**
 * 행 판정을 건너뛸 이벤트인지(true 면 행 동작 없음).
 * - target·currentTarget 이 DOM 노드가 아니면 판단할 수 없으니 건너뜀.
 * - 행이 target 을 포함하지 않으면 포털(Radix 메뉴·다이얼로그 등)에서 React 합성 이벤트가 행까지 올라온 것이라 건너뜀.
 * - target 이 행 안의 링크·버튼·입력·메뉴 항목 등이면 그 요소 몫이라 건너뜀(이름 링크 가운데 클릭 시 탭이 두 개 열리는 것 방지).
 */
export function isRowClickExempt(e: {
  target: EventTarget | null;
  currentTarget: EventTarget | null;
}): boolean {
  const { target, currentTarget } = e;
  if (!(target instanceof Node) || !(currentTarget instanceof Node)) return true;
  if (!currentTarget.contains(target)) return true;
  const el = target instanceof Element ? target : target.parentElement;
  const interactive = el?.closest(INTERACTIVE_SELECTOR);
  return !!interactive && currentTarget.contains(interactive);
}

/** 판정 결과를 실행한다. 새 탭은 opener 를 끊기 위해 noopener 로 연다. */
function openRowTarget(
  action: RowClickAction,
  path: string,
  navigate: (path: string) => void,
): void {
  if (action === 'navigate') navigate(path);
  else if (action === 'new-tab') window.open(path, '_blank', 'noopener');
}

/**
 * 마지막 왼쪽 mousedown 위치 — 그 click 이 글자를 끈 것인지 가른다(WD-1290 리뷰). 포인터는 한 번에 하나라 모듈 하나로 충분하다.
 * 이미 골라 둔 글자 위를 끌지 않고 누르면 브라우저가 click 때까지 선택을 남기기도 해, 선택만 보면 행이 멈춘 것처럼 보인다.
 */
let leftDownAt: { x: number; y: number } | null = null;
/**
 * 이만큼 넘게 움직였으면 끌기(글자 선택)로 본다.
 * 가로·세로 축마다 4px 이하로 끈 짧은 선택은 일부러 클릭(이동)으로 처리한다 — 손떨림으로 생긴 한두 글자 선택 때문에 행이 반응하지 않는 쪽이
 * 더 흔하고, 그만큼 짧게 고른 글자는 복사하려던 것으로 보기 어렵다(WD-1290 리뷰 후속). 복사하려면 더 길게 끌면 된다.
 */
const DRAG_THRESHOLD_PX = 4;

/**
 * 이번 click 이 끌기였는지. mousedown 기록이 없거나 좌표를 모르면(키보드·합성 이벤트) 끌기로 보아
 * 예전처럼 선택된 글자로 판정한다 — 복사하려는 선택을 이동으로 바꾸지 않는 쪽이 안전하다.
 */
function wasDrag(e: { clientX?: number; clientY?: number }): boolean {
  const down = leftDownAt;
  leftDownAt = null;
  if (!down || typeof e.clientX !== 'number' || typeof e.clientY !== 'number') return true;
  return Math.abs(e.clientX - down.x) > DRAG_THRESHOLD_PX || Math.abs(e.clientY - down.y) > DRAG_THRESHOLD_PX;
}

/**
 * 행의 가운데 버튼 기본 동작을 막는다 — 누를 때(자동 스크롤)와 뗄 때(리눅스 붙여넣기) 같은 기준을 쓴다.
 * 링크·입력 등 자체 동작이 있는 곳은 브라우저 기본 동작에 맡긴다.
 */
function blockMiddleDefault(e: React.MouseEvent<HTMLElement>): void {
  if (e.button === 1 && !isRowClickExempt(e)) e.preventDefault();
}

/**
 * 목록 행(<TableRow>)에 펼칠 이벤트 속성. 가운데 클릭은 click 이 아닌 auxclick 으로 오고,
 * 가운데 버튼 자동 스크롤은 mousedown 에서 시작하므로 click·auxclick·mousedown 핸들러가 필요하고(WD-1290),
 * 리눅스의 고른 글자 붙여넣기는 mouseup 에서 일어나므로 mouseup 핸들러도 필요하다(WD-1728).
 * @param path 상세 경로
 * @param navigate react-router useNavigate() 결과
 */
export function rowClickProps(path: string, navigate: (path: string) => void) {
  return {
    // 가운데 버튼 자동 스크롤(스크롤 아이콘)을 막는다. 행 판정 대상이 아닌 곳(링크 등)은 브라우저 기본 동작에 맡긴다.
    // 왼쪽 버튼은 누른 위치를 남겨 click 때 끌기였는지 가른다.
    onMouseDown: (e: React.MouseEvent<HTMLElement>) => {
      if (e.button === 0) leftDownAt = { x: e.clientX, y: e.clientY };
      blockMiddleDefault(e);
    },
    // 리눅스는 가운데 버튼을 뗄 때 고른 글자(primary selection)를 포커스된 입력에 붙인다. 위에서 mousedown 을 막아
    // 포커스가 검색칸에 남으므로 검색어가 더럽혀진다(WD-1728). auxclick 을 막아도 붙여넣기는 일어나 mouseup 에서 막는다
    // (막아도 auxclick 은 그대로 와서 새 탭은 열린다).
    onMouseUp: blockMiddleDefault,
    // 왼쪽·수정키 클릭. 끌었을 때만 선택된 글자를 넘겨 복사하려는 드래그가 이동으로 바뀌지 않게 한다 —
    // 골라 둔 글자를 제자리에서 다시 누른 click 은 선택을 보지 않고 이동한다(WD-1290 리뷰).
    onClick: (e: React.MouseEvent<HTMLElement>) => {
      const dragged = wasDrag(e);
      if (isRowClickExempt(e)) return;
      const selected = dragged ? (window.getSelection()?.toString() ?? '') : '';
      openRowTarget(classifyRowClick(e, selected), path, navigate);
    },
    // 가운데 클릭은 click 이 아니라 auxclick 으로 온다. 브라우저 기본 동작과 겹치지 않게 막고 새 탭을 연다.
    onAuxClick: (e: React.MouseEvent<HTMLElement>) => {
      if (e.button !== 1 || isRowClickExempt(e)) return;
      e.preventDefault();
      openRowTarget(classifyRowClick(e, ''), path, navigate);
    },
  };
}
