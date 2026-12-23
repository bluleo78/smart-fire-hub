/**
 * WD-1722: 지식 모델 캔버스의 계층형(하향) 배치 좌표 계산 — cytoscape 내장 breadthfirst 와 같은 좌표를 내는 순수 함수.
 *
 * 왜 내장 배치를 그대로 돌리지 않나: 내장 breadthfirst 는 노드마다 scratch 에 depth/index 를 여러 번 쓰고, cytoscape 는 scratch 를
 * 쓸 때마다 그 노드의 스타일을 무효로 만든다(scratch 정의의 updateStyle: true). 그래서 배치 한 번에 전체 노드의 스타일·라벨 크기를
 * 다시 계산해 150유형에서 한 작업이 길어졌고, 배치 안이라 나눌 수도 없었다. 계산 자체는 아주 싸서 워커로 보낼 필요가 없다.
 * 좌표가 내장 배치와 같다는 것은 schemaBreadthfirst.test.ts 가 실제 cytoscape 와 견줘 지킨다 — cytoscape 를 올릴 때 함께 본다.
 */

/** 배치 여백(px) — 화면 맞춤(fit)에도 같은 값을 쓴다. */
export const LAYOUT_PADDING = 40;
/** 배치 뒤 중심에서 벌리는 배율 — cytoscape 의 spacingFactor 로 넘긴다(여기서 곱하지 않는다). */
export const LAYOUT_SPACING = 1.3;

/** 배치할 노드 — w·h 는 겹침 방지에 쓰는 크기(layoutDimensions), boxW·boxH 는 평균 크기에 쓰는 라벨 뺀 경계 상자. */
export interface LayoutNode {
  id: string;
  w: number;
  h: number;
  boxW: number;
  boxH: number;
  /** 다른 노드에서 들어오는 엣지가 없다 — 필터로 숨은 엣지까지 세므로(내장 배치와 같게) 호출하는 쪽이 정한다. */
  isRoot: boolean;
}

interface Extent {
  x1: number;
  y1: number;
  w: number;
  h: number;
}

/** 노드·엣지(양 끝이 모두 nodes 에 있는 것만)와 배치할 영역(캔버스에서 상세 시트가 가린 높이를 뺀 크기)으로 노드 좌표를 계산한다. */
export function computeSchemaBreadthfirst(
  nodes: LayoutNode[],
  edges: { source: string; target: string }[],
  extent: Extent,
): Map<string, { x: number; y: number }> {
  const targets = new Map<string, string[]>(nodes.map((n) => [n.id, []]));
  const neighbors = new Map<string, Set<string>>(nodes.map((n) => [n.id, new Set()]));
  for (const { source, target } of edges) {
    if (source === target) continue; // 자기 자신을 잇는 관계는 깊이에 영향이 없다
    targets.get(source)?.push(target);
    neighbors.get(source)?.add(target);
    neighbors.get(target)?.add(source);
  }

  // 1) 들어오는 관계가 없는 노드에서 시작하는 너비 우선 탐색으로 깊이를 매긴다.
  const depthOf = new Map<string, number>();
  const queue = nodes.filter((n) => n.isRoot).map((n) => n.id);
  queue.forEach((id) => depthOf.set(id, 0));
  const rows: string[][] = [];
  for (let i = 0; i < queue.length; i += 1) {
    const id = queue[i];
    const depth = depthOf.get(id)!;
    (rows[depth] ??= []).push(id);
    for (const next of targets.get(id)!) {
      if (depthOf.has(next)) continue;
      depthOf.set(next, depth + 1);
      queue.push(next);
    }
  }

  // 2) 위 줄부터 «위쪽 이웃의 상대 위치 평균» 순으로 정렬해 이어진 노드끼리 가깝게 둔다(같으면 id 문자열 순).
  const indexOf = new Map<string, number>();
  rows.forEach((row, depth) => {
    const weight = new Map<string, number>();
    for (const id of row) {
      let sum = 0;
      let count = 0;
      for (const nb of neighbors.get(id)!) {
        const nbDepth = depthOf.get(nb);
        if (nbDepth === undefined || nbDepth >= depth) continue;
        sum += indexOf.get(nb)! / rows[nbDepth].length;
        count += 1;
      }
      weight.set(id, count === 0 ? 0 : sum / count);
    }
    row.sort((a, b) => weight.get(a)! - weight.get(b)! || (a < b ? -1 : a > b ? 1 : 0));
    row.forEach((id, i) => indexOf.set(id, i));
  });

  // 3) 탐색이 닿지 않은 노드(순환 안에만 있는 타입 등)는 맨 위 줄에 입력 순서대로 둔다.
  const orphans = nodes.filter((n) => !depthOf.has(n.id)).map((n) => n.id);
  if (orphans.length > 0) rows.unshift(orphans);

  // 4) 줄·칸 간격 — 배치할 영역을 나눈 값과 가장 큰 노드 크기 중 큰 쪽(겹침 방지).
  const minDistance = nodes.reduce((max, n) => Math.max(max, n.w, n.h), 0);
  let avgW = -1;
  let avgH = -1;
  for (const n of nodes) {
    // 내장 배치의 «평균»은 앞 값과 반씩 섞는 이동 평균이다 — 같은 좌표를 내려고 그대로 따른다.
    avgW = avgW === -1 ? n.boxW : (avgW + n.boxW) / 2;
    avgH = avgH === -1 ? n.boxH : (avgH + n.boxH) / 2;
  }
  const gap = (size: number, avg: number, count: number) =>
    Math.max(count === 1 ? 0 : (size - LAYOUT_PADDING * 2 - avg) / (count + 1), minDistance);
  const centerX = extent.x1 + extent.w / 2;
  const centerY = extent.y1 + extent.h / 2;
  const gapY = gap(extent.h, avgH, rows.length);
  const positions = new Map<string, { x: number; y: number }>();
  rows.forEach((row, depth) => {
    const gapX = gap(extent.w, avgW, row.length);
    row.forEach((id, i) => {
      positions.set(id, {
        x: centerX + (i + 1 - (row.length + 1) / 2) * gapX,
        y: centerY + (depth + 1 - (rows.length + 1) / 2) * gapY,
      });
    });
  });
  return positions;
}
