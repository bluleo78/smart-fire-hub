import { describe, expect, it } from 'vitest';

import { chartAxisCandidates } from './chart-axis-candidates';

// WD-1955: 자동 추천·기본 축 후보에서 빈 컬럼과 시스템 컬럼을 빼는 규칙
const raw = ['id', 'import_id', 'region', 'created_at', '_updated_at'];
const rawRow = { id: 1, import_id: null, region: '서울', created_at: '2026-12-25T00:00:00', _updated_at: '2026-12-25T00:00:00' };

describe('chartAxisCandidates', () => {
  it('데이터셋 행 그대로면(id·import_id·created_at 모두 있음) 시스템 컬럼 넷을 뺀다', () => {
    expect(chartAxisCandidates(raw, [rawRow])).toEqual(['region']);
  });
  it('import_id 에 값이 있어도, 대문자여도 뺀다', () => {
    const row = { ID: 1, IMPORT_ID: 7, region: '서울', CREATED_AT: '2026-12-25' };
    expect(chartAxisCandidates(['ID', 'IMPORT_ID', 'region', 'CREATED_AT'], [row])).toEqual(['region']);
  });
  it('쿼리가 직접 고른 import_id 는 남긴다(적재별 건수)', () => {
    expect(chartAxisCandidates(['import_id', 'cnt'], [{ import_id: 7, cnt: 3 }])).toEqual(['import_id', 'cnt']);
  });
  it('쿼리가 직접 고른 id·created_at 은 import_id 가 없으면 남긴다', () => {
    expect(chartAxisCandidates(['created_at', 'id'], [{ created_at: '2026-12-25', id: 3 }])).toEqual(['created_at', 'id']);
  });
  it('값이 모두 빈 컬럼(null·빈 문자열·공백)을 뺀다', () => {
    expect(chartAxisCandidates(['a', 'b'], [{ a: null, b: 1 }, { a: ' ', b: 2 }, { a: '', b: 3 }])).toEqual(['b']);
  });
  it('뒤쪽 행에만 값이 있어도, 0·false 도 값으로 보고 남긴다', () => {
    expect(chartAxisCandidates(['a', 'b', 'c'], [{ a: null, b: 0, c: false }, { a: 5, b: null, c: null }])).toEqual(['a', 'b', 'c']);
  });
  it('사용자 컬럼이 모두 비어 있으면 시스템 컬럼 대신 그 컬럼들을 남긴다', () => {
    expect(chartAxisCandidates(raw, [{ ...rawRow, region: null }])).toEqual(['region']);
  });
  it('행이 없으면 빈 컬럼으로 보지 않는다', () => {
    expect(chartAxisCandidates(['a', 'b'], [])).toEqual(['a', 'b']);
  });
});
