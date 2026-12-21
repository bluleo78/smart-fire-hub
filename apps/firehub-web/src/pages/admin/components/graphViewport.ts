/**
 * 그래프 탐색(InstanceGraph) 캔버스의 뷰포트 조작 도우미 (WD-1696).
 *
 * 무엇을: 확대·축소·이동·전체 보기와 키 해석을 cytoscape 인스턴스만 받는 순수 함수로 모았다.
 * 왜: React 컴포넌트와 분리해 실제 headless cytoscape 로 단위 시험하고, 버튼·키보드가 같은 동작을 쓰게 하려는 것이다.
 */
import type cytoscape from 'cytoscape';

/** 버튼·키 한 번에 곱하는 확대 배율 */
export const ZOOM_STEP = 1.25;
/** 방향키 한 번에 옮기는 화면 비율(폭·높이 기준) */
export const PAN_RATIO = 0.1;
/** Shift+방향키 한 번에 옮기는 화면 비율 */
export const PAN_RATIO_LARGE = 0.3;

/** 부동소수 오차로 한계 직전 값이 「더 늘릴 수 있음」으로 보이는 것을 막는 허용치 */
const EPSILON = 1e-6;

/**
 * 컨테이너 가운데를 기준으로 한 단계 확대(+1)·축소(-1)한다.
 * minZoom~maxZoom 으로 클램프해 한계를 넘지 않게 한다.
 */
export function zoomByStep(cy: cytoscape.Core, direction: 1 | -1): void {
  const factor = direction === 1 ? ZOOM_STEP : 1 / ZOOM_STEP;
  const level = Math.min(cy.maxZoom(), Math.max(cy.minZoom(), cy.zoom() * factor));
  cy.zoom({ level, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
}

/** 해당 방향으로 더 확대·축소할 수 있는지(한계에 닿으면 false). 버튼 disabled 판정에 쓴다. */
export function canZoom(cy: cytoscape.Core, direction: 1 | -1): boolean {
  return direction === 1
    ? cy.zoom() < cy.maxZoom() - EPSILON
    : cy.zoom() > cy.minZoom() + EPSILON;
}

/**
 * 키 방향(dx, dy)으로 화면 폭·높이의 일정 비율만큼 뷰를 옮긴다.
 * 오른쪽 키 = 뷰가 오른쪽으로 = 콘텐츠가 왼쪽으로 밀림(지도 앱과 같은 방향)이라 부호를 뒤집어 panBy 한다.
 */
export function panByFraction(
  cy: cytoscape.Core,
  dx: -1 | 0 | 1,
  dy: -1 | 0 | 1,
  large: boolean,
): void {
  const ratio = large ? PAN_RATIO_LARGE : PAN_RATIO;
  cy.panBy({ x: -dx * ratio * cy.width(), y: -dy * ratio * cy.height() });
}

/**
 * 필터로 숨긴(hiddenClass) 요소를 뺀 나머지에 화면을 맞춘다.
 * 보이는 요소가 없으면 fit 이 엉뚱한 값을 만들 수 있어 아무 일도 하지 않는다.
 */
export function fitVisible(cy: cytoscape.Core, padding: number, hiddenClass: string): void {
  const visible = cy.elements().not('.' + hiddenClass);
  if (visible.nonempty()) cy.fit(visible, padding);
}

/** 키 입력이 뜻하는 뷰포트 동작 */
export type ViewportKeyAction =
  | { type: 'pan'; dx: -1 | 0 | 1; dy: -1 | 0 | 1; large: boolean }
  | { type: 'zoom'; direction: 1 | -1 }
  | { type: 'fit' };

/**
 * 키 이벤트를 뷰포트 동작으로 해석한다. 해당 없으면 null.
 * Ctrl·Meta·Alt 조합은 브라우저 확대(Ctrl+-) 같은 단축키와 겹치므로 건드리지 않는다.
 * Shift 는 방향키에서만 큰 이동으로 쓰고, '+' 는 보통 Shift+= 이므로 다른 키에서는 무시한다.
 */
export function viewportKeyAction(
  e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'metaKey' | 'altKey'>,
): ViewportKeyAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  const large = e.shiftKey;
  switch (e.key) {
    case 'ArrowLeft':
      return { type: 'pan', dx: -1, dy: 0, large };
    case 'ArrowRight':
      return { type: 'pan', dx: 1, dy: 0, large };
    case 'ArrowUp':
      return { type: 'pan', dx: 0, dy: -1, large };
    case 'ArrowDown':
      return { type: 'pan', dx: 0, dy: 1, large };
    case '+':
    case '=':
      return { type: 'zoom', direction: 1 };
    case '-':
      return { type: 'zoom', direction: -1 };
    case '0':
      return { type: 'fit' };
    default:
      return null;
  }
}

/** 입력 요소(input·textarea·select·contenteditable) 안이면 true — 글자 입력 중 키를 가로채지 않으려는 판정 */
export function isEditableTarget(t: EventTarget | null): boolean {
  if (!(t instanceof Element)) return false;
  return t.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') !== null;
}
