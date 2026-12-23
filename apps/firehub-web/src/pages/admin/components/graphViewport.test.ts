// 그래프 뷰포트 도우미 단위 시험 — 실제 headless cytoscape 로 배율·이동·맞춤을 검증한다.
import cytoscape from 'cytoscape';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  canZoom,
  fitVisible,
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
