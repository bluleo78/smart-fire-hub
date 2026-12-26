import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { MYSQL_SQL_GUIDE } from './mysql-sql-guide.js';
import { findMysqlPgSyntax, hasMysqlCoreRules } from './mysql-prompt-lint.fixture.js';

/**
 * MYSQL_SQL_GUIDE 내용 고정(WD-1513).
 *
 * 메인·opencode·Proactive 가 같은 MySQL 규칙을 쓰도록 한 곳에 둔 문구다. 규칙이 빠지면 모델이 PostgreSQL 문법으로
 * 돌아가 MySQL 에서 SQL 이 실패하므로 항목별로 고정한다.
 */
describe('MYSQL_SQL_GUIDE (WD-1513)', () => {
  it('비어 있지 않고, PG 예시가 규칙으로 남아 있지 않으며(금지·덮는 줄 제외), 핵심 규칙을 담는다', () => {
    expect(MYSQL_SQL_GUIDE.length).toBeGreaterThan(500);
    expect(findMysqlPgSyntax(MYSQL_SQL_GUIDE)).toEqual([]);
    expect(hasMysqlCoreRules(MYSQL_SQL_GUIDE)).toBe(true);
  });

  it('규칙 1·2: 백틱 식별자·대소문자 구분·schema 값 그대로', () => {
    expect(MYSQL_SQL_GUIDE).toContain('백틱');
    expect(MYSQL_SQL_GUIDE).toContain('GENIA_T5');
    expect(MYSQL_SQL_GUIDE).toContain('get_data_schema');
    expect(MYSQL_SQL_GUIDE).toContain('대소문자');
  });

  // api 의 MysqlSqlGuard 는 큰따옴표를 문자열이든 식별자든 모두 거부하고, 작은따옴표 문자열 안의 백슬래시도 거부한다.
  // 안내가 그 반대(큰따옴표=문자열, 백슬래시 이스케이프)를 가르치면 모델이 실행 전 거부되는 SQL 을 쓴다.
  it('규칙 2: 큰따옴표는 쓰지 않는다 — 문자열은 작은따옴표(\'\' 이스케이프)·식별자는 백틱, 백슬래시 금지', () => {
    expect(MYSQL_SQL_GUIDE).toMatch(/큰따옴표\(`"`\)는 SQL 어디에도 쓰지 않는다/);
    expect(MYSQL_SQL_GUIDE).toMatch(/문자열 값에도 식별자에도 api 가 실행 전에 거부한다/);
    expect(MYSQL_SQL_GUIDE).toContain("WHERE region = '서울'");
    expect(MYSQL_SQL_GUIDE).toContain("'O''Brien'");
    expect(MYSQL_SQL_GUIDE).toMatch(/문자열 안에서는 백슬래시/);
    // 큰따옴표를 문자열로 가르치던 옛 문구·예시가 남아 있지 않다.
    expect(MYSQL_SQL_GUIDE).not.toMatch(/큰따옴표는 문자열/);
    expect(MYSQL_SQL_GUIDE).not.toContain('"서울"');
    expect(MYSQL_SQL_GUIDE).not.toMatch(/큰따옴표로 감싼 이름이 문자열로 읽혀/);
    // 큰따옴표 문자열 예시가 코드로 쓰이지 않는다(= "…", LIKE "…", IN ("…")).
    expect(MYSQL_SQL_GUIDE).not.toMatch(/(?:=|LIKE|IN\s*\()\s*"[^"]*"/i);
  });

  it('규칙 3: 행 제한은 LIMIT', () => {
    expect(MYSQL_SQL_GUIDE).toMatch(/LIMIT 10/);
    expect(MYSQL_SQL_GUIDE).not.toMatch(/FETCH FIRST|ROWNUM/);
  });

  it('규칙 4·5: CONCAT(|| 금지)·IFNULL·COALESCE·CAST(:: 금지)', () => {
    expect(MYSQL_SQL_GUIDE).toContain('CONCAT(');
    expect(MYSQL_SQL_GUIDE).toMatch(/`\|\|` 는 연결이 아니라 논리 OR/);
    for (const fn of ['IFNULL(', 'COALESCE(', 'CAST(x AS SIGNED)', 'DECIMAL(12,2)', 'AS CHAR)']) {
      expect(MYSQL_SQL_GUIDE).toContain(fn);
    }
    expect(MYSQL_SQL_GUIDE).toMatch(/`::` 형변환은 쓰지 않는다/);
  });

  it('규칙 6·7: DATE_FORMAT·DATE·STR_TO_DATE, DATE_TRUNC 대신, ILIKE 대신 LIKE', () => {
    for (const fn of ['DATE_FORMAT(d', 'DATE(d)', 'STR_TO_DATE(', "'%Y-%m-01'", 'DATE_SUB(DATE(UTC_TIMESTAMP() + INTERVAL 9 HOUR)']) {
      expect(MYSQL_SQL_GUIDE).toContain(fn);
    }
    expect(MYSQL_SQL_GUIDE).toMatch(/DATE_TRUNC` 대신 `DATE_FORMAT/);
    expect(MYSQL_SQL_GUIDE).toMatch(/`ILIKE` 는 쓰지 않는다/);
    expect(MYSQL_SQL_GUIDE).toContain('LIKE');
  });

  it('규칙 10: 공간 함수(ST_*)·PG 전용 기능은 쓸 수 없고 행 검색 도구 이름은 적지 않는다', () => {
    expect(MYSQL_SQL_GUIDE).toContain('ST_*');
    expect(MYSQL_SQL_GUIDE).toContain('generate_series');
    expect(MYSQL_SQL_GUIDE).not.toContain('search_dataset_rows');
  });

  it('규칙 11: 서브에이전트 PG 사본의 예시를 이 지침이 덮는다고 명시하고 위임 지시문에 규칙을 적게 한다', () => {
    expect(MYSQL_SQL_GUIDE).toContain('이 규칙이 PostgreSQL 예시를 덮는다');
    expect(MYSQL_SQL_GUIDE).toContain('서브에이전트');
    expect(MYSQL_SQL_GUIDE).toContain('위임 지시문');
  });

  it('규칙 12: 오류 자기 교정은 api 의 MySQL 문구·코드(1064·1054·1146)를 기준으로 한다(SQLState 분기 없음)', () => {
    for (const code of ['1064', '1054', '1146']) expect(MYSQL_SQL_GUIDE).toContain(code);
    // MysqlQueryService 가 실제로 돌려주는 문구를 그대로 인용한다.
    expect(MYSQL_SQL_GUIDE).toContain('SQL 구문 오류입니다. 문법을 확인하세요.');
    expect(MYSQL_SQL_GUIDE).toContain('SQL 에 없는 컬럼 이름이 있습니다. 컬럼 이름 철자를 확인하세요.');
    expect(MYSQL_SQL_GUIDE).toContain('SQL 에 없는 테이블 이름이 있습니다.');
    expect(MYSQL_SQL_GUIDE).toContain('접근할 수 없는 테이블이거나 조회 권한이 없습니다.');
    expect(MYSQL_SQL_GUIDE).not.toMatch(/42703|42P01|42601/);
    // 1054 는 철자 오류 안내만 — 큰따옴표 이름이 1054 를 만든다는 설명은 없다(큰따옴표는 MySQL 에 닿기 전에 거부된다).
    const line1054 = MYSQL_SQL_GUIDE.split('\n').find((l) => l.includes('(MySQL 1054)')) ?? '';
    expect(line1054).not.toContain('큰따옴표');
    // api 가 큰따옴표·문자열 백슬래시를 거부할 때 주는 문구를 같이 안내한다(MysqlSqlGuard).
    expect(MYSQL_SQL_GUIDE).toContain('MySQL SQL 에서 큰따옴표는 허용되지 않습니다');
    expect(MYSQL_SQL_GUIDE).toContain(
      "MySQL SQL 문자열 안에서는 백슬래시(\\)를 쓸 수 없습니다. 작은따옴표는 '' 로 두 번 쓰세요.",
    );
  });

  it('Tibero 규칙이 섞이지 않는다', () => {
    expect(MYSQL_SQL_GUIDE).not.toMatch(/Tibero|genia_t|TRUNC\(|NVL\(/);
  });

  // api 의 파이프라인 검증기 시험(SqlValidatorMysqlPipelineVectorsTest)과 같은 벡터 파일을 읽는다(WD-1516).
  // 벡터의 sql 은 검증기에 넣을 완결 SELECT 라 지침의 예시 조각(snippet)을 담는다 — 그 조각이 지침 문자열에 그대로 있어야
  // 「지침이 가르치는 예시 = 검증기가 받는 SQL」 이 맞물린다. 지침 예시를 고치면 벡터도 같이 고쳐야 한다.
  it('accept 벡터 중 source=mysql-sql-guide 인 예시 조각이 지침 문자열에 그대로 있다', () => {
    // 패키지가 ESM("type": "module") 이라 __dirname 대신 import.meta.url 로 푼다
    const vectors: { sql: string; expect: string; source: string; snippet?: string }[] = JSON.parse(
      readFileSync(
        fileURLToPath(
          new URL('../../../firehub-api/src/test/resources/fixtures/mysql-pipeline-sql-vectors.json', import.meta.url),
        ),
        'utf8',
      ),
    );
    const fromGuide = vectors.filter((v) => v.expect === 'accept' && v.source === 'mysql-sql-guide');
    expect(fromGuide.length).toBeGreaterThanOrEqual(10);
    for (const v of fromGuide) {
      expect(v.snippet, `snippet 이 있어야 한다: ${v.sql}`).toBeTruthy();
      expect(v.sql).toContain(v.snippet!);
      expect(MYSQL_SQL_GUIDE, v.snippet).toContain(v.snippet!);
    }
  });

  it('reject 벡터 중 PG 식 형변환(::)·큰따옴표 예시는 지침이 쓰지 말라고 가르친다', () => {
    expect(MYSQL_SQL_GUIDE).toMatch(/`::` 형변환은 쓰지 않는다/);
    expect(MYSQL_SQL_GUIDE).toMatch(/큰따옴표\(`"`\)는 SQL 어디에도 쓰지 않는다/);
  });
});

/** 린트 픽스처 자체 검사 — 「덮는 줄」 예외가 모든 줄을 통과시키지 않는지 확인한다. */
describe('findMysqlPgSyntax', () => {
  it.each([
    ['SELECT x::int FROM t'],
    ['SELECT DATE_TRUNC(\'month\', d) FROM t'],
    ['WHERE name ILIKE \'%a%\''],
    ['SELECT * FROM data."sales"'],
    ['SELECT * FROM "sales"'],
    ['테이블명은 "tableName" 형식'],
    ['WHERE region = "서울"'],
    ['WHERE name LIKE "a%"'],
  ])('PG 문법을 잡는다: %s', (line) => {
    expect(findMysqlPgSyntax(line).length).toBeGreaterThan(0);
  });

  it('MySQL 문법(LIMIT·백틱·CAST·DATE_FORMAT)은 통과시킨다', () => {
    expect(findMysqlPgSyntax('SELECT `a`, CAST(x AS SIGNED) FROM `sales` ORDER BY 1 LIMIT 10')).toEqual([]);
    expect(findMysqlPgSyntax("WHERE region = '서울' AND name = 'O''Brien'")).toEqual([]);
  });

  it('PG 문법을 쓰지 않는다·덮는다고 안내하는 줄만 예외다', () => {
    expect(findMysqlPgSyntax('`ILIKE` 는 쓰지 않는다')).toEqual([]);
    expect(findMysqlPgSyntax('이 규칙이 PostgreSQL 예시(data."t")를 덮는다')).toEqual([]);
    // 같은 문법이라도 안내 문구 없이 예시로 나오면 잡힌다
    expect(findMysqlPgSyntax('예: x ILIKE y')).not.toEqual([]);
  });
});
