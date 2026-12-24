/**
 * 그래프 탐색(InstanceGraph) 캔버스의 뷰포트 조작 도우미 (WD-1696).
 *
 * 무엇을: 확대·축소·이동·전체 보기와 키 해석을 cytoscape 인스턴스만 받는 순수 함수로 모았다.
 * 왜: React 컴포넌트와 분리해 실제 headless cytoscape 로 단위 시험하고, 버튼·키보드가 같은 동작을 쓰게 하려는 것이다.
 */
import type cytoscape from 'cytoscape';

import { type Box, isNameLayerZoom, NAME_REACH, overlaps } from './graph-name-layout';

/** 버튼·키 한 번에 곱하는 확대 배율 */
export const ZOOM_STEP = 1.25;
/** 방향키 한 번에 옮기는 화면 비율(폭·높이 기준) */
export const PAN_RATIO = 0.1;
/** Shift+방향키 한 번에 옮기는 화면 비율 */
export const PAN_RATIO_LARGE = 0.3;

/** 부동소수 오차로 한계 직전 값이 「더 늘릴 수 있음」으로 보이는 것을 막는 허용치 */
const EPSILON = 1e-6;

/**
 * 상세 시트(aside)가 캔버스 아래쪽을 가린 높이(px) — 시트가 없거나 옆에 도킹돼 있으면 0(WD-1763).
 * 시트가 캔버스를 통째로 덮어도 0 이다 — 위로 남는 높이가 없으면 맞출 자리도 없어, 쓰는 쪽이 음수 높이로 계산하지 않고 캔버스 전체를 쓰게 한다(WD-1781).
 * 시트 전환은 CSS 컨테이너 쿼리가 정하므로, 같은 기준을 여기서 다시 계산하지 않고 실제 놓인 자리로 판단한다.
 * position 으로는 가를 수 없다 — 타입 상세 시트는 떠 있는 것이 래퍼 div 이고 aside 자신은 아니다(WD-1781).
 */
export function sheetCoveredHeight(container: HTMLElement | null): number {
  // 상세는 탭 패널 밖의 형제라, 시트 배치의 기준인 캔버스 영역(OntologyPage 의 group/kg-canvas)에서 찾는다.
  const sheet = container?.closest('[class~="group/kg-canvas"]')?.querySelector('aside');
  if (!container || !sheet) return 0;
  const canvas = container.getBoundingClientRect();
  const panel = sheet.getBoundingClientRect();
  // 옆에 도킹된 패널은 캔버스 오른쪽 끝에서 시작해 겹치지 않는다(1px 은 소수 폭의 반올림 여유).
  if (panel.left >= canvas.right - 1 || panel.top <= canvas.top) return 0;
  return Math.max(0, canvas.bottom - panel.top);
}

// 캔버스 크기가 0 이라(본문이 숨음) 화면 맞춤이 아무 일도 하지 못한 인스턴스(WD-1786)
const missedFits = new WeakSet<cytoscape.Core>();

/**
 * 숨은 동안 요청한 화면 맞춤이 헛돌았는가(WD-1786). cytoscape 는 캔버스 크기가 0 이면 fit 을 조용히 건너뛰어 배율·위치가 그대로라,
 * createHideAwareResize 만으로는 알 수 없다. 돌아온 쪽이 이것을 보고 다시 맞춘다. 보이는 채 맞추면 지워진다.
 */
export function hasMissedFit(cy: cytoscape.Core): boolean {
  return missedFits.has(cy);
}

/** 그 배율에서 경계 상자의 가운데가 가린 높이(covered)를 뺀 영역 가운데에 오는 pan */
function centeredPan(
  cy: cytoscape.Core,
  box: cytoscape.BoundingBox12,
  zoom: number,
  covered: number,
): cytoscape.Position {
  return {
    x: (cy.width() - zoom * (box.x1 + box.x2)) / 2,
    y: (cy.height() - covered - zoom * (box.y1 + box.y2)) / 2,
  };
}

