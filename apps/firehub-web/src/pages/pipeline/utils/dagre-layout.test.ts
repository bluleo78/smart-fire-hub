import type { Edge, Node } from '@xyflow/react';
import { describe, expect, it } from 'vitest';

import { type CanvasSize, FIT_PADDING, fitPadding, getLayoutedElements } from './dagre-layout';

// 창 1280×900 의 편집기 캔버스에 해당하는 크기
const CANVAS: CanvasSize = { width: 590, height: 750 };
const W = 220;
const H = 100;

const node = (id: string): Node => ({ id, position: { x: 0, y: 0 }, data: {} });
const edge = (source: string, target: string): Edge => ({ id: `${source}-${target}`, source, target });

/** s1 → … → sn 한 갈래 파이프라인 */
function chain(n: number) {
  const nodes = Array.from({ length: n }, (_, i) => node(`s${i + 1}`));
  const edges = nodes.slice(1).map((target, i) => edge(nodes[i].id, target.id));
  return { nodes, edges };
}

function layout(graph: { nodes: Node[]; edges: Edge[] }, canvas?: CanvasSize | null) {
  return getLayoutedElements(graph.nodes, graph.edges, 'LR', W, H, canvas).nodes;
}

const pos = (nodes: Node[], id: string) => nodes.find((n) => n.id === id)!.position;
const unique = (values: number[]) => [...new Set(values)].sort((a, b) => a - b);
const gaps = (values: number[]) => values.slice(1).map((v, i) => v - values[i]);

/** 「전체 보기」의 이름 크기 — 14px × 맞춤 배율(여백: 가로 76+44, 세로 56+16) */
const sizeFor = (w: number, h: number, canvas: CanvasSize) =>
  14 * Math.min(1, (canvas.width - 120) / w, (canvas.height - 72) / h);

/** 배치 결과의 경계로 계산한 이름 크기 */
function nameSize(nodes: Node[], canvas: CanvasSize) {
  const xs = nodes.map((n) => n.position.x);
  const ys = nodes.map((n) => n.position.y);
  return sizeFor(Math.max(...xs) - Math.min(...xs) + W, Math.max(...ys) - Math.min(...ys) + H, canvas);
}

/** 한 갈래 n 개를 r 줄로 놓을 때의 이름 크기(식). 나눌 수 없는 r 은 null */
function chainSize(n: number, r: number, canvas: CanvasSize) {
  const c = Math.ceil(n / r);
  if (Math.ceil(n / c) !== r) return null;
  // 한 줄은 dagre 간격(150), 여러 줄은 가로 90·줄 사이 64
  const gap = r === 1 ? 150 : 90;
  return sizeFor(c * W + (c - 1) * gap, r * H + (r - 1) * 64, canvas);
}

function overlaps(nodes: Node[]) {
  return nodes.flatMap((a, i) =>
    nodes
      .slice(i + 1)
      .filter((b) => Math.abs(a.position.x - b.position.x) < W && Math.abs(a.position.y - b.position.y) < H)
      .map((b) => `${a.id}/${b.id}`),
  );
}

