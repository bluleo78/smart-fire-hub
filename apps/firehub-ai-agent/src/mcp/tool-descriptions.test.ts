/**
 * 도구 설명의 방언별 분기 테스트 (WD-79).
 * PG 설명은 변경 전 코드에서 덤프한 픽스처와 바이트 단위로 같아야 하고, Tibero 설명에는 PG 표현이 없어야 한다.
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { z } from 'zod/v4';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerAllTools, jsonResult, isToolAvailableForTenant } from './firehub-mcp-server.js';
import { ROW_SEARCH_TOOLS } from '../agent/db-dialect.js';
import { FireHubApiClient } from './api-client.js';
import type { DbDialect } from '../agent/db-dialect.js';
import { findMysqlPgSyntax } from '../agent/mysql-prompt-lint.fixture.js';

type Dump = Record<string, { description: string; schema: unknown }>;

/** 등록되는 모든 도구의 설명과 입력 필드 설명을 수집한다(등록 호출 자체를 가로챈다) */
function dump(dialect?: DbDialect): Dump {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const client: any = Object.create(FireHubApiClient.prototype);
  for (const n of Object.getOwnPropertyNames(FireHubApiClient.prototype)) {
    if (n !== 'constructor') client[n] = vi.fn();
  }
  client.withPurpose = vi.fn(() => client);
  const out: Dump = {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const safe: any = (name: string, description: string, schema: any) => {
    // 중첩 객체(pipeline steps 등)의 필드 설명까지 비교하도록 JSON Schema 로 직렬화한다.
    out[name] = { description, schema: z.toJSONSchema(z.object(schema ?? {}), { unrepresentable: 'any' }) };
    return { name, description, inputSchema: schema, handler: async () => ({}) };
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  registerAllTools(client, safe, jsonResult as any, dialect ? { dbDialect: dialect } : {});
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

const fixture: Dump = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '__fixtures__/pg-tool-descriptions.json'), 'utf8'),
);

describe('PG 도구 설명 고정', () => {
  it('옵션 없음 = 변경 전 픽스처와 동일', () => {
    expect(dump()).toEqual(fixture);
  });
  it("dbDialect 'POSTGRESQL' 도 동일", () => {
    expect(dump('POSTGRESQL')).toEqual(fixture);
  });
});

// 적재 도구는 메인(문서)·dataset-manager(표)·opencode(둘 다)가 부르고 프롬프트가 서로 다르다 — 모두 읽는 도구 설명에 안내가 있어야 한다(WD-1726).
describe('긴 이름을 건너뛴 수 안내 (WD-1726)', () => {
  it.each(['POSTGRESQL', 'TIBERO', 'MYSQL'] as const)('%s 적재 도구 설명은 skippedLongNames 를 사용자에게 알리라고 한다', (dialect) => {
    const tools = dump(dialect);
    for (const name of ['graphrag_ingest', 'graphrag_project_table']) {
      expect(tools[name].description, name).toMatch(/skippedLongNames.*500자.*사용자에게 알린다/);
    }
  });
});

// 표 자동 반영(WD-1833) — 모델이 데이터 변경 때마다 투영을 다시 부르지 않게 도구 설명에 알린다.
describe('표 자동 반영 안내 (WD-1833)', () => {
  it.each(['POSTGRESQL', 'TIBERO', 'MYSQL'] as const)('%s 투영·활성화 도구 설명은 자동 반영을 알린다', (dialect) => {
    const tools = dump(dialect);
    for (const name of ['graphrag_project_table', 'graphrag_activate_mapping']) {
      expect(tools[name].description, name).toContain(
        '활성 매핑이면 표가 바뀔 때 자동으로 반영되고 사라진 행의 노드도 정리되므로 보통 다시 부를 필요 없다.',
      );
    }
    expect(tools.graphrag_project_table.description).toMatch(/already_running.*다시 부르지 말고/);
    expect(tools.graphrag_project_table.description).not.toContain('다시 투영하라고 알린다');
    // 최종 리뷰 B5: skipped·mergeSkipped 는 하나만 있어도 자동 반영이 이어 간다.
    expect(tools.graphrag_project_table.description).toContain('둘 중 하나라도 있으면 자동 반영이 이어서 정리한다고 알린다');
  });
});

