// 옆 패널용 화면 계산 단위 시험(WD-1829) — 실제 headless cytoscape 로 배율·위치를 검증한다.
import cytoscape from 'cytoscape';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { dockedPanelWidth, fitBesidePanel, panIntoView, READABLE_ZOOM } from './dockedPanelView';

const PAD = 40;
const HEIGHT = 600;
let cy: cytoscape.Core;

/** 100×40 상자 노드로 그래프를 만든다. headless 는 컨테이너가 없어 캔버스 크기는 mock 한다. */
function make(width: number, positions: Record<string, [number, number]>) {
  cy = cytoscape({
    headless: true,
    styleEnabled: true, // headless 는 꺼 두면 노드 크기가 0 이다
    minZoom: 0.2,
    maxZoom: 2.5,
    layout: { name: 'preset' },
    style: [{ selector: 'node', style: { width: 100, height: 40, shape: 'rectangle' } }],
    elements: Object.entries(positions).map(([id, [x, y]]) => ({ data: { id }, position: { x, y } })),
  });
  vi.spyOn(cy, 'width').mockReturnValue(width);
  vi.spyOn(cy, 'height').mockReturnValue(HEIGHT);
}
const node = (id: string) => cy.getElementById(id);
const box = () => cy.elements().boundingBox();
/** 폭 w 에 전체를 맞췄을 때의 배율 */
const fitted = (w: number) => Math.min((w - 2 * PAD) / box().w, (HEIGHT - 2 * PAD) / box().h);
/** eles 가운데가 화면의 어디에 놓였는지 */
const center = () => {
  const b = box();
  return {
    x: cy.pan().x + (cy.zoom() * (b.x1 + b.x2)) / 2,
    y: cy.pan().y + (cy.zoom() * (b.y1 + b.y2)) / 2,
  };
};

