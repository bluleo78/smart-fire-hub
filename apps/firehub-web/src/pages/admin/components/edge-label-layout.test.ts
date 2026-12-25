import { describe, expect, it } from 'vitest';

import { type EdgeLabel, type LoopLabel, placeEdgeLabels, placeLoopLabels } from './edge-label-layout';
import type { Box } from './graph-name-layout';

/** 직선 관계의 이름 — mid 를 주지 않으면 양 끝의 한가운데다 */
function label(id: string, from: [number, number], to: [number, number], extra: Partial<EdgeLabel> = {}): EdgeLabel {
  return {
    id,
    from: { x: from[0], y: from[1] },
    mid: { x: (from[0] + to[0]) / 2, y: (from[1] + to[1]) / 2 },
    to: { x: to[0], y: to[1] },
    width: 90,
    height: 19,
    prefer: 'target',
    ...extra,
  };
}

/** 한 점에서 아래 줄로 갈라지는 선 넷 — 이름 폭(90)이 한가운데 간격(55)보다 넓어 그대로 두면 겹친다 */
const fan = (prefer: 'source' | 'target') => [-165, -55, 55, 165].map((x, i) => label(`e${i}`, [0, 0], [x, 200], { prefer }));

/** 옮긴 거리를 반영한 이름 상자 */
function boxOf(item: EdgeLabel, moved: Map<string, { dx: number; dy: number }>): Box {
  const { dx, dy } = moved.get(item.id) ?? { dx: 0, dy: 0 };
  const x = item.mid.x + dx;
  const y = item.mid.y + dy;
  return { x1: x - item.width / 2, y1: y - item.height / 2, x2: x + item.width / 2, y2: y + item.height / 2 };
}

/** 두 상자 사이의 간격 — 가로·세로 중 더 벌어진 쪽 */
const gap = (a: Box, b: Box) => Math.max(a.x1 - b.x2, b.x1 - a.x2, a.y1 - b.y2, b.y1 - a.y2);