/**
 * 경계 상자를 가린 높이(covered)를 뺀 영역 가운데에 맞추는 배율과 pan 을 계산만 한다(화면은 건드리지 않는다).
 * 가린 높이가 0 이면 cy.fit 과 같은 값이다.
 */
function fitViewport(
  cy: cytoscape.Core,
  box: cytoscape.BoundingBox12 & cytoscape.BoundingBoxWH,
  padding: number,
  covered: number,
): { zoom: number; pan: cytoscape.Position } {
  const width = cy.width();
  const height = cy.height() - covered;
  // 시트가 떠 있어 남은 높이가 낮으면 여백이 대부분을 차지해 그래프가 점처럼 작아진다 — 높이의 1/4 을 넘지 않게 한다.
  // 가로는 줄이지 않는다 — 이름 층의 이름은 축소해도 폭이 그대로라, 여백이 좁으면 양 끝 노드의 이름이 잘린다(WD-1826).
  const padY = covered === 0 ? padding : Math.min(padding, height / 4);
  const fitted = Math.min((width - 2 * padding) / box.w, (height - 2 * padY) / box.h);
  const zoom = Math.min(cy.maxZoom(), Math.max(cy.minZoom(), fitted));
  return { zoom, pan: centeredPan(cy, box, zoom, covered) };
}

/**
 * 상세 시트에 가리지 않은 위쪽 영역에 대상을 맞춘다. 가린 높이가 0 이면 cy.fit 과 같다(WD-1763).
 * cytoscape 의 fit 은 캔버스 전체만 기준으로 삼아, 그대로 쓰면 그래프 아래쪽이 시트 뒤로 간다.
 */
export function fitAboveSheet(
  cy: cytoscape.Core,
  target: cytoscape.CollectionReturnValue | (cytoscape.BoundingBox12 & cytoscape.BoundingBoxWH),
  padding: number,
): void {
  cy.stop(true); // 진행 중인 이동 애니메이션이 맞춘 화면을 덮어쓰지 않게 멈춘다
  if (cy.width() > 0 && cy.height() > 0) missedFits.delete(cy);
  else missedFits.add(cy);
  const covered = sheetCoveredHeight(cy.container());
  if (covered === 0) {
    // cytoscape 는 fit 에 경계 상자 객체도 받지만 공식 타입에 없어 단언한다.
    cy.fit(target as cytoscape.CollectionArgument, padding);
    return;
  }
  const box = 'boundingBox' in target ? target.boundingBox() : target;
  cy.viewport(fitViewport(cy, box, padding, covered));
}

/** 노드와 이름 층의 한 줄 이름이 차지하는 화면 세로 범위 — 펼친 상자(부모)는 이름이 위에, 나머지는 아래에 붙는다 */
function extentWithLayerName(node: cytoscape.NodeSingular): { y1: number; y2: number } {
  const { y1, y2 } = node.renderedBoundingBox({ includeLabels: false });
  return node.isParent() ? { y1: y1 - NAME_REACH, y2 } : { y1, y2: y2 + NAME_REACH };
}

/**
 * 노드가 상세 시트에 (일부라도) 가리거나 캔버스 위로 벗어났으면 보이는 영역의 세로 가운데로 옮긴다. 배율과 가로 위치는 그대로 둔다(WD-1763).
 * 위쪽도 보는 이유: 아래쪽 노드를 올린 뒤 위쪽 노드를 고르면 그 노드는 이미 캔버스 위로 밀려나 있다(WD-1781).
 * nameLayer: 이름을 이름 층이 그리는 그래프(그래프 탐색)인가. 배율 1 미만에서 그 이름은 화면 고정 크기라, 배율만큼 줄어든
 * cytoscape 이름 상자로 재면 노드만 보이고 이름은 시트에 가린다 — 이름을 뺀 노드에 이름 층의 이름 높이를 더해 잰다(WD-1826).
 * 옮기면 이동이 끝났을 때의 pan 을, 옮길 필요가 없으면 null 을 돌려준다 — 이동은 애니메이션이라 cy.pan() 으로는 끝 위치를 바로 알 수 없다(WD-1781).
 */