// 정리 결과와 「근거 없음」 사유의 대응을 모델이 도구 설명에서 읽는다(WD-1764).
describe('근거가 사라진 검수 항목 안내 (WD-1764)', () => {
  it.each(['POSTGRESQL', 'TIBERO', 'MYSQL'] as const)('%s 도구 설명은 정리 결과를 알리고 거부를 권하지 않게 한다', (dialect) => {
    const tools = dump(dialect);
    expect(tools.graphrag_ingest.description).toContain(
      '결과의 reviewCleanup.removed 는 원문이 모두 사라져 대기 목록에서 정리한 검수 항목 수다. 정리하지 않았으면 skippedReason 에 까닭이 있으니 사용자에게 알린다.',
    );
    expect(tools.graphrag_list_review_items.description).toContain(
      '사유가 「원문이 바뀌어 근거가 없습니다」인 항목은 거부를 권하지 말고(거부 결정이 남아 같은 내용이 다시 나와도 검수에 뜨지 않는다) 문서를 다시 적재하도록 안내하라 — 적재가 빠짐없이 성공하면 자동으로 정리된다.',
    );
    // 근거가 사라진 엔티티에 딸린 항목은 「먼저 승인」 사유와 머리말이 같아 끝 문구로 가른다.
    expect(tools.graphrag_list_review_items.description).toContain(
      '「대기 중인 엔티티」로 시작하고 「원문이 바뀌었습니다. 문서를 다시 적재하세요」로 끝나는 사유는 그 엔티티 항목을 승인할 수 없으니 엔티티 승인도 거부도 권하지 말고 문서를 다시 적재하도록 안내하라.',
    );
    expect(tools.graphrag_list_review_items.description).toContain('「대기 중인 엔티티」로 시작하고 「항목을 먼저 승인하세요」로 끝나는 사유는');
  });
});

// 지운 옛 속성 수를 모델이 도구 설명에서 읽는다(WD-1864).
describe('옛 속성값 정리 안내 (WD-1864)', () => {
  it.each(['POSTGRESQL', 'TIBERO', 'MYSQL'] as const)('%s 적재 도구 설명은 지운 속성 수와 까닭을 알리게 한다', (dialect) => {
    expect(dump(dialect).graphrag_ingest.description).toContain(
      '결과의 propertyCleanup.removed 는 원문에서 읽지 못했거나 문서에서 없어져 그래프에서 지운 속성 수다. skippedReason 이 있으면 정리를 다 하지 못한 까닭이니 사용자에게 알린다.',
    );
  });
});

// 조회 결과의 따옴표 붙은 큰 수를 모델이 숫자로 바꾸면 끝자리가 달라진다(WD-1972).
describe('따옴표 붙은 숫자 옮기기 안내 (WD-1972)', () => {
  it.each(['POSTGRESQL', 'TIBERO', 'MYSQL'] as const)('%s 표·차트 도구의 rows 설명은 따옴표째 옮기라고 한다', (dialect) => {
    const tools = dump(dialect);
    for (const name of ['show_chart', 'show_table']) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((tools[name].schema as any).properties.rows.description, name).toContain(
        '조회 결과에 따옴표가 붙은 숫자("9007199254740993")는 숫자로 바꾸지 말고 따옴표째 그대로 옮긴다 — 숫자로 쓰면 끝자리가 달라진다',
      );
    }
  });
});

