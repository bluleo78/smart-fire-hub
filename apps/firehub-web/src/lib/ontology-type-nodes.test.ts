import { describe, expect, it } from 'vitest';

import type { GraphData, GraphNode } from '@/types/ontology';

import { countTypeNodes } from './ontology-type-nodes';

const node = (key: string): GraphNode => ({ key, type: 'X', name: 'x', sourceChunkCount: 1, schemaVersion: 1, ontologyId: 1 });

describe('countTypeNodes', () => {
  it('그래프를 아직 못 받았으면 null 이다(0 으로 단정하지 않는다)', () => {
    expect(countTypeNodes(undefined, 1)).toBeNull();
  });

  it('타입 id 1 은 key 가 "1:" 로 시작하는 노드만 세고 "12:x" 는 세지 않는다', () => {
    const graph: GraphData = { nodes: [node('1:a'), node('1:b'), node('12:x'), node('21:y')], edges: [] };
    expect(countTypeNodes(graph, 1)).toBe(2);
    expect(countTypeNodes(graph, 12)).toBe(1);
  });

  it('적재된 노드가 없으면 0 이다', () => {
    expect(countTypeNodes({ nodes: [], edges: [] }, 5)).toBe(0);
  });
});