describe('fitBesidePanel', () => {
  it('전체를 맞춘 배율이 읽히는 배율 이상이면 cy.fit 과 같다', () => {
    make(600, { a: [0, 0], b: [300, 100] });
    cy.fit(cy.elements(), PAD);
    const zoom = cy.zoom();
    const pan = { ...cy.pan() };
    cy.viewport({ zoom: 0.3, pan: { x: 1, y: 2 } });

    fitBesidePanel(cy, cy.elements(), PAD, 320, null);
    expect(cy.zoom()).toBeCloseTo(zoom);
    expect(cy.pan().x).toBeCloseTo(pan.x);
    expect(cy.pan().y).toBeCloseTo(pan.y);
  });

  // 폭 800px 그래프를 480px 캔버스(+패널 320px)에 맞추는 상황 — 좁은 폭 0.5, 패널 없는 폭 0.9.
  const WIDE: Record<string, [number, number]> = { left: [0, 0], mid: [350, 100], right: [700, 40] };

  it('패널 때문에 좁아진 폭에서는 읽히는 배율까지만 줄인다', () => {
    make(480, WIDE);
    expect(fitted(480)).toBeLessThan(READABLE_ZOOM);
    expect(fitted(800)).toBeGreaterThan(READABLE_ZOOM);
    fitBesidePanel(cy, cy.elements(), PAD, 320, null);
    expect(cy.zoom()).toBe(READABLE_ZOOM);
  });

  it('패널이 없어도 읽히는 배율보다 작으면 그 배율보다 더 줄이지 않는다', () => {
    make(480, { a: [0, 0], b: [1500, 100] });
    expect(fitted(800)).toBeLessThan(READABLE_ZOOM);
    fitBesidePanel(cy, cy.elements(), PAD, 320, null);
    expect(cy.zoom()).toBeCloseTo(fitted(800));
  });

  it('node 가 null 이면 eles 가운데가 캔버스 가운데다', () => {
    make(480, WIDE);
    fitBesidePanel(cy, cy.elements(), PAD, 320, null);
    expect(Math.abs(center().x - 240)).toBeLessThan(0.5);
    expect(Math.abs(center().y - HEIGHT / 2)).toBeLessThan(0.5);
  });

  it.each(['left', 'right'])('가장 끝(%s) 노드를 고르면 그 상자가 다 보인다', (id) => {
    make(480, WIDE);
    fitBesidePanel(cy, cy.elements(), PAD, 320, node(id));
    const b = node(id).renderedBoundingBox();
    // 여백 안까지 들여온다(부동소수 오차만 봐준다)
    expect(b.x1).toBeGreaterThanOrEqual(PAD - 1e-6);
    expect(b.x2).toBeLessThanOrEqual(cy.width() - PAD + 1e-6);
    // 세로는 그대로 eles 가운데다
    expect(center().y).toBeCloseTo(HEIGHT / 2);
  });

  it('캔버스보다 넓게 벌어진 관계는 한쪽 끝 타입이 다 보이게 맞춘다', () => {
    make(480, WIDE); // 읽히는 배율에서 양 끝 사이가 약 670px 이다
    fitBesidePanel(cy, cy.elements(), PAD, 320, node('left').union(node('right')));
    expect(shownEnds(['left', 'right'])).toHaveLength(1);
  });

  // 여백은 못 지켜도 도식이 캔버스 폭 안에 다 드는 상황 — 밀면 반대쪽 끝이 잘린다(WD-1961).
  const FITS: Record<string, [number, number]> = { left: [0, 0], right: [430, 40] };

  it.each([
    ['여백을 침범하는', () => 480],
    ['캔버스 폭에 꼭 맞는', () => box().w * READABLE_ZOOM],
  ] as [string, () => number][])('%s 도식은 끝 타입을 골라도 그쪽으로 밀지 않는다', (_, widthOf) => {
    make(480, FITS);
    const width = widthOf();
    vi.spyOn(cy, 'width').mockReturnValue(width);
    // 전제: 읽히는 배율에서 도식이 여백 안보다는 넓고 캔버스 폭 안에는 든다
    expect(box().w * READABLE_ZOOM).toBeGreaterThan(width - 2 * PAD);
    expect(box().w * READABLE_ZOOM).toBeLessThanOrEqual(width);
    fitBesidePanel(cy, cy.elements(), PAD, 320, null);
    const centered = cy.pan().x;
    for (const id of ['left', 'right']) {
      fitBesidePanel(cy, cy.elements(), PAD, 320, node(id));
      expect(cy.zoom()).toBe(READABLE_ZOOM);
      expect(cy.pan().x).toBeCloseTo(centered);
    }
  });

  it('이미 다 보이는 node 는 가운데 맞춤을 흔들지 않는다', () => {
    make(480, WIDE);
    fitBesidePanel(cy, cy.elements(), PAD, 320, node('mid'));
    expect(center().x).toBeCloseTo(240);
  });
});

/** 캔버스 안에 온전히 보이는 노드 */
const shownEnds = (ids: string[]) =>
  ids.filter((id) => {
    const b = node(id).renderedBoundingBox();
    return b.x1 >= 0 && b.y1 >= 0 && b.x2 <= cy.width() && b.y2 <= cy.height();
  });