describe('getLayoutedElements — 캔버스 크기에 맞춘 줄 나누기', () => {
  it('크기가 없거나 0 이면 한 줄', () => {
    const graph = chain(10);
    const base = layout(graph);
    expect(layout(graph, null)).toEqual(base);
    expect(layout(graph, { width: 0, height: 0 })).toEqual(base);
    expect(unique(base.map((n) => n.position.y))).toHaveLength(1);
  });

  it.each([
    [2, CANVAS],
    [3, { width: 1200, height: 750 }],
  ])('%i개는 이름이 읽히는 크기면 한 줄 그대로', (n, canvas) => {
    expect(layout(chain(n), canvas)).toEqual(layout(chain(n)));
  });

  it('3개는 590×750 에서 두 줄', () => {
    const nodes = layout(chain(3), CANVAS);
    expect(unique(nodes.map((n) => n.position.y))).toHaveLength(2);
    expect(pos(nodes, 's1').y).toBe(pos(nodes, 's2').y);
    expect(pos(nodes, 's3').x).toBe(pos(nodes, 's1').x);
  });

  it('10개는 590×750 에서 이름 10px 이상', () => {
    const nodes = layout(chain(10), CANVAS);
    expect(gaps(unique(nodes.map((n) => n.position.x)))).toEqual([310]);
    expect(gaps(unique(nodes.map((n) => n.position.y)))).toEqual([164, 164, 164, 164]);
    expect(nameSize(nodes, CANVAS)).toBeGreaterThanOrEqual(10);
  });

  it('10px 을 못 채우면 가장 크게 보이는 줄 수', () => {
    const sizes = Array.from({ length: 40 }, (_, i) => chainSize(40, i + 1, CANVAS)).filter((s) => s !== null);
    const best = Math.max(...sizes);
    expect(best).toBeLessThan(10);
    expect(nameSize(layout(chain(40), CANVAS), CANVAS)).toBeCloseTo(best);
  });

  it('10px 을 채우는 가장 적은 줄 수를 고른다', () => {
    const rows = unique(layout(chain(10), CANVAS).map((n) => n.position.y)).length;
    expect(chainSize(10, rows, CANVAS)).toBeGreaterThanOrEqual(10);
    for (let r = 1; r < rows; r++) expect(chainSize(10, r, CANVAS) ?? 0).toBeLessThan(10);
  });

  it('갈래는 같은 단에서 60px 간격으로 쌓고 줄의 세로 가운데에 맞춘다', () => {
    const graph = {
      nodes: ['a', 'b1', 'b2', 'c'].map(node),
      edges: [edge('a', 'b1'), edge('a', 'b2'), edge('b1', 'c'), edge('b2', 'c')],
    };
    const nodes = layout(graph, CANVAS);
    const b1 = pos(nodes, 'b1');
    const b2 = pos(nodes, 'b2');
    expect(Math.abs(b1.y - b2.y)).toBe(160);
    expect(pos(nodes, 'a').y).toBe((b1.y + b2.y) / 2);
    expect(pos(nodes, 'c').y).toBeGreaterThan(Math.max(b1.y, b2.y));
    expect(overlaps(nodes)).toEqual([]);
  });

  it('같은 단 간격은 60px — 건너뛰는 연결이 있어도 벌리지 않는다', () => {
    // a → b1·b2·b3 → c → d → e → f, 그리고 가운데 스텝(b2)을 건너뛰는 a → c
    const branches = ['b1', 'b2', 'b3'];
    const graph = {
      nodes: ['a', ...branches, 'c', 'd', 'e', 'f'].map(node),
      edges: [
        edge('a', 'b1'),
        edge('b1', 'c'),
        // 이 순서라야 dagre 가 건너뛰는 연결의 자리를 갈래 사이에 비워 둔다
        edge('a', 'c'),
        ...['b2', 'b3'].flatMap((b) => [edge('a', b), edge(b, 'c')]),
        edge('c', 'd'),
        edge('d', 'e'),
        edge('e', 'f'),
      ],
    };
    const nodes = layout(graph, { width: 840, height: 750 });
    // 두 줄 이상으로 나뉜 배치다
    expect(pos(nodes, 'd').x).toBe(pos(nodes, 'a').x);
    const ys = branches.map((id) => pos(nodes, id).y).sort((x, y) => x - y);
    expect(gaps(ys).map((gap) => gap - H)).toEqual([60, 60]);
  });

  it('120개도 모두 배치된다', () => {
    const nodes = layout(chain(120), CANVAS);
    expect(nodes).toHaveLength(120);
    expect(nodes.every((n) => Number.isFinite(n.position.x) && Number.isFinite(n.position.y))).toBe(true);
    expect(overlaps(nodes)).toEqual([]);
  });
});

describe('fitPadding — 여백 안에 다 들어갈 수 없는 그래프 (WD-1969)', () => {
  const canvas = { width: 590, height: 518 };

  it('최소 배율에서 여백 안에 들어가면 FIT_PADDING 그대로', () => {
    expect(fitPadding([{ x: 0, y: 0 }, { x: 310, y: 0 }], canvas, 0.2)).toEqual(FIT_PADDING);
  });

  it('넘치는 축만 여백을 없앤다 — 남기면 위·왼쪽 여백만 지켜져 아래·오른쪽이 잘린다', () => {
    // 세로만 넘침: 2340 * 0.2 = 468 > 518 - 72
    expect(fitPadding([{ x: 0, y: 0 }, { x: 0, y: 2240 }], canvas, 0.2)).toEqual({ ...FIT_PADDING, top: 0, bottom: 0 });
    // 가로만 넘침: 2810 * 0.2 = 562 > 590 - 120
    expect(fitPadding([{ x: 0, y: 0 }, { x: 2590, y: 0 }], canvas, 0.2)).toEqual({ ...FIT_PADDING, left: 0, right: 0 });
  });

  it('크기를 모르거나 스텝이 없으면 FIT_PADDING', () => {
    expect(fitPadding([{ x: 0, y: 0 }], undefined, 0.2)).toEqual(FIT_PADDING);
    expect(fitPadding([], canvas, 0.2)).toEqual(FIT_PADDING);
    expect(fitPadding([{ x: 0, y: 0 }], { width: 0, height: 0 }, 0.2)).toEqual(FIT_PADDING);
  });
});
