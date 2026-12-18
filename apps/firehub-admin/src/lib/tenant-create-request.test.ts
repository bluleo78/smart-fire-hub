import { describe, expect, it } from 'vitest';

import type { CreateTenantFormData } from '@/lib/validations/tenant';

import {
  DATA_STORE_PROVISIONING_FAILED_CODE,
  isStaleStoreResponse,
  stableStringify,
  staleServerFieldKeys,
  toCreateTenantRequest,
} from './tenant-create-request';

/** 저장소 접속 실패 422 의 코드 — 테스트 이름의 「422」는 이 코드의 응답을 뜻한다. */
const PROVISION = DATA_STORE_PROVISIONING_FAILED_CODE;

/** 기본(PostgreSQL, 전용 Qdrant 끔) 폼 값에 덮어쓸 부분만 받아 폼 데이터를 만든다. */
function form(
  over: {
    dataStore?: Partial<CreateTenantFormData['dataStore']>;
    vectorStore?: Partial<CreateTenantFormData['vectorStore']>;
  } = {},
): CreateTenantFormData {
  return {
    name: '테넌트',
    slug: 'acme',
    ownerUserId: 7,
    dataStore: {
      backend: 'POSTGRESQL',
      host: '',
      port: '',
      database: '',
      tablespace: '',
      mode: 'DBA_AUTO',
      dbaUsername: '',
      dbaPassword: '',
      ...over.dataStore,
    },
    vectorStore: { enabled: false, host: '', grpcPort: '', tls: false, apiKey: '', ...over.vectorStore },
  } as CreateTenantFormData;
}

const tibero = {
  backend: 'TIBERO' as const,
  host: ' 10.0.0.1 ',
  port: '8629',
  database: 'tibero',
  tablespace: 'USR',
  mode: 'DBA_AUTO' as const,
  dbaUsername: 'sys',
  dbaPassword: 'pw',
};

describe('toCreateTenantRequest', () => {
  it('이름 끝 공백은 trim 해서 담는다 — 안 바꾼 폼의 코드 없는 400 이 낡은 응답으로 오판되지 않는다 (WD-1237)', () => {
    const spaced = toCreateTenantRequest({ ...form(), name: '한빛소방서 ' });
    const trimmed = toCreateTenantRequest({ ...form(), name: '한빛소방서' });
    expect(spaced.name).toBe('한빛소방서');
    expect(isStaleStoreResponse(undefined, trimmed, spaced)).toBe(false);
  });

  it('PostgreSQL 기본값이면 dataStore·vectorStore 키가 없다', () => {
    const req = toCreateTenantRequest(form());
    expect(req).toEqual({ name: '테넌트', slug: 'acme', ownerUserId: 7 });
    expect('dataStore' in req).toBe(false);
    expect('vectorStore' in req).toBe(false);
  });

  it('Tibero DBA_AUTO 는 trim·숫자 변환·dba 를 담는다', () => {
    expect(toCreateTenantRequest(form({ dataStore: tibero })).dataStore).toEqual({
      backend: 'TIBERO',
      host: '10.0.0.1',
      port: 8629,
      database: 'tibero',
      tablespace: 'USR',
      mode: 'DBA_AUTO',
      dba: { username: 'sys', password: 'pw' },
    });
  });

  it('SCRIPT 모드·빈 tablespace 는 dba·tablespace 키가 없다', () => {
    const ds = toCreateTenantRequest(
      form({ dataStore: { ...tibero, mode: 'SCRIPT', tablespace: '  ' } }),
    ).dataStore!;
    expect('dba' in ds).toBe(false);
    expect('tablespace' in ds).toBe(false);
  });

  it('MySQL DBA_AUTO 는 database·tablespace 키 없이 host trim·숫자 port·dba 를 담는다 (WD-1514)', () => {
    const ds = toCreateTenantRequest(
      form({
        dataStore: {
          backend: 'MYSQL', host: ' mysql.example.internal ', port: '3306',
          database: '', tablespace: 'USR', mode: 'DBA_AUTO', dbaUsername: 'root', dbaPassword: 'pw',
        },
      }),
    ).dataStore!;
    expect(ds).toEqual({
      backend: 'MYSQL',
      host: 'mysql.example.internal',
      port: 3306,
      mode: 'DBA_AUTO',
      dba: { username: 'root', password: 'pw' },
    });
    expect('database' in ds).toBe(false);
    expect('tablespace' in ds).toBe(false);
  });

  it('MySQL SCRIPT 는 dba 도 없다 (WD-1514)', () => {
    const ds = toCreateTenantRequest(
      form({
        dataStore: {
          backend: 'MYSQL', host: 'db', port: '3306', database: 'stale', tablespace: 'USR',
          mode: 'SCRIPT', dbaUsername: 'root', dbaPassword: 'pw',
        },
      }),
    ).dataStore!;
    expect(ds).toEqual({ backend: 'MYSQL', host: 'db', port: 3306, mode: 'SCRIPT' });
  });

  it('vectorStore 는 enabled 일 때만 host trim·grpcPort 숫자 변환', () => {
    expect(
      toCreateTenantRequest(form({ vectorStore: { enabled: true, host: ' q ', grpcPort: ' 6334 ' } })).vectorStore,
    ).toEqual({ host: 'q', grpcPort: 6334, tls: false, apiKey: '' });
  });
});

