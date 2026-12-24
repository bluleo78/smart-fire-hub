// 그래프 뷰포트 도우미 단위 시험 — 실제 headless cytoscape 로 배율·이동·맞춤을 검증한다.
import cytoscape from 'cytoscape';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  canZoom,
  createHideAwareResize,
  fitVisible,
  fitVisibleWithoutNames,
  hasMissedFit,
  panAboveSheet,
  panBundleIntoView,
  panByFraction,
  panCueIntoView,
  sheetCoveredHeight,
  viewportKeyAction,
  zoomByStep,
} from './graphViewport';

let cy: cytoscape.Core;

/** 상세 시트가 캔버스(800×600) 아래 390px 을 덮었을 때 위에 남는 높이 */
const FREE = 210;
/** graph 의 캔버스를 상세 시트가 아래에서 덮은 것처럼 꾸민다 */
function openSheet(graph: cytoscape.Core) {
  const area = document.createElement('div');
  area.className = 'group/kg-canvas';
  const container = area.appendChild(document.createElement('div'));
  const sheet = area.appendChild(document.createElement('aside'));
  document.body.appendChild(area);
  vi.spyOn(container, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 600));
  vi.spyOn(sheet, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, FREE, 800, 390));
  vi.spyOn(graph, 'container').mockReturnValue(container);
  return { container, sheet };
}

beforeEach(() => {
  cy = cytoscape({
    headless: true,
    minZoom: 0.2,
    maxZoom: 2.5,
    layout: { name: 'preset' }, // 기본(grid) 배치는 크기 0 인 headless 에서 모든 노드를 (0, 0) 에 모은다
    elements: [
      { data: { id: 'a' }, position: { x: 0, y: 0 } },
      { data: { id: 'b' }, position: { x: 100, y: 100 } },
      { data: { id: 'far' }, position: { x: 5000, y: 5000 }, classes: 'hidden' },
    ],
  });
  // headless 는 컨테이너가 없어 크기가 0 이므로 고정값을 준다.
  vi.spyOn(cy, 'width').mockReturnValue(800);
  vi.spyOn(cy, 'height').mockReturnValue(600);
});

describe('zoomByStep / canZoom', () => {
  it('확대는 1.25배', () => {
    cy.zoom(1);
    zoomByStep(cy, 1);
    expect(cy.zoom()).toBeCloseTo(1.25);
  });
  it('축소는 1/1.25배', () => {
    cy.zoom(1);
    zoomByStep(cy, -1);
    expect(cy.zoom()).toBeCloseTo(0.8);
  });
  it('최대 배율을 넘지 않고 canZoom(+1) 이 false', () => {
    cy.zoom(2.4);
    zoomByStep(cy, 1);
    expect(cy.zoom()).toBeCloseTo(2.5);
    expect(canZoom(cy, 1)).toBe(false);
    expect(canZoom(cy, -1)).toBe(true);
  });
  it('최소 배율에서 canZoom(-1) 이 false', () => {
    cy.zoom(0.21);
    zoomByStep(cy, -1);
    expect(cy.zoom()).toBeCloseTo(0.2);
    expect(canZoom(cy, -1)).toBe(false);
    expect(canZoom(cy, 1)).toBe(true);
  });
});

describe('panByFraction', () => {
  it('오른쪽 키는 콘텐츠를 폭의 10% 왼쪽으로', () => {
    cy.pan({ x: 0, y: 0 });
    panByFraction(cy, 1, 0, false);
    expect(cy.pan().x).toBeCloseTo(-80);
    expect(cy.pan().y).toBeCloseTo(0);
  });
  it('Shift(large) 는 30%', () => {
    cy.pan({ x: 0, y: 0 });
    panByFraction(cy, 1, 0, true);
    expect(cy.pan().x).toBeCloseTo(-240);
  });
  it('아래 키는 높이 기준', () => {
    cy.pan({ x: 0, y: 0 });
    panByFraction(cy, 0, 1, false);
    expect(cy.pan().y).toBeCloseTo(-60);
  });
});