export function panAboveSheet(
  cy: cytoscape.Core,
  node: cytoscape.NodeSingular,
  { nameLayer = false }: { nameLayer?: boolean } = {},
): cytoscape.Position | null {
  const covered = sheetCoveredHeight(cy.container());
  if (covered === 0) return null;
  cy.stop(true); // 다른 이동이 진행 중이면 멈춘 자리에서 다시 잰다
  const height = cy.height() - covered;
  const { y1, y2 } = nameLayer && isNameLayerZoom(cy.zoom()) ? extentWithLayerName(node) : node.renderedBoundingBox();
  if (y1 >= 0 && y2 <= height) return null;
  const { x, y } = cy.pan();
  const dy = height / 2 - node.renderedPosition().y;
  cy.animate({ panBy: { x: 0, y: dy } }, { duration: 300 });
  return { x, y: y + dy };
}

/** 접기·펼치기 버튼(expand-collapse 큐)의 크기(px) — 플러그인 옵션에도 같은 값을 넘겨 그림과 계산이 어긋나지 않게 한다 */
export const EXPAND_CUE_SIZE = 12;
/** 접기 버튼·접은 번들을 화면 안으로 옮길 때 가장자리·가림 요소와 두는 여백(px) */
const REVEAL_MARGIN = 12;

/**
 * 접기·펼치기 버튼 가운데의 모델 좌표 — 노드 왼쪽 위 모서리 안쪽(플러그인의 'top-left' 자리와 같은 식).
 * 왜: 플러그인 옵션 expandCollapseCuePosition 에도 이 함수를 넘겨, 버튼을 그리는 자리와 panCueIntoView 가 재는 자리가 갈라지지 않게 한다.
 */
export function expandCueCenter(node: cytoscape.NodeSingular): cytoscape.Position {
  const zoom = node.cy().zoom();
  // 배율 1 미만에서 버튼은 화면 크기가 그대로라, 모델 좌표의 반지름은 배율만큼 커진다
  const half = zoom < 1 ? EXPAND_CUE_SIZE / (2 * zoom) : EXPAND_CUE_SIZE / 2;
  // 크기를 좌표보다 먼저 읽는다 — 펼친 직후의 부모는 크기를 읽을 때 자식 범위로 좌표가 갱신된다.
  const width = node.width();
  const height = node.height();
  const { x, y } = node.position();
  const inset = node.numericStyle('border-width') + half + 1;
  // padding-left/top 은 cytoscape 의 별칭이라 numericStyle 이 읽지 못한다(값이 없어 던진다) — style() 로 읽는다.
  const padding = (name: string) => parseFloat(node.style(name));
  return {
    x: x - width / 2 - padding('padding-left') + inset,
    y: y - height / 2 - padding('padding-top') + inset,
  };
}

/**
 * 펼친 번들의 접기 버튼이 놓이는 화면 사각형.
 * 왜: 버튼은 캔버스에 직접 그려져 DOM 으로 잴 수 없고, 다시 그려지기 전(100ms 뒤)에는 노드 data 의 좌표도 없다.
 */
function expandCueRect(cy: cytoscape.Core, bundle: cytoscape.NodeSingular): Box {
  const center = expandCueCenter(bundle);
  const zoom = cy.zoom();
  const pan = cy.pan();
  const size = Math.max(EXPAND_CUE_SIZE, EXPAND_CUE_SIZE * zoom);
  const x1 = center.x * zoom + pan.x - size / 2;
  const y1 = center.y * zoom + pan.y - size / 2;
  return { x1, y1, x2: x1 + size, y2: y1 + size };
}

/**
 * 캔버스 위에 뜬 버튼·칩(data-graph-overlay)의 사각형 — 컨테이너 기준 좌표, 숨은 것(크기 0)은 뺀다.
 * 캔버스 위에 뜨는 요소를 새로 더하면 data-graph-overlay 를 단다(빠지면 접기 버튼이 그 아래에 남는다).
 */
