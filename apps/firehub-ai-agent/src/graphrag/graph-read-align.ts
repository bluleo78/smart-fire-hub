import type { GraphNode, WholeGraph } from './neo4j-client.js';
import type { Ontology } from './ontology.js';
import { entityKeyTypeId } from './resolver.js';

/**
 * 그래프 읽기 응답을 지금 온톨로지에 맞춘다(WD-1669).
 *
 * 타입 삭제·이름 변경은 PG 에 먼저 커밋되고 Neo4j 반영은 아웃박스 워커가 뒤에서 한다(WD-1661).
 * 그 사이에 탐색 화면이 이미 없는 타입의 노드(유령)나 옛 타입 이름을 보이지 않도록, 읽는 시점에
 * 한 번 더 거른다.
 *  - 타입 id 가 온톨로지에 없는 노드는 뺀다(지운 타입). 그 노드에 닿는 간선도 함께 뺀다 —
 *    끝점이 없는 간선은 화면에서 허공을 가리킨다.
 *  - 타입 id 가 있는 노드의 type 은 온톨로지의 현재 이름으로 바꾼다(뒤처진 이름).
 *  - 옛 형식 key(`<int>:` 접두 없음)는 타입 id 를 알 수 없으므로 그대로 둔다.
 * 입력은 바꾸지 않고 새 그래프를 돌려준다.
 */
export function alignGraphToOntology(graph: WholeGraph, ontology: Pick<Ontology, 'entities'>): WholeGraph {
  // 타입 id → 현재 타입 이름.
  const typeNameById = new Map(ontology.entities.map((e) => [e.id, e.type] as const));

  const droppedKeys = new Set<string>();
  const nodes: GraphNode[] = [];
  for (const n of graph.nodes) {
    const typeId = entityKeyTypeId(n.key);
    if (typeId === undefined) {
      nodes.push(n);
      continue;
    }
    const current = typeNameById.get(typeId);
    if (current === undefined) {
      droppedKeys.add(n.key);
      continue;
    }
    nodes.push(n.type === current ? n : { ...n, type: current });
  }

  const edges = droppedKeys.size === 0
    ? graph.edges
    : graph.edges.filter((e) => !droppedKeys.has(e.subjectKey) && !droppedKeys.has(e.objectKey));
  return { nodes, edges };
}
