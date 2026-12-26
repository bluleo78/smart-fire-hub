/**
 * WD-2052: 지식 모델 캔버스의 배치 — 관계 없는 타입은 격자로, 관계가 있는 타입은 지금처럼 계층으로 놓는 순수 함수.
 *
 * 왜: 관계 없는 타입은 모두 «들어오는 관계가 없는 노드»라 계층 배치의 맨 위 한 줄에 놓여, 30개면 화면 맞춤 뒤 이름이 4px 까지 줄었다.
 * 옆 상세·편집 패널을 열 때는 다시 배치하지 않고 화면 맞춤만 하므로(WD-1829) 배치할 때 패널 자리를 미리 비워 둔다.
 */
import { READABLE_ZOOM } from './dockedPanelView';
import { computeSchemaBreadthfirst, LAYOUT_PADDING, LAYOUT_SPACING, type LayoutNode } from './schemaBreadthfirst';

/** 옆 상세·편집 패널의 폭(px) — TypeDetailPanel·OntologyPage 편집 패널의 w-80 과 같아야 한다. */
const PANEL_WIDTH = 320;
/** 캔버스 영역이 이보다 좁으면 패널이 아래 시트로 떠서 폭을 뺏지 않는다 — 같은 두 곳의 @max-[600px]/kg-canvas 와 같아야 한다. */
const SHEET_BREAKPOINT = 600;
/** 격자 세로 칸의 최소 여유(노드 높이 대비) */
const ROW_SLACK = 1.25;
/** 계층의 마지막 줄에서 격자의 첫 줄까지의 칸 수 — 한 칸을 비워 두 덩어리를 구분한다. */
const BLOCK_GAP = 2;
/**
 * 격자 위에 놓는 계층의 최소 줄 간격(LAYOUT_SPACING 을 곱한 뒤). 관계 이름은 선을 따라 비켜 겹침을 피하는데(WD-1960),
 * 노드 크기만 보는 최소 간격(약 108)에서는 비킬 자리가 없어 이름이 겹친다.
 */
const LINKED_ROW_GAP = 160;

export interface LayoutArea {
  width: number;
  height: number;
  /** 지금 옆에 붙은 패널 폭, 없으면 0 */
  docked: number;
}

type Positions = Map<string, { x: number; y: number }>;
type Edges = { source: string; target: string }[];

const ysOf = (positions: Positions) => [...positions.values()].map((p) => p.y);

