import { describe, expect, it } from 'vitest';

import { getLayoutedElements } from './dagre-layout';
import { computeEdgeLanes, curveLabel, EDGE_STUB, type EdgeLane, type LaneNode, lanePath } from './edge-lane';

/** 배치와 같은 크기·간격: 노드 220×100, 열 간격 310, 줄 간격 164 */
const node = (id: string, x: number, y: number): LaneNode => ({ id, x, y, width: 220, height: 100 });
const edge = (source: string, target: string) => ({ id: `${source}-${target}`, source, target });

type Point = [number, number];

/** 돌아가는 길의 꼭짓점(출발 → 도착) */
function corners(s: LaneNode, t: LaneNode, lane: EdgeLane): Point[] {
  const sx = s.x + s.width;
  const sy = s.y + s.height / 2;
  const ty = t.y + t.height / 2;
  return [
    [sx, sy],
    [sx + EDGE_STUB, sy],
    [sx + EDGE_STUB, lane.laneY],
    [t.x - EDGE_STUB, lane.laneY],
    [t.x - EDGE_STUB, ty],
    [t.x, ty],
  ];
}

/** 가로·세로 선분이 상자 안쪽을 지나는 (선분, 노드) 수 — 상자 테두리에 닿는 것은 세지 않는다 */
function crossings(points: Point[], nodes: LaneNode[]): number {
  let count = 0;
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i - 1];
    const [x2, y2] = points[i];
    for (const n of nodes) {
      const overlapsX = Math.min(x1, x2) < n.x + n.width && Math.max(x1, x2) > n.x;
      const overlapsY = Math.min(y1, y2) < n.y + n.height && Math.max(y1, y2) > n.y;
      if (overlapsX && overlapsY) count++;
    }
  }
  return count;
}

/** 노드 목록에서 연결 하나의 lane 과 경로가 스텝을 지나는 수 */
function route(nodes: LaneNode[], source: string, target: string) {
  const lane = computeEdgeLanes(nodes, [edge(source, target)]).get(`${source}-${target}`);
  expect(lane).toBeDefined();
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return { lane: lane!, crossed: crossings(corners(byId.get(source)!, byId.get(target)!, lane!), nodes) };
}

