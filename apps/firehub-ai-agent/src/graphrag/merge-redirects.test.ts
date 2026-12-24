// merge-redirects 단위 테스트 — 순수 함수(key 돌려 쓰기)만 본다. Neo4j 조회는 통합 테스트가 맡는다.
import { describe, it, expect } from 'vitest';
import { alreadyMerged, redirectGraph, redirectKey } from './merge-redirects.js';
import type { ResolvedGraph } from './resolver.js';

const graph: ResolvedGraph = {
  entities: [
    { key: '1:누전', type: 'Cause', name: '누전', properties: { p: 1 } },
    { key: '2:화재', type: 'Incident', name: '화재' },
  ],
  relations: [{ subjectKey: '2:화재', type: 'CAUSED_BY', objectKey: '1:누전', relationId: 2 }],
};

describe('redirectKey', () => {
  it('A→B, B→C 이면 A 를 C 로 돌린다', () => {
    const redirects = new Map([['1:a', '1:b'], ['1:b', '1:c']]);
    expect(redirectKey(redirects, '1:a')).toBe('1:c');
    expect(redirectKey(redirects, '1:x')).toBe('1:x');
  });

  it('순환(A→B, B→A)이어도 끝나고 원래 key 를 둔다', () => {
    const redirects = new Map([['1:a', '1:b'], ['1:b', '1:a']]);
    expect(redirectKey(redirects, '1:a')).toBe('1:a');
    expect(redirectKey(redirects, '1:b')).toBe('1:b');
  });
});

describe('alreadyMerged', () => {
  const none = new Set<string>();

  it('같은 노드로 모이는 다른 두 key 만 이미 합쳐진 것으로 본다 (WD-1888)', () => {
    const r = new Map([['1:a', '1:c'], ['1:b', '1:c']]);
    expect(alreadyMerged(r, '1:a', '1:c', new Set(['1:c']))).toBe(true); // 한쪽이 존치
    expect(alreadyMerged(r, '1:a', '1:b', none)).toBe(true); // 둘 다 다른 노드로
    expect(alreadyMerged(r, '1:a', '1:x', none)).toBe(false); // 한쪽만 합쳐짐
    expect(alreadyMerged(new Map(), '1:a', '1:a', none)).toBe(false); // 같은 key 는 합쳐진 것이 아니다
    expect(alreadyMerged(new Map([['1:a', '1:b'], ['1:b', '1:a']]), '1:a', '1:b', none)).toBe(false); // 순환
  });

  it('합쳐진 key 가 그래프에 다시 있으면 이미 합쳐진 것이 아니다 (WD-1888)', () => {
    const r = new Map([['1:a', '1:c'], ['1:b', '1:c']]);
    expect(alreadyMerged(r, '1:a', '1:b', new Set(['1:a']))).toBe(false);
    expect(alreadyMerged(r, '1:a', '1:b', new Set(['1:b']))).toBe(false);
  });
});

describe('redirectGraph', () => {
  it('노드 key 와 관계 양 끝을 돌리고 나머지 값은 그대로 둔다', () => {
    const out = redirectGraph(graph, new Map([['1:누전', '1:분전반 누전'], ['2:화재', '2:큰 화재']]));
    expect(out.entities).toEqual([
      { key: '1:분전반 누전', type: 'Cause', name: '누전', properties: { p: 1 } },
      { key: '2:큰 화재', type: 'Incident', name: '화재' },
    ]);
    expect(out.relations).toEqual([
      { subjectKey: '2:큰 화재', type: 'CAUSED_BY', objectKey: '1:분전반 누전', relationId: 2 },
    ]);
  });

  it('돌린 뒤 양 끝이 같아진 관계는 뺀다', () => {
    const input: ResolvedGraph = {
      entities: [],
      relations: [{ subjectKey: '1:누전', type: 'CAUSED_BY', objectKey: '1:분전반 누전' }],
    };
    expect(redirectGraph(input, new Map([['1:누전', '1:분전반 누전']])).relations).toEqual([]);
  });

  it('원래부터 자기 참조인 관계는 남긴다', () => {
    const input: ResolvedGraph = {
      entities: [],
      relations: [{ subjectKey: '1:누전', type: 'CAUSED_BY', objectKey: '1:누전' }],
    };
    expect(redirectGraph(input, new Map([['1:누전', '1:분전반 누전']])).relations).toEqual([
      { subjectKey: '1:분전반 누전', type: 'CAUSED_BY', objectKey: '1:분전반 누전' },
    ]);
  });

  it('빈 맵이면 입력과 같은 내용이다', () => {
    expect(redirectGraph(graph, new Map())).toEqual(graph);
  });
});
