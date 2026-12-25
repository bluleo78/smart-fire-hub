/**
 * 지식 모델 도식의 관계 이름이 서로 겹치거나 타입 상자에 가리지 않게 자리를 정한다(WD-1960).
 * cytoscape 는 관계 이름을 선 한가운데에 두어, 한 타입에서 갈라지는 선들의 이름이 같은 높이에 몰린다.
 * 겹치는 이름만 자기 선을 따라 옮긴다. 좌표는 모두 모델 좌표라 한 번 정하면 모든 배율에 맞는다.
 * cytoscape 와 떼어 둔 순수 함수다.
 */
import { type Box, createGrid } from './graph-name-layout';

interface Point {
  x: number;
  y: number;
}

export interface EdgeLabel {
  id: string;
  /** 선의 출발·한가운데·도착점. 자기 자신을 잇는 관계는 옮길 수 없으므로 여기에 넣지 않고 장애물로 준다 */
  from: Point;
  mid: Point;
  to: Point;
  width: number;
  height: number;
  /** 먼저 옮겨 볼 쪽 */
  prefer: 'source' | 'target';
}

/** 이름 상자 둘레에 비워 두는 여백 */
const LABEL_GAP = 4;
/** 선 위 자리를 옮겨 보는 간격과, 한가운데에서 벗어나는 최대 걸음 수(t = 0.15~0.85) */
const STEP = 0.05;
const MAX_STEPS = 7;
/** 막힌 이름을 앞으로 보내 다시 놓는 것까지 합한 최대 훑기 횟수 */
const MAX_PASSES = 8;

/** from·mid·to 를 지나는 2차 곡선 위의 점 — t 0.5 가 mid 다. 곧은 선이면 선분 위의 점이 된다 */
function pointAt({ from, mid, to }: EdgeLabel, t: number): Point {
  const axis = (a: number, m: number, b: number) => {
    const control = 2 * m - (a + b) / 2;
    return (1 - t) * (1 - t) * a + 2 * t * (1 - t) * control + t * t * b;
  };
  return { x: axis(from.x, mid.x, to.x), y: axis(from.y, mid.y, to.y) };
}

function boxAround({ x, y }: Point, width: number, height: number): Box {
  return { x1: x - width / 2, y1: y - height / 2, x2: x + width / 2, y2: y + height / 2 };
}

/**
 * 옮길 이름만 돌려준다 — 값은 선 한가운데에서 옮긴 거리(모델 좌표).
 * 순서대로 놓으며, 한가운데 → 가까운 자리부터 prefer 쪽·반대쪽 순으로 빈자리를 찾는다. 놓은 이름은 뒤의 이름이 피한다.
 * 앞선 이름이 자리를 차지해 빈자리가 없는 이름(막힌 이름)이 생기면, 그 이름을 맨 앞으로 보내 처음부터 다시 놓는다.
 * 한 이름은 한 번만 앞으로 보낸다 — 서로 비킬 자리가 없는 둘이 번갈아 앞으로 가며 뒤의 막힌 이름을 가로막지 않게 한다.
 * 끝까지 남으면 막힌 이름이 가장 적었던 결과를 쓰며, 막힌 이름은 한가운데에 둔다.
 */
export function placeEdgeLabels(labels: EdgeLabel[], obstacles: Box[]): Map<string, { dx: number; dy: number }> {
  /** 주어진 순서로 한 번 놓는다 */
  const pass = (order: EdgeLabel[]) => {
    const grid = createGrid();
    obstacles.forEach(grid.add);
    const moved = new Map<string, { dx: number; dy: number }>();
    const blocked: EdgeLabel[] = [];

    for (const label of order) {
      const { id, mid, width, height } = label;
      if (width <= 0) continue;
      const isFree = (point: Point) => !grid.hits(boxAround(point, width + 2 * LABEL_GAP, height + 2 * LABEL_GAP));
      const sign = label.prefer === 'target' ? 1 : -1;
      let chosen: Point | undefined = isFree(mid) ? mid : undefined;
      for (let step = 1; !chosen && step <= MAX_STEPS; step++) {
        chosen = [sign, -sign].map((side) => pointAt(label, 0.5 + side * step * STEP)).find(isFree);
      }
      if (!chosen) blocked.push(label);
      else if (chosen !== mid) moved.set(id, { dx: chosen.x - mid.x, dy: chosen.y - mid.y });
      grid.add(boxAround(chosen ?? mid, width, height));
    }
    return { moved, blocked };
  };

  let order = labels;
  let best = pass(order);
  let last = best;
  const promoted = new Set<EdgeLabel>();
  for (let count = 1; count < MAX_PASSES; count++) {
    const first = last.blocked.find((label) => !promoted.has(label));
    if (!first) break;
    promoted.add(first);
    order = [first, ...order.filter((label) => label !== first)];
    last = pass(order);
    if (last.blocked.length < best.blocked.length) best = last;
  }
  return best.moved;
}
