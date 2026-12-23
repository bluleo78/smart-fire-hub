import cytoscape from 'cytoscape';
import { describe, expect, it } from 'vitest';

import { computeSchemaBreadthfirst, LAYOUT_PADDING } from './schemaBreadthfirst';

/** 시드가 같으면 늘 같은 수열을 내는 난수(LCG) — 무작위 그래프로 견주되 실패를 재현할 수 있게 한다. */
function seeded(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

type Edge = { source: string; target: string };

/**
 * 같은 그래프를 내장 breadthfirst(기준)와 순수 함수로 배치해 견준다. 헤드리스 cytoscape 는 cy.extent() 크기가 0 이라
 * 두 쪽에 같은 boundingBox 를 준다 — 내장 배치는 boundingBox 를 직접 주면 칸 수 계산이 달라지므로 extent 를 바꿔 끼운다.
 */
function layoutBoth(widths: number[], edges: Edge[], hidden: string[] = [], extent = { x1: -30, y1: 10, w: 1100, h: 700 }) {
  const cy = cytoscape({
    headless: true,
    styleEnabled: true,
    style: [{ selector: 'node', style: { width: 'data(w)', height: 20, padding: '10px', 'border-width': 1.5 } }],
  });
  cy.add([
    ...widths.map((w, i) => ({ group: 'nodes' as const, data: { id: String(i + 1), w } })),
    ...edges.map((e, i) => ({ group: 'edges' as const, data: { id: `t${i}`, ...e } })),
  ]);
  const box = { ...extent, x2: extent.x1 + extent.w, y2: extent.y1 + extent.h };
  cy.extent = () => box;
  const nodes = cy.nodes().filter((n) => !hidden.includes(n.id())) as cytoscape.NodeCollection;
  const visibleEdges = cy
    .edges()
    .filter((e) => !hidden.includes(e.source().id()) && !hidden.includes(e.target().id())) as cytoscape.EdgeCollection;
  const eles = nodes.union(visibleEdges);
  const roots = nodes.roots();
  const actual = computeSchemaBreadthfirst(
    nodes.map((n) => {
      const { w, h } = n.layoutDimensions({ nodeDimensionsIncludeLabels: false });
      const b = n.boundingBox({ includeLabels: false });
      return { id: n.id(), w, h, boxW: b.w, boxH: b.h, isRoot: roots.has(n) };
    }),
    visibleEdges.map((e) => ({ source: e.source().id(), target: e.target().id() })),
    box,
  );
  // 간격 배율(spacingFactor)은 cytoscape 의 공통 단계가 곱하므로 1 로 두고 좌표만 견준다.
  eles
    .layout({ name: 'breadthfirst', directed: true, spacingFactor: 1, padding: LAYOUT_PADDING, fit: false } as cytoscape.LayoutOptions)
    .run();
  const expected = new Map(nodes.map((n) => [n.id(), { ...n.position() }]));
  cy.destroy();
  return { actual, expected };
}

function expectSame({ actual, expected }: ReturnType<typeof layoutBoth>) {
  expect([...actual.keys()].sort()).toEqual([...expected.keys()].sort());
  for (const [id, p] of expected) {
    expect(actual.get(id)!.x, `x of ${id}`).toBeCloseTo(p.x, 6);
    expect(actual.get(id)!.y, `y of ${id}`).toBeCloseTo(p.y, 6);
  }
}

describe('computeSchemaBreadthfirst — 내장 breadthfirst 와 같은 좌표 (WD-1722)', () => {
  it('이어지지 않은 타입이 대부분인 큰 스키마', () => {
    expectSame(layoutBoth(Array.from({ length: 150 }, (_, i) => 40 + (i % 7)), [{ source: '1', target: '2' }, { source: '3', target: '4' }]));
  });

  it('시작점이 없는 고리만 있는 스키마', () => {
    expectSame(layoutBoth([50, 60, 70], [{ source: '1', target: '2' }, { source: '2', target: '3' }, { source: '3', target: '1' }]));
  });

  it('타입 하나, 자기 자신을 잇는 관계', () => {
    expectSame(layoutBoth([50], [{ source: '1', target: '1' }]));
  });

  it('부모 타입이 필터로 숨으면 그 자식은 시작점이 아니라 맨 위 줄로 간다', () => {
    const both = layoutBoth([50, 60, 70, 80], [{ source: '1', target: '2' }, { source: '2', target: '3' }], ['1']);
    expectSame(both);
    expect(both.actual.has('1')).toBe(false);
  });

  it('무작위 그래프 60개(고리·중복 관계·자기 관계·숨은 타입 섞임)', () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      const rnd = seeded(seed);
      const count = 1 + Math.floor(rnd() * 45);
      const pick = () => String(1 + Math.floor(rnd() * count));
      const widths = Array.from({ length: count }, () => 20 + Math.floor(rnd() * 150));
      const edges = Array.from({ length: Math.floor(rnd() * count * 2) }, () => ({ source: pick(), target: pick() }));
      const hidden = Array.from({ length: Math.floor(rnd() * 4) }, pick);
      if (new Set(hidden).size >= count) continue;
      expectSame(layoutBoth(widths, edges, hidden));
    }
  });
});
