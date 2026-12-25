import { describe, expect, it } from 'vitest';

import { countRelationsByNode } from './graph-relation-count';

// 지식 모델·그래프 탐색의 대체 목록이 알리는 「관계 N개」의 셈 규칙
const ends = (r: [string, string]) => r;

describe('countRelationsByNode — 노드별 관계 수', () => {
  it('양끝이 다른 관계는 양쪽에 1씩 센다', () => {
    const degree = countRelationsByNode<[string, string]>([['A', 'B'], ['A', 'C']], ends);
    expect(degree.get('A')).toBe(2);
    expect(degree.get('B')).toBe(1);
    expect(degree.get('C')).toBe(1);
  });

  it('양끝이 같은 관계는 그 노드에 한 번만 센다 (WD-1998)', () => {
    const degree = countRelationsByNode<[string, string]>([['A', 'A']], ends);
    expect(degree.get('A')).toBe(1);
    expect(degree.size).toBe(1);
  });

  it('자기 관계가 여럿이거나 보통 관계와 섞여도 관계 수만큼 센다', () => {
    const degree = countRelationsByNode<[string, string]>([['A', 'A'], ['A', 'A'], ['A', 'B']], ends);
    expect(degree.get('A')).toBe(3);
    expect(degree.get('B')).toBe(1);
  });
});
