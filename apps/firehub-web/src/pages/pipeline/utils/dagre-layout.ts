import dagre from '@dagrejs/dagre';
import type { Edge,Node } from '@xyflow/react';

/** 파이프라인 StepNode 기준 기본 노드 크기 — 배치와 첫 화면 경계 계산(PipelineCanvas)이 같은 값을 쓴다(WD-1293) */
export const DEFAULT_NODE_WIDTH = 220;
export const DEFAULT_NODE_HEIGHT = 100;

/** 배치할 캔버스의 화면 크기(px) */
export interface CanvasSize {
  width: number;
  height: number;
}

/** 「전체 보기」 맞춤 여백(px) — 줄 수 계산과 실제 맞춤이 같은 값을 써야 이름 크기가 어긋나지 않는다(WD-1969) */
export const FIT_PADDING = { top: 56, right: 44, bottom: 16, left: 76 } as const;
/** 여러 줄로 놓을 때 줄 사이 간격 — 줄이 바뀌는 연결선이 지나가는 길(WD-1969) */
export const ROW_GAP = 64;
/** 여러 줄로 놓을 때 단 사이 가로 간격 */
const COLUMN_GAP = 90;
/** 같은 단 안 세로 간격 — 한 줄 배치와 여러 줄 배치가 같다 */
export const NODE_GAP = 60;
/** 스텝 이름 글자 크기(StepNode)와, 「전체 보기」에서 읽히는 최소 크기 */
const NAME_FONT_SIZE = 14;
const MIN_NAME_SIZE = 10;

type Point = { x: number; y: number };
/** 노드 id → 좌상단 좌표 */
type Positions = Map<string, Point>;

/** 맞춤 여백을 뺀, 스텝이 들어갈 수 있는 화면 크기(px) */
function availableSize(canvas: CanvasSize): CanvasSize {
  return {
    width: canvas.width - FIT_PADDING.left - FIT_PADDING.right,
    height: canvas.height - FIT_PADDING.top - FIT_PADDING.bottom,
  };
}

/** 모든 노드를 감싸는 상자의 크기(흐름 좌표) */
function boundsSize(points: Iterable<Point>, nodeWidth: number, nodeHeight: number): CanvasSize {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const { x, y } of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { width: maxX - minX + nodeWidth, height: maxY - minY + nodeHeight };
}

/**
 * 「전체 보기」에 실제로 쓸 여백. 최소 배율에서도 여백 안에 다 들어가지 않는 축은 여백을 0 으로 한다(WD-1969) —
 * xyflow 는 그때 위·왼쪽 여백을 먼저 지키려고 내용을 밀어, 캔버스에는 들어갈 아래·오른쪽 스텝까지 잘린다(스텝 120개).
 */
export function fitPadding(
  positions: Point[],
  canvas: CanvasSize | null | undefined,
  minZoom: number,
  nodeWidth = DEFAULT_NODE_WIDTH,
  nodeHeight = DEFAULT_NODE_HEIGHT,
): { top: number; right: number; bottom: number; left: number } {
  // 크기를 못 재면(0) 판단하지 않는다
  if (!canvas || canvas.width <= 0 || canvas.height <= 0 || positions.length === 0) return { ...FIT_PADDING };
  const available = availableSize(canvas);
  const bounds = boundsSize(positions, nodeWidth, nodeHeight);
  const overflowX = bounds.width * minZoom > available.width;
  const overflowY = bounds.height * minZoom > available.height;
  return {
    top: overflowY ? 0 : FIT_PADDING.top,
    bottom: overflowY ? 0 : FIT_PADDING.bottom,
    left: overflowX ? 0 : FIT_PADDING.left,
    right: overflowX ? 0 : FIT_PADDING.right,
  };
}