describe('placeEdgeLabels', () => {
  it('겹치지 않으면 아무것도 옮기지 않는다', () => {
    const labels = [label('a', [0, 0], [-200, 200]), label('b', [0, 0], [200, 200])];
    expect(placeEdgeLabels(labels, []).size).toBe(0);
  });

  it('갈라지는 선의 이름을 자기 선을 따라 옮겨 서로 4 이상 떨어뜨린다', () => {
    const labels = fan('target');
    const moved = placeEdgeLabels(labels, []);
    const boxes = labels.map((item) => boxOf(item, moved));
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => expect(gap(a, b)).toBeGreaterThanOrEqual(4)));
    expect(moved.has('e0')).toBe(false);
    expect(moved.size).toBeGreaterThan(0);
    for (const [id, { dx, dy }] of moved) {
      const { mid, to } = labels.find((item) => item.id === id)!;
      // 원점에서 뻗은 직선 위 — 외적이 0
      expect((mid.x + dx) * to.y - (mid.y + dy) * to.x).toBeCloseTo(0, 6);
      expect(dy).toBeGreaterThan(0);
    }
  });

  it("prefer 가 'source' 면 출발 쪽으로 옮긴다", () => {
    // 선 둘이면 양쪽 모두 비어 있어 어느 쪽을 먼저 보는지가 드러난다
    const moved = placeEdgeLabels(fan('source').slice(0, 2), []);
    expect(moved.get('e1')!.dy).toBeLessThan(0);
  });

  it('한가운데에 장애물이 있으면 비킨다', () => {
    const item = label('a', [0, 0], [0, 200]);
    const obstacle = { x1: -20, y1: 90, x2: 20, y2: 110 };
    const moved = placeEdgeLabels([item], [obstacle]);
    expect(gap(boxOf(item, moved), obstacle)).toBeGreaterThanOrEqual(4);
  });

  it('휜 선에서는 옮긴 자리가 2차 곡선 위다', () => {
    const item = label('a', [0, 0], [0, 200], { mid: { x: 40, y: 100 } });
    const moved = placeEdgeLabels([item], [{ x1: 20, y1: 90, x2: 60, y2: 110 }]);
    const { dx, dy } = moved.get('a')!;
    // 제어점이 (80,100) 인 곡선 — y(t) = 200t, x(t) = 160t(1-t)
    const t = (item.mid.y + dy) / 200;
    expect(item.mid.x + dx).toBeCloseTo(160 * t * (1 - t), 6);
  });

  it('앞에서부터 놓아 막히는 이름은 먼저 놓고 다시 배치해 모두 떨어뜨린다', () => {
    // 긴 선의 이름이 한가운데를 먼저 차지하면 짧은 선의 이름은 갈 곳이 없다
    const labels = [label('long', [0, 0], [0, 200]), label('short', [0, 95], [0, 105])];
    const moved = placeEdgeLabels(labels, []);
    expect(gap(boxOf(labels[0], moved), boxOf(labels[1], moved))).toBeGreaterThanOrEqual(4);
    expect([...moved.keys()]).toEqual(['long']);
  });

  it('모두 떨어뜨릴 수 없어도 끝나고, 놓을 수 있는 이름의 자리를 돌려준다', () => {
    // 짧은 선 둘은 서로 비킬 자리가 없고, 긴 선의 이름은 비킬 수 있다
    const labels = [label('a', [0, 95], [0, 105]), label('b', [0, 95], [0, 105]), label('long', [0, 0], [0, 200])];
    const moved = placeEdgeLabels(labels, []);
    expect([...moved.keys()]).toEqual(['long']);
    expect(gap(boxOf(labels[0], moved), boxOf(labels[2], moved))).toBeGreaterThanOrEqual(4);
  });

  it('풀 수 없는 이름이 앞에 있어도 뒤의 막힌 이름은 먼저 놓아 본다', () => {
    // a·b 는 서로 비킬 자리가 없다. 떨어진 곳의 short 는 long 보다 먼저 놓여야 겹치지 않는다
    const labels = [
      label('a', [0, 95], [0, 105]),
      label('b', [0, 95], [0, 105]),
      label('long', [500, 0], [500, 200]),
      label('short', [500, 95], [500, 105]),
    ];
    const moved = placeEdgeLabels(labels, []);
    expect(gap(boxOf(labels[2], moved), boxOf(labels[3], moved))).toBeGreaterThanOrEqual(4);
  });

  it('막힌 이름이 8곳을 넘어도 모두 떨어뜨린다', () => {
    // 서로 먼 자리 12곳 — 곳마다 긴 선의 이름이 먼저 놓여 짧은 선의 이름을 막는다
    const pairs = Array.from({ length: 12 }, (_, i) => [
      label(`long${i}`, [500 * i, 0], [500 * i, 200]),
      label(`short${i}`, [500 * i, 95], [500 * i, 105]),
    ]);
    const moved = placeEdgeLabels(pairs.flat(), []);
    for (const [long, short] of pairs) {
      expect(gap(boxOf(long, moved), boxOf(short, moved))).toBeGreaterThanOrEqual(4);
    }
  });

  it('한 점에서 갈라지는 막힌 이름은 하나씩 앞으로 보내 모두 떨어뜨린다', () => {
    // 막힌 이름 여럿을 함께 앞으로 보내면 그 이름끼리 다시 막혀 풀리지 않는 배치
    const labels = ([[64, 100, 55], [-83, 153, 82], [28, 93, 54], [-4, 117, 52], [-18, 99, 86]] as const).map(([x, y, width], i) =>
      label(`e${i}`, [0, 0], [x, y], { width }),
    );
    const moved = placeEdgeLabels(labels, []);
    const boxes = labels.map((item) => boxOf(item, moved));
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => expect(gap(a, b)).toBeGreaterThanOrEqual(4)));
  });

  it('자기 관계의 이름이 옮겨 간 자리도 피한다', () => {
    const loops: LoopLabel[] = [40, 48].map((at) => ({ id: `loop${at}`, center: { x: 0, y: 0 }, mid: { x: -at, y: -at }, width: 90, height: 19 }));
    const placed = placeLoopLabels(loops, []);
    // 한가운데가 둘째 자기 관계 이름의 옮긴 자리와 겹치는 선
    const { x1, x2, y1, y2 } = placed.boxes[1];
    const item = label('a', [(x1 + x2) / 2, (y1 + y2) / 2 - 150], [(x1 + x2) / 2, (y1 + y2) / 2 + 150]);
    const moved = placeEdgeLabels([item], [], loops);
    expect(moved.get('loop48')).toEqual(placed.moved.get('loop48'));
    placed.boxes.forEach((box) => expect(gap(boxOf(item, moved), box)).toBeGreaterThanOrEqual(4));
  });

  it('빈자리가 없으면 한가운데에 둔다', () => {
    const moved = placeEdgeLabels([label('a', [0, 0], [0, 200])], [{ x1: -500, y1: -500, x2: 500, y2: 500 }]);
    expect(moved.size).toBe(0);
  });

  it('폭이 0 인 이름은 옮기지도 자리를 차지하지도 않는다', () => {
    const empty = label('empty', [0, 0], [0, 200], { width: 0 });
    expect(placeEdgeLabels([empty, label('a', [0, 0], [0, 200]), empty], []).size).toBe(0);
  });
});

