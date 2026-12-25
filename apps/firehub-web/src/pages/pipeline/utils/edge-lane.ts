/**
 * 줄이 바뀌는 연결선의 빈 길 계산(WD-1969).
 * 파이프라인을 여러 줄로 놓으면 기본 곡선이 다른 스텝 위를 지나므로, 그런 연결만 스텝이 없는 높이의 가로 구간으로 돌린다.
 * 끄는 동안 매 프레임 계산되므로 값싼 상자 검사를 먼저 하고, 곡선 표본 검사는 사이에 있는 스텝만 본다.
 */
import { getBezierPath, Position } from '@xyflow/react';

import { ROW_GAP } from './dagre-layout';

/** 흐름 좌표: 가로 구간의 y, 버튼 묶음의 가운데 x */
export interface EdgeLane {
  laneY: number;
  labelX: number;
}

/** 길을 계산할 때 보는 스텝 상자(흐름 좌표, x·y 는 좌상단) */
export interface LaneNode {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 스텝에서 나가고 들어가는 짧은 가로 구간 */
export const EDGE_STUB = 20;
/** 가로 구간의 위아래로 비워 둘 여유 */
const LANE_MARGIN = 8;
/** 모서리 반지름 */
const CORNER_RADIUS = 8;
/** 곡선이 스텝을 지나는지 볼 때의 표본 수 */
const CURVE_SAMPLES = 64;
/** 같은 길을 쓰는 연결을 벌리는 간격, 벌리는 전체 폭의 절반, 벌린 선과 스텝 사이 최소 여유 */
const SPREAD_STEP = 6;
const SPREAD_HALF = 20;
const SPREAD_CLEARANCE = 2;
/** 버튼 묶음 사이 가로 최소 거리 — 「연결 끊기」까지 펼친 폭(44px)보다 넓다 */
const LABEL_GAP = 48;
/** 세로가 이보다 가까운 버튼만 가로 거리를 본다 — 버튼 높이(20px)에 여유를 더한 값 */
const LABEL_HEIGHT_GAP = 24;

/** 버튼 가운데 자리(흐름 좌표) */
interface Point {
  x: number;
  y: number;
}

/**
 * 곡선으로 남는 연결의 버튼 가운데 — AddStepEdge 와 같은 getBezierPath 값이라야 겹침 판정이 화면과 맞는다.
 * 양 끝을 스텝 가장자리로 잡아도 가운데는 같다(연결점이 좌우 대칭으로 튀어나온다).
 */
export function curveLabel(source: LaneNode, target: LaneNode): Point {
  const [, x, y] = getBezierPath({
    sourceX: source.x + source.width,
    sourceY: source.y + source.height / 2,
    sourcePosition: Position.Right,
    targetX: target.x,
    targetY: target.y + target.height / 2,
    targetPosition: Position.Left,
  });
  return { x, y };
}

/**
 * 출발 오른쪽 가운데에서 도착 왼쪽 가운데로 가는 기본 곡선이 다른 스텝 상자 안을 지나는지.
 * getBezierPath 와 같이 두 제어점의 x 는 두 끝의 가로 가운데다(도착이 오른쪽일 때).
 */
function curveCrossesNode(source: LaneNode, target: LaneNode, nodes: LaneNode[]): boolean {
  const sx = source.x + source.width;
  const sy = source.y + source.height / 2;
  const tx = target.x;
  const ty = target.y + target.height / 2;
  const top = Math.min(sy, ty);
  const bottom = Math.max(sy, ty);
  // 곡선은 두 끝이 만드는 상자를 벗어나지 않는다 — 그 상자에 걸치는 스텝만 표본으로 본다
  const between = nodes.filter(
    (n) =>
      n !== source && n !== target && n.x < tx && n.x + n.width > sx && n.y < bottom && n.y + n.height > top,
  );
  if (between.length === 0) return false;
  const cx = (sx + tx) / 2;
  for (let i = 1; i < CURVE_SAMPLES; i++) {
    const t = i / CURVE_SAMPLES;
    const u = 1 - t;
    const x = u * u * u * sx + 3 * u * t * cx + t * t * t * tx;
    const y = u * u * (u + 3 * t) * sy + t * t * (3 * u + t) * ty;
    if (between.some((n) => x > n.x && x < n.x + n.width && y > n.y && y < n.y + n.height)) return true;
  }
  return false;
}

/**
 * 도착 줄 위쪽의 빈 높이. 도착 스텝 위에서 시작해, 가로 구간을 막는 스텝이 있으면 그 스텝 위로 올리기를 되풀이한다.
 * 올릴 때마다 높이가 반드시 줄어들어 끝난다.
 */
function clearLaneY(targetTop: number, blockers: LaneNode[]): number {
  let laneY = targetTop - ROW_GAP / 2;
  for (;;) {
    let top = Infinity;
    for (const n of blockers) {
      if (n.y - LANE_MARGIN < laneY && n.y + n.height + LANE_MARGIN > laneY) top = Math.min(top, n.y);
    }
    if (top === Infinity) return laneY;
    laneY = top - ROW_GAP / 2;
  }
}

/** 돌아가는 연결 하나 — 가로 구간의 x 범위와 그 범위에 걸친 스텝 */
interface Route {
  id: string;
  left: number;
  right: number;
  laneY: number;
  blockers: LaneNode[];
}

/** 같은 길을 쓰는 연결들의 높이를 벌리고 버튼 자리를 겹치지 않게 고른다. taken 은 이미 버튼이 있는 자리 — 고른 자리를 더한다 */
function placeGroup(group: Route[], lanes: Map<string, EdgeLane>, taken: Point[]): void {
  // 벌릴 수 있는 폭 — 어느 연결의 가로 구간도 스텝에 닿지 않는 만큼
  let half = SPREAD_HALF;
  for (const { laneY, blockers } of group) {
    for (const n of blockers) {
      const distance = n.y >= laneY ? n.y - laneY : laneY - (n.y + n.height);
      half = Math.min(half, Math.max(0, distance - SPREAD_CLEARANCE));
    }
  }
  const step = group.length > 1 ? Math.min(SPREAD_STEP, (half * 2) / (group.length - 1)) : 0;

  group.forEach(({ id, left, right, laneY: baseY }, index) => {
    const center = (left + right) / 2;
    const laneY = baseY + (index - (group.length - 1) / 2) * step;
    const isFree = (x: number) =>
      taken.every((other) => Math.abs(other.y - laneY) >= LABEL_HEIGHT_GAP || Math.abs(other.x - x) >= LABEL_GAP);
    let labelX = center;
    // 가운데가 차 있으면 구간 안에서 48px 씩 좌우로 옮겨 본다. 자리가 없으면 가운데를 쓴다
    if (!isFree(center)) {
      for (let offset = LABEL_GAP; offset <= (right - left) / 2; offset += LABEL_GAP) {
        const free = [center + offset, center - offset].find(isFree);
        if (free !== undefined) {
          labelX = free;
          break;
        }
      }
    }
    taken.push({ x: labelX, y: laneY });
    lanes.set(id, { laneY, labelX });
  });
}

/** 빈 길로 돌아가야 하는 연결만 담는다: 도착이 왼쪽에 있거나, 곡선이 다른 스텝을 지나는 연결 */
export function computeEdgeLanes(
  nodes: LaneNode[],
  edges: { id: string; source: string; target: string }[],
): Map<string, EdgeLane> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const routes: Route[] = [];
  // 곡선으로 남는 연결의 버튼 자리를 먼저 모은다 — 빈 길 버튼이 피해 간다
  const taken: Point[] = [];
  for (const edge of edges) {
    const source = byId.get(edge.source);
    const target = byId.get(edge.target);
    if (!source || !target) continue;
    const goesBack = target.x < source.x + source.width;
    if (!goesBack && !curveCrossesNode(source, target, nodes)) {
      taken.push(curveLabel(source, target));
      continue;
    }

    const from = source.x + source.width + EDGE_STUB;
    const to = target.x - EDGE_STUB;
    const left = Math.min(from, to);
    const right = Math.max(from, to);
    const blockers = nodes.filter((n) => n.x < right && n.x + n.width > left);
    routes.push({ id: edge.id, left, right, blockers, laneY: clearLaneY(target.y, blockers) });
  }

