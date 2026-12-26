import { describe, expect, it } from 'vitest';

import { createTenantSchema } from './tenant';

const PATTERN_MSG = '식별자는 소문자·숫자·하이픈만 사용할 수 있으며 소문자 또는 숫자로 시작해야 합니다.';
const REQUIRED_MSG = '식별자를 입력하세요.';

/** 빈 폼이 만드는 오류 메시지 목록에서 slug(또는 name) 한 칸의 첫 메시지를 찾는다. */
function firstMessageOf(field: 'slug' | 'name', value: unknown): string | undefined {
  const parsed = createTenantSchema.safeParse({
    name: '테넌트',
    slug: 'acme',
    ownerUserId: 7,
    dataStore: {
      backend: 'POSTGRESQL', host: 'localhost', port: '5432', database: 'app',
      tablespace: '', mode: 'DBA_AUTO', dbaUsername: 'app', dbaPassword: 'pw',
    },
    vectorStore: { enabled: false, host: 'localhost', grpcPort: '6334', tls: false, apiKey: '' },
    [field]: value,
  });
  if (parsed.success) return undefined;
  return parsed.error.issues.find((i) => i.path[0] === field)?.message;
}

describe('createTenantSchema slug', () => {
  it('빈 값에는 필수 문구를 준다 (WD-1526)', () => {
    expect(firstMessageOf('slug', '')).toBe(REQUIRED_MSG);
    expect(firstMessageOf('slug', '')).not.toBe(PATTERN_MSG);
  });

  it('형식을 어긴 값에는 형식 문구를 준다', () => {
    expect(firstMessageOf('slug', '-Bad_Slug')).toBe(PATTERN_MSG);
    expect(firstMessageOf('slug', '한빛')).toBe(PATTERN_MSG);
  });

  it('공백만 있는 값은 형식을 어긴 것으로 본다', () => {
    expect(firstMessageOf('slug', ' ')).toBe(PATTERN_MSG);
  });

  it('64자 초과에는 길이 문구를 준다', () => {
    expect(firstMessageOf('slug', 'a'.repeat(65))).toBe('식별자는 64자 이하여야 합니다.');
  });

  it('정상 값은 통과한다', () => {
    expect(firstMessageOf('slug', 'hanbit-01')).toBeUndefined();
  });

  it('빈 이름에는 이름 필수 문구를 준다 (같은 폼의 문구와의 정합)', () => {
    expect(firstMessageOf('name', '')).toBe('이름을 입력하세요.');
  });
});

// 폭 없는·안 보이는 문자만인 이름은 서버도 「필수 입력값」으로 거절한다 — 폼이 먼저 막는다(WD-2074).
describe('createTenantSchema name (WD-2074)', () => {
  it.each(['\u200B', '\u2060\uFEFF', '\u00A0\u3000', '\u3164'])('보이는 글자가 없는 이름 %j 에는 필수 문구를 준다', (v) => {
    expect(firstMessageOf('name', v)).toBe('이름을 입력하세요.');
  });

  it.each(['\u200B한빛', '👨\u200D👩\u200D👧'])('보이는 글자가 있는 이름 %j 은 값 그대로 통과한다', (v) => {
    expect(firstMessageOf('name', v)).toBeUndefined();
    // 폭 없는 문자를 지우거나 바꾸지 않는다 — 보낸 이름이 입력과 같아야 한다.
    expect(createTenantSchema.shape.name.parse(v)).toBe(v);
  });

  it('255자 초과에는 길이 문구를 준다', () => {
    expect(firstMessageOf('name', '가'.repeat(256))).toBe('이름은 255자 이하여야 합니다.');
  });
});

/** dataStore 한 덩이만 바꿔 createTenantSchema 에 넣고 dataStore 경로 오류를 {경로: 메시지} 로 돌려준다. */
function dataStoreIssues(over: Record<string, string>): Record<string, string> {
  const parsed = createTenantSchema.safeParse({
    name: '테넌트',
    slug: 'acme',
    ownerUserId: 7,
    dataStore: {
      backend: 'MYSQL', host: 'mysql.example.internal', port: '3306', database: '',
      tablespace: '', mode: 'DBA_AUTO', dbaUsername: 'root', dbaPassword: 'pw',
      ...over,
    },
    vectorStore: { enabled: false, host: '', grpcPort: '', tls: false, apiKey: '' },
  });
  if (parsed.success) return {};
  const found: Record<string, string> = {};
  for (const i of parsed.error.issues) {
    if (i.path[0] === 'dataStore') found[String(i.path[1])] = i.message;
  }
  return found;
}

describe('dataStoreSchema MySQL (WD-1514)', () => {
  it('database·tablespace 가 비어 있어도 통과한다', () => {
    expect(dataStoreIssues({})).toEqual({});
  });

  it.each(['', '0', '65536', 'abc'])('포트 %j 는 Tibero 와 같은 문구로 막는다', (port) => {
    expect(dataStoreIssues({ port }).port).toBe('포트는 1~65535 범위여야 합니다.');
  });

  it.each(['bad host', 'a/b'])('호스트 %j 는 막는다', (host) => {
    expect(dataStoreIssues({ host }).host).toBe('호스트를 올바르게 입력하세요.');
  });

  it('DBA_AUTO 에 DBA 계정이 비면 기존 문구로 막는다', () => {
    expect(dataStoreIssues({ dbaUsername: '' }).dbaUsername).toBe('DBA 계정을 입력하세요.');
  });

  it('SCRIPT 는 DBA 입력 없이 통과한다', () => {
    expect(dataStoreIssues({ mode: 'SCRIPT', dbaUsername: '', dbaPassword: '' })).toEqual({});
  });

  it('SID·테이블스페이스 규칙은 MySQL 에 걸리지 않는다', () => {
    const issues = dataStoreIssues({ database: 'bad sid!', tablespace: '1bad' });
    expect(issues.database).toBeUndefined();
    expect(issues.tablespace).toBeUndefined();
  });

  it('Tibero 는 SID 가 비면 기존 SID 문구를 그대로 준다 (회귀)', () => {
    expect(dataStoreIssues({ backend: 'TIBERO', database: '' }).database).toBe('SID 를 올바르게 입력하세요.');
  });
});