describe('placeLoopLabels', () => {
  /** 원점에 있는 타입의 자기 관계 이름 — 왼쪽 위로 갈수록 바깥이다 */
  const loop = (id: string, at: number): LoopLabel => ({ id, center: { x: 0, y: 0 }, mid: { x: -at, y: -at }, width: 90, height: 19 });

  it('겹치지 않으면 옮기지 않고 제자리 상자를 돌려준다', () => {
    const { moved, boxes } = placeLoopLabels([loop('a', 40)], []);
    expect(moved.size).toBe(0);
    expect(boxes).toEqual([{ x1: -85, y1: -49.5, x2: 5, y2: -30.5 }]);
  });

  it('가까운 이름은 제자리에 두고 나머지를 바깥으로 밀어 서로 4 이상 떨어뜨린다', () => {
    // 주는 순서와 상관없이 타입에 가까운 이름부터 놓는다
    const { moved, boxes } = placeLoopLabels([loop('far', 56), loop('near', 40), loop('mid', 48)], []);
    expect([...moved.keys()].sort()).toEqual(['far', 'mid']);
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => expect(gap(a, b)).toBeGreaterThanOrEqual(4)));
    for (const { dx, dy } of moved.values()) {
      expect(dx).toBeLessThan(0);
      expect(dy).toBeCloseTo(dx, 6);
    }
  });

  it('겹치지 않아도 앞 이름과 4 보다 가까우면 옮기고, 타입 상자와는 겹칠 때만 옮긴다', () => {
    const { moved, boxes } = placeLoopLabels([loop('near', 40), loop('close', 60)], [{ x1: -40, y1: -29, x2: 40, y2: 29 }]);
    expect(moved.has('near')).toBe(false);
    expect(gap(boxes[0], boxes[1])).toBeGreaterThanOrEqual(4);
  });

  it('빈자리가 없으면 제자리에 두고, 폭이 0 인 이름은 자리를 차지하지 않는다', () => {
    const wall = { x1: -900, y1: -900, x2: 900, y2: 900 };
    expect(placeLoopLabels([loop('a', 40)], [wall]).moved.size).toBe(0);
    expect(placeLoopLabels([{ ...loop('a', 40), width: 0 }], []).boxes).toEqual([]);
  });
});