describe('fitVisible', () => {
  it('숨김 요소를 뺀 범위로 맞춘다', () => {
    fitVisible(cy, 40, 'hidden');
    const p = cy.getElementById('b').renderedPosition();
    expect(p.x).toBeLessThan(800);
    expect(p.y).toBeLessThan(600);
  });
  it('전부 숨김이면 아무 일도 하지 않는다', () => {
    cy.elements().addClass('hidden');
    cy.zoom(1.5);
    cy.pan({ x: 7, y: 9 });
    fitVisible(cy, 40, 'hidden');
    expect(cy.zoom()).toBeCloseTo(1.5);
    expect(cy.pan()).toEqual({ x: 7, y: 9 });
  });
});

// (WD-1826) 이름 층이 이름을 따로 그리므로, 그래프 탐색의 맞춤 배율은 이름 길이와 무관해야 한다.
describe('fitVisibleWithoutNames (WD-1826)', () => {
  /**
   * 이름 크기까지 재는 그래프. headless 렌더러는 이름 크기를 늘 0 으로 봐서 이름 길이 차이가 드러나지 않으므로,
   * 실제 canvas 렌더러를 띄우고 happy-dom 에 없는 2d 컨텍스트만 「글자당 7px」 가짜로 준다.
   */
  const graphs: cytoscape.Core[] = [];
  const named = (name: string, far = { x: 900, y: 700 }, extraStyle: Record<string, unknown> = {}) => {
    const context: unknown = new Proxy(
      {},
      {
        get: (_t, prop) => (prop === 'measureText' ? (s: string) => ({ width: s.length * 7 }) : () => context),
        set: () => true,
      },
    );
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
    const graph = cytoscape({
      container: document.body.appendChild(document.createElement('div')),
      minZoom: 0.2,
      maxZoom: 2.5,
      layout: { name: 'preset' },
      style: [{ selector: 'node', style: { label: 'data(label)', 'font-size': 11, 'text-valign': 'bottom', ...extraStyle } }],
      elements: [
        { data: { id: 'a', label: name }, position: { x: 0, y: 0 } },
        { data: { id: 'b', label: name }, position: { ...far } },
        { data: { id: 'far', label: name }, position: { x: 5000, y: 5000 }, classes: 'hidden' },
      ],
    });
    vi.spyOn(graph, 'width').mockReturnValue(800);
    vi.spyOn(graph, 'height').mockReturnValue(600);
    graphs.push(graph);
    return graph;
  };
  // 렌더러를 띄운 그래프는 그리기 루프가 남으므로 반드시 없애고, 가짜 컨텍스트도 되돌린다.
  afterEach(() => {
    graphs.splice(0).forEach((graph) => graph.destroy());
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it('이름이 길어도 맞춤 배율이 같다', () => {
    const short = named('가');
    const long = named('아주 긴 이름 '.repeat(20));
    // 전제 — 이름을 넣은 경계 상자는 실제로 다르다(같으면 아래 비교가 아무것도 검증하지 못한다).
    expect(long.getElementById('a').boundingBox().w).toBeGreaterThan(short.getElementById('a').boundingBox().w);
    fitVisibleWithoutNames(short, 40, 'hidden');
    fitVisibleWithoutNames(long, 40, 'hidden');
    expect(long.zoom()).toBeCloseTo(short.zoom(), 6);
  });
  it('두 번 불러도 배율과 자리가 그대로다', () => {
    const graph = named('아주 긴 이름 '.repeat(20));
    fitVisibleWithoutNames(graph, 40, 'hidden');
    const zoom = graph.zoom();
    const pan = { ...graph.pan() };
    fitVisibleWithoutNames(graph, 40, 'hidden');
    expect(graph.zoom()).toBeCloseTo(zoom, 6);
    expect(graph.pan().x).toBeCloseTo(pan.x, 6);
    expect(graph.pan().y).toBeCloseTo(pan.y, 6);
  });
  // 배율 1 을 넘으면 cytoscape 가 이름을 배율만큼 크게 그려, 노드만 보고 맞추면 가장자리 이름이 잘린다.
  const view = (graph: cytoscape.Core) => ({ zoom: graph.zoom(), ...graph.pan() });
  const fitTwice = (graph: cytoscape.Core) => {
    fitVisibleWithoutNames(graph, 40, 'hidden');
    const first = view(graph);
    fitVisibleWithoutNames(graph, 40, 'hidden');
    const second = view(graph);
    expect(second.zoom).toBeCloseTo(first.zoom, 6);
    expect(second.x).toBeCloseTo(first.x, 6);
    expect(second.y).toBeCloseTo(first.y, 6);
  };

  it('배율이 1 을 넘게 맞춰지면 이름까지 화면에 들어온다', () => {
    const graph = named('이'.repeat(20), { x: 200, y: 0 });
    fitTwice(graph);
    expect(graph.zoom()).toBeGreaterThan(1);
    const box = graph.elements().not('.hidden').renderedBoundingBox();
    expect(box.x1).toBeGreaterThanOrEqual(39);
    expect(box.x2).toBeLessThanOrEqual(761);
    expect(box.y1).toBeGreaterThanOrEqual(39);
    expect(box.y2).toBeLessThanOrEqual(561);
  });
  it('이름까지 넣으면 1 밑이 될 때는 배율 1 로 노드의 가운데를 둔다', () => {
    const graph = named('이'.repeat(100), { x: 200, y: 0 });
    fitTwice(graph);
    expect(graph.zoom()).toBeCloseTo(1, 6);
    const [a, b] = ['a', 'b'].map((id) => graph.getElementById(id).renderedPosition());
    expect((a.x + b.x) / 2).toBeCloseTo(400);
    expect((a.y + b.y) / 2).toBeCloseTo(300);
  });
  it('상세 시트가 열려 있으면 이름까지 시트 위쪽 영역에 들어온다', () => {
    const graph = named('이'.repeat(20), { x: 200, y: 0 });
    openSheet(graph);
    fitTwice(graph);
    expect(graph.zoom()).toBeGreaterThan(1);
    const box = graph.elements().not('.hidden').renderedBoundingBox();
    expect(box.x1).toBeGreaterThanOrEqual(39);
    expect(box.x2).toBeLessThanOrEqual(761);
    expect(box.y1).toBeGreaterThanOrEqual(39);
    expect(box.y2).toBeLessThanOrEqual(FREE - 39);
  });
  it('상세 시트가 열린 채 배율 1 로 둘 때는 노드의 가운데를 시트 위쪽 영역 가운데에 둔다', () => {
    const graph = named('이'.repeat(100), { x: 200, y: 0 });
    openSheet(graph);
    fitTwice(graph);
    expect(graph.zoom()).toBeCloseTo(1, 6);
    const [a, b] = ['a', 'b'].map((id) => graph.getElementById(id).renderedPosition());
    expect((a.x + b.x) / 2).toBeCloseTo(400);
    expect((a.y + b.y) / 2).toBeCloseTo(FREE / 2);
  });
  // 시트 위 높이가 낮아 여백을 줄여도 가로는 줄이지 않는다 — 이름은 화면 고정 크기라 가로 여백이 이름 절반 폭의 자리다.
  it('상세 시트가 열려 세로 여백을 줄여도 가로 여백은 그대로다', () => {
    const graph = named('가', { x: 2000, y: 0 });
    const { sheet } = openSheet(graph);
    vi.spyOn(sheet, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 80, 800, 520)); // 위로 80px 만 남는다
    fitTwice(graph);
    expect(graph.zoom()).toBeLessThan(1);
    const box = graph.elements().not('.hidden').renderedBoundingBox({ includeLabels: false });
    expect(box.x1).toBeCloseTo(40);
    expect(box.x2).toBeCloseTo(760);
  });
  it('숨은 동안 헛돈 맞춤의 기록은 배율 1 로 두는 맞춤에서도 지워진다 (WD-1786)', () => {
    const graph = named('이'.repeat(100), { x: 200, y: 0 });
    vi.spyOn(graph, 'width').mockReturnValue(0);
    vi.spyOn(graph, 'height').mockReturnValue(0);
    fitVisibleWithoutNames(graph, 40, 'hidden');
    expect(hasMissedFit(graph)).toBe(true);
    vi.spyOn(graph, 'width').mockReturnValue(800);
    vi.spyOn(graph, 'height').mockReturnValue(600);
    fitVisibleWithoutNames(graph, 40, 'hidden');
    expect(graph.zoom()).toBeCloseTo(1, 6); // 전제 — 배율 1 갈래다
    expect(hasMissedFit(graph)).toBe(false);
  });
  it('이름을 min-zoomed-font-size 로 감춰도 이름까지 넣은 상자는 같다', () => {
    const shown = named('이'.repeat(20));
    const hidden = named('이'.repeat(20), undefined, { 'min-zoomed-font-size': 9999 });
    expect(hidden.elements().boundingBox()).toEqual(shown.elements().boundingBox());
  });
  it('숨긴 요소는 빼고 맞춘다', () => {
    fitVisibleWithoutNames(cy, 40, 'hidden');
    // 숨긴 (5000,5000) 을 넣었다면 b 는 캔버스 구석의 작은 배율에 머문다.
    expect(cy.zoom()).toBeCloseTo(2.5);
    const p = cy.getElementById('b').renderedPosition();
    expect(p.x).toBeLessThan(800);
    expect(p.y).toBeLessThan(600);
  });
  it('보이는 요소가 없으면 아무 일도 하지 않는다', () => {
    cy.elements().addClass('hidden');
    cy.zoom(1.5);
    cy.pan({ x: 7, y: 9 });
    fitVisibleWithoutNames(cy, 40, 'hidden');
    expect(cy.zoom()).toBeCloseTo(1.5);
    expect(cy.pan()).toEqual({ x: 7, y: 9 });
  });
});

// 상세 시트가 캔버스(800×600) 아래 390px 을 덮은 상태 — 보이는 영역은 위쪽 210px 이다.
describe('상세 시트가 떠 있을 때 (WD-1763)', () => {
  let container: HTMLElement;
  let sheet: HTMLElement;
  beforeEach(() => {
    document.body.replaceChildren();
    ({ container, sheet } = openSheet(cy));
  });
  const y = (id: string) => cy.getElementById(id).renderedPosition().y;

  it('전체 보기는 시트 위쪽 영역 안에 맞춘다', () => {
    fitVisible(cy, 40, 'hidden');
    expect(y('a')).toBeGreaterThan(0);
    expect(y('b')).toBeLessThan(FREE);
    // 두 노드의 가운데가 보이는 영역의 가운데다
    expect((y('a') + y('b')) / 2).toBeCloseTo(FREE / 2);
  });
  // 타입 상세 시트는 떠 있는 것이 래퍼 div 이고 aside 자신은 position 이 없다 — 그래서 자리만 주고 position 은 주지 않는다.
  it('래퍼가 떠 있고 aside 는 아닌 시트도 가린 높이로 센다 (WD-1781)', () => {
    expect(sheetCoveredHeight(container)).toBe(390);
    fitVisible(cy, 40, 'hidden');
    expect(y('b')).toBeLessThan(FREE);
  });
  it('옆에 도킹된 패널은 가린 높이가 0 이다', () => {
    vi.spyOn(sheet, 'getBoundingClientRect').mockReturnValue(new DOMRect(800, 0, 320, 600));
    expect(sheetCoveredHeight(container)).toBe(0);
  });
  it('시트 위로 남는 높이가 없으면 캔버스 전체에 맞춘다', () => {
    vi.spyOn(sheet, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, -10, 800, 610));
    expect(sheetCoveredHeight(container)).toBe(0);
    const fit = vi.spyOn(cy, 'fit');
    fitVisible(cy, 40, 'hidden');
    expect(fit).toHaveBeenCalled();
    expect(cy.zoom()).toBeGreaterThan(0.2);
  });
  it('확대는 보이는 영역의 가운데를 고정한다', () => {
    cy.zoom(1);
    cy.pan({ x: 0, y: FREE / 2 - 100 });
    zoomByStep(cy, 1);
    expect(y('b')).toBeCloseTo(FREE / 2);
  });
  it('시트에 가리거나 위로 벗어난 노드만 보이는 영역의 가운데로 옮긴다', () => {
    const animate = vi.spyOn(cy, 'animate').mockReturnValue(cy);
    cy.zoom(1);
    cy.pan({ x: 0, y: 0 });
    // headless 는 경계 상자가 0 이라 노드 위치로 대신한다
    const node = cy.getElementById('b');
    const box = vi.spyOn(node, 'renderedBoundingBox');
    box.mockReturnValue({ x1: 90, x2: 110, y1: 90, y2: 110, w: 20, h: 20 });
    expect(panAboveSheet(cy, node)).toBeNull();
    expect(animate).not.toHaveBeenCalled();

    cy.pan({ x: 5, y: 300 });
    box.mockReturnValue({ x1: 90, x2: 110, y1: 390, y2: 410, w: 20, h: 20 });
    // 이동이 끝났을 때의 pan 을 돌려준다(WD-1781)
    expect(panAboveSheet(cy, node)).toEqual({ x: 5, y: 300 + FREE / 2 - 400 });
    expect(animate).toHaveBeenCalledWith({ panBy: { x: 0, y: FREE / 2 - 400 } }, { duration: 300 });

    // 캔버스 위로 벗어난 노드도 내려온다(WD-1781)
    cy.pan({ x: 5, y: -150 });
    box.mockReturnValue({ x1: 90, x2: 110, y1: -60, y2: -40, w: 20, h: 20 });
    expect(panAboveSheet(cy, node)).toEqual({ x: 5, y: -150 + FREE / 2 + 50 });
  });

  describe('이름 층이 이름을 그리는 그래프 (WD-1826)', () => {
    let animate: ReturnType<typeof vi.spyOn>;
    /** 노드 b 의 가운데를 화면 세로 centerY 에 두고, 이름을 뺀 상자는 34px × 배율, 넣은 상자는 아래로 18px × 배율 더 길게 준다 */
    const place = (zoom: number, centerY: number) => {
      cy.zoom(zoom);
      cy.pan({ x: 0, y: centerY - 100 * zoom });
      const node = cy.getElementById('b');
      vi.spyOn(node, 'renderedBoundingBox').mockImplementation((options) => {
        const half = 17 * zoom;
        const y2 = centerY + half + (options?.includeLabels === false ? 0 : 18 * zoom);
        return { x1: 0, x2: 2 * half, y1: centerY - half, y2, w: 2 * half, h: y2 - centerY + half };
      });
      return node;
    };
    beforeEach(() => {
      animate = vi.spyOn(cy, 'animate').mockReturnValue(cy);
    });

    it('축소했을 때 노드는 보여도 고정 크기 이름이 시트에 가리면 옮긴다', () => {
      const node = place(0.3, FREE - 12);
      expect(panAboveSheet(cy, node)).toBeNull(); // 지식 모델 탭은 전과 같다
      expect(panAboveSheet(cy, node, { nameLayer: true })).not.toBeNull();
      expect(animate).toHaveBeenCalledTimes(1);
      // 이름까지 들어오는 자리면 그대로 둔다
      expect(panAboveSheet(cy, place(0.3, FREE - 28), { nameLayer: true })).toBeNull();
    });
    it('배율 1 이상은 cytoscape 이름까지 넣은 상자로 잰다', () => {
      expect(panAboveSheet(cy, place(1, FREE - 35), { nameLayer: true })).toBeNull();
      expect(panAboveSheet(cy, place(1, FREE - 34), { nameLayer: true })).not.toBeNull();
    });
    it('펼친 상자는 이름이 위에 붙으므로 위쪽을 본다', () => {
      const atBottom = place(0.3, FREE - 12);
      vi.spyOn(atBottom, 'isParent').mockReturnValue(true);
      expect(panAboveSheet(cy, atBottom, { nameLayer: true })).toBeNull();
      const atTop = place(0.3, 12);
      vi.spyOn(atTop, 'isParent').mockReturnValue(true);
      expect(panAboveSheet(cy, atTop, { nameLayer: true })).not.toBeNull();
    });
  });
});

