/**
 * 지식 모델 도식의 관계 이름이 서로 겹치거나 타입 상자에 가리지 않게 자리를 정한다(WD-1960).
 * cytoscape 는 관계 이름을 선 한가운데에 두어, 한 타입에서 갈라지는 선들의 이름이 같은 높이에 몰린다.
 * 겹치는 이름만 자기 선을 따라 옮긴다(자기 자신을 잇는 관계는 타입 바깥쪽으로). 좌표는 모두 모델 좌표라 한 번 정하면 모든 배율에 맞는다.
 * cytoscape 와 떼어 둔 순수 함수다.
 */
import { type Box, createGrid } from './graph-name-layout';

interface Point {
  x: number;
  y: number;
}

export interface EdgeLabel {
  id: string;
  /** 선의 출발·한가운데·도착점. 자기 자신을 잇는 관계는 LoopLabel 로 따로 놓는다 */
  from: Point;
  mid: Point;
  to: Point;
  width: number;
  height: number;
  /** 먼저 옮겨 볼 쪽 */
  prefer: 'source' | 'target';
}

/** 자기 자신을 잇는 관계의 이름 — 선 위에 옮길 자리가 없어 타입에서 바깥쪽으로 비킨다 */
export interface LoopLabel {
  id: string;
  /** 타입 상자의 한가운데 — 여기서 mid 로 향하는 쪽이 바깥이다 */
  center: Point;
  mid: Point;
  width: number;
  height: number;
}

type Offsets = Map<string, { dx: number; dy: number }>;

/** 이름 상자 둘레에 비워 두는 여백 */
const LABEL_GAP = 4;
/** 선 위 자리를 옮겨 보는 간격과, 한가운데에서 벗어나는 최대 걸음 수(t = 0.15~0.85) */
const STEP = 0.05;
const MAX_STEPS = 7;
/** 자기 관계의 이름을 바깥으로 옮겨 보는 간격(모델 px)과 최대 걸음 수 */
const LOOP_STEP = 6;
const LOOP_MAX_STEPS = 50;
/** 막힌 이름을 앞으로 보내 다시 놓는 것까지 합한 최대 훑기 횟수 */
const MAX_PASSES = 12;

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

/** 이름 둘레의 여백까지 넣은 상자 */
const spacedBox = (point: Point, { width, height }: { width: number; height: number }) =>
  boxAround(point, width + 2 * LABEL_GAP, height + 2 * LABEL_GAP);

/** 이름이 옮겨 다닐 수 있는 범위 — 이 범위가 겹치지 않는 두 이름은 서로의 자리를 막지 않는다 */
function reachOf(label: EdgeLabel): Box {
  const boxes = [label.from, label.mid, label.to].map((point) => spacedBox(point, label));
  return {
    x1: Math.min(...boxes.map((b) => b.x1)),
    y1: Math.min(...boxes.map((b) => b.y1)),
    x2: Math.max(...boxes.map((b) => b.x2)),
    y2: Math.max(...boxes.map((b) => b.y2)),
  };
}

/** 앞에서부터, 이미 고른 이름과 범위가 겹치지 않는 이름만 고른다 */
function pickApart(labels: EdgeLabel[]): EdgeLabel[] {
  const taken = createGrid();
  return labels.filter((label) => {
    const reach = reachOf(label);
    if (taken.hits(reach)) return false;
    taken.add(reach);
    return true;
  });
}

/**
 * 자기 관계의 이름을 놓는다 — 옮긴 거리(moved)와, 다른 이름이 피할 놓인 상자(boxes)를 돌려준다.
 * 타입에 가까운 이름부터 놓으며, 막힐 때만 타입 반대쪽으로 밀어 첫 빈자리에 둔다. 빈자리가 없으면 제자리에 둔다.
 * 제자리를 볼 때 타입 상자와는 여백을 따지지 않는다 — 자기 타입에 바짝 붙은 이름은 원래 그런 모양이라 밀지 않는다.
 */
