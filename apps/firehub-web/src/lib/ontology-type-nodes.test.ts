import { describe, expect, it } from 'vitest';

import type { EntityTypeDef, GraphData, GraphEdge, GraphNode, Triple } from '@/types/ontology';

import { countRelationEdges, countTypeNodes } from './ontology-type-nodes';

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

describe('countRelationEdges', () => {
  const edge = (subjectKey: string, type: string, objectKey: string): GraphEdge => ({ subjectKey, type, objectKey });
  const entity = (id: number, type: string): EntityTypeDef => ({ id, type, description: '', naming: '', resolution: 'exact', properties: [] });
  const rel: Triple = { id: 1, subject: 'Incident', relation: 'OCCURRED_AT', object: 'Building', description: '', subjectTypeId: 1, objectTypeId: 2 };
  const graph: GraphData = {
    nodes: [],
    edges: [
      edge('1:a', 'OCCURRED_AT', '2:x'),
      edge('1:b', 'OCCURRED_AT', '2:y'),
      edge('1:a', 'OCCURRED_AT', '3:z'),
      edge('12:q', 'OCCURRED_AT', '2:x'),
      edge('1:a', 'HAS_EQUIPMENT', '2:x'),
    ],
  };

  it('그래프를 못 받았으면 null 이다', () => {
    expect(countRelationEdges(undefined, rel, [])).toBeNull();
  });

  it('끝점 타입 id 를 못 찾으면 null 이다', () => {
    const noId: Triple = { subject: 'Incident', relation: 'OCCURRED_AT', object: 'Building', description: '' };
    expect(countRelationEdges(graph, noId, [])).toBeNull();
    expect(countRelationEdges(graph, noId, [entity(1, 'Incident')])).toBeNull();
  });

  it('같은 이름의 다른 트리플 간선과 접두어만 비슷한 key 는 세지 않는다', () => {
    expect(countRelationEdges(graph, rel, [])).toBe(2);
  });

  it('끝점 id 가 triple 에 없어도 엔티티 이름으로 찾는다', () => {
    const noId: Triple = { subject: 'Incident', relation: 'OCCURRED_AT', object: 'Building', description: '' };
    expect(countRelationEdges(graph, noId, [entity(1, 'Incident'), entity(2, 'Building')])).toBe(2);
  });

  it('한쪽 끝점 id 만 triple 에 있어도 나머지는 엔티티 이름으로 풀어 센다(양 방향)', () => {
    const entities = [entity(1, 'Incident'), entity(2, 'Building')];
    const objectOnlyByName: Triple = { ...rel, objectTypeId: undefined };
    const subjectOnlyByName: Triple = { ...rel, subjectTypeId: undefined };
    expect(countRelationEdges(graph, objectOnlyByName, entities)).toBe(2);
    expect(countRelationEdges(graph, subjectOnlyByName, entities)).toBe(2);
    // 이름으로 풀 엔티티가 없으면 한쪽만 알아서는 단정하지 않는다
    expect(countRelationEdges(graph, objectOnlyByName, [entity(1, 'Incident')])).toBeNull();
  });

  it('간선이 없으면 0 이다', () => {
    expect(countRelationEdges({ nodes: [], edges: [] }, rel, [])).toBe(0);
  });
});