describe('computeEdgeLanes', () => {
  it('오른쪽으로 가고 막는 스텝이 없으면 담지 않는다', () => {
    const nodes = [node('a', 0, 0), node('b', 310, 0), node('c', 310, 160)];
    expect(computeEdgeLanes(nodes, [edge('a', 'b'), edge('a', 'c')]).size).toBe(0);
  });

  it('같은 줄에서 B 를 지나게 되는 A→C 는 줄 위쪽 길로 돌아간다', () => {
    const nodes = [node('a', 0, 0), node('b', 310, 0), node('c', 620, 0)];
    const edges = [edge('a', 'b'), edge('b', 'c'), edge('a', 'c')];
    const lanes = computeEdgeLanes(nodes, edges);
    expect([...lanes.keys()]).toEqual(['a-c']);
    const lane = lanes.get('a-c')!;
    expect(lane.laneY).toBe(-32);
    expect(crossings(corners(nodes[0], nodes[2], lane), [nodes[1]])).toBe(0);
  });

  it('다음 줄 첫 스텝으로 가는 연결은 도착 줄 바로 위 빈 길', () => {
    const nodes = [node('a', 0, 0), node('b', 310, 0), node('c', 620, 0), node('d', 0, 164)];
    const { lane, crossed } = route(nodes, 'c', 'd');
    expect(lane.laneY).toBe(164 - 32);
    // 가로 구간: 도착 왼쪽 − 20 ~ 출발 오른쪽 + 20
    expect(lane.labelX).toBe((-20 + 860) / 2);
    expect(crossed).toBe(0);
  });

  it('두 줄 이상 건너뛰어도 세로·가로 구간이 스텝을 지나지 않는다', () => {
    const nodes = [0, 164, 328].flatMap((y, row) =>
      [0, 310, 620].map((x, column) => node(`${row}${column}`, x, y)),
    );
    const down = route(nodes, '01', '21');
    expect(down.lane.laneY).toBe(328 - 32);
    expect(down.crossed).toBe(0);
    // 아래 줄에서 위 줄로 되돌아가는 연결도 같다
    expect(route(nodes, '22', '00').crossed).toBe(0);
  });

  it('도착 단에 스텝이 둘이면 그 줄 위쪽 길을 쓴다', () => {
    // 둘째 줄: 첫 단에 둘(164, 324), 옆 단은 가운데 정렬(244)이라 둘 사이 길을 막는다
    const nodes = [
      node('a', 620, 0),
      node('b', 0, 164),
      node('c', 0, 324),
      node('d', 310, 244),
    ];
    const { lane, crossed } = route(nodes, 'a', 'c');
    expect(lane.laneY).toBe(164 - 32);
    expect(crossed).toBe(0);
  });

  it('같은 길을 쓰는 연결 셋의 버튼은 48px 이상 떨어지고 높이도 벌어진다', () => {
    const nodes = [node('a', 0, 0), node('b', 310, 0), node('c', 620, 0), node('d', 0, 164)];
    const lanes = [...computeEdgeLanes(nodes, [edge('a', 'd'), edge('b', 'd'), edge('c', 'd')]).values()];
    expect(lanes).toHaveLength(3);
    const xs = lanes.map((l) => l.labelX).sort((p, q) => p - q);
    expect(xs[1] - xs[0]).toBeGreaterThanOrEqual(48);
    expect(xs[2] - xs[1]).toBeGreaterThanOrEqual(48);
    expect(lanes.map((l) => l.laneY).sort((p, q) => p - q)).toEqual([126, 132, 138]);
  });

  it('같은 길을 쓰는 연결이 많아도 ±20px 안에서 벌리고 스텝을 지나지 않는다', () => {
    const sources = Array.from({ length: 12 }, (_, i) => node(`s${i}`, 310 * i, 0));
    const nodes = [...sources, node('t', 0, 164)];
    const lanes = computeEdgeLanes(nodes, sources.map((s) => edge(s.id, 't')));
    const ys = [...lanes.values()].map((l) => l.laneY);
    expect(new Set(ys).size).toBe(12);
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(132 - 20);
    expect(Math.max(...ys)).toBeLessThanOrEqual(132 + 20);
    for (const s of sources) {
      const lane = lanes.get(`${s.id}-t`)!;
      expect(crossings(corners(s, nodes[nodes.length - 1], lane), nodes)).toBe(0);
    }
  });

  it('길 옆에 스텝이 가까우면 벌리는 폭을 줄여 스텝에 닿지 않게 한다', () => {
    // 'n' 의 아래끝(122)이 기준 길(132) 10px 위에 있다
    // 연결이 5개라 줄이지 않으면 6px 씩 벌어져 맨 위 선(120)이 스텝 안으로 들어간다
    const sources = Array.from({ length: 5 }, (_, i) => node(`s${i}`, 620 + 310 * i, 0));
    const nodes = [...sources, node('n', 310, 22), node('d', 0, 164)];
    const lanes = computeEdgeLanes(nodes, sources.map((s) => edge(s.id, 'd')));
    const ys = [...lanes.values()].map((l) => l.laneY);
    expect(ys).toHaveLength(5);
    expect(Math.min(...ys)).toBe(124);
  });

  it('끌어 옮긴 스텝이 길을 막으면 길이 비켜난다', () => {
    // b 를 위로 끌어 A→C 의 곡선과 원래 길(-32)을 함께 막는다
    const nodes = [node('a', 0, 0), node('b', 310, -40), node('c', 620, 0)];
    const { lane, crossed } = route(nodes, 'a', 'c');
    expect(lane.laneY).toBe(-40 - 32);
    expect(crossed).toBe(0);
  });
});