function overlayRects(container: HTMLElement | null): Box[] {
  const area = container?.closest('[class~="group/kg-canvas"]');
  if (!container || !area) return [];
  const origin = container.getBoundingClientRect();
  return [...area.querySelectorAll('[data-graph-overlay]')]
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0)
    .map((r) => ({
      x1: r.left - origin.left,
      y1: r.top - origin.top,
      x2: r.right - origin.left,
      y2: r.bottom - origin.top,
    }));
}

/**
 * 큐로 펼친 번들의 접기 버튼이 화면 밖·상세 시트 뒤·캔버스 위 버튼 아래면, 보이는 자리까지 가장 적게 화면을 옮긴다(WD-1896).
 * 배율은 그대로 두고 벗어난 축만 옮긴다. 비켜 갈 자리가 없으면 캔버스 안까지만 옮긴다.
 * panAboveSheet 와 같이, 옮기면 이동이 끝났을 때의 pan 을, 옮길 필요가 없으면 null 을 돌려준다.
 */
export function panCueIntoView(cy: cytoscape.Core, bundle: cytoscape.NodeSingular): cytoscape.Position | null {
  return panIntoView(cy, () => expandCueRect(cy, bundle));
}

/**
 * 버튼으로 접은 번들이 화면 밖이거나 가려졌으면, 번들과 펼치기 버튼이 보이는 자리까지 가장 적게 화면을 옮긴다(WD-1896 리뷰 후속).
 * 왜: 번들은 펼친 상자의 가운데로 접히는데, 상자가 캔버스보다 훨씬 크면 접기 버튼(왼쪽 위 모서리)이 보여도 가운데는 화면 밖이다.
 * 많이 축소하면 화면 크기가 고정된 버튼이 번들보다 커지므로 둘을 합친 사각형으로 잰다. 그 사각형이 보일 자리가 없으면(확대했거나
 * 시트 위가 낮을 때) 버튼이 있는 왼쪽 위라도 보이게 한다. 돌려주는 값은 panCueIntoView 와 같다.
 */
export function panBundleIntoView(cy: cytoscape.Core, bundle: cytoscape.NodeSingular): cytoscape.Position | null {
  // 이름은 뺀다 — 긴 이름 때문에 잘 보이는 번들까지 옮기지 않게
  return panIntoView(cy, () => {
    const body = bundle.renderedBoundingBox({ includeLabels: false, includeOverlays: false });
    const cue = expandCueRect(cy, bundle);
    return {
      x1: Math.min(body.x1, cue.x1),
      y1: Math.min(body.y1, cue.y1),
      x2: Math.max(body.x2, cue.x2),
      y2: Math.max(body.y2, cue.y2),
    };
  });
}

