/**
 * 테넌트 생성 요청 변환과 늦게 온 서버 오류의 유효성 판정(WD-1235).
 * 컴포넌트가 아닌 순수 함수라 `.ts` lib 모듈에 둔다.
 */
import type { CreateTenantFormData } from '@/lib/validations/tenant';
import type { CreateTenantRequest } from '@/types/platform';

/**
 * 폼 값을 서버로 보내는 요청 본문으로 바꾼다. TenantCreatePage 의 제출 변환을 그대로 옮긴 것 —
 * 보낸 값과 지금 폼 값을 같은 기준(trim·숫자 변환·키 생략까지)으로 비교하려면 둘 다 이 변환을 거쳐야 하기 때문이다(WD-1235).
 */
export function toCreateTenantRequest(data: CreateTenantFormData): CreateTenantRequest {
  const { dataStore: ds, vectorStore: vs, ...base } = data;
  const request: CreateTenantRequest = { ...base };
  // PostgreSQL 이면 dataStore 키를 아예 보내지 않는다 — 기존 페이로드와 바이트 단위로 같게 유지한다.
  if (ds.backend !== 'POSTGRESQL') {
    const tablespace = ds.tablespace.trim();
    request.dataStore = {
      backend: ds.backend,
      host: ds.host.trim(),
      port: Number(ds.port),
      database: ds.database.trim(),
      ...(tablespace ? { tablespace } : {}),
      mode: ds.mode,
      // SCRIPT 모드는 DBA 자격이 필요 없다(보내지 않는다).
      ...(ds.mode === 'DBA_AUTO'
        ? { dba: { username: ds.dbaUsername.trim(), password: ds.dbaPassword } }
        : {}),
    };
  }
  // 공유 Qdrant(기본)면 vectorStore 키를 아예 보내지 않는다 — dataStore 와 같이 기존 페이로드를 그대로 유지한다.
  if (vs.enabled) {
    request.vectorStore = {
      host: vs.host.trim(),
      grpcPort: Number(vs.grpcPort.trim()),
      tls: vs.tls,
      apiKey: vs.apiKey,
    };
  }
  return request;
}

/** 점(.)으로 나눈 경로를 따라 값을 읽는다. 중간에 객체가 아니거나 없으면 `undefined`. */
function readPath(source: unknown, key: string): unknown {
  let cursor: unknown = source;
  for (const part of key.split('.')) {
    if (typeof cursor !== 'object' || cursor === null) return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

/**
 * 늦게 온 400 의 오류 키 중, 보낸 요청과 지금 요청의 값이 달라 이미 낡은 키를 돌려준다(WD-1235).
 * 칸이 없는 서버 키(`dataStore.*`, `vectorStore.*`)는 폼 값으로 직접 비교할 수 없어 요청 본문 경로로 비교한다 —
 * 값이 달라졌으면 그 오류는 운영자가 바꾼 새 값이 아니라 옛 값에 대한 것이다. `skip` 의 키는 다른 경로로 처리되므로 건너뛴다.
 */
export function staleServerFieldKeys(
  errorKeys: readonly string[],
  sent: CreateTenantRequest,
  current: CreateTenantRequest,
  skip: readonly string[],
): string[] {
  return errorKeys.filter(
    (key) =>
      !skip.includes(key) &&
      JSON.stringify(readPath(sent, key)) !== JSON.stringify(readPath(current, key)),
  );
}
