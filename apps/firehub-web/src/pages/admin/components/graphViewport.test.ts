// 그래프 뷰포트 도우미 단위 시험 — 실제 headless cytoscape 로 배율·이동·맞춤을 검증한다.
import cytoscape from 'cytoscape';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  canZoom,
  fitVisible,
  isEditableTarget,
  panByFraction,
  viewportKeyAction,
  zoomByStep,
} from './graphViewport';

let cy: cytoscape.Core;

beforeEach(() => {
  cy = cytoscape({
    headless: true,
    minZoom: 0.2,
    maxZoom: 2.5,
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

describe('isEditableTarget', () => {
  it('입력 요소 안이면 true', () => {
    const input = document.createElement('input');
    const ta = document.createElement('textarea');
    const ce = document.createElement('div');
    ce.setAttribute('contenteditable', 'true');
    const inner = document.createElement('span');
    ce.appendChild(inner);
    expect(isEditableTarget(input)).toBe(true);
    expect(isEditableTarget(ta)).toBe(true);
    expect(isEditableTarget(inner)).toBe(true);
  });
  it('일반 요소·null 은 false', () => {
    expect(isEditableTarget(document.createElement('div'))).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });
});
