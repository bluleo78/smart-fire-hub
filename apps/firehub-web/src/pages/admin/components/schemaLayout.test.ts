import { describe, expect, it } from 'vitest';

import { overlaps } from './graph-name-layout';
import { computeSchemaBreadthfirst, LAYOUT_SPACING, type LayoutNode } from './schemaBreadthfirst';
import { computeSchemaLayout } from './schemaLayout';

type Edge = { source: string; target: string };
type Positions = Map<string, { x: number; y: number }>;

/** 기대값은 구현과 따로 계산한다 — 읽히는 배율(10/12), 여백 40, 캔버스 872×756, 옆 패널 320. */
const READABLE = 10 / 12;
const PADDING = 40;
const WIDE = { width: 872, height: 756, docked: 0 };
const DOCKED = { width: 552, height: 756, docked: 320 };
const EXTENT = { x1: 0, y1: 0, w: 872, h: 756 };

/** id 가 '1'..'n' 인 타입 n개. 다른 노드에서 들어오는 엣지가 없으면 시작점이다(자기 관계는 세지 않는다). */
function types(n: number, boxW = 62, boxH = 35, edges: Edge[] = []): LayoutNode[] {
  return Array.from({ length: n }, (_, i) => {
    const id = String(i + 1);
    const isRoot = !edges.some((e) => e.target === id && e.source !== id);
    return { id, w: boxW, h: boxH, boxW, boxH, isRoot };
  });
}

const TREE: Edge[] = [['1', '2'], ['1', '3'], ['2', '4'], ['3', '5'], ['3', '6']].map(([source, target]) => ({ source, target }));
/** '1' 아래에 자식 n개 */
const star = (n: number): Edge[] => Array.from({ length: n }, (_, i) => ({ source: '1', target: String(i + 2) }));

/** 위 줄부터, 줄 안에서는 왼쪽부터의 id 목록. */
function rowsOf(positions: Positions): string[][] {
  const byY = new Map<number, [string, number][]>();
  for (const [id, { x, y }] of positions) {
    const key = Math.round(y * 1000);
    byY.set(key, [...(byY.get(key) ?? []), [id, x]]);
  }
  return [...byY.keys()].sort((a, b) => a - b).map((y) => byY.get(y)!.sort((a, b) => a[1] - b[1]).map(([id]) => id));
}