/** 화면 사각형이 캔버스 안에서 가려지지 않고 보이는 자리까지 옮긴다 — panCueIntoView·panBundleIntoView 가 함께 쓴다. */
function panIntoView(cy: cytoscape.Core, measure: () => Box): cytoscape.Position | null {
  cy.stop(true); // 다른 이동이 진행 중이면 멈춘 자리에서 다시 잰다
  const { x1: x, y1: y, x2, y2 } = measure();
  const width = cy.width();
  const height = cy.height() - sheetCoveredHeight(cy.container());
  // 보이는 영역보다 큰 대상은 버튼이 있는 왼쪽 위만 남겨 잰다 — 다 넣을 자리가 없어도 버튼이 가림 요소를 비켜 가게
  const w = Math.min(x2 - x, width - 2 * REVEAL_MARGIN);
  const h = Math.min(y2 - y, height - 2 * REVEAL_MARGIN);
  const overlays = overlayRects(cy.container());
  const visible = (left: number, top: number) =>
    left >= 0 &&
    top >= 0 &&
    left + w <= width &&
    top + h <= height &&
    !overlays.some((r) => overlaps({ x1: left, y1: top, x2: left + w, y2: top + h }, r));
  if (visible(x, y)) return null;

  // 한 축의 후보 — 첫째는 벗어났을 때만 여백 안으로 넣은 자리, 나머지는 가림 요소의 양옆(위아래)
  const inside = (at: number, size: number, limit: number) =>
    at < 0 ? REVEAL_MARGIN : at + size > limit ? limit - REVEAL_MARGIN - size : at;
  const xs = [inside(x, w, width), ...overlays.flatMap((r) => [r.x1 - REVEAL_MARGIN - w, r.x2 + REVEAL_MARGIN])];
  const ys = [inside(y, h, height), ...overlays.flatMap((r) => [r.y1 - REVEAL_MARGIN - h, r.y2 + REVEAL_MARGIN])];
  const distance = (p: cytoscape.Position) => Math.abs(p.x - x) + Math.abs(p.y - y);
  const target = xs
    .flatMap((left) => ys.map((top) => ({ x: left, y: top })))
    .filter((p) => visible(p.x, p.y))
    .sort((a, b) => distance(a) - distance(b))[0] ?? { x: xs[0], y: ys[0] };

  const panBy = { x: target.x - x, y: target.y - y };
  if (panBy.x === 0 && panBy.y === 0) return null;
  const pan = cy.pan();
  const end = { x: pan.x + panBy.x, y: pan.y + panBy.y };
  cy.animate({ panBy }, { duration: 300 });
  return end;
}

/**
 * 보이는 영역(상세 시트에 가린 아래쪽을 뺀 곳)의 가운데를 기준으로 한 단계 확대(+1)·축소(-1)한다.
 * minZoom~maxZoom 으로 클램프해 한계를 넘지 않게 한다.
 */
export function zoomByStep(cy: cytoscape.Core, direction: 1 | -1): void {
  cy.stop(true);
  const factor = direction === 1 ? ZOOM_STEP : 1 / ZOOM_STEP;
  const level = Math.min(cy.maxZoom(), Math.max(cy.minZoom(), cy.zoom() * factor));
  const height = cy.height() - sheetCoveredHeight(cy.container());
  cy.zoom({ level, renderedPosition: { x: cy.width() / 2, y: height / 2 } });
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
  cy.stop(true);
  const ratio = large ? PAN_RATIO_LARGE : PAN_RATIO;
  cy.panBy({ x: -dx * ratio * cy.width(), y: -dy * ratio * cy.height() });
}

/**
 * 필터로 숨긴(hiddenClass) 요소를 뺀 나머지에 화면을 맞춘다.
 * 보이는 요소가 없으면 fit 이 엉뚱한 값을 만들 수 있어 아무 일도 하지 않는다.
 */
export function fitVisible(cy: cytoscape.Core, padding: number, hiddenClass: string): void {
  const visible = cy.elements().not('.' + hiddenClass);
  if (visible.nonempty()) fitAboveSheet(cy, visible, padding);
}

/** 컨테이너 크기가 바뀐 순간의 캔버스 상태 */
export interface ResizeSnapshot {
  width: number;
  height: number;
  zoom: number;
  pan: { x: number; y: number };
  /** 예약해 둔 화면 맞춤(또는 크기 재동기화)이 아직 돌지 않았는가 */
  fitPending: boolean;
}

/** 지금 컨테이너 크기와 캔버스 배율·위치를 읽는다. pan 은 cytoscape 가 내부 객체를 그대로 돌려주므로 복사해 둔다. */
export function snapshotResize(container: HTMLElement, cy: cytoscape.Core, fitPending: boolean): ResizeSnapshot {
  return {
    width: container.clientWidth,
    height: container.clientHeight,
    zoom: cy.zoom(),
    pan: { ...cy.pan() },
    fitPending,
  };
}