describe('lanePath', () => {
  /** 경로 문자열의 좌표들 */
  const points = (d: string) => {
    const values = d.match(/-?\d+(\.\d+)?/g)!.map(Number);
    return Array.from({ length: values.length / 2 }, (_, i) => [values[i * 2], values[i * 2 + 1]]);
  };

  it.each([
    ['왼쪽', 0],
    ['오른쪽', 900],
  ])('lanePath 는 도착이 %s이든 양 끝과 laneY 를 지난다', (_side, targetX) => {
    const d = lanePath(400, 50, targetX, 214, 132);
    const all = points(d);
    expect(d.startsWith('M 400 50')).toBe(true);
    expect(all[all.length - 1]).toEqual([targetX, 214]);
    expect(all.filter(([, y]) => y === 132).length).toBeGreaterThanOrEqual(2);
    // 나가고 들어가는 짧은 구간 밖으로는 나가지 않는다
    expect(Math.max(...all.map(([x]) => x))).toBe(Math.max(420, targetX));
    expect(Math.min(...all.map(([x]) => x))).toBe(Math.min(400, targetX - 20));
  });

  it('길이가 0 인 구간이 있어도 잘못된 값을 만들지 않는다', () => {
    expect(lanePath(0, 50, 40, 50, 50)).not.toMatch(/NaN|Infinity/);
  });
});

describe('버튼 자리(WD-1969)', () => {
  /** 「0-1」 목록으로 만든 그래프를 캔버스 크기에 맞춰 배치하고, 모든 연결의 버튼 가운데를 구한다 */
  function buttons(pairs: string, canvas: { width: number; height: number }) {
    const edges = pairs.split(' ').map((p) => edge(...(p.split('-') as [string, string])));
    const ids = [...new Set(edges.flatMap((e) => [e.source, e.target]))];
    const layouted = getLayoutedElements(
      ids.map((id) => ({ id, data: {}, position: { x: 0, y: 0 } })),
      edges,
      'LR',
      undefined,
      undefined,
      canvas,
    );
    const nodes = layouted.nodes.map((n) => node(n.id, n.position.x, n.position.y));
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const lanes = computeEdgeLanes(nodes, edges);
    return edges.map((e) => {
      const lane = lanes.get(e.id);
      if (lane) return { id: e.id, x: lane.labelX, y: lane.laneY, lane: true };
      return { id: e.id, ...curveLabel(byId.get(e.source)!, byId.get(e.target)!), lane: false };
    });
  }

  const BRANCHED = '1-2 1-3 2-4 3-4 4-5 4-6 4-7 5-8 6-8 7-8 8-9 9-10 9-11 10-12 11-12';

  it.each([
    ['되돌아가는 연결과 곡선이 섞인 그래프', '0-1 1-2 0-2 2-3 2-4 2-5 3-6 5-7 6-7 7-8 6-9 9-10', 590, 750],
    ['갈래 12개', BRANCHED, 590, 750],
    ['건너뛰는 연결을 더한 갈래 12개', `${BRANCHED} 1-12 2-10`, 590, 750],
    ['건너뛰는 연결을 더한 갈래 12개(넓은 캔버스)', `${BRANCHED} 1-12 2-10`, 900, 700],
  ])('%s: 빈 길 버튼은 다른 모든 연결의 버튼과 떨어진다', (_title, pairs, width, height) => {
    const all = buttons(pairs, { width, height });
    expect(all.some((b) => b.lane)).toBe(true);
    const overlaps = all
      .filter((a) => a.lane)
      .flatMap((a) =>
        all
          .filter((b) => b !== a && Math.abs(a.x - b.x) < 20 && Math.abs(a.y - b.y) < 20)
          .map((b) => `${a.id}(${a.x},${a.y}) ~ ${b.id}(${b.x},${b.y})`),
      );
    expect(overlaps).toEqual([]);
  });
});