describe('panIntoView', () => {
  beforeEach(() => {
    make(800, { inside: [400, 300], right: [900, 300], corner: [-50, -30] });
    cy.viewport({ zoom: 1, pan: { x: 0, y: 0 } });
  });
  /** 돌려받은 끝 위치를 적용했을 때의 노드 상자 */
  const after = (id: string, pan: cytoscape.Position) => {
    cy.stop(true);
    cy.pan(pan);
    return node(id).renderedBoundingBox();
  };

  it('다 보이면 null 이고 화면이 그대로다', () => {
    const animate = vi.spyOn(cy, 'animate');
    expect(panIntoView(cy, node('inside'), PAD)).toBeNull();
    expect(animate).not.toHaveBeenCalled();
    expect(cy.pan()).toEqual({ x: 0, y: 0 });
  });

  it('오른쪽 밖 노드는 가로로만 옮긴다', () => {
    const animate = vi.spyOn(cy, 'animate').mockReturnValue(cy);
    const pan = panIntoView(cy, node('right'), PAD)!;
    expect(animate).toHaveBeenCalledWith({ panBy: pan }, { duration: 300 });
    expect(pan.y).toBe(0);
    const b = after('right', pan);
    expect(b.x1).toBeGreaterThanOrEqual(PAD);
    expect(b.x2).toBeCloseTo(800 - PAD); // 필요한 만큼만 옮긴다
    expect(cy.zoom()).toBe(1);
  });

  it('왼쪽 위 밖 노드는 두 축 모두 들여온다', () => {
    vi.spyOn(cy, 'animate').mockReturnValue(cy);
    const b = after('corner', panIntoView(cy, node('corner'), PAD)!);
    expect(b.x1).toBeCloseTo(PAD);
    expect(b.y1).toBeCloseTo(PAD);
  });

  it.each([
    // [왼쪽 끝, 오른쪽 끝, 덜 움직여 보일 끝]
    ['가로로 벌어지고 왼쪽 끝이 가까운', [-200, 300], [1500, 300], 'a'],
    ['가로로 벌어지고 오른쪽 끝이 가까운', [-900, 300], [900, 300], 'b'],
    ['두 축 모두 벌어진', [-200, -100], [1500, 900], 'a'],
  ] as [string, [number, number], [number, number], string][])(
    '%s 관계는 가까운 끝 타입 하나가 온전히 보인다',
    (_, a, b, near) => {
      make(800, { a, b });
      cy.viewport({ zoom: 1, pan: { x: 0, y: 0 } });
      expect(shownEnds(['a', 'b'])).toEqual([]);
      vi.spyOn(cy, 'animate').mockReturnValue(cy);
      cy.pan(panIntoView(cy, cy.elements(), PAD)!);
      expect(shownEnds(['a', 'b'])).toEqual([near]);
    },
  );

  it('넓게 벌어진 관계라도 한쪽 끝이 이미 보이면 옮기지 않는다', () => {
    expect(panIntoView(cy, node('inside').union(cy.add({ data: { id: 'far' }, position: { x: 2000, y: 300 } })), PAD)).toBeNull();
  });

  it('상자가 여백 안 자리보다 크면 그 축의 가운데에 둔다', () => {
    vi.spyOn(cy, 'animate').mockReturnValue(cy);
    vi.spyOn(cy, 'width').mockReturnValue(120); // 상자 폭 100 > 120 − 2·40
    const b = after('right', panIntoView(cy, node('right'), PAD)!);
    expect((b.x1 + b.x2) / 2).toBeCloseTo(60);
  });
});

describe('dockedPanelWidth', () => {
  /** 캔버스 영역 > 칸 > container 구조에서 영역·칸의 폭만 정해 준다. */
  function setup(areaWidth: number, columnWidth: number) {
    const area = document.createElement('div');
    area.className = 'group/kg-canvas';
    const column = area.appendChild(document.createElement('div'));
    const container = column.appendChild(document.createElement('div')).appendChild(document.createElement('div'));
    document.body.replaceChildren(area);
    vi.spyOn(area, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, areaWidth, 600));
    vi.spyOn(column, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, columnWidth, 600));
    return container;
  }

  it('영역 폭에서 container 를 품은 직계 칸의 폭을 뺀다', () => {
    expect(dockedPanelWidth(setup(800, 480))).toBe(320);
  });
  it('캔버스 영역이 없거나 container 가 없으면 0', () => {
    const orphan = document.body.appendChild(document.createElement('div'));
    expect(dockedPanelWidth(orphan)).toBe(0);
    expect(dockedPanelWidth(null)).toBe(0);
  });
  it('칸 폭이 0(숨김)이면 0', () => {
    expect(dockedPanelWidth(setup(800, 0))).toBe(0);
  });
  it('1px 미만 차이는 0', () => {
    expect(dockedPanelWidth(setup(800, 799.6))).toBe(0);
  });
});
