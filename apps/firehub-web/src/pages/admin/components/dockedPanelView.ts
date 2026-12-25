/**
 * 지식 모델 캔버스 옆에 상세·편집 패널이 붙었을 때의 화면 계산 (WD-1829).
 *
 * 무엇을: 옆 패널이 차지한 폭 재기, 축소 한계를 둔 전체 맞춤, 노드를 보이는 자리로 옮기기를 cytoscape 인스턴스만 받는 순수 함수로 모았다.
 * 왜: 패널이 붙어 좁아진 폭에 그대로 맞추면 타입 이름이 읽을 수 없게 줄어든다. 그래프 탐색 탭과 함께 쓰는 graphViewport.ts 는 바꾸지 않는다.
 */
import type cytoscape from 'cytoscape';

/** 타입 이름이 읽히는 배율 — 이름 12px × 배율이 10px 가 되는 값 */
export const READABLE_ZOOM = 10 / 12;

/**
 * 캔버스 옆에 붙은 패널이 차지한 폭(px) — 없으면 0.
 * 캔버스 영역(OntologyPage 의 group/kg-canvas) 폭에서 container 를 품은 직계 칸의 폭을 뺀다.
 * 겹쳐 뜨는 아래 시트는 칸 폭을 줄이지 않아 0 이 된다.
 */
export function dockedPanelWidth(container: HTMLElement | null): number {
  const area = container?.closest('[class~="group/kg-canvas"]');
  const column = area && Array.from(area.children).find((child) => child.contains(container));
  if (!area || !column) return 0;
  const columnWidth = column.getBoundingClientRect().width;
  // 칸 폭 0 은 숨겨진 상태라 영역 전체를 패널 폭으로 세면 안 된다.
  if (columnWidth === 0) return 0;
  const docked = area.getBoundingClientRect().width - columnWidth;
  // 1px 미만은 소수 폭의 반올림 차이로 본다.
  return docked < 1 ? 0 : docked;
}

/** 상자의 네 변(화면 좌표) */
type Box = { x1: number; x2: number; y1: number; y2: number };
/** 상자를 잴 수 있는 요소 — 묶음과 노드 하나를 함께 받는다 */
type Measurable = Pick<cytoscape.NodeSingular, 'boundingBox' | 'renderedBoundingBox'>;

/**
 * 화면 좌표 구간 [lo, hi] 를 [padding, size−padding] 안에 넣는 최소 이동량(이미 안이면 0).
 * 구간이 그 자리보다 길면 다 넣을 수 없으므로 가운데에 둔다.
 */
function shiftInto(lo: number, hi: number, size: number, padding: number): number {
  if (hi - lo > size - 2 * padding) return (size - lo - hi) / 2;
  if (lo < padding) return padding - lo;
  if (hi > size - padding) return size - padding - hi;
  return 0;
}

/**
 * 화면에 놓인 target 을 보이게 할 이동량 — 축마다 상자가 보이는 구간 [edge, 크기−edge] 안이면 0, 아니면 여백 안으로 최소한만 옮긴다.
 * 캔버스보다 넓게 벌어진 관계는 다 보일 수 없고, 가운데에 두면 양 끝 타입이 모두 화면 밖에 남는다(WD-1829 리뷰 후속).
 * 그때는 한쪽 끝 타입에 맞춘다 — 덜 움직이는 쪽을 골라 보던 화면을 지킨다. 두 축 모두 같은 끝에 맞춰야 그 타입이 온전히 보인다.
 */
function shiftToShow(
  target: cytoscape.CollectionReturnValue,
  toScreen: (ele: Measurable) => Box,
  size: { w: number; h: number },
  padding: number,
  edge: number,
): cytoscape.Position {
  const axis = (lo: number, hi: number, length: number) =>
    lo >= edge && hi <= length - edge ? 0 : shiftInto(lo, hi, length, padding);
  const whole = toScreen(target);
  const shifts = target.nodes().map((node) => {
    const end = toScreen(node);
    const h = whole.x2 - whole.x1 > size.w ? end : whole;
    const v = whole.y2 - whole.y1 > size.h ? end : whole;
    return { x: axis(h.x1, h.x2, size.w), y: axis(v.y1, v.y2, size.h) };
  });
  return shifts.reduce((a, b) => (Math.abs(b.x) + Math.abs(b.y) < Math.abs(a.x) + Math.abs(a.y) ? b : a));
}

