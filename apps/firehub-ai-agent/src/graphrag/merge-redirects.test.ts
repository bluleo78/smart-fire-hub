// merge-redirects 단위 테스트 — 순수 함수(key 돌려 쓰기)만 본다. Neo4j 조회는 통합 테스트가 맡는다.
import { describe, it, expect } from 'vitest';
import { alreadyMerged, redirectGraph, redirectKey, redirectResolvedGraph, type NamedMergeRedirects } from './merge-redirects.js';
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

describe('redirectResolvedGraph', () => {
  // 「한국전력」(1:한국전력)을 「한국전력공사」로 합친 상태.
  const merge: NamedMergeRedirects = {
    redirects: new Map([['1:한국전력', '1:한국전력공사']]),
    names: new Map([['1:한국전력공사', '한국전력공사']]),
  };
  const only = (entities: ResolvedGraph['entities']): ResolvedGraph => ({ entities, relations: [] });

  it('돌린 엔티티는 존치 key·name 을 쓰고 type 은 그대로다', () => {
    const out = redirectResolvedGraph(only([{ key: '1:한국전력', type: 'Cause', name: '한국전력' }]), merge);
    expect(out.entities).toEqual([{ key: '1:한국전력공사', type: 'Cause', name: '한국전력공사' }]);
  });

  it('같은 key 로 모인 엔티티는 하나로 합치고 돌리지 않은 쪽 값을 우선한다', () => {
    const out = redirectResolvedGraph(only([
      { key: '1:한국전력', type: 'Cause', name: '한국전력', properties: { a: 1, b: 1 }, confidence: 0.9, reason: '높음', sourceChunkIds: [1] },
      { key: '1:한국전력공사', type: 'Cause', name: '한국전력공사', properties: { b: 2, c: 2 }, confidence: 0.4, reason: '낮음', sourceChunkIds: [1, 2] },
    ]), merge);
    expect(out.entities).toEqual([{
      key: '1:한국전력공사', type: 'Cause', name: '한국전력공사',
      properties: { a: 1, b: 2, c: 2 }, confidence: 0.9, reason: '높음', sourceChunkIds: [1, 2],
    }]);
  });

  it('신뢰도 미신고는 1 로 보고 합친다(그 값의 사유를 쓴다)', () => {
    const out = redirectResolvedGraph(only([
      { key: '1:한국전력공사', type: 'Cause', name: '한국전력공사', confidence: 0.4, reason: '낮음' },
      { key: '1:한국전력', type: 'Cause', name: '한국전력' },
    ]), merge);
    expect(out.entities).toEqual([{ key: '1:한국전력공사', type: 'Cause', name: '한국전력공사', confidence: 1 }]);
  });

  it('관계 양 끝을 돌리고, 병합으로 생긴 자기 참조는 빼고 원래 자기 참조는 남긴다', () => {
    const out = redirectResolvedGraph({
      entities: [],
      relations: [
        { subjectKey: '2:화재', type: 'CAUSED_BY', objectKey: '1:한국전력', relationId: 2 },
        { subjectKey: '1:한국전력', type: 'CAUSED_BY', objectKey: '1:한국전력공사' },
        { subjectKey: '1:한국전력', type: 'CAUSED_BY', objectKey: '1:한국전력' },
      ],
    }, merge);
    expect(out.relations).toEqual([
      { subjectKey: '2:화재', type: 'CAUSED_BY', objectKey: '1:한국전력공사', relationId: 2 },
      { subjectKey: '1:한국전력공사', type: 'CAUSED_BY', objectKey: '1:한국전력공사' },
    ]);
  });

  it('존치 name 이 없거나 그 이름의 key 가 존치 key 와 다르면 원래 name 을 두고 key 만 돌린다', () => {
    const input = only([{ key: '1:한국전력', type: 'Cause', name: '한국전력' }]);
    const expected = [{ key: '1:한국전력공사', type: 'Cause', name: '한국전력' }];
    expect(redirectResolvedGraph(input, { redirects: merge.redirects, names: new Map() }).entities).toEqual(expected);
    const stale = new Map([['1:한국전력공사', '다른 이름']]);
    expect(redirectResolvedGraph(input, { redirects: merge.redirects, names: stale }).entities).toEqual(expected);
  });

  it('A→B→C 연쇄는 C 의 key·name 을 쓴다', () => {
    const out = redirectResolvedGraph(only([{ key: '1:a', type: 'Cause', name: 'A' }]), {
      redirects: new Map([['1:a', '1:b'], ['1:b', '1:c']]),
      names: new Map([['1:b', 'B'], ['1:c', 'C']]),
    });
    expect(out.entities).toEqual([{ key: '1:c', type: 'Cause', name: 'C' }]);
  });

  it('입력은 바꾸지 않는다', () => {
    const input = only([
      { key: '1:한국전력공사', type: 'Cause', name: '한국전력공사', properties: { b: 2 }, confidence: 0.4 },
      { key: '1:한국전력', type: 'Cause', name: '한국전력', properties: { a: 1 }, confidence: 0.9 },
    ]);
    const before = structuredClone(input);
    redirectResolvedGraph(input, merge);
    expect(input).toEqual(before);
  });

  it('돌릴 key 가 없으면 입력과 같은 내용이다', () => {
    expect(redirectResolvedGraph(graph, { redirects: new Map(), names: new Map() })).toEqual(graph);
  });
});