describe('Tibero 도구 설명', () => {
  const t = dump('TIBERO');
  const text = (n: string) => JSON.stringify(t[n]);

  it.each(['execute_analytics_query', 'execute_sql_query', 'create_dataset'])(
    '%s 에는 PostgreSQL·data." 가 없다',
    (n) => {
      expect(text(n)).not.toContain('PostgreSQL');
      expect(text(n)).not.toContain('data.\\"');
    },
  );
  it('테이블 참조는 genia_t 형식', () => {
    expect(text('execute_analytics_query')).toContain('genia_t');
    expect(text('execute_sql_query')).toContain('genia_t');
    expect(text('create_dataset')).toContain('genia_t');
  });
  it('파이프라인 scriptContent 설명 두 곳도 Tibero 표현', () => {
    expect(text('create_pipeline')).toContain('genia_t');
    expect(text('create_pipeline')).not.toContain('data.\\"');
    expect(text('update_pipeline')).toContain('genia_t');
    expect(text('update_pipeline')).not.toContain('data.\\"');
  });
  it('컬럼·테이블 이름 길이 안내는 Tibero 기준(30자)이며 63자가 남지 않는다', () => {
    for (const n of ['create_dataset', 'add_dataset_column', 'create_pipeline', 'update_pipeline']) {
      expect(text(n), n).not.toContain('63자');
      expect(text(n), n).toContain('30자');
    }
  });
  // WD-77: Tibero 도 출력 데이터셋 없는 SQL 단계에 임시 데이터셋을 자동 생성한다 — outputDatasetId 설명이 PG 와 같다.
  it('파이프라인 outputDatasetId 설명은 PG 와 같고 불가 문구가 없다', () => {
    for (const n of ['create_pipeline', 'update_pipeline']) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const desc = (t[n].schema as any).properties.steps.items.properties.outputDatasetId.description;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const pgDesc = (fixture[n].schema as any).properties.steps.items.properties.outputDatasetId.description;
      expect(desc, n).toBe(pgDesc);
      expect(text(n), n).not.toContain('출력 데이터셋을 지정해야 합니다');
    }
  });
  // Tibero 저장소는 GEOMETRY 타입을 지원하지 않는다(웹도 같은 이유로 숨긴다) — 열거값·SRID 안내가 남으면 모델이 항상 실패하는 컬럼을 만든다.
  it('create_dataset·add_dataset_column 에는 GEOMETRY 타입과 SRID 안내가 없다', () => {
    for (const n of ['create_dataset', 'add_dataset_column']) {
      expect(text(n), n).not.toContain('GEOMETRY');
      expect(text(n), n).not.toContain('SRID');
    }
  });
  // WD-78: Tibero 도 Python 단계를 실행한다 — pythonConfig.outputColumns 설명은 PG 와 같은 문구다.
  it('파이프라인 pythonConfig.outputColumns 설명은 PG 와 같다', () => {
    const pg = dump('POSTGRESQL');
    for (const n of ['create_pipeline', 'update_pipeline']) {
      const pick = (d: typeof t) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const schema = d[n].schema as any;
        return schema.properties.steps.items.properties.pythonConfig.properties.outputColumns.description as string;
      };
      expect(pick(t), n).toBe(pick(pg));
      expect(pick(t), n).not.toContain('Python 단계를 실행할 수 없');
    }
  });
  it('create_dataset 은 테이블이 놓이는 스키마를 알려준다', () => {
    expect(t.create_dataset.description).toContain('genia_t{id}');
  });
  it('바뀌는 도구 외에는 PG 와 같다', () => {
    const changed = new Set([
      'execute_analytics_query', 'execute_sql_query', 'create_dataset', 'add_dataset_column', 'create_pipeline', 'update_pipeline',
    ]);
    for (const [n, v] of Object.entries(fixture)) {
      if (changed.has(n) || ROW_SEARCH_TOOLS.has(n)) continue;
      expect(t[n], n).toEqual(v);
    }
  });
});

