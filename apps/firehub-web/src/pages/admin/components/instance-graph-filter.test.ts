import { describe, expect, it } from 'vitest';

import { createNameMatcher } from './instance-graph-filter';

// 그래프 이름 검색 판정(WD-1748) — 캔버스 필터와 「숨겨진 노드」 안내가 같은 판정을 써야 어긋나지 않는다.
describe('createNameMatcher (WD-1748)', () => {
  it('앞뒤 공백·대소문자를 무시하고 부분일치로 본다', () => {
    const m = createNameMatcher('  Pump1 ');
    expect(m('PUMP10')).toBe(true);
    expect(m('pump2')).toBe(false);
  });

  it('빈 검색어·공백뿐인 검색어는 모두 통과한다', () => {
    expect(createNameMatcher('')('장비6')).toBe(true);
    expect(createNameMatcher('   ')('장비6')).toBe(true);
  });
});
