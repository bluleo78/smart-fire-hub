import cytoscape from 'cytoscape';
import fcose from 'cytoscape-fcose';

import { FCOSE_GROUPED_LAYOUT_OPTIONS } from './groupedLayoutOptions';
import { GRAPH_NODE_SIZE, GROUP_PADDING_PX } from './instance-graph-stylesheet';

// 헤드리스 cytoscape 에 fcose 레이아웃을 1회 등록한다 — 워커·테스트 어디서 불러도 같은 모듈 상태를 쓴다.
cytoscape.use(fcose);

/** 헤드리스 계산용 스타일 — 실제 스타일시트의 크기·여백 값만 같게 가져온다(색·라벨은 배치에 무관). */
export const GROUPED_LAYOUT_STYLE: cytoscape.StylesheetJson = [
  { selector: 'node', style: { width: GRAPH_NODE_SIZE, height: GRAPH_NODE_SIZE } },
  { selector: ':parent', style: { padding: `${GROUP_PADDING_PX}px` } },
];

/** 묶기 배치 요청 — 워커로 보내는 순수 데이터. parents 는 compound 부모 id(grp:<type>), nodes 는 자식과 시작 좌표. */
export type GroupedLayoutRequest = {
  parents: string[];
  nodes: { id: string; parent: string; x: number; y: number }[];
  edges: { source: string; target: string }[];
};

/** 묶기 배치 결과 — 자식 노드 좌표만(부모는 자식 경계로 결정되므로 제외). */
export type GroupedLayoutResult = { positions: Record<string, { x: number; y: number }> };

/**
 * 타입 묶기 fcose 배치를 헤드리스 cytoscape 로 계산해 자식 좌표만 돌려준다.
 * 왜: 메인 스레드 동기 fcose 가 화면을 멈추므로 DOM 없는 순수 함수로 분리해 Web Worker 에서 돌린다.
 * 끝점이 없는 엣지는 cytoscape 가 던지므로 미리 거른다.
 */
export function computeGroupedLayout(req: GroupedLayoutRequest): GroupedLayoutResult {
  const positions: GroupedLayoutResult['positions'] = {};
  if (req.nodes.length === 0) return { positions };

  const ids = new Set(req.nodes.map((n) => n.id));
  const cy = cytoscape({
    headless: true,
    // fcose 는 노드 크기(width/height)를 스타일에서 읽는다 — styleEnabled false 면 NaN 이 되어 격자 계산이 예외를 낸다.
    styleEnabled: true,
    // 실제 캔버스(instance-graph-stylesheet)와 같은 노드 크기·부모 여백을 줘야 배치 결과가 동기 fcose 와 같다.
    style: GROUPED_LAYOUT_STYLE,
  });
  // 요소는 생성 옵션이 아니라 cy.add 로 넣는다 — 헤드리스 cytoscape 는 생성 옵션의 elements 에 기본 레이아웃(grid)을 돌려
  // 준 좌표를 덮어써 fcose 가 입력 시작 좌표를 잃기 때문이다(실제 캔버스도 cy.add 로 넣는다).
  cy.add([
    ...req.parents.map((p) => ({ group: 'nodes' as const, data: { id: p } })),
    ...req.nodes.map((n) => ({
      group: 'nodes' as const,
      data: { id: n.id, parent: n.parent },
      position: { x: n.x, y: n.y },
    })),
    ...req.edges
      .filter((e) => ids.has(e.source) && ids.has(e.target))
      .map((e, i) => ({ group: 'edges' as const, data: { id: `e${i}`, source: e.source, target: e.target } })),
  ]);
  try {
    cy.layout(FCOSE_GROUPED_LAYOUT_OPTIONS).run();
    cy.nodes().forEach((node) => {
      if (!ids.has(node.id())) return; // 부모 제외
      const p = node.position();
      positions[node.id()] = { x: p.x, y: p.y };
    });
  } finally {
    cy.destroy();
  }
  return { positions };
}