// 큐로 펼친 번들의 접기 버튼(왼쪽 위 모서리의 캔버스 큐)이 화면 밖·가려진 자리면 보이는 만큼만 옮긴다.
describe('panCueIntoView (WD-1896)', () => {
  let graph: cytoscape.Core;
  let bundle: cytoscape.NodeSingular;
  beforeEach(() => {
    document.body.replaceChildren();
    graph = cytoscape({
      headless: true,
      styleEnabled: true, // 상자 크기·안쪽 간격·테두리를 실제로 계산하게 한다
      layout: { name: 'preset' },
      style: [{ selector: ':parent', style: { padding: '10px', 'border-width': 2 } }],
      elements: [
        { data: { id: 'p' } },
        { data: { id: 'c1', parent: 'p' }, position: { x: 0, y: 0 } },
        { data: { id: 'c2', parent: 'p' }, position: { x: 100, y: 100 } },
      ],
    });
    vi.spyOn(graph, 'width').mockReturnValue(800);
    vi.spyOn(graph, 'height').mockReturnValue(600);
    // headless 는 애니메이션이 돌지 않으므로 호출만 확인한다
    vi.spyOn(graph, 'animate').mockReturnValue(graph);
    bundle = graph.getElementById('p');
  });
  afterEach(() => {
    graph.destroy();
    document.body.replaceChildren();
  });

  /** 지금 배율·pan 에서 접기 버튼의 화면 사각형 — 플러그인 cueUtilities.js 의 top-left 식 */
  const cue = () => {
    const zoom = graph.zoom();
    const half = zoom < 1 ? 12 / (2 * zoom) : 6;
    const width = bundle.width();
    const height = bundle.height();
    const { x, y } = bundle.position();
    const cx = x - width / 2 - 10 + 2 + half + 1;
    const cy = y - height / 2 - 10 + 2 + half + 1;
    const size = Math.max(12, 12 * zoom);
    return { x: cx * zoom + graph.pan().x - size / 2, y: cy * zoom + graph.pan().y - size / 2, size };
  };
  /** 접기 버튼의 왼쪽 위가 (x, y) 에 오도록 pan 을 둔다 */
  const place = (x: number, y: number) => {
    const at = cue();
    graph.pan({ x: graph.pan().x + x - at.x, y: graph.pan().y + y - at.y });
  };
  /** 돌려준 끝 pan 을 적용했을 때의 접기 버튼 자리 */
  const run = () => {
    const end = panCueIntoView(graph, bundle);
    expect(end).not.toBeNull();
    graph.pan(end!);
    return cue();
  };
  /** 캔버스 위에 뜬 버튼·칩(data-graph-overlay)을 그 자리에 둔다 */
  const overlay = (rect: DOMRect) => {
    const { container } = openSheet(graph);
    const area = container.parentElement!;
    area.querySelector('aside')!.remove();
    const el = area.appendChild(document.createElement('div'));
    el.setAttribute('data-graph-overlay', '');
    vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect);
  };

  it('버튼이 이미 보이면 null 이고 pan 이 그대로다', () => {
    place(0, 588);
    const pan = { ...graph.pan() };
    expect(panCueIntoView(graph, bundle)).toBeNull();
    expect(graph.animate).not.toHaveBeenCalled();
    expect(graph.pan()).toEqual(pan);
  });
  it('위·왼쪽으로 벗어나면 그 축만 여백 12px 안으로 옮긴다', () => {
    place(300, -100);
    const top = run();
    expect(top.x).toBeCloseTo(300);
    expect(top.y).toBeCloseTo(12);
    place(-100, 300);
    const left = run();
    expect(left.x).toBeCloseTo(12);
    expect(left.y).toBeCloseTo(300);
  });
  it('오른쪽·아래로 벗어나도 같다', () => {
    place(795, 700);
    const end = run();
    expect(end.x + end.size).toBeCloseTo(788);
    expect(end.y + end.size).toBeCloseTo(588);
    expect(graph.animate).toHaveBeenCalledWith({ panBy: expect.anything() }, { duration: 300 });
  });
  it.each([0.5, 2])('배율 %s 에서도 버튼 전체가 들어온다', (zoom) => {
    graph.zoom(zoom);
    place(-200, -200);
    const end = run();
    expect(end.size).toBe(Math.max(12, 12 * zoom));
    expect(end.x).toBeCloseTo(12);
    expect(end.y).toBeCloseTo(12);
    expect(graph.zoom()).toBe(zoom);
  });
  it('상세 시트가 가린 아래쪽이면 시트 위로 올린다', () => {
    openSheet(graph);
    place(300, 400);
    const end = run();
    expect(end.x).toBeCloseTo(300);
    expect(end.y + end.size).toBeCloseTo(FREE - 12);
  });
  it('확대·축소 버튼에 가리는 자리는 비켜 간다', () => {
    overlay(new DOMRect(12, 500, 32, 88));
    place(20, 540); // 캔버스 안이지만 버튼 묶음 아래
    const inside = run();
    expect(inside.x).toBeCloseTo(56);
    expect(inside.y).toBeCloseTo(540);
    place(-100, 540); // 화면 밖에서 들어오는데 여백 12 자리가 버튼 묶음 아래
    const outside = run();
    expect(outside.x).toBeCloseTo(56);
    expect(outside.y).toBeCloseTo(540);
  });
  it('비켜 갈 자리가 없으면 캔버스 안까지만 옮긴다', () => {
    overlay(new DOMRect(0, 0, 800, 600));
    place(-100, 300);
    const end = run();
    expect(end.x).toBeCloseTo(12);
    expect(end.y).toBeCloseTo(300);
  });

  describe('panBundleIntoView — 접은 번들 (리뷰 후속)', () => {
    let folded: cytoscape.NodeSingular;
    beforeEach(() => {
      graph.zoom(1); // headless 는 처음 배율이 0 에 가까워, 그대로 두면 번들 크기가 0 으로 재진다
      folded = graph.add({ data: { id: 'f', label: '아주 긴 번들 이름' }, position: { x: 500, y: 500 } });
      folded.style({ width: 60, height: 40, 'border-width': 0, label: 'data(label)' });
    });
    const box = () => folded.renderedBoundingBox({ includeLabels: false, includeOverlays: false });
    /** 번들의 왼쪽 위가 (x, y) 에 오도록 pan 을 둔다 */
    const placeBundle = (x: number, y: number) => {
      const at = box();
      graph.pan({ x: graph.pan().x + x - at.x1, y: graph.pan().y + y - at.y1 });
    };
    const reveal = () => {
      const end = panBundleIntoView(graph, folded);
      expect(end).not.toBeNull();
      graph.pan(end!);
      return box();
    };

    it('번들이 보이면(이름이 잘려도) 움직이지 않는다', () => {
      placeBundle(1, 555);
      const pan = { ...graph.pan() };
      expect(panBundleIntoView(graph, folded)).toBeNull();
      expect(graph.animate).not.toHaveBeenCalled();
      expect(graph.pan()).toEqual(pan);
    });
    it('오른쪽·아래로 멀리 벗어나면 번들 전체가 여백 12px 안에 온다', () => {
      placeBundle(1500, 1200);
      const end = reveal();
      expect(end.x2).toBeCloseTo(788);
      expect(end.y2).toBeCloseTo(588);
    });
    it('상세 시트에 가리면 세로만 옮겨 시트 위로 올린다', () => {
      openSheet(graph);
      placeBundle(300, 400);
      const end = reveal();
      expect(end.x1).toBeCloseTo(300);
      expect(end.y2).toBeCloseTo(FREE - 12);
    });
    it('시트 위 자리가 번들보다 낮으면 펼치기 버튼이 있는 왼쪽 위를 남긴다', () => {
      openSheet(graph);
      graph.zoom(6); // 번들 높이 240 > 시트 위 210
      placeBundle(300, 100);
      const end = reveal();
      expect(end.x1).toBeCloseTo(300);
      expect(end.y1).toBeCloseTo(12);
    });
    it('많이 축소해 버튼이 번들보다 크면 버튼까지 들어오게 한다', () => {
      graph.zoom(0.2); // 번들 12×8, 버튼은 그대로 12 — 번들 상자(cytoscape 가 사방 1 을 더한다) 왼쪽 위에서 0.4~12.4
      placeBundle(300, 591); // 번들은 599.4 까지라 보이지만 버튼은 603.4 까지
      const end = reveal();
      expect(end.y1 + 12.4).toBeCloseTo(588);
    });
  });
});

