import { describe, expect, it } from 'vitest';

import { computeEulerLayout } from './eulerLayoutCompute';

describe('computeEulerLayout', () => {
  it('잠긴 노드는 결과에서 빠지고 안 잠긴 노드는 유한한 좌표를 받는다', () => {
    const r = computeEulerLayout({
      nodes: [
        { id: 'a', x: 0, y: 0, locked: true },
        { id: 'b', x: 10, y: 5, locked: false },
        { id: 'c', x: -20, y: 8, locked: false },
      ],
      edges: [
        { source: 'a', target: 'b' },
        { source: 'b', target: 'c' },
      ],
    });
    expect(r.positions.a).toBeUndefined();
    for (const id of ['b', 'c']) {
      expect(Number.isFinite(r.positions[id].x)).toBe(true);
      expect(Number.isFinite(r.positions[id].y)).toBe(true);
    }
  });

  it('노드 0개면 빈 positions', () => {
    expect(computeEulerLayout({ nodes: [], edges: [] })).toEqual({ positions: {} });
  });

  it('없는 노드를 가리키는 엣지가 있어도 던지지 않는다', () => {
    expect(() =>
      computeEulerLayout({
        nodes: [{ id: 'a', x: 0, y: 0, locked: false }],
        edges: [{ source: 'a', target: 'ghost' }],
      }),
    ).not.toThrow();
  });
});
