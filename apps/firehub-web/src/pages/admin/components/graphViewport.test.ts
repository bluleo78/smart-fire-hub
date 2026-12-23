// 그래프 뷰포트 도우미 단위 시험 — 실제 headless cytoscape 로 배율·이동·맞춤을 검증한다.
import cytoscape from 'cytoscape';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  canZoom,
  createHideAwareResize,
  fitVisible,
  hasMissedFit,
  panAboveSheet,
  panByFraction,
  sheetCoveredHeight,
  viewportKeyAction,
  zoomByStep,
} from './graphViewport';

let cy: cytoscape.Core;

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

// 상세 시트가 캔버스(800×600) 아래 390px 을 덮은 상태 — 보이는 영역은 위쪽 210px 이다.
describe('상세 시트가 떠 있을 때 (WD-1763)', () => {
  const FREE = 210;
  let container: HTMLElement;
  let sheet: HTMLElement;
  beforeEach(() => {
    const area = document.createElement('div');
    area.className = 'group/kg-canvas';
    container = area.appendChild(document.createElement('div'));
    sheet = area.appendChild(document.createElement('aside'));
    document.body.replaceChildren(area);
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 800, 600));
    vi.spyOn(sheet, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, FREE, 800, 390));
    vi.spyOn(cy, 'container').mockReturnValue(container);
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
