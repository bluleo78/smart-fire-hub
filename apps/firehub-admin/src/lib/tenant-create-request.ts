/**
 * 테넌트 생성 요청 변환과 늦게 온 서버 오류의 유효성 판정(WD-1235).
 * 컴포넌트가 아닌 순수 함수라 `.ts` lib 모듈에 둔다.
 */
import { usesSid } from '@/lib/data-store-labels';
import type { CreateTenantFormData } from '@/lib/validations/tenant';
import type { CreateTenantRequest } from '@/types/platform';

/**
 * 폼 값을 서버로 보내는 요청 본문으로 바꾼다. TenantCreatePage 의 제출 변환을 그대로 옮긴 것 —
 * 보낸 값과 지금 폼 값을 같은 기준(trim·숫자 변환·키 생략까지)으로 비교하려면 둘 다 이 변환을 거쳐야 하기 때문이다(WD-1235).
 * 이름도 여기서 trim 한다 — 제출 값(zod 출력)은 이미 trim 되어 있어 그대로이고, 지금 폼 값(`form.getValues()`)은
 * 끝 공백이 남아 있어 안 바꾼 폼이 바뀐 것으로 오판되는 것을 막는다(WD-1237).
 */
export function toCreateTenantRequest(data: CreateTenantFormData): CreateTenantRequest {
  const { dataStore: ds, vectorStore: vs, ...base } = data;
  // `name` 은 폼 기본값이 없어 getValues() 에서 undefined 일 수 있다 — onError 안에서 던지지 않게 감싼다(페이지의 WD-1217 비교와 같은 방식).
  const request: CreateTenantRequest = { ...base, name: String(base.name ?? '').trim() };
  // PostgreSQL 이면 dataStore 키를 아예 보내지 않는다 — 기존 페이로드와 바이트 단위로 같게 유지한다.
  if (ds.backend !== 'POSTGRESQL') {
    // MySQL 은 SID·테이블스페이스 입력이 없다 — 폼에 남은 Tibero 기본값(USR 등)이 새지 않게 두 키를 아예 뺀다(WD-1514).
    const tablespace = ds.tablespace.trim();
    request.dataStore = {
      backend: ds.backend,
      host: ds.host.trim(),
      port: Number(ds.port),
      // tablespace 는 비우면 서버가 USR 을 쓰므로 값이 있을 때만 보낸다.
      ...(usesSid(ds.backend)
        ? { database: ds.database.trim(), ...(tablespace ? { tablespace } : {}) }
        : {}),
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
      stableStringify(readPath(sent, key)) !== stableStringify(readPath(current, key)),
  );
}

/** 저장소 접속 실패 422 의 기계용 코드 — api DataStoreProvisioningException.CODE 와 같은 값(WD-1237 리뷰 후속). */
export const DATA_STORE_PROVISIONING_FAILED_CODE = 'DATA_STORE_PROVISIONING_FAILED';

/**
 * 키 순서와 상관없이 같은 값이면 같은 문자열이 되도록 객체 키를 정렬해 직렬화한다(WD-1237 리뷰 후속).
 * `JSON.stringify` 는 키를 넣은 순서대로 쓰므로, 같은 요청이라도 만든 경로가 다르면(스프레드 순서 등) 다르다고 오판할 수 있다.
 * 배열은 순서가 뜻이므로 그대로 두고 원소만 같은 규칙으로 정규화한다. `undefined` 값의 키는 `JSON.stringify` 처럼 빠진다.
 */
export function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return v;
    const record = v as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((k) => [k, record[k]]),
    );
  });
}

/**
 * 늦게 온 저장소 관련 오류 응답(저장소 접속 실패 422, 또는 필드 키 없는 400·다른 422)이 이미 낡았는지 판정한다(WD-1237).
 * 저장소 접속 실패(`DATA_STORE_PROVISIONING_FAILED`)는 원인이 저장소 설정(`dataStore`·`vectorStore`)뿐이다 — 이름·슬러그 등
 * 다른 값이 바뀐 것은 이 오류와 무관하므로 저장소 부분만 비교한다. 그 밖(메시지만 있는 400, 다른 코드의 422)은 원인을
 * 특정할 수 없어 요청 전체를 비교한다(리뷰 후속 — 422 를 모두 저장소 실패로 보지 않는다).
 * 비교는 `toCreateTenantRequest` 로 만든 요청을 `stableStringify` 로 — 키 순서에 기대지 않는다.
 * 다르면 `true` — 운영자가 바꾼 새 값이 아니라 옛 값에 대한 응답이므로 폼 오류 대신 토스트로 알린다.
 */
export function isStaleStoreResponse(
  code: string | undefined,
  sent: CreateTenantRequest,
  current: CreateTenantRequest,
): boolean {
  if (code === DATA_STORE_PROVISIONING_FAILED_CODE) {
    return (
      stableStringify({ dataStore: sent.dataStore, vectorStore: sent.vectorStore }) !==
      stableStringify({ dataStore: current.dataStore, vectorStore: current.vectorStore })
    );
  }
  return stableStringify(sent) !== stableStringify(current);
}