describe('viewportKeyAction', () => {
  const k = (key: string, o: Partial<KeyboardEvent> = {}) =>
    viewportKeyAction({ key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...o });
  it('방향키', () => {
    expect(k('ArrowRight')).toEqual({ type: 'pan', dx: 1, dy: 0, large: false });
    expect(k('ArrowLeft')).toEqual({ type: 'pan', dx: -1, dy: 0, large: false });
    expect(k('ArrowUp')).toEqual({ type: 'pan', dx: 0, dy: -1, large: false });
    expect(k('ArrowDown', { shiftKey: true })).toEqual({ type: 'pan', dx: 0, dy: 1, large: true });
  });
  it('확대·축소·전체 보기', () => {
    expect(k('+')).toEqual({ type: 'zoom', direction: 1 });
    expect(k('=')).toEqual({ type: 'zoom', direction: 1 });
    expect(k('+', { shiftKey: true })).toEqual({ type: 'zoom', direction: 1 });
    expect(k('-')).toEqual({ type: 'zoom', direction: -1 });
    expect(k('0')).toEqual({ type: 'fit' });
  });
  it('조합키·무관한 키는 null', () => {
    expect(k('-', { ctrlKey: true })).toBeNull();
    expect(k('0', { metaKey: true })).toBeNull();
    expect(k('ArrowLeft', { altKey: true })).toBeNull();
    expect(k('a')).toBeNull();
  });
});