export function placeLoopLabels(loops: LoopLabel[], obstacles: Box[]): { moved: Offsets; boxes: Box[] } {
  const grid = createGrid();
  obstacles.forEach(grid.add);
  const moved: Offsets = new Map();
  const boxes: Box[] = [];
  const names = createGrid();
  const distance = ({ center, mid }: LoopLabel) => Math.hypot(mid.x - center.x, mid.y - center.y);
  /** 타입 반대쪽으로 가며 찾은 첫 빈자리 */
  const findOutward = (loop: LoopLabel): Point | undefined => {
    const { center, mid } = loop;
    const length = distance(loop) || 1;
    for (let step = 1; step <= LOOP_MAX_STEPS; step++) {
      const ratio = (step * LOOP_STEP) / length;
      const point = { x: mid.x + (mid.x - center.x) * ratio, y: mid.y + (mid.y - center.y) * ratio };
      if (!grid.hits(spacedBox(point, loop))) return point;
    }
    return undefined;
  };

  for (const loop of [...loops].sort((a, b) => distance(a) - distance(b))) {
    const { id, mid, width, height } = loop;
    if (width <= 0) continue;
    const isBlocked = grid.hits(boxAround(mid, width, height)) || names.hits(spacedBox(mid, loop));
    const point = isBlocked ? findOutward(loop) : undefined;
    if (point) moved.set(id, { dx: point.x - mid.x, dy: point.y - mid.y });
    const box = boxAround(point ?? mid, width, height);
    grid.add(box);
    names.add(box);
    boxes.push(box);
  }
  return { moved, boxes };
}

/**
 * 옮길 이름만 돌려준다 — 값은 선 한가운데에서 옮긴 거리(모델 좌표).
 * 순서대로 놓으며, 한가운데 → 가까운 자리부터 prefer 쪽·반대쪽 순으로 빈자리를 찾는다. 놓은 이름은 뒤의 이름이 피한다.
 * 앞선 이름이 자리를 차지해 빈자리가 없는 이름(막힌 이름)이 생기면, 그 이름을 맨 앞으로 보내 처음부터 다시 놓는다.
 * 서로 먼 곳의 막힌 이름은 한꺼번에 보낸다 — 하나씩 보내면 큰 스키마에서 차례가 오기 전에 훑기 횟수가 끝난다.
 * 가까운 이름끼리는 하나씩 보낸다 — 함께 보내면 그 이름끼리 다시 막혀, 하나씩이면 풀릴 배치가 풀리지 않는다.
 * 한 이름은 한 번만 앞으로 보낸다 — 서로 비킬 자리가 없는 둘이 번갈아 앞으로 가며 뒤의 막힌 이름을 가로막지 않게 한다.
 * 자기 관계의 이름(loops)은 먼저 놓고, 놓인 자리를 장애물로 삼아 다른 이름이 피한다.
 * 끝까지 남으면 막힌 이름이 가장 적었던 결과를 쓰며, 막힌 이름은 한가운데에 둔다.
 */
export function placeEdgeLabels(labels: EdgeLabel[], obstacles: Box[], loops: LoopLabel[] = []): Offsets {
  const loopNames = placeLoopLabels(loops, obstacles);
  /** 주어진 순서로 한 번 놓는다 */
  const pass = (order: EdgeLabel[]) => {
    const grid = createGrid();
    obstacles.forEach(grid.add);
    loopNames.boxes.forEach(grid.add);
    const moved: Offsets = new Map();
    const blocked: EdgeLabel[] = [];

    for (const label of order) {
      const { id, mid, width, height } = label;
      if (width <= 0) continue;
      const isFree = (point: Point) => !grid.hits(spacedBox(point, label));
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
    const next = new Set(pickApart(last.blocked.filter((label) => !promoted.has(label))));
    if (next.size === 0) break;
    next.forEach((label) => promoted.add(label));
    order = [...next, ...order.filter((label) => !next.has(label))];
    last = pass(order);
    if (last.blocked.length < best.blocked.length) best = last;
  }
  return new Map([...loopNames.moved, ...best.moved]);
}