/**
 * eles 를 가운데에 맞추되, 패널 때문에 좁아졌다는 이유로는 READABLE_ZOOM 아래로 줄이지 않는다.
 * 패널이 없는 폭(현재 폭 + docked)에서도 더 작던 그래프는 그 배율이 한계다(더 작아지지 않게).
 * 한계 때문에 도식이 캔버스 폭을 넘으면 고른 대상 target(타입, 또는 관계와 그 양 끝)이 보이도록 가로로만 민다(세로는 늘 다 들어온다).
 * 여백은 못 지켜도 폭 안에 다 들면 가운데 그대로 둔다 — 밀면 반대쪽 끝이 잘린다(WD-1961).
 * 전제: target 은 필터로 숨지 않은(eles 에 든) 요소다 — 숨은 요소를 넘기면 빈 곳 쪽으로 밀 수 있어, 호출부는 null 을 넘긴다.
 * eles 가 비었거나 캔버스 폭이 0(숨김)이면 배율을 낼 수 없으므로 호출부가 부르지 않는다.
 */
export function fitBesidePanel(
  cy: cytoscape.Core,
  eles: cytoscape.CollectionReturnValue,
  padding: number,
  docked: number,
  target: cytoscape.CollectionReturnValue | null,
): void {
  cy.stop(true); // 진행 중인 이동 애니메이션이 맞춘 화면을 덮어쓰지 않게 멈춘다
  const box = eles.boundingBox();
  const width = cy.width();
  const height = cy.height();
  const fitted = (w: number) => Math.min((w - 2 * padding) / box.w, (height - 2 * padding) / box.h);
  const floor = Math.min(READABLE_ZOOM, fitted(width + docked));
  const zoom = Math.min(cy.maxZoom(), Math.max(cy.minZoom(), fitted(width), floor));
  const pan = { x: (width - zoom * (box.x1 + box.x2)) / 2, y: (height - zoom * (box.y1 + box.y2)) / 2 };
  // 도식이 캔버스 폭을 넘을 때만 민다. 폭에 꼭 맞는 경계가 부동소수 오차로 뒤집히지 않게 0.5px 는 든 것으로 본다.
  if (target && box.w * zoom > width + 0.5) {
    const toScreen = (ele: Measurable): Box => {
      const { x1, x2, y1, y2 } = ele.boundingBox();
      return { x1: zoom * x1 + pan.x, x2: zoom * x2 + pan.x, y1: zoom * y1 + pan.y, y2: zoom * y2 + pan.y };
    };
    pan.x += shiftToShow(target, toScreen, { w: width, h: height }, padding, padding).x;
  }
  cy.viewport({ zoom, pan });
}

/**
 * target(타입, 또는 관계와 그 양 끝)이 캔버스를 벗어난 축만 여백 안으로 들어올 만큼 옮긴다. 배율은 그대로 둔다.
 * 캔버스보다 넓게 벌어진 관계는 가까운 한쪽 끝 타입을 보이게 한다(shiftToShow).
 * 옮기면 이동이 끝났을 때의 pan 을, 옮길 필요가 없으면 null 을 돌려준다(panAboveSheet 와 같은 약속).
 */
export function panIntoView(
  cy: cytoscape.Core,
  target: cytoscape.CollectionReturnValue,
  padding: number,
): cytoscape.Position | null {
  cy.stop(true); // 다른 이동이 진행 중이면 멈춘 자리에서 다시 잰다
  const size = { w: cy.width(), h: cy.height() };
  const { x: dx, y: dy } = shiftToShow(target, (ele) => ele.renderedBoundingBox(), size, padding, 0);
  if (dx === 0 && dy === 0) return null;
  const { x, y } = cy.pan();
  cy.animate({ panBy: { x: dx, y: dy } }, { duration: 300 });
  return { x: x + dx, y: y + dy };
}
