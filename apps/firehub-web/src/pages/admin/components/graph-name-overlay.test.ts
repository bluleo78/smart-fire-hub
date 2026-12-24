import cytoscape from 'cytoscape';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { overlaps } from './graph-name-layout';
import { createNameOverlay, type NameOverlay, type NameOverlayState, NAMES_SCRATCH } from './graph-name-overlay';

const WIDTH = 800;
const HEIGHT = 600;
const COLORS = { label: '#111111', muted: '#666666', bg: '#ffffff' };

/** 글자마다 폭 6px 로 재는 가짜 2d 컨텍스트 — 그린 글자와 그때의 글꼴·색·불투명도를 남긴다 */
function fakeContext() {
  const texts: { text: string; font: string; color: string }[] = [];
  const rects: { alpha: number; color: string }[] = [];
  const ctx = {
    font: '',
    fillStyle: '',
    globalAlpha: 1,
    textAlign: '',
    textBaseline: '',
    measureText: (s: string) => ({ width: Array.from(s).length * 6 }),
    setTransform: vi.fn(),
    clearRect: vi.fn(() => {
      texts.length = 0;
      rects.length = 0;
    }),
    fillRect: () => rects.push({ alpha: ctx.globalAlpha, color: ctx.fillStyle }),
    fillText: (text: string) => texts.push({ text, font: ctx.font, color: ctx.fillStyle }),
  };
  return { ctx, texts, rects };
}

