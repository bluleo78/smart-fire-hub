import { describe, it, expect } from 'vitest';
import { parseDbDialect, resolveRowSearch, DB_DIALECT_ENV } from './db-dialect.js';

describe('parseDbDialect (WD-79)', () => {
  it("정확히 'TIBERO' 만 TIBERO", () => {
    expect(parseDbDialect('TIBERO')).toBe('TIBERO');
  });
  // WD-1513: api 가 MySQL 테넌트에 'MYSQL' 을 보낸다 — 예전에는 PG 로 떨어져 MySQL 테넌트가 PG 문법을 배웠다.
  it("정확히 'MYSQL' 만 MYSQL", () => {
    expect(parseDbDialect('MYSQL')).toBe('MYSQL');
  });
  it.each([undefined, null, 'tibero', 'mysql', 'POSTGRESQL', 42, ''])('%s → POSTGRESQL', (v) => {
    expect(parseDbDialect(v)).toBe('POSTGRESQL');
  });
  it('환경변수 이름', () => {
    expect(DB_DIALECT_ENV).toBe('DB_DIALECT');
  });
});

describe('resolveRowSearch (WD-744·WD-1513)', () => {
  it('플래그가 오면 방언과 무관하게 그 값이다', () => {
    expect(resolveRowSearch('MYSQL', true)).toBe(true);
    expect(resolveRowSearch('POSTGRESQL', false)).toBe(false);
  });
  it('플래그가 없으면 PG 만 켜고 Tibero·MySQL 은 끈다', () => {
    expect(resolveRowSearch('POSTGRESQL', undefined)).toBe(true);
    expect(resolveRowSearch('TIBERO', undefined)).toBe(false);
    expect(resolveRowSearch('MYSQL', undefined)).toBe(false);
  });
  it('방언도 모르면 기본 방언(PG)이라 켠다 — 옛 호출부 후방호환', () => {
    expect(resolveRowSearch(undefined, undefined)).toBe(true);
  });
});