/** 간격 배율(중심 거리에만 곱해진다) 뒤 노드 크기까지 넣은 전체 상자. */
function bounds(positions: Positions, nodes: LayoutNode[]) {
  const xs = nodes.flatMap((n) => [-1, 1].map((s) => positions.get(n.id)!.x * LAYOUT_SPACING + (s * n.boxW) / 2));
  const ys = nodes.flatMap((n) => [-1, 1].map((s) => positions.get(n.id)!.y * LAYOUT_SPACING + (s * n.boxH) / 2));
  return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

/** 폭 width·높이 height 의 캔버스에 여백을 두고 맞췄을 때의 배율. */
function scaleAt(positions: Positions, nodes: LayoutNode[], width: number, height = 756) {
  const box = bounds(positions, nodes);
  return Math.min((width - PADDING * 2) / box.w, (height - PADDING * 2) / box.h);
}

function expectNoOverlap(positions: Positions, nodes: LayoutNode[]) {
  const boxes = nodes.map((n) => {
    const { x, y } = positions.get(n.id)!;
    const [cx, cy] = [x * LAYOUT_SPACING, y * LAYOUT_SPACING];
    return { id: n.id, x1: cx - n.boxW / 2, x2: cx + n.boxW / 2, y1: cy - n.boxH / 2, y2: cy + n.boxH / 2 };
  });
  boxes.forEach((a, i) => {
    for (const b of boxes.slice(i + 1)) expect(overlaps(a, b), `${a.id} 와 ${b.id} 가 겹친다`).toBe(false);
  });
}

const ids = (nodes: LayoutNode[]) => nodes.map((n) => n.id);

describe('computeSchemaLayout — 관계 없는 타입을 여러 줄로 (WD-2052)', () => {
  it('관계 없는 타입 30개는 여러 줄로 놓이고 패널이 열린 폭(552)에서도 읽힌다', () => {
    const nodes = types(30);
    const positions = computeSchemaLayout(nodes, [], WIDE);
    expect(rowsOf(positions).length).toBeGreaterThanOrEqual(2);
    expect(scaleAt(positions, nodes, 552)).toBeGreaterThanOrEqual(READABLE);
    expect(rowsOf(positions).flat()).toEqual(ids(nodes));
  });

  it('한 줄로도 읽히는 10개는 지금 배치 그대로다', () => {
    const nodes = types(10);
    expect(computeSchemaLayout(nodes, [], WIDE)).toEqual(computeSchemaBreadthfirst(nodes, [], EXTENT));
    expect(computeSchemaLayout(nodes, [], DOCKED)).toEqual(computeSchemaBreadthfirst(nodes, [], { ...EXTENT, w: 552 }));
  });

  it('패널이 붙은 채 배치해도 30개는 같은 줄 수로 놓인다', () => {
    const nodes = types(30);
    const wide = rowsOf(computeSchemaLayout(nodes, [], WIDE)).length;
    expect(wide).toBeGreaterThan(1);
    expect(rowsOf(computeSchemaLayout(nodes, [], DOCKED)).length).toBe(wide);
  });

  it('긴 이름 30개도 겹치지 않고 가로가 넘치지 않는다', () => {
    const nodes = types(30, 170);
    const positions = computeSchemaLayout(nodes, [], WIDE);
    expectNoOverlap(positions, nodes);
    expect(bounds(positions, nodes).w * Math.min(1, scaleAt(positions, nodes, 872))).toBeLessThanOrEqual(552);
  });

  it('120개는 한 줄보다 크게 보이고 패널이 열려도 가로가 넘치지 않는다', () => {
    const nodes = types(120);
    const positions = computeSchemaLayout(nodes, [], WIDE);
    const scale = scaleAt(positions, nodes, 872);
    expect(scale).toBeGreaterThan(scaleAt(computeSchemaBreadthfirst(nodes, [], EXTENT), nodes, 872));
    expect(bounds(positions, nodes).w * Math.min(READABLE, scale)).toBeLessThanOrEqual(552);
  });

  it('이어진 타입은 계층으로, 관계 없는 타입은 그 아래 격자로', () => {
    const edges = [
      ...TREE,
      { source: '31', target: '31' },
    ];
    const nodes = types(31, 62, 35, edges);
    const positions = computeSchemaLayout(nodes, edges, WIDE);
    const y = (id: string) => positions.get(id)!.y;
    expect(y('1')).toBeLessThan(y('2'));
    expect(y('2')).toBeLessThan(y('4'));
    const hierarchyBottom = Math.max(...['1', '2', '3', '4', '5', '6', '31'].map(y));
    for (let i = 7; i <= 30; i += 1) expect(y(String(i)), `y of ${i}`).toBeGreaterThan(hierarchyBottom);
    expect(y('31')).toBe(y('1')); // 자기 관계가 있는 타입은 계층에 남는다
    expect(scaleAt(positions, nodes, 552)).toBeGreaterThanOrEqual(READABLE);
    expectNoOverlap(positions, nodes);
  });

  it('넓은 계층에 관계 없는 타입이 섞여도 지금보다 작아지지 않는다', () => {
    const edges = star(19);
    const nodes = types(23, 62, 35, edges);
    const current = computeSchemaBreadthfirst(nodes, edges, EXTENT);
    expect(scaleAt(computeSchemaLayout(nodes, edges, WIDE), nodes, 872)).toBeGreaterThanOrEqual(
      scaleAt(current, nodes, 872),
    );
  });

  it('좁거나 높이가 없는 캔버스에서도 모든 노드에 유한한 좌표를 낸다', () => {
    for (const [width, height] of [[280, 500], [872, 0], [0, 0]]) {
      const positions = computeSchemaLayout(types(30), [], { width, height, docked: 0 });
      expect(positions.size).toBe(30);
      for (const { x, y } of positions.values()) {
        expect(Number.isFinite(x) && Number.isFinite(y), `${width}×${height}`).toBe(true);
      }
    }
  });

  it('계층이 격자보다 넓어도 격자가 세로로 길쭉해지지 않는다', () => {
    const edges = star(7);
    const nodes = types(38, 62, 35, edges);
    const positions = computeSchemaLayout(nodes, edges, WIDE);
    expect(scaleAt(positions, nodes, 872)).toBeGreaterThanOrEqual(READABLE);
    expect(scaleAt(positions, nodes, 552)).toBeGreaterThanOrEqual(READABLE);
    expectNoOverlap(positions, nodes);
  });

  it('남는 자리만큼 벌린다', () => {
    const rowGap = (positions: Positions, a: string, b: string) =>
      (positions.get(b)!.y - positions.get(a)!.y) * LAYOUT_SPACING;

    const plain = computeSchemaLayout(types(30), [], WIDE);
    const [first, second] = rowsOf(plain);
    expect(rowGap(plain, first[0], second[0])).toBeGreaterThan(35 * 1.25 * LAYOUT_SPACING);

    // 관계 없는 타입이 24개면 계층에 줄 남는 높이가 없어 12개로 잰다.
    const edges = TREE;
    const mixed = computeSchemaLayout(types(18, 62, 35, edges), edges, WIDE);
    expect(rowGap(mixed, '1', '2')).toBeGreaterThan(62 * LAYOUT_SPACING);
  });

  it('낮은 캔버스에서도 패널이 열릴 때 가로가 넘치지 않는 열 수를 고른다', () => {
    const nodes = types(30);
    const positions = computeSchemaLayout(nodes, [], { width: 872, height: 200, docked: 0 });
    const scale = scaleAt(positions, nodes, 872, 200);
    expect(bounds(positions, nodes).w * Math.min(READABLE, scale)).toBeLessThanOrEqual(552);
  });

  it('긴 이름(171px) 40개는 두 줄기로 길어지지 않고 읽히며 패널이 열려도 가로가 넘치지 않는다', () => {
    const nodes = types(40, 171);
    const positions = computeSchemaLayout(nodes, [], WIDE);
    expect(scaleAt(positions, nodes, 872)).toBeGreaterThanOrEqual(READABLE);
    expect(bounds(positions, nodes).w * READABLE).toBeLessThanOrEqual(552);
    expectNoOverlap(positions, nodes);
  });

  it('넓은 계층(자식 12개) 아래 격자는 계층 폭을 채워 읽히게 놓인다', () => {
    const edges = star(12);
    const nodes = types(43, 62, 35, edges);
    expect(scaleAt(computeSchemaLayout(nodes, edges, WIDE), nodes, 872)).toBeGreaterThanOrEqual(READABLE);
  });

  it.each([
    ['아래 시트가 뜨는 가장 넓은 폭(599)', 599, READABLE],
    ['옆 패널이 붙는 가장 좁은 폭(600)', 600, 0.99],
  ])('%s에서 30개는 읽히는 크기로 다 보인다', (_, width, minScale) => {
    const nodes = types(30);
    const positions = computeSchemaLayout(nodes, [], { width, height: 756, docked: 0 });
    expect(scaleAt(positions, nodes, width)).toBeGreaterThanOrEqual(minScale);
  });

  it('격자에 자리를 내줘도 계층의 줄 간격은 관계 이름이 비킬 만큼(160) 남는다', () => {
    const edges = [
      ...TREE,
      { source: '43', target: '43' },
    ];
    const nodes = types(43, 62, 35, edges);
    const positions = computeSchemaLayout(nodes, edges, WIDE);
    const linked = ['1', '2', '3', '4', '5', '6', '43'];
    const ys = [...new Set(linked.map((id) => positions.get(id)!.y))].sort((a, b) => a - b);
    expect(ys).toHaveLength(3);
    for (let i = 1; i < ys.length; i += 1) {
      expect((ys[i] - ys[i - 1]) * LAYOUT_SPACING).toBeGreaterThanOrEqual(160 - 1e-6);
    }
    expectNoOverlap(positions, nodes);
  });
});
