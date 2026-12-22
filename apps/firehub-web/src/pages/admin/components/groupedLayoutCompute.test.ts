import cytoscape from 'cytoscape';
import { describe, expect, it } from 'vitest';

import { computeGroupedLayout, GROUPED_LAYOUT_STYLE, type GroupedLayoutRequest } from './groupedLayoutCompute';
import { FCOSE_GROUPED_LAYOUT_OPTIONS } from './groupedLayoutOptions';

// 부모 3개·자식 30개·엣지 20개 — 시작 좌표는 결정적이다.
function makeReq(): GroupedLayoutRequest {
  const parents = ['grp:A', 'grp:B', 'grp:C'];
  const nodes = Array.from({ length: 30 }, (_, i) => ({
    id: `n${i}`,
    parent: parents[i % 3],
    x: (i % 6) * 40,
    y: Math.floor(i / 6) * 40,
  }));
  const edges = Array.from({ length: 20 }, (_, i) => ({ source: `n${i}`, target: `n${(i * 7 + 3) % 30}` }));
  return { parents, nodes, edges };
}

describe('computeGroupedLayout', () => {
  it('모든 자식이 유한한 좌표를 받고 부모는 결과에 없다', () => {
    const req = makeReq();
    const r = computeGroupedLayout(req);
    expect(Object.keys(r.positions).sort()).toEqual(req.nodes.map((n) => n.id).sort());
    for (const p of Object.values(r.positions)) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.y)).toBe(true);
    }
    expect(r.positions['grp:A']).toBeUndefined();
  });

  it('노드 0개면 빈 positions', () => {
    expect(computeGroupedLayout({ parents: [], nodes: [], edges: [] })).toEqual({ positions: {} });
  });

  it('같은 옵션·시작 좌표로 동기 실행한 결과와 소수점 6자리까지 같다', () => {
    const req = makeReq();
    const cy = cytoscape({
      headless: true,
      styleEnabled: true,
      style: GROUPED_LAYOUT_STYLE,
    });
    // 헤드리스 cytoscape 는 생성 옵션의 elements 에 기본 레이아웃(grid)을 돌려 준 좌표를 덮어쓰므로 cy.add 로 넣는다(실제 캔버스와 같은 방식).
    cy.add([
      ...req.parents.map((p) => ({ group: 'nodes' as const, data: { id: p } })),
      ...req.nodes.map((n) => ({ group: 'nodes' as const, data: { id: n.id, parent: n.parent }, position: { x: n.x, y: n.y } })),
      ...req.edges.map((e, i) => ({ group: 'edges' as const, data: { id: `e${i}`, ...e } })),
    ]);
    cy.layout(FCOSE_GROUPED_LAYOUT_OPTIONS).run();
    const r = computeGroupedLayout(req);
    for (const n of req.nodes) {
      const p = cy.getElementById(n.id).position();
      expect(r.positions[n.id].x).toBeCloseTo(p.x, 6);
      expect(r.positions[n.id].y).toBeCloseTo(p.y, 6);
    }
    cy.destroy();
  });

  it('엣지가 있어도 시작 좌표를 살려 한 직선(x=y)으로 무너지지 않는다 (WD-1698)', () => {
    // 생성 옵션 elements 로 좌표를 넣으면 기본 grid 레이아웃이 시작 좌표를 덮어써 fcose 가 대각선 한 줄로 배치하던 결함의 회귀 시험.
    const parents = ['grp:A', 'grp:B'];
    const nodes = Array.from({ length: 40 }, (_, i) => ({
      id: `m${i}`,
      parent: parents[i % 2],
      x: Math.cos(i * 3.1) * 400,
      y: Math.sin(i * 1.7) * 400,
    }));
    const edges = nodes.map((n, i) => ({ source: n.id, target: nodes[(i * 7 + 3) % 40].id }));
    const r = computeGroupedLayout({ parents, nodes, edges });
    const onDiagonal = nodes.filter((n) => Math.abs(r.positions[n.id].x - r.positions[n.id].y) < 1e-6);
    expect(onDiagonal.length).toBeLessThan(nodes.length / 2);
  });

  it('서로 다른 타입 자식 무리의 경계 상자가 겹치지 않는다', () => {
    const req = makeReq();
    const r = computeGroupedLayout(req);
    const box = (parent: string) => {
      const ps = req.nodes.filter((n) => n.parent === parent).map((n) => r.positions[n.id]);
      return {
        x1: Math.min(...ps.map((p) => p.x)),
        x2: Math.max(...ps.map((p) => p.x)),
        y1: Math.min(...ps.map((p) => p.y)),
        y2: Math.max(...ps.map((p) => p.y)),
      };
    };
    const boxes = req.parents.map(box);
    const overlap = (p: (typeof boxes)[0], q: (typeof boxes)[0]) => p.x1 < q.x2 && q.x1 < p.x2 && p.y1 < q.y2 && q.y1 < p.y2;
    // 어떤 쌍도 겹치지 않아야 한다.
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        expect(overlap(boxes[i], boxes[j])).toBe(false);
      }
    }
  });

  it('없는 노드를 가리키는 엣지가 있어도 던지지 않는다', () => {
    expect(() =>
      computeGroupedLayout({
        parents: ['grp:A'],
        nodes: [{ id: 'a', parent: 'grp:A', x: 0, y: 0 }],
        edges: [{ source: 'a', target: 'ghost' }],
      }),
    ).not.toThrow();
  });
});