/** 돌려주는 좌표는 LAYOUT_SPACING 을 곱하기 전 값이다(cytoscape 가 뒤에 곱한다). 칸 간격도 같은 단위다. */
export function computeSchemaLayout(nodes: LayoutNode[], edges: Edges, area: LayoutArea): Positions {
  const { width, height, docked } = area;
  const fullWidth = width + docked;
  // 패널이 열려도 가로가 넘치지 않아야 하는 폭
  const safeWidth = docked > 0 || width < SHEET_BREAKPOINT ? width : width - PANEL_WIDTH;

  const hierarchy = (members: LayoutNode[], w: number, h: number) =>
    computeSchemaBreadthfirst(members, edges, { x1: 0, y1: 0, w, h });

  // 자기 관계만 있는 타입도 계층에 남긴다(고리·이름이 격자의 윗줄과 겹친다).
  const connected = new Set(edges.flatMap((e) => [e.source, e.target]));
  const isolated = nodes.filter((n) => !connected.has(n.id));
  const linked = nodes.filter((n) => connected.has(n.id));

  const current = hierarchy(nodes, width, height);
  if (isolated.length < 2) return current;

  /** members 가 간격 배율 뒤 노드 크기까지 넣어 차지하는 상자의 폭·높이 */
  const sizeOf = (positions: Positions, members: LayoutNode[]) => {
    let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const n of members) {
      const { x, y } = positions.get(n.id)!;
      left = Math.min(left, x * LAYOUT_SPACING - n.boxW / 2);
      right = Math.max(right, x * LAYOUT_SPACING + n.boxW / 2);
      top = Math.min(top, y * LAYOUT_SPACING - n.boxH / 2);
      bottom = Math.max(bottom, y * LAYOUT_SPACING + n.boxH / 2);
    }
    return { w: right - left, h: bottom - top };
  };
  /** 여백을 둔 w×height 에 맞출 때의 가로·세로 배율 */
  const fitOf = (size: { w: number; h: number }, w: number) => ({
    x: (w - LAYOUT_PADDING * 2) / size.w,
    y: (height - LAYOUT_PADDING * 2) / size.h,
  });
  const scaleAt = (positions: Positions, w: number) => {
    const fit = fitOf(sizeOf(positions, nodes), w);
    return Math.min(fit.x, fit.y);
  };

  /** 읽히는 배율로 놓아도 안전 폭에 드는지 — 패널이 열린 화면은 그 배율 아래로 줄이지 않아(fitBesidePanel) 넘치면 양 끝이 잘린다. */
  const fitsBesidePanel = (size: { w: number }) => size.w * READABLE_ZOOM <= safeWidth;

  // 패널이 없는 전체 폭에서 이미 읽히고 패널이 열려도 잘리지 않으면 지금 배치를 바꾸지 않는다.
  const undocked = docked > 0 ? hierarchy(nodes, fullWidth, height) : current;
  const currentScale = scaleAt(undocked, fullWidth);
  const currentReadable = currentScale >= READABLE_ZOOM;
  if (currentReadable && fitsBesidePanel(sizeOf(undocked, nodes))) return current;

  const nodeW = Math.max(...isolated.map((n) => n.boxW));
  const nodeH = Math.max(...isolated.map((n) => n.boxH));
  const minCell = { w: nodeW, h: nodeH * ROW_SLACK };
  /** 격자 위의 계층 — 줄이 둘 이상인데 간격이 LINKED_ROW_GAP 보다 좁으면 y 를 고르게 늘린다. */
  const linkedTop = (h: number): Positions => {
    const positions = hierarchy(linked, safeWidth, h);
    const ys = [...new Set(ysOf(positions))].sort((a, b) => a - b);
    const stretch = ys.length > 1 ? Math.max(1, LINKED_ROW_GAP / ((ys[1] - ys[0]) * LAYOUT_SPACING)) : 1;
    return new Map([...positions].map(([id, { x, y }]) => [id, { x, y: y * stretch }]));
  };
  const minTop = linkedTop(0);

  /** 위에 계층(top), 그 아래에 columns 열 격자를 가로 가운데를 맞춰 놓는다. */
  const place = (columns: number, cell: { w: number; h: number }, top: Positions): Positions => {
    const positions: Positions = new Map(top);
    const gridTop = top.size > 0 ? Math.max(...ysOf(top)) + BLOCK_GAP * cell.h : 0;
    isolated.forEach((n, i) => {
      positions.set(n.id, {
        x: safeWidth / 2 + ((i % columns) - (columns - 1) / 2) * cell.w,
        y: gridTop + Math.floor(i / columns) * cell.h,
      });
    });
    return positions;
  };

  // 열 수는 패널이 닫힌 전체 폭에서 읽히는 것 가운데 고른다: 격자가 계층보다 넓어지지 않거나(전체 폭이 그대로다)
  // 안전 폭의 화면 맞춤이 가로를 자르지 않는 가장 큰 수(widest). 계층 폭 조건이 없으면 넓은 계층 아래 격자가 세로로 길쭉해진다.
  // 그 수가 안전 폭에서 읽히지 않으면, 패널이 열려도 폭 안에 드는 것 가운데 가장 크게 보이는 수(best)를 쓴다.
  // 둘 다 없으면 패널 자리를 비우지 않고 전체 폭에서 가장 크게 보이는 수(roomy)를 쓴다 — 패널을 열면 양 끝이 잘릴 수 있지만
  // 늘 읽을 수 없는 것보다 낫다(고른 타입은 패널을 열 때 보이는 자리로 옮겨진다).
  const topWidth = linked.length > 0 ? sizeOf(minTop, linked).w : 0;
  let widest = { columns: 0, scale: -Infinity };
  let best = { columns: 0, scale: -Infinity };
  let roomy = { columns: 1, scale: -Infinity };
  for (let c = 1; c <= isolated.length; c += 1) {
    const placed = place(c, minCell, minTop);
    const size = sizeOf(placed, nodes);
    const underTop = sizeOf(placed, isolated).w <= topWidth;
    const fit = fitOf(size, safeWidth);
    const fullScale = Math.min(1, fitOf(size, fullWidth).x, fit.y);
    // 배율이 같으면 적은 열을 두되, 계층 폭 안에서는 넓힌다(패널을 열 때 더 잘리지 않는다).
    if (fullScale > roomy.scale || (underTop && fullScale >= roomy.scale)) roomy = { columns: c, scale: fullScale };
    if (fullScale < READABLE_ZOOM) continue;
    const scale = Math.min(1, fit.x, fit.y);
    if (underTop || fit.x >= READABLE_ZOOM) widest = { columns: c, scale };
    if (scale >= best.scale && fitsBesidePanel(size)) best = { columns: c, scale };
  }
  const safe = widest.scale >= Math.min(READABLE_ZOOM, best.scale) ? widest : best;
  const columns = safe.columns || roomy.columns;

  // 남는 자리를 배율 1 까지만 채워 벌린다 — 그래서 위에서 고른 배율보다 작아지지 않는다.
  const rows = Math.ceil(isolated.length / columns);
  const topYs = ysOf(minTop);
  const topSpan = linked.length > 0 ? Math.max(...topYs) - Math.min(...topYs) : 0;
  const rowSteps = rows - 1 + (linked.length > 0 ? BLOCK_GAP : 0);
  const cellW =
    columns > 1
      ? Math.max(minCell.w, (safeWidth - LAYOUT_PADDING * 2 - nodeW) / ((columns - 1) * LAYOUT_SPACING))
      : minCell.w;
  // 맨 위 줄은 계층, 맨 아래 줄은 격자라 바깥으로 나오는 반 높이가 서로 다를 수 있다.
  const edgeH = linked.length > 0 ? (Math.max(...linked.map((n) => n.boxH)) + nodeH) / 2 : nodeH;
  const freeH = height - LAYOUT_PADDING * 2 - edgeH - topSpan * LAYOUT_SPACING;
  // 세로 칸은 가로 칸보다 크게 벌리지 않는다.
  const cellH = rowSteps > 0 ? Math.max(minCell.h, Math.min(cellW, freeH / (rowSteps * LAYOUT_SPACING))) : minCell.h;
  // 격자가 쓰고 남은 높이는 계층에 준다(최소 간격 아래로는 계층 배치가 스스로 막는다).
  const gridH = edgeH + rowSteps * cellH * LAYOUT_SPACING;
  const grid = place(columns, { w: cellW, h: cellH }, linkedTop((height - gridH) / LAYOUT_SPACING));

  const gridScale = scaleAt(grid, fullWidth);
  // 이미 읽히던 배치는 격자가 읽히면서 잘림까지 없앨 때만 바꾼다.
  if (currentReadable) return gridScale >= READABLE_ZOOM && fitsBesidePanel(sizeOf(grid, nodes)) ? grid : current;
  // 1e-9: 폭이 같은 두 배치가 부동소수 오차로 뒤바뀌지 않게 한다.
  return gridScale > currentScale + 1e-9 ? grid : current;
}