describe('createNameOverlay (WD-1826)', () => {
  let cy: cytoscape.Core;
  let canvas: HTMLCanvasElement;
  let fake: ReturnType<typeof fakeContext>;
  let overlay: NameOverlay;
  let onActiveChange: ReturnType<typeof vi.fn<(active: boolean) => void>>;

  const state = () => cy.scratch(NAMES_SCRATCH) as NameOverlayState;
  const nameOf = (id: string) => state().names.find((n) => n.id === id);
  const ids = () => state().names.map((n) => n.id).sort();
  const settle = () => vi.advanceTimersByTime(100);

  /** 실제 headless cytoscape 위에 이름 층을 만들고, 첫 고르기까지 끝낸다 */
  function setup(elements: cytoscape.ElementDefinition[], zoom = 0.5) {
    cy = cytoscape({
      headless: true,
      styleEnabled: true,
      layout: { name: 'preset' },
      style: [
        { selector: 'node', style: { width: 34, height: 34 } },
        { selector: '.gone', style: { display: 'none' } },
      ],
    });
    cy.width = () => WIDTH;
    cy.height = () => HEIGHT;
    canvas = document.createElement('canvas');
    canvas.getContext = (() => fake.ctx) as never;
    overlay = createNameOverlay(cy, canvas, { hiddenClasses: ['gone'], colors: COLORS, onActiveChange });
    cy.viewport({ zoom, pan: { x: 0, y: 0 } });
    cy.add(elements);
    settle();
  }
  const node = (id: string, label: string, x: number, y: number, data = {}): cytoscape.ElementDefinition => ({
    data: { id, label, ...data },
    position: { x, y },
  });
  const edge = (id: string, source: string, target: string, label: string): cytoscape.ElementDefinition => ({
    data: { id, source, target, label },
  });
  /** InstanceGraph 의 강조 처리(클래스)와 같은 순서로 가리킨다 */
  const hover = (id: string) => {
    cy.getElementById(id).addClass('spotlight');
    cy.getElementById(id).emit('mouseover');
    cy.emit('render');
  };
  const leave = (id: string) => {
    cy.elements().removeClass('spotlight');
    cy.getElementById(id).emit('mouseout');
    cy.emit('render');
  };

  beforeEach(() => {
    vi.useFakeTimers();
    fake = fakeContext();
    onActiveChange = vi.fn<(active: boolean) => void>();
  });
  afterEach(() => {
    overlay.destroy();
    if (!cy.destroyed()) cy.destroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('배율 0.5 에서 노드 이름을 11px 로 그린다', () => {
    setup([node('a', '노드 하나', 400, 400)]);
    expect(nameOf('a')).toMatchObject({ kind: 'node', hovered: false, text: '노드 하나', fontPx: 11 });
    expect(fake.texts).toEqual([{ text: '노드 하나', font: expect.stringMatching(/^500 11px /), color: COLORS.label }]);
    expect(fake.rects).toEqual([{ alpha: 0.85, color: COLORS.bg }]);
    expect(onActiveChange).not.toHaveBeenCalled();
  });

  it('긴 이름은 폭 100px 안에서 말줄임한다', () => {
    setup([node('a', '가'.repeat(40), 400, 400)]);
    const { box, text } = nameOf('a')!;
    expect(text).toMatch(/^가+…$/);
    expect(box.x2 - box.x1).toBeLessThanOrEqual(100);
    expect(box.x2 - box.x1).toBeGreaterThan(90);
  });

  it('빈 이름은 가리켜도 상자를 그리지 않는다', () => {
    setup([node('a', '', 400, 400), node('b', '  ', 800, 400)]);
    expect(state().names).toEqual([]);
    hover('a');
    expect(state().names).toEqual([]);
    expect(fake.rects).toEqual([]);
  });

  it('확대·축소 이벤트가 이어지면 멈춘 뒤 한 번만 고른다', () => {
    setup([node('a', '하나', 400, 400)]);
    const before = state().computes;
    for (let i = 0; i < 10; i += 1) {
      cy.zoom(0.5 + i * 0.01);
      cy.emit('render');
      vi.advanceTimersByTime(20);
    }
    expect(state().computes).toBe(before);
    vi.advanceTimersByTime(500);
    expect(state().computes).toBe(before + 1);
  });

  it('화면을 옮기는 동안에는 다시 고르지 않는다', () => {
    setup([node('a', '하나', 400, 400), node('far', '화면 밖', 4000, 400)]);
    const before = state().computes;
    const box = { ...nameOf('a')!.box };
    for (let i = 0; i < 10; i += 1) {
      cy.panBy({ x: 5, y: -3 });
      cy.emit('render');
    }
    vi.advanceTimersByTime(500);
    expect(state().computes).toBe(before);
    const moved = nameOf('a')!.box;
    expect(moved.x1).toBeCloseTo(box.x1 + 50);
    expect(moved.y1).toBeCloseTo(box.y1 - 30);
    // 화면 밖 이름은 그리지 않지만 골라 두어, 옮겨 들어오면 다시 고르지 않고 바로 보인다
    expect(fake.texts.map((t) => t.text)).toEqual(['하나']);
    cy.panBy({ x: -1700, y: 0 });
    cy.emit('render');
    expect(fake.texts.map((t) => t.text)).toEqual(['화면 밖']);
    expect(state().computes).toBe(before);
  });

  it('가리키거나 떼면 바로 한 번만 고르고, 멈춘 뒤 같은 계산을 되풀이하지 않는다', () => {
    setup([node('a', '하나', 400, 400), node('b', '둘', 800, 400)]);
    const before = state().computes;
    hover('a');
    vi.advanceTimersByTime(500);
    expect(state().computes).toBe(before + 1);
    leave('a');
    vi.advanceTimersByTime(500);
    expect(state().computes).toBe(before + 2);
    // 가리킨 뒤에 일어난 변화는 건너뛰지 않는다
    hover('a');
    cy.zoom(0.7);
    vi.advanceTimersByTime(500);
    expect(state().computes).toBe(before + 4);
  });

  it('확대하는 동안에도 이름이 커진 노드에 겹치지 않는다', () => {
    setup([node('a', '하나', 400, 400)]);
    const gap = () => nameOf('a')!.box.y1 - cy.getElementById('a').renderedPosition().y - (34 / 2) * cy.zoom();
    const before = gap();
    cy.zoom(0.9);
    cy.emit('render');
    expect(gap()).toBeCloseTo(before);
  });

  it('배율이 1 이상이 되면 비우고 onActiveChange(false), 다시 줄이면 true', () => {
    setup([node('a', '하나', 400, 400)]);
    cy.zoom(1);
    settle();
    expect(onActiveChange.mock.calls).toEqual([[false]]);
    expect(state()).toMatchObject({ active: false, names: [] });
    cy.emit('render');
    expect(fake.texts).toEqual([]);
    cy.zoom(0.8);
    settle();
    expect(onActiveChange.mock.calls).toEqual([[false], [true]]);
    expect(state().active).toBe(true);
    expect(fake.texts).toHaveLength(1);
  });

  it('보이는 노드가 없는 동안(배치 대기)에는 배율이 1 이어도 상태를 바꾸지 않는다', () => {
    setup([{ ...node('a', '하나', 400, 400), classes: 'gone' }], 1);
    expect(onActiveChange).not.toHaveBeenCalled();
    cy.getElementById('a').removeClass('gone');
    settle();
    expect(onActiveChange.mock.calls).toEqual([[false]]);
  });

  it('가리키면 숨은 이름이 말줄임 없이 뜨고, 떼면 원래 이름들로 돌아온다', () => {
    const long = '가나다라마바사아자차'.repeat(4); // 40자
    // b 는 a 와 거의 같은 자리라 이름이 겹쳐 숨는다. c 는 이어지지 않은 노드다
    setup([node('a', '하나', 400, 400), node('b', long, 404, 402), node('c', '셋', 1000, 800)]);
    expect(ids()).toEqual(['a', 'c']);
    hover('b');
    const name = nameOf('b')!;
    expect(name).toMatchObject({ hovered: true, text: long, fontPx: 11 });
    expect(name.lines.join('')).toBe(long);
    expect(ids()).toEqual(['b']);
    expect(fake.texts.every((t) => /^700 11px /.test(t.font))).toBe(true);
    expect(fake.rects).toEqual([{ alpha: 1, color: COLORS.bg }]);
    leave('b');
    expect(ids()).toEqual(['a', 'c']);
  });

  it('가리킨 동안에는 이어진 노드와 고른 노드의 이름만 함께 보인다', () => {
    setup([
      node('a', '가리킴', 200, 200),
      node('b', '이어짐', 600, 200),
      node('c', '고름', 200, 800),
      node('d', '무관', 1000, 800),
      edge('ab', 'a', 'b', '관계'),
    ]);
    cy.getElementById('c').select();
    hover('a');
    expect(ids()).toEqual(['a', 'ab', 'b', 'c']);
  });

  it('강조 클래스만 떼도(캔버스를 벗어남) 다음 그리기에서 이름이 돌아온다', () => {
    setup([node('a', '하나', 400, 400), node('b', '둘', 1000, 400)]);
    hover('a');
    settle();
    expect(ids()).toEqual(['a']);
    cy.elements().removeClass('spotlight');
    cy.emit('render');
    expect(ids()).toEqual(['a', 'b']);
  });

  it('가리킨 채 화면을 옮기면 멈춘 뒤 한 번 다시 골라 이름을 화면 안에 둔다', () => {
    setup([node('a', '가'.repeat(30), 800, 600)]);
    hover('a');
    settle();
    const before = state().computes;
    for (let i = 0; i < 5; i += 1) {
      cy.panBy({ x: 70, y: 55 }); // 노드가 오른쪽 아래 구석(750, 575)으로 간다
      cy.emit('render');
      vi.advanceTimersByTime(20);
    }
    expect(state().computes).toBe(before);
    expect(nameOf('a')!.box.x2).toBeGreaterThan(WIDTH); // 옮기는 동안에는 노드를 따라 나가 있다
    vi.advanceTimersByTime(500);
    expect(state().computes).toBe(before + 1);
    const { box } = nameOf('a')!;
    expect(box.x1).toBeGreaterThanOrEqual(0);
    expect(box.y1).toBeGreaterThanOrEqual(0);
    expect(box.x2).toBeLessThanOrEqual(WIDTH);
    expect(box.y2).toBeLessThanOrEqual(HEIGHT);
  });

  it('자리가 겹치면 관계가 많은 노드보다 묶음 이름이 먼저다', () => {
    setup([
      node('plain', '노드', 400, 400),
      node('group', '묶음', 404, 402, { isGroup: true }),
      node('far', '멀리', 1200, 1000),
      edge('e', 'plain', 'far', 'r'),
    ]);
    expect(ids()).toEqual(['far', 'group']);
  });

  it('가리킨 동안에는 고른 노드 → 이어진 노드 순이고, 이어진 노드끼리는 묶음이어도 관계 수로 가린다', () => {
    setup([
      node('h', '가리킴', 200, 200),
      node('plain', '이어짐', 1000, 200),
      node('group', '묶음', 1004, 202, { isGroup: true }),
      node('x', '무관', 200, 1000),
      node('picked', '고름', 1000, 206),
      edge('e1', 'h', 'plain', ''),
      edge('e2', 'h', 'group', ''),
      edge('e3', 'plain', 'x', ''),
    ]);
    hover('h');
    expect(ids()).toEqual(['h', 'plain']);
    cy.getElementById('picked').select();
    cy.emit('render');
    expect(ids()).toEqual(['h', 'picked']);
  });

  it('가리킨 이름은 이어진 노드의 원을 가리지 않는 쪽에 놓인다', () => {
    // b 는 a 바로 아래(화면 22px)라, 이름을 아래에 두면 b 를 덮는다
    setup([node('a', '가리킴', 800, 600), node('b', '이어짐', 800, 644), edge('ab', 'a', 'b', '')]);
    hover('a');
    expect(nameOf('a')!.box.y2).toBeLessThan(cy.getElementById('a').renderedPosition().y);
  });

  it('관계 이름은 가리킨 노드와 이어진 노드의 원을 덮지 않는다', () => {
    setup([node('a', 'A', 800, 600), node('b', 'B', 920, 600), edge('ab', 'a', 'b', '원인')]);
    hover('a');
    expect(nameOf('ab')).toBeDefined();
    leave('a');
    cy.getElementById('b').position({ x: 860, y: 600 }); // 두 원 사이가 이름보다 좁다
    hover('a');
    expect(nameOf('ab')).toBeUndefined();
  });

  it('상세 시트가 아래를 가리면 가린 높이만큼 위쪽 영역 안에 가리킨 이름을 둔다', () => {
    setup([node('a', '하나', 800, 400)]); // 화면 y 200
    hover('a');
    const center = cy.getElementById('a').renderedPosition().y;
    expect(nameOf('a')!.box.y1).toBeGreaterThan(center);
    leave('a');
    const area = document.createElement('div');
    area.className = 'group/kg-canvas';
    const container = area.appendChild(document.createElement('div'));
    const sheet = area.appendChild(document.createElement('aside'));
    container.getBoundingClientRect = () => new DOMRect(0, 0, WIDTH, HEIGHT);
    sheet.getBoundingClientRect = () => new DOMRect(0, 210, WIDTH, HEIGHT - 210);
    cy.container = () => container;
    hover('a');
    expect(nameOf('a')!.box.y2).toBeLessThan(center);
  });

  it('200자 이름은 240px 안에서 줄바꿈해 글자가 빠지지 않는다', () => {
    const words = ('가나다라마 바사아 ' + '긴'.repeat(60) + ' ').repeat(3).slice(0, 200);
    setup([node('a', words, 800, 400)]);
    hover('a');
    const { lines, box } = nameOf('a')!;
    expect(lines.length).toBeGreaterThan(1);
    expect(box.x2 - box.x1).toBeLessThanOrEqual(240);
    expect(lines.join('').replace(/\s/g, '')).toBe(words.replace(/\s/g, ''));
    // 맨 아래 노드여도 화면 안에 들어온다
    leave('a');
    cy.getElementById('a').position({ x: 800, y: 1190 });
    hover('a');
    expect(nameOf('a')!.box.y2).toBeLessThanOrEqual(HEIGHT);
    expect(nameOf('a')!.box.y1).toBeGreaterThanOrEqual(0);
  });

  it('0.9 미만에서는 관계 이름이 없고, 가리킨 노드의 관계 이름만 10px 로 나온다', () => {
    setup([
      node('a', 'A', 200, 200),
      node('b', 'B', 800, 200),
      node('c', 'C', 200, 1000),
      node('d', 'D', 800, 1000),
      edge('ab', 'a', 'b', '원인'),
      edge('cd', 'c', 'd', '결과'),
    ]);
    expect(state().names.filter((n) => n.kind === 'edge')).toEqual([]);
    hover('a');
    expect(state().names.filter((n) => n.kind === 'edge')).toMatchObject([{ id: 'ab', text: '원인', fontPx: 10 }]);
    expect(fake.texts.find((t) => t.text === '원인')).toMatchObject({
      font: expect.stringMatching(/^400 10px /),
      color: COLORS.muted,
    });
  });

  it('0.95 에서는 관계 이름이 나온다', () => {
    setup([node('a', 'A', 100, 100), node('b', 'B', 500, 100), edge('ab', 'a', 'b', '원인')], 0.95);
    const { box } = nameOf('ab')!;
    expect((box.x1 + box.x2) / 2).toBeCloseTo(300 * 0.95);
    expect((box.y1 + box.y2) / 2).toBeCloseTo(100 * 0.95);
  });

  it('가리킨 노드가 없어도 관계 이름은 상관없는 노드를 덮지 않고, 펼친 상자 안에서는 나온다', () => {
    setup(
      [
        { data: { id: 'box', label: '상자', isGroup: true } },
        node('a', 'A', 100, 100, { parent: 'box' }),
        node('b', 'B', 500, 100, { parent: 'box' }),
        node('other', '', 300, 400), // 이름이 없어, 겹치는 것은 노드의 원뿐이다
        edge('ab', 'a', 'b', '원인'),
      ],
      0.95,
    );
    expect(nameOf('ab')).toBeDefined();
    cy.getElementById('other').position({ x: 300, y: 100 }); // 관계 가운데
    settle();
    expect(nameOf('ab')).toBeUndefined();
  });

  it('필터로 숨긴 노드는 후보·관계 수에서 빠진다', () => {
    // a·b 는 이름이 겹친다. a 는 관계가 둘이지만 상대가 숨으면 0 이 되어 관계 하나인 b 가 이긴다
    setup([
      node('a', '가', 400, 400),
      node('b', '나', 404, 402),
      node('c', '다', 1000, 100),
      node('h1', '숨음1', 100, 900),
      node('h2', '숨음2', 600, 900),
      edge('e1', 'a', 'h1', 'r'),
      edge('e2', 'a', 'h2', 'r'),
      edge('e3', 'b', 'c', 'r'),
    ]);
    expect(ids()).toEqual(['a', 'c', 'h1', 'h2']);
    cy.$('#h1, #h2').addClass('gone');
    cy.emit('render'); // 다시 고르기 전이라도 숨은 노드의 이름은 곧바로 사라진다
    expect(ids()).toEqual(['a', 'c']);
    settle();
    expect(ids()).toEqual(['b', 'c']);
  });

  it('가리킨 노드가 필터로 숨으면 이름표도 사라진다', () => {
    setup([node('a', '하나', 400, 400), node('b', '둘', 1000, 400)]);
    hover('a');
    expect(ids()).toEqual(['a']);
    // 숨은 노드는 mouseout 을 받지 못한다 — 강조 클래스가 남아 있어도 이름표를 띄우지 않는다
    cy.getElementById('a').addClass('gone');
    cy.emit('render');
    expect(fake.texts).toEqual([]);
    settle();
    expect(ids()).toEqual(['b']);
  });

  it('그래프에서 지운 노드의 이름은 다음 그리기에서 사라진다', () => {
    setup([node('a', '하나', 400, 400)]);
    hover('a');
    cy.getElementById('a').remove();
    cy.emit('render');
    expect(state().names).toEqual([]);
    expect(fake.texts).toEqual([]);
  });

  it('펼친 상자 제목은 12px 로 위에, 접힌 묶음 이름은 11px', () => {
    setup([
      { data: { id: 'box', label: '펼침 (1)', isGroup: true } },
      node('child', '자식', 400, 400, { parent: 'box' }),
      node('bundle', '접힘 (3)', 1000, 400, { isGroup: true }),
    ]);
    const title = nameOf('box')!;
    expect(title.fontPx).toBe(12);
    expect(title.box.y2).toBeLessThan(cy.getElementById('child').renderedPosition().y);
    expect(fake.texts.find((t) => t.text === '펼침 (1)')?.font).toMatch(/^700 12px /);
    expect(nameOf('bundle')).toMatchObject({ fontPx: 11 });
    expect(nameOf('bundle')!.box.y1).toBeGreaterThan(cy.getElementById('bundle').renderedPosition().y);
  });

  it('펼친 상자 안의 노드를 끌어 상자가 커지는 동안에도 제목이 상자 위 가장자리에 붙어 있다', () => {
    setup([
      node('box', '펼친 묶음', 0, 0),
      { ...node('a', '하나', 400, 400), data: { id: 'a', label: '하나', parent: 'box' } },
      { ...node('b', '둘', 700, 400), data: { id: 'b', label: '둘', parent: 'box' } },
    ]);
    const box = cy.getElementById('box');
    /** 제목 아래 변에서 상자 위 변까지 */
    const gap = () => box.renderedPosition().y - box.renderedOuterHeight() / 2 - nameOf('box')!.box.y2;
    const before = gap();
    const height = box.outerHeight();
    const computes = state().computes;
    cy.getElementById('a').position({ x: 400, y: 700 });
    cy.emit('render');
    expect(box.outerHeight()).toBeGreaterThan(height + 200); // 전제 — 상자가 실제로 커졌다
    expect(state().computes).toBe(computes); // 다시 고르기 전, 옮겨 그리기만 한 상태다
    expect(gap()).toBeCloseTo(before);
  });

  it('이름끼리 겹치지 않는다', () => {
    setup(Array.from({ length: 60 }, (_, i) => node(`n${i}`, `노드 이름 ${i}`, (i % 10) * 60, Math.floor(i / 10) * 50)));
    const { names } = state();
    expect(names.length).toBeGreaterThan(1);
    expect(names.length).toBeLessThan(60);
    names.forEach((a, i) => names.slice(i + 1).forEach((b) => expect(overlaps(a.box, b.box)).toBe(false)));
  });

  it('devicePixelRatio 2 면 canvas 크기가 두 배이고, 캔버스 크기가 바뀌면 따라간다', () => {
    vi.stubGlobal('devicePixelRatio', 2);
    setup([node('a', '하나', 400, 400)]);
    expect([canvas.width, canvas.height]).toEqual([WIDTH * 2, HEIGHT * 2]);
    expect(fake.ctx.setTransform).toHaveBeenLastCalledWith(2, 0, 0, 2, 0, 0);
    cy.width = () => 500; // 상세 패널이 열려 좁아진 경우
    cy.emit('resize render');
    expect([canvas.width, canvas.height]).toEqual([1000, HEIGHT * 2]);
  });

  it('색을 바꾸면 다시 고르지 않고 새 색으로 그린다', () => {
    setup([node('a', '하나', 400, 400)]);
    const before = state().computes;
    overlay.setColors({ label: '#eeeeee', muted: '#999999', bg: '#000000' });
    expect(fake.texts[0].color).toBe('#eeeeee');
    expect(fake.rects[0].color).toBe('#000000');
    expect(state().computes).toBe(before);
  });

  it('destroy 뒤에는 남은 타이머가 cy 를 건드리지 않는다', () => {
    setup([node('a', '하나', 400, 400)]);
    const before = state();
    const { computes } = before;
    cy.zoom(0.6);
    const timers = vi.getTimerCount();
    overlay.destroy();
    expect(vi.getTimerCount()).toBe(timers - 1); // 남는 것은 cytoscape 자신의 그리기 루프뿐이다
    vi.advanceTimersByTime(500);
    cy.zoom(0.7); // 리스너도 떨어졌다
    cy.emit('render');
    vi.advanceTimersByTime(500);
    expect(before.computes).toBe(computes);
    // cy 가 먼저 파기됐어도 정리가 던지지 않는다
    cy.destroy();
    expect(() => overlay.destroy()).not.toThrow();
  });

  it('2d 컨텍스트를 못 얻으면 이름을 cytoscape 에 돌려주고 아무 일도 하지 않는다', () => {
    fake = { ...fake, ctx: null as never };
    setup([node('a', '하나', 400, 400)]);
    expect(onActiveChange.mock.calls).toEqual([[false]]);
    expect(cy.scratch(NAMES_SCRATCH)).toBeUndefined();
    expect(() => overlay.setColors(COLORS)).not.toThrow();
  });
});
