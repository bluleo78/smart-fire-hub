import { describe, expect, it } from 'vitest';

import type { SchemaTable } from '../../../types/analytics';
import {
  columnReference,
  generateSnippets,
  previewQuery,
  qualifiedName,
  quoteMysqlIdentifier,
  tableReference,
} from './schema-explorer-utils';

const table: SchemaTable = {
  tableName: 'sales',
  datasetName: '매출',
  datasetId: 1,
  columns: [
    { columnName: 'amount', dataType: 'NUMERIC', displayName: '금액' },
    { columnName: 'region', dataType: 'VARCHAR', displayName: '지역' },
  ],
};

describe('MySQL 방언 (WD-1513)', () => {
  const mysql = { dialect: 'MYSQL' as const };

  it('식별자는 백틱으로 감싸고 안의 백틱은 두 번 쓴다', () => {
    expect(quoteMysqlIdentifier('a`b')).toBe('`a``b`');
    expect(tableReference(table, mysql)).toBe('`sales`');
    expect(columnReference('amount', 'MYSQL')).toBe('`amount`');
    expect(columnReference('a`b', 'MYSQL')).toBe('`a``b`');
  });

  it('qualifiedName 은 스키마 없이 테이블명 그대로다', () => {
    expect(qualifiedName('sales', { ...mysql, schema: 'tenant_db' })).toBe('sales');
  });

  it('previewQuery 는 백틱 식별자 + LIMIT 100 한 줄이다', () => {
    expect(previewQuery('sales', mysql)).toBe('SELECT * FROM `sales` LIMIT 100');
  });

  it('빠른 쿼리 스니펫은 백틱 + LIMIT 100 이고 ROWNUM·큰따옴표가 없다', () => {
    const [selectAll, count, allColumns] = generateSnippets(table, mysql);
    expect(selectAll.sql).toBe('SELECT *\nFROM `sales`\nLIMIT 100');
    expect(count.sql).toBe('SELECT COUNT(*)\nFROM `sales`');
    expect(allColumns.sql).toBe('SELECT `amount`, `region`\nFROM `sales`\nLIMIT 100');
    expect(JSON.stringify(generateSnippets(table, mysql))).not.toMatch(/ROWNUM|\\"/);
  });
});

describe('PG·Tibero 방언 (WD-76)', () => {
  const tibero = { dialect: 'TIBERO' as const, schema: 'genia_t5' };

  it('PG', () => {
    expect(tableReference(table, {})).toBe('"sales"');
    expect(columnReference('amount')).toBe('"amount"');
    expect(previewQuery('sales')).toBe('SELECT * FROM "sales" LIMIT 100');
    expect(generateSnippets(table, {})[0].sql).toBe('SELECT *\nFROM "sales"\nLIMIT 100');
  });

  it.each(['user', 'order', 'select'])('PG previewQuery 는 예약어 테이블명 %s 도 따옴표로 감싼다 (WD-2130)', (name) => {
    expect(previewQuery(name)).toBe(`SELECT * FROM "${name}" LIMIT 100`);
    expect(previewQuery(name, { dialect: 'POSTGRESQL' })).toBe(`SELECT * FROM "${name}" LIMIT 100`);
  });

  it('PG previewQuery 는 이름 안의 큰따옴표를 두 번 쓴다', () => {
    expect(previewQuery('a"b')).toBe('SELECT * FROM "a""b" LIMIT 100');
  });

  it('Tibero', () => {
    expect(tableReference(table, tibero)).toBe('genia_t5.sales');
    expect(columnReference('amount', 'TIBERO')).toBe('amount');
    expect(previewQuery('sales', tibero)).toBe('SELECT *\nFROM genia_t5.sales\nWHERE ROWNUM <= 100');
    expect(generateSnippets(table, tibero)[0].sql).toBe('SELECT *\nFROM genia_t5.sales\nWHERE ROWNUM <= 100');
  });
});
