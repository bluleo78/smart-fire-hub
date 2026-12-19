import { describe, expect, it } from 'vitest';
import { alignGraphToOntology } from './graph-read-align.js';
import type { GraphNode, WholeGraph } from './neo4j-client.js';

// 온톨로지는 entities 의 id·type 만 쓰므로 그것만 채운다.
const ontologyOf = (entities: { id: number; type: string }[]) => ({ entities }) as never;

const node = (key: string, type: string, extra: Partial<GraphNode> = {}): GraphNode => ({
  key, type, name: key, sourceChunkCount: 0, ...extra,
});

describe('alignGraphToOntology', () => {
  it('온톨로지에 없는 타입 id 의 노드를 뺀다', () => {
    const graph: WholeGraph = { nodes: [node('1:x', 'A'), node('2:y', 'B')], edges: [] };
    const out = alignGraphToOntology(graph, ontologyOf([{ id: 2, type: 'B' }]));
    expect(out.nodes.map((n) => n.key)).toEqual(['2:y']);
  });

  it('빠진 노드에 닿는 간선(양끝 어느 쪽이든)도 뺀다', () => {
    const graph: WholeGraph = {
      nodes: [node('1:x', 'A'), node('2:y', 'B'), node('2:z', 'B')],
      edges: [
        { subjectKey: '1:x', type: 'r', objectKey: '2:y' },
        { subjectKey: '2:y', type: 'r', objectKey: '2:z' },
      ],
    };
    const out = alignGraphToOntology(graph, ontologyOf([{ id: 2, type: 'B' }]));
    expect(out.edges).toEqual([{ subjectKey: '2:y', type: 'r', objectKey: '2:z' }]);
  });

  it('뒤처진 타입 이름을 지금 이름으로 바꾸고 다른 필드는 그대로 둔다', () => {
    const graph: WholeGraph = {
      nodes: [node('2:y', 'Old', { name: 'Y', sourceChunkCount: 3, properties: { 피해액: 10 } })],
      edges: [],
    };
    const out = alignGraphToOntology(graph, ontologyOf([{ id: 2, type: 'B' }]));
    expect(out.nodes).toEqual([node('2:y', 'B', { name: 'Y', sourceChunkCount: 3, properties: { 피해액: 10 } })]);
  });

  it('옛 형식 key(타입 id 접두 없음)의 노드와 간선은 그대로 둔다', () => {
    const graph: WholeGraph = {
      nodes: [node('Vehicle:x', 'Vehicle'), node('Vehicle:w', 'Vehicle')],
      edges: [{ subjectKey: 'Vehicle:x', type: 'r', objectKey: 'Vehicle:w' }],
    };
    const out = alignGraphToOntology(graph, ontologyOf([{ id: 2, type: 'B' }]));
    expect(out).toEqual(graph);
  });

  it('입력 그래프를 바꾸지 않는다', () => {
    const graph: WholeGraph = { nodes: [node('2:y', 'Old'), node('1:x', 'A')], edges: [{ subjectKey: '1:x', type: 'r', objectKey: '2:y' }] };
    alignGraphToOntology(graph, ontologyOf([{ id: 2, type: 'B' }]));
    expect(graph.nodes).toHaveLength(2);
    expect(graph.nodes[0].type).toBe('Old');
    expect(graph.edges).toHaveLength(1);
  });
});