/**
 * 크기 변화 알림마다 할 일을 가르는 판정기를 만든다(WD-1786). 컨테이너마다 하나씩 쓴다.
 * 왜: AI 전체 화면은 본문을 지우지 않고 숨겨 컨테이너가 0×0 이 된다. 그때 맞추거나 돌아온 뒤 무조건 다시 맞추면 사용자가 보던 배율·위치를 잃는다.
 * - 'hidden': 숨었다 — 대기 중인 맞춤을 취소하고 아무것도 하지 않는다.
 * - 'unchanged': 숨기 전과 크기·배율·위치가 같다 — 캔버스 크기만 재동기화한다.
 * - 'refit': 다시 맞춘다 — 보이는 채 크기가 바뀌었거나, 숨은 동안 창 크기·데이터가 바뀌었거나, 맞추기 전에 숨었다.
 */
export function createHideAwareResize(): (next: ResizeSnapshot) => 'hidden' | 'unchanged' | 'refit' {
  let shownSize: { width: number; height: number } | null = null;
  // 숨는 순간의 상태. 배율·위치를 이때 적는 것은, 보이는 동안의 확대·이동은 크기 알림 없이 일어나기 때문이다.
  let atHide: ResizeSnapshot | null = null;
  return (next) => {
    if (next.width === 0 || next.height === 0) {
      atHide ??= next;
      return 'hidden';
    }
    const same =
      atHide !== null &&
      !atHide.fitPending &&
      shownSize?.width === next.width &&
      shownSize.height === next.height &&
      atHide.zoom === next.zoom &&
      atHide.pan.x === next.pan.x &&
      atHide.pan.y === next.pan.y;
    atHide = null;
    shownSize = { width: next.width, height: next.height };
    return same ? 'unchanged' : 'refit';
  };
}

/**
 * 그래프 탐색 전용 맞춤(WD-1826) — 배율 1 이하로 맞춰지면 경계 상자에서 이름을 뺀다.
 * 왜: 배율 1 미만에서는 이름을 별도 canvas(이름 층)에 화면 고정 px 로 그려 cytoscape 이름은 감춘다. 이름까지 넣고 맞추면
 * 보이지 않는 이름 길이에 따라 배율이 달라져, 긴 이름 하나에 그래프가 작아진다.
 * 배율이 1 을 넘으면 반대로 cytoscape 가 이름을 배율만큼 크게 그려, 노드만 보고 맞추면 가장자리 이름이 여백을 넘어 잘린다.
 * 그래서 이때는 이름까지 넣어 맞추되 배율 1 밑으로는 내리지 않는다 — 배율 1 에서는 이름 절반 폭(60px)이 노드 반지름+여백 안이라
 * 잘리지 않는다. 배율을 먼저 계산하고 한 번만 맞춰, 중간 화면이 보이거나 zoom·pan 이벤트가 겹쳐 나지 않게 한다.
 * 이름을 감춰도(min-zoomed-font-size) 이름까지 넣은 상자는 같아 몇 번을 눌러도 결과가 같다.
 * 지식 모델 탭은 이름을 cytoscape 가 그리므로 fitVisible 을 그대로 쓴다.
 */
export function fitVisibleWithoutNames(cy: cytoscape.Core, padding: number, hiddenClass: string): void {
  const visible = cy.elements().not('.' + hiddenClass);
  if (visible.empty()) return;
  const bare = visible.boundingBox({ includeLabels: false });
  const covered = sheetCoveredHeight(cy.container());
  if (fitViewport(cy, bare, padding, covered).zoom <= 1) {
    fitAboveSheet(cy, bare, padding);
    return;
  }
  const named = visible.boundingBox();
  if (fitViewport(cy, named, padding, covered).zoom >= 1) {
    fitAboveSheet(cy, named, padding);
    return;
  }
  // 이름까지 넣으면 1 밑 — 배율 1 로 두고 노드(이름 뺀 상자)의 가운데를 보이는 영역 가운데에 놓는다.
  cy.stop(true);
  missedFits.delete(cy); // fitAboveSheet 를 거치지 않으므로 여기서 지운다 — 크기가 0 이면 위에서 배율 1 이하로 갈려 이 줄에 오지 않는다(WD-1786)
  cy.viewport({ zoom: 1, pan: centeredPan(cy, bare, 1, covered) });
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