// WD-1513: MySQL 테넌트 — 백틱 이름·LIMIT 안내만 바꾸고 나머지는 PG 와 같다.
describe('MySQL 도구 설명 (WD-1513)', () => {
  const m = dump('MYSQL');
  const pg = dump('POSTGRESQL');
  /** JSON Schema 안의 description 문자열을 전부 모은다(중첩 객체·배열 포함). */
  const descriptionsOf = (node: unknown): string[] => {
    if (Array.isArray(node)) return node.flatMap(descriptionsOf);
    if (node && typeof node === 'object') {
      return Object.entries(node as Record<string, unknown>).flatMap(([k, v]) =>
        k === 'description' && typeof v === 'string' ? [v] : descriptionsOf(v),
      );
    }
    return [];
  };
  const text = (n: string) => JSON.stringify(m[n]);

  it.each(['execute_analytics_query', 'execute_sql_query', 'create_dataset', 'create_pipeline', 'update_pipeline'])(
    '%s 에는 PostgreSQL·data." 가 없고 PG 문법 예시도 없다',
    (n) => {
      expect(text(n)).not.toContain('PostgreSQL');
      expect(text(n)).not.toContain('data.\\"');
      expect(findMysqlPgSyntax(m[n].description)).toEqual([]);
      // 입력 스키마는 필드 이름("tableName" 등)이 큰따옴표로 직렬화되므로 설명 문자열만 모아 검사한다
      expect(findMysqlPgSyntax(descriptionsOf(m[n].schema).join('\n'))).toEqual([]);
    },
  );
  it('분석·SQL 실행 도구는 백틱 이름과 LIMIT 을 안내한다', () => {
    for (const n of ['execute_analytics_query', 'execute_sql_query']) {
      expect(text(n), n).toContain('백틱');
      expect(text(n), n).toContain('`tableName`');
      expect(text(n), n).toContain('LIMIT');
      expect(text(n), n).toContain('MySQL');
    }
  });
  // 서버가 MySQL 저장소의 SQL DML 을 거절한다 — 쓰기 지원을 광고하면 에이전트가 거절당할 호출을 한다.
  it('execute_sql_query 는 SELECT 전용이라고 알리고 쓰기 지원을 주장하지 않으며 실제 쓰기 도구를 안내한다', () => {
    const d = m.execute_sql_query.description;
    expect(d).toContain('SELECT(WITH 포함)만 실행');
    expect(d).not.toContain('지원합니다');
    expect(d).not.toMatch(/INSERT, UPDATE, DELETE를/);
    for (const tool of ['add_row', 'add_rows', 'update_row', 'delete_rows', 'replace_dataset_data', 'truncate_dataset', 'start_import']) {
      expect(d).toContain(tool);
      expect(m[tool] ?? fixture[tool], tool).toBeDefined();
    }
    // PG·Tibero 는 기존 설명 그대로 DML 을 지원한다고 말한다
    for (const x of [pg, dump('TIBERO')]) expect(x.execute_sql_query.description).toContain('SELECT, INSERT, UPDATE, DELETE를 지원합니다');
  });
  it('파이프라인 scriptContent 설명 두 곳도 백틱 표현이다', () => {
    for (const n of ['create_pipeline', 'update_pipeline']) {
      expect(text(n), n).toContain('백틱');
    }
  });
  it('create_dataset 은 테이블이 놓이는 데이터베이스를 알려주고 GEOMETRY·SRID 안내가 없다', () => {
    expect(m.create_dataset.description).toContain('GENIA_T{id}');
    for (const n of ['create_dataset', 'add_dataset_column']) {
      expect(text(n), n).not.toContain('GEOMETRY');
      expect(text(n), n).not.toContain('SRID');
    }
  });
  it('MySQL 도구에 Tibero 표현이 없고, 행 검색 도구는 기본으로 숨긴다(등록 단계 판정)', () => {
    expect(JSON.stringify(m)).not.toContain('Tibero');
    expect(JSON.stringify(m)).not.toContain('genia_t');
    expect(isToolAvailableForTenant('search_dataset_rows', 'MYSQL')).toBe(false);
    expect(isToolAvailableForTenant('search_dataset_rows', 'MYSQL', true)).toBe(true);
    expect(isToolAvailableForTenant('search_dataset_rows', 'POSTGRESQL')).toBe(true);
  });
  it('바뀌는 도구 외에는 PG 와 같다', () => {
    const changed = new Set([
      'execute_analytics_query', 'execute_sql_query', 'create_dataset', 'add_dataset_column', 'create_pipeline', 'update_pipeline',
    ]);
    for (const [n, v] of Object.entries(fixture)) {
      if (changed.has(n) || ROW_SEARCH_TOOLS.has(n)) continue;
      expect(m[n], n).toEqual(v);
    }
  });
});