  // 기준 높이가 같은(1px 미만) 연결끼리 묶는다 — 묶음 안 순서는 연결 목록 순서라 끄는 동안에도 흔들리지 않는다
  const groups: Route[][] = [];
  for (const route of routes) {
    const group = groups.find((g) => Math.abs(g[0].laneY - route.laneY) < 1);
    if (group) group.push(route);
    else groups.push([route]);
  }
  const lanes = new Map<string, EdgeLane>();
  for (const group of groups) placeGroup(group, lanes, taken);
  return lanes;
}

/**
 * 출발 → 오른쪽 짧은 구간 → laneY 가로 구간 → 도착 왼쪽 짧은 구간 → 도착.
 * 모서리는 반지름 8 로 둥글게(구간이 짧으면 그 절반까지). 도착이 왼쪽이든 오른쪽이든 같다.
 */
export function lanePath(
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
  laneY: number,
): string {
  const points = [
    { x: sourceX, y: sourceY },
    { x: sourceX + EDGE_STUB, y: sourceY },
    { x: sourceX + EDGE_STUB, y: laneY },
    { x: targetX - EDGE_STUB, y: laneY },
    { x: targetX - EDGE_STUB, y: targetY },
    { x: targetX, y: targetY },
  ];
  let path = `M ${sourceX} ${sourceY}`;
  for (let i = 1; i < points.length - 1; i++) {
    const prev = points[i - 1];
    const corner = points[i];
    const next = points[i + 1];
    const before = Math.hypot(corner.x - prev.x, corner.y - prev.y);
    const after = Math.hypot(next.x - corner.x, next.y - corner.y);
    const radius = Math.min(CORNER_RADIUS, before / 2, after / 2);
    if (radius <= 0) {
      path += ` L ${corner.x} ${corner.y}`;
      continue;
    }
    // 모서리 앞뒤로 반지름만큼 떨어진 두 점을 모서리를 제어점으로 잇는다
    path += ` L ${corner.x + ((prev.x - corner.x) / before) * radius} ${corner.y + ((prev.y - corner.y) / before) * radius}`;
    path += ` Q ${corner.x} ${corner.y} ${corner.x + ((next.x - corner.x) / after) * radius} ${corner.y + ((next.y - corner.y) / after) * radius}`;
  }
  return `${path} L ${targetX} ${targetY}`;
}