// 본문이 숨으면(AI 전체 화면) 컨테이너가 0×0 이 된다 — 그때 맞추지 않고, 돌아왔을 때 다시 맞출지를 가른다(WD-1786).
describe('createHideAwareResize (WD-1786)', () => {
  const shown = { width: 800, height: 600, zoom: 1.5, pan: { x: 10, y: 20 }, fitPending: false };
  const hidden = { ...shown, width: 0, height: 0 };
  /** 한 번 보인 뒤 숨은 상태의 판정기 */
  const hiddenOnce = (atHide: Partial<typeof shown> = {}) => {
    const judge = createHideAwareResize();
    judge(shown);
    judge({ ...hidden, ...atHide });
    return judge;
  };

  it('보이는 동안의 크기 변화는 늘 다시 맞춘다', () => {
    const judge = createHideAwareResize();
    expect(judge(shown)).toBe('refit');
    expect(judge(shown)).toBe('refit');
    expect(judge({ ...shown, width: 700 })).toBe('refit');
  });
  it('폭이나 높이가 0 이면 hidden', () => {
    const judge = createHideAwareResize();
    expect(judge({ ...shown, width: 0 })).toBe('hidden');
    expect(judge({ ...shown, height: 0 })).toBe('hidden');
  });
  it('숨었다가 같은 크기·배율·위치로 돌아오면 unchanged, 그 뒤의 크기 변화는 다시 refit', () => {
    const judge = hiddenOnce();
    expect(judge(shown)).toBe('unchanged');
    expect(judge({ ...shown, height: 500 })).toBe('refit');
  });
  it('숨었다가 크기가 다르면 refit', () => {
    expect(hiddenOnce()({ ...shown, width: 1000 })).toBe('refit');
    expect(hiddenOnce()({ ...shown, height: 400 })).toBe('refit');
  });
  it('숨은 동안 배율이나 위치가 바뀌었으면 refit', () => {
    expect(hiddenOnce()({ ...shown, zoom: 0.2 })).toBe('refit');
    expect(hiddenOnce()({ ...shown, pan: { x: 11, y: 20 } })).toBe('refit');
    expect(hiddenOnce()({ ...shown, pan: { x: 10, y: 21 } })).toBe('refit');
  });
  it('숨는 순간 맞춤이 대기 중이었으면, 숨은 알림이 또 와도 돌아올 때 refit', () => {
    const judge = hiddenOnce({ fitPending: true });
    judge(hidden);
    expect(judge(shown)).toBe('refit');
  });
  it('처음부터 숨어 있다가 처음 보이면 refit', () => {
    const judge = createHideAwareResize();
    expect(judge(hidden)).toBe('hidden');
    expect(judge(shown)).toBe('refit');
  });
});

// 캔버스 크기가 0 이면 cytoscape 의 fit 은 아무 일도 하지 않는다 — 돌아온 쪽이 다시 맞추도록 기록한다(WD-1786).
describe('hasMissedFit (WD-1786)', () => {
  it('크기 0 에서 요청한 맞춤을 기록하고, 보이는 채 맞추면 지운다', () => {
    expect(hasMissedFit(cy)).toBe(false);
    vi.mocked(cy.width).mockReturnValue(0);
    fitVisible(cy, 10, 'hidden');
    expect(hasMissedFit(cy)).toBe(true);
    vi.mocked(cy.width).mockReturnValue(800);
    fitVisible(cy, 10, 'hidden');
    expect(hasMissedFit(cy)).toBe(false);
  });
});
