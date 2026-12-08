import { describe, expect, it } from 'vitest';

import type { AnalyticsQueryResult } from '@/types/analytics';

import { describeQueryResult } from './query-result-summary';

/** 테스트용 결과 객체를 만든다 — 필요한 필드만 덮어쓴다. */
function makeResult(overrides: Partial<AnalyticsQueryResult> = {}): AnalyticsQueryResult {
  return {
    queryType: 'SELECT',
    columns: ['id', 'name'],
    rows: [],
    affectedRows: 0,
    executionTimeMs: 0,
    totalRows: 0,
    truncated: false,
    error: null,
    ...overrides,
  };
}

describe('describeQueryResult', () => {
  it('오류 결과는 안내 문장을 만들지 않는다(빈 문자열)', () => {
    expect(describeQueryResult(makeResult({ error: '권한 없음' }))).toBe('');
  });

  it('SELECT 결과는 행 수와 실행 시간을 말한다', () => {
    const result = makeResult({
      rows: [{ id: 1, name: 'a' }, { id: 2, name: 'b' }],
      executionTimeMs: 42,
      truncated: false,
    });
    expect(describeQueryResult(result)).toBe('쿼리 실행 완료 — 2행, 42ms');
  });

  it('잘린 SELECT 결과는 상위 행 수를 함께 말한다', () => {
    const result = makeResult({
      rows: [{ id: 1, name: 'a' }, { id: 2, name: 'b' }],
      executionTimeMs: 42,
      truncated: true,
    });
    expect(describeQueryResult(result)).toBe('쿼리 실행 완료 — 2행 (상위 2행), 42ms');
  });

  it('0행 SELECT 결과는 결과가 없다고 말한다', () => {
    const result = makeResult({ rows: [], executionTimeMs: 5 });
    expect(describeQueryResult(result)).toBe('쿼리 실행 완료 — 결과가 없습니다. (5ms)');
  });

  it('SELECT 인데 컬럼도 행도 없으면 0행 문장과 같다', () => {
    const result = makeResult({ columns: [], rows: [], executionTimeMs: 5 });
    expect(describeQueryResult(result)).toBe('쿼리 실행 완료 — 결과가 없습니다. (5ms)');
  });

  it('SELECT 가 아닌 결과는 처리된 행 수를 말한다', () => {
    const result = makeResult({ queryType: 'UPDATE', affectedRows: 3, executionTimeMs: 7 });
    expect(describeQueryResult(result)).toBe('3개 행이 처리되었습니다. (7ms)');
  });
});
