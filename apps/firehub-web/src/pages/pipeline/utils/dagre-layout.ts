import dagre from '@dagrejs/dagre';
import type { Edge,Node } from '@xyflow/react';

/** 파이프라인 StepNode 기준 기본 노드 크기 — 배치와 첫 화면 경계 계산(PipelineCanvas)이 같은 값을 쓴다(WD-1293) */
export const DEFAULT_NODE_WIDTH = 220;
export const DEFAULT_NODE_HEIGHT = 100;

export function getLayoutedElements(
  nodes: Node[],
  edges: Edge[],
  direction: 'LR' | 'TB' = 'LR',
  // 실제 노드 크기에 맞춰 dagre 배치·오프셋을 계산하기 위한 파라미터.
  // 기본값(220/100)은 파이프라인 StepNode 기준 — 온톨로지 등 다른 폭의 노드는 값을 넘겨 겹침을 방지한다.
  nodeWidth = DEFAULT_NODE_WIDTH,
  nodeHeight = DEFAULT_NODE_HEIGHT,
): { nodes: Node[]; edges: Edge[] } {
  const g = new dagre.graphlib.Graph();
  g.setDefaultEdgeLabel(() => ({}));
  g.setGraph({ rankdir: direction, nodesep: 60, ranksep: 150 });

  nodes.forEach((node) => g.setNode(node.id, { width: nodeWidth, height: nodeHeight }));
  edges.forEach((edge) => g.setEdge(edge.source, edge.target));
  dagre.layout(g);

  const layoutedNodes = nodes.map((node) => {
    const pos = g.node(node.id);
    return { ...node, position: { x: pos.x - nodeWidth / 2, y: pos.y - nodeHeight / 2 } };
  });

  return { nodes: layoutedNodes, edges };
}
