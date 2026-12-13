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
