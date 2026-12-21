import cytoscape from 'cytoscape';
import euler from 'cytoscape-euler';

import { EULER_LAYOUT_OPTIONS } from './eulerLayoutOptions';

// 헤드리스 cytoscape 에 euler 레이아웃을 1회 등록한다 — 워커·테스트 어디서 불러도 같은 모듈 상태를 쓴다.
cytoscape.use(euler);

/** 배치 요청 — 워커로 보내는 순수 데이터(구조화 복제 가능). locked 노드는 좌표를 고정한 채 힘 계산에만 참여한다. */
export type EulerLayoutRequest = {
  nodes: { id: string; x: number; y: number; locked: boolean }[];
  edges: { source: string; target: string }[];
};

/** 배치 결과 — 잠기지 않은 노드의 새 좌표만 담는다(잠긴 노드는 좌표가 바뀌지 않으므로 제외). */
export type EulerLayoutResult = { positions: Record<string, { x: number; y: number }> };

/**
 * euler 배치를 헤드리스 cytoscape 로 계산해 좌표만 돌려준다.
 * 왜: 계산이 메인 스레드를 오래 막으므로 Web Worker 에서 돌릴 수 있게 DOM 없는 순수 함수로 분리했다.
 * 존재하지 않는 끝점을 가리키는 엣지(숨은 노드 등)는 cytoscape 가 던지므로 미리 걸러낸다.
 */
export function computeEulerLayout(req: EulerLayoutRequest): EulerLayoutResult {
  const positions: EulerLayoutResult['positions'] = {};
  if (req.nodes.length === 0) return { positions };
  // 잠긴 노드가 전부면 움직일 노드가 없어 계산을 생략한다.
  if (req.nodes.every((n) => n.locked)) return { positions };

  const ids = new Set(req.nodes.map((n) => n.id));
  const cy = cytoscape({
    headless: true,
    styleEnabled: false,
    elements: [
      ...req.nodes.map((n) => ({ group: 'nodes' as const, data: { id: n.id }, position: { x: n.x, y: n.y } })),
      ...req.edges
        .filter((e) => ids.has(e.source) && ids.has(e.target))
        .map((e, i) => ({ group: 'edges' as const, data: { id: `e${i}`, source: e.source, target: e.target } })),
    ],
  });
  try {
    // 잠긴(캐시 좌표) 노드는 고정해 위치를 유지한다.
    req.nodes.forEach((n) => {
      if (n.locked) cy.getElementById(n.id).lock();
    });
    cy.layout(EULER_LAYOUT_OPTIONS).run();
    const lockedIds = new Set(req.nodes.filter((n) => n.locked).map((n) => n.id));
    cy.nodes().forEach((node) => {
      if (lockedIds.has(node.id())) return;
      const p = node.position();
      positions[node.id()] = { x: p.x, y: p.y };
    });
  } finally {
    cy.destroy();
  }
  return { positions };
}