describe('staleServerFieldKeys', () => {
  const a = toCreateTenantRequest(form({ dataStore: { ...tibero, host: 'a' } }));
  const b = toCreateTenantRequest(form({ dataStore: { ...tibero, host: 'b' } }));

  it('바뀐 값의 키만 돌려준다', () => {
    expect(staleServerFieldKeys(['dataStore.host'], a, b, [])).toEqual(['dataStore.host']);
  });

  it('같은 요청이면 공백만 다른 폼에서 만든 것도 빈 배열', () => {
    const c = toCreateTenantRequest(form({ dataStore: { ...tibero, host: '  a ' } }));
    expect(staleServerFieldKeys(['dataStore.host', 'dataStore.port'], a, c, [])).toEqual([]);
  });

  it('보낸 쪽은 Tibero, 지금은 PostgreSQL(dataStore 없음)이면 바뀐 것', () => {
    const pg = toCreateTenantRequest(form());
    expect(staleServerFieldKeys(['dataStore.host'], a, pg, [])).toEqual(['dataStore.host']);
  });

  it('깊은 경로는 바뀐 것만, 같은 키는 뺀다', () => {
    const x = toCreateTenantRequest(
      form({ dataStore: { ...tibero, host: 'a' }, vectorStore: { enabled: true, host: 'q', grpcPort: '6334' } }),
    );
    const y = toCreateTenantRequest(
      form({
        dataStore: { ...tibero, host: 'a', dbaUsername: 'other' },
        vectorStore: { enabled: true, host: 'q', grpcPort: '6334' },
      }),
    );
    expect(
      staleServerFieldKeys(['dataStore.dba.username', 'vectorStore.grpcPort'], x, y, []),
    ).toEqual(['dataStore.dba.username']);
  });

  it('두 요청 모두 없는 키는 빈 배열', () => {
    expect(staleServerFieldKeys(['foo.bar'], a, b, [])).toEqual([]);
  });

  it('skip 에 든 키는 달라도 결과에 없다', () => {
    const s1 = toCreateTenantRequest(form());
    const s2 = { ...s1, slug: 'other' };
    expect(staleServerFieldKeys(['slug'], s1, s2, ['slug'])).toEqual([]);
  });
});

describe('isStaleStoreResponse (WD-1237)', () => {
  const sent = toCreateTenantRequest(form({ dataStore: { ...tibero, host: '10.0.0.1' } }));

  it('422 저장소가 같으면 false (공백만 다른 폼도 변환 뒤 같음)', () => {
    const current = toCreateTenantRequest(form({ dataStore: { ...tibero, host: '  10.0.0.1 ' } }));
    expect(isStaleStoreResponse(PROVISION, sent, current)).toBe(false);
  });

  it('422 데이터 저장소 호스트가 다르면 true', () => {
    const current = toCreateTenantRequest(form({ dataStore: { ...tibero, host: '10.0.0.2' } }));
    expect(isStaleStoreResponse(PROVISION, sent, current)).toBe(true);
  });

  it('422 벡터 저장소 호스트만 다르면 true', () => {
    const v1 = toCreateTenantRequest(
      form({ vectorStore: { enabled: true, host: 'q1', grpcPort: '6334' } }),
    );
    const v2 = toCreateTenantRequest(
      form({ vectorStore: { enabled: true, host: 'q2', grpcPort: '6334' } }),
    );
    expect(isStaleStoreResponse(PROVISION, v1, v2)).toBe(true);
  });

  it('422 이름만 다르면 false', () => {
    const current = { ...sent, name: '다른 이름' };
    expect(isStaleStoreResponse(PROVISION, sent, current)).toBe(false);
  });

  it('422 보낸 쪽 Tibero·지금 PostgreSQL 이면 true', () => {
    expect(isStaleStoreResponse(PROVISION, sent, toCreateTenantRequest(form()))).toBe(true);
  });

  it('코드 없는 응답(메시지만 있는 400)은 이름만 달라도 true', () => {
    const current = { ...sent, name: '다른 이름' };
    expect(isStaleStoreResponse(undefined, sent, current)).toBe(true);
  });

  it('코드 없는 응답(메시지만 있는 400)은 같은 요청이면 false', () => {
    expect(isStaleStoreResponse(undefined, sent, { ...sent })).toBe(false);
  });

  it('저장소 접속 실패가 아닌 422 는 요청 전체를 비교한다 — 이름만 달라도 true (리뷰 후속)', () => {
    const current = { ...sent, name: '다른 이름' };
    expect(isStaleStoreResponse('PLATFORM_DB_FEATURE_UNSUPPORTED', sent, current)).toBe(true);
    expect(isStaleStoreResponse('PLATFORM_DB_FEATURE_UNSUPPORTED', sent, { ...sent })).toBe(false);
  });

  it('키 순서만 다른 같은 요청은 낡지 않았다 (리뷰 후속)', () => {
    const { name, slug, ownerUserId, dataStore } = sent;
    const reordered = { dataStore: dataStore && { ...dataStore }, ownerUserId, slug, name };
    expect(JSON.stringify(reordered)).not.toBe(JSON.stringify(sent));
    expect(isStaleStoreResponse(undefined, sent, reordered)).toBe(false);
    expect(isStaleStoreResponse(PROVISION, sent, reordered)).toBe(false);
  });
});

describe('stableStringify (WD-1237 리뷰 후속)', () => {
  it('중첩 객체의 키 순서와 상관없이 같은 문자열을 낸다', () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: 3 } })).toBe(stableStringify({ a: { c: 3, d: 2 }, b: 1 }));
  });

  it('배열 순서는 지키고, undefined 값의 키는 빠진다', () => {
    expect(stableStringify([2, 1])).not.toBe(stableStringify([1, 2]));
    expect(stableStringify({ a: 1, b: undefined })).toBe(stableStringify({ a: 1 }));
    expect(stableStringify(undefined)).toBe(JSON.stringify(undefined));
  });
});