export function getLayoutedElements(
  nodes: Node[],
  edges: Edge[],
  direction: 'LR' | 'TB' = 'LR',
  // 실제 노드 크기에 맞춰 dagre 배치·오프셋을 계산하기 위한 파라미터.
  // 기본값(220/100)은 파이프라인 StepNode 기준 — 온톨로지 등 다른 폭의 노드는 값을 넘겨 겹침을 방지한다.
  nodeWidth = DEFAULT_NODE_WIDTH,
  nodeHeight = DEFAULT_NODE_HEIGHT,
  // 주면 이름이 읽히도록 여러 줄로 나눈다('LR' 만). 없거나 크기를 못 재면 한 줄(WD-1969)
  canvas?: CanvasSize | null,
): { nodes: Node[]; edges: Edge[] } {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: direction, nodesep: NODE_GAP, ranksep: 150 });

  nodes.forEach((node) => g.setNode(node.id, { width: nodeWidth, height: nodeHeight }));
  edges.forEach((edge) => g.setEdge(edge.source, edge.target));
  dagre.layout(g);

  const oneRow: Positions = new Map(
    nodes.map((node) => {
      const pos = g.node(node.id);
      return [node.id, { x: pos.x - nodeWidth / 2, y: pos.y - nodeHeight / 2 }];
    }),
  );
  const positions =
    direction === 'LR' && canvas ? wrapRows(oneRow, canvas, nodeWidth, nodeHeight) : oneRow;

  return { nodes: nodes.map((node) => ({ ...node, position: positions.get(node.id)! })), edges };
}

/**
 * 한 줄 배치에서 이름이 10px 보다 작아지면 단(같은 x)을 여러 줄로 나눈다.
 * 읽히는 가장 적은 줄 수를 고르고, 그런 줄 수가 없으면 이름이 가장 크게 보이는 것을 고른다.
 * dagre 를 다시 돌리지 않고 한 줄 결과를 옮겨 놓기만 한다(스텝이 많아도 빠르게).
 */
function wrapRows(
  oneRow: Positions,
  canvas: CanvasSize,
  nodeWidth: number,
  nodeHeight: number,
): Positions {
  const available = availableSize(canvas);
  if (available.width <= 0 || available.height <= 0) return oneRow;

  // 「전체 보기」에서 보일 이름 크기 — 맞춤 배율은 1 을 넘지 않는다
  const nameSize = (positions: Positions) => {
    const bounds = boundsSize(positions.values(), nodeWidth, nodeHeight);
    return NAME_FONT_SIZE * Math.min(1, available.width / bounds.width, available.height / bounds.height);
  };

  let best = oneRow;
  let bestSize = nameSize(oneRow);
  if (bestSize >= MIN_NAME_SIZE) return oneRow;

  // 단 = x 가 같은 노드 묶음(x 오름차순), 단 안 순서 = dagre 의 y 오름차순
  const byX = new Map<number, string[]>();
  for (const [id, { x }] of oneRow) {
    const rank = byX.get(x);
    if (rank) rank.push(id);
    else byX.set(x, [id]);
  }
  const ranks = [...byX.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, ids]) => ids.sort((a, b) => oneRow.get(a)!.y - oneRow.get(b)!.y));

  for (let rowCount = 2; rowCount <= ranks.length; rowCount++) {
    const columns = Math.ceil(ranks.length / rowCount);
    // 이 열 수로는 rowCount 줄이 나오지 않으면 건너뛴다(같은 배치를 두 번 만들지 않는다)
    if (Math.ceil(ranks.length / columns) !== rowCount) continue;

    const positions: Positions = new Map();
    let top = 0;
    for (let start = 0; start < ranks.length; start += columns) {
      const row = placeRow(ranks.slice(start, start + columns), nodeWidth, nodeHeight);
      for (const [id, { x, y }] of row.positions) positions.set(id, { x, y: top + y });
      top += row.height + ROW_GAP;
    }

    const size = nameSize(positions);
    if (size >= MIN_NAME_SIZE) return positions;
    // 크기가 같으면 먼저 본(줄이 적은) 것을 둔다
    if (size > bestSize) {
      best = positions;
      bestSize = size;
    }
  }
  return best;
}

/** 한 줄에 들어갈 단들을 놓는다. y 는 줄 윗변 기준 */
function placeRow(
  ranks: string[][],
  nodeWidth: number,
  nodeHeight: number,
): { positions: Positions; height: number } {
  const stackHeight = (count: number) => count * nodeHeight + (count - 1) * NODE_GAP;
  const height = Math.max(...ranks.map((ids) => stackHeight(ids.length)));
  const positions: Positions = new Map();
  ranks.forEach((ids, column) => {
    // 단마다 쌓아 그 줄에서 가장 높은 단의 세로 가운데에 맞춘다
    const top = (height - stackHeight(ids.length)) / 2;
    ids.forEach((id, i) => {
      positions.set(id, { x: column * (nodeWidth + COLUMN_GAP), y: top + i * (nodeHeight + NODE_GAP) });
    });
  });
  return { positions, height };
}
