/**
 * 플랫폼 평면 DTO 와 1:1 대응하는 타입.
 * 근거: apps/firehub-api/src/main/java/com/smartfirehub/platform/dto/*.java
 * 여기 없는 필드는 서버가 주지 않는 필드다 — 화면에서 만들어 쓰지 않는다.
 */

export interface PlatformTokenResponse {
  accessToken: string;
  /**
   * 백엔드 레코드에는 필드가 있지만 응답 본문에서는 쓰지 않는다 — 리프레시 토큰은
   * HttpOnly 쿠키 `platformRefreshToken`(path=/api/platform/auth)으로 온다.
   * 클라이언트는 이 값을 절대 저장하지 않는다.
   */
  refreshToken: string | null;
  tokenType: string;
  expiresIn: number;
  permissions: string[];
}

/** `GET /auth/bootstrap-status` — 사용자가 0명이라 첫 운영자 가입이 열려 있는지(WD-749). */
export interface PlatformBootstrapStatus {
  available: boolean;
}

/** `POST /auth/signup` 요청(WD-749). email 은 선택이라 비어 있으면 아예 보내지 않는다. */
export interface PlatformSignupRequest {
  username: string;
  name: string;
  email?: string;
  password: string;
}

export interface PlatformMeResponse {
  userId: number;
  username: string;
  name: string;
  permissions: string[];
}

/** `GET /tenants` 목록 행과 `GET /tenants/{id}` 상세가 **같은 DTO** 다. 상세에 더 있는 것이 없다. */
export interface TenantSummaryResponse {
  id: number;
  slug: string;
  name: string;
  /** 'ACTIVE' | 'SUSPENDED' — 서버가 문자열로 준다. */
  status: string;
  memberCount: number;
  /** ISO 8601 + 저장 TZ 오프셋(예: 2026-03-03T15:30:00Z, WD-11). 표시는 formatDateOnly/formatDateTimeMinute(로컬). */
  createdAt: string;
}

/**
 * `role` 은 `membership.role`(OWNER/ADMIN/MEMBER)로 **표시용**이다.
 * 실제 권한은 테넌트 평면 RBAC 이고 운영자 평면은 그것을 읽지 않는다(`role` 은 RLS 테이블이라
 * 플랫폼 토큰으로 조회하면 조용히 0행이 된다).
 */
export interface TenantMemberResponse {
  userId: number;
  username: string;
  email: string | null;
  role: string;
  /** 이 워크스페이스의 멤버십 상태(ACTIVE/SUSPENDED). */
  status: string;
  /** 운영자가 정하는 전역 계정 활성(user.is_active, WD-313). false 면 멤버십이 ACTIVE 여도 로그인할 수 없다. */
  accountActive: boolean;
}

/**
 * `POST /api/platform/tenants/{id}/members` 요청(WD-750). 서버 `PlatformAddMemberRequest` 와 1:1. 두 경로가 있다.
 * - 기존 계정: `userId` 만(+ `admin`) 보낸다. username 과 email 은 별개 값이라(email 은 없을 수도 있다) 이메일로
 *   다시 찾으면 엉뚱한 새 계정이 생긴다 — 검색 결과에서 고른 계정은 반드시 id 로 지정한다.
 * - 새 계정/이메일: `userId` 없이 email·name·temporaryPassword 를 모두 보낸다. 그 이메일이 이미 계정이면 서버는
 *   name·temporaryPassword 를 무시하고 멤버십만 붙인다(기존 계정을 덮어쓰지 않는다).
 * USER 역할은 항상 붙고, `admin` 이 true 면 ADMIN 역할도 붙는다.
 */
export interface AddTenantMemberRequest {
  userId?: number;
  email?: string;
  name?: string;
  temporaryPassword?: string;
  admin: boolean;
}

/** 멤버 추가 201 응답. `created` 가 true 면 새 계정을 만들었다는 뜻 — 화면이 임시 비밀번호를 한 번 보여 준다. */
export interface AddTenantMemberResponse {
  userId: number;
  created: boolean;
}

/** 데이터셋 저장소 백엔드. 서버 `DataStoreBackend` 와 1:1. */
export type DataStoreBackend = 'POSTGRESQL' | 'TIBERO' | 'MYSQL';

/** 외부 저장소 계정 프로비저닝 방식. 서버 `DataStoreProvisionMode` 와 1:1. */
export type DataStoreProvisionMode = 'DBA_AUTO' | 'SCRIPT';

/** DBA 접속 계정. 비밀번호는 서버가 저장하지 않고 응답에도 돌려주지 않는다. */
export interface DbaCredentials {
  username: string;
  password: string;
}

/** 테넌트 생성 시 선택하는 저장소 설정. 서버 `DataStoreSetupRequest` 와 1:1 — PostgreSQL 이면 이 객체 자체를 보내지 않는다. */
export interface DataStoreSetupRequest {
  backend: DataStoreBackend;
  host: string;
  port: number;
  /** Tibero SID. MySQL 은 입력이 없어 보내지 않는다(서버가 스키마를 정한다). */
  database?: string;
  /** Tibero 전용. MySQL 은 보내지 않는다. */
  tablespace?: string;
  mode: DataStoreProvisionMode;
  /** DBA_AUTO 에서만. */
  dba?: DbaCredentials;
}

export interface CreateTenantRequest {
  slug: string;
  name: string;
  ownerUserId: number;
  dataStore?: DataStoreSetupRequest;
  /** 테넌트 전용 Qdrant(WD-742). 없으면(키를 보내지 않으면) 공유 Qdrant 를 쓴다. */
  vectorStore?: VectorStoreSetupRequest;
}

/**
 * 테넌트 전용 벡터 저장소(Qdrant) 입력. 서버 `VectorStoreSetupRequest` 와 1:1 — 생성 요청과 연결 확인 요청이 같이 쓴다.
 * grpcPort 는 gRPC 포트다(Qdrant 기본 6334, REST 6333 이 아니다).
 */
export interface VectorStoreSetupRequest {
  host: string;
  grpcPort: number;
  tls: boolean;
  apiKey: string;
}

/** `GET /tenants/vector-store/options` 응답. 설치가 Qdrant 를 쓸 때만 전용 인스턴스를 고를 수 있다. */
export interface VectorStoreOptions {
  dedicatedSupported: boolean;
}

/** `POST /tenants/vector-store/test` 응답. 접속 실패도 200 + ok=false 로 온다. */
export interface VectorStoreTestResult {
  ok: boolean;
  serverVersion: string | null;
  message: string;
}

/** `GET /tenants/{id}/vector-store` 응답. 비밀(API 키)은 오지 않는다. 공유면 나머지가 null 이다. */
export interface TenantVectorStoreResponse {
  dedicated: boolean;
  host: string | null;
  grpcPort: number | null;
  tls: boolean | null;
}

/** `POST /tenants` 응답. SCRIPT 모드일 때만 `dataStoreSetupScript` 가 온다(1회만 표시되는 비밀 포함). */
export interface TenantCreatedResponse extends TenantSummaryResponse {
  dataStoreSetupScript?: string;
}

/** `GET /tenants/data-store/backends` 한 항목. */
export interface DataStoreBackendOption {
  backend: DataStoreBackend;
  available: boolean;
}

/** `POST /tenants/data-store/test` 응답. */
export interface ConnectionTestResult {
  ok: boolean;
  serverVersion: string | null;
  missingPrivileges: string[] | null;
  message: string | null;
}

/** `GET /tenants/{id}/data-store` 응답. PostgreSQL 이면 `backend` 외에는 null/빈 배열이다. */
export interface TenantDataStoreResponse {
  backend: DataStoreBackend;
  host: string | null;
  port: number | null;
  database: string | null;
  schemaName: string | null;
  tablespace: string | null;
  mode: DataStoreProvisionMode | null;
  /** 'PENDING' | 'READY' */
  status: string | null;
  accountUsernames: string[];
}

export interface AccountCheck {
  username: string;
  ok: boolean;
  message: string | null;
}

/** `POST /tenants/{id}/data-store/verify` 응답. */
export interface DataStoreVerifyResponse {
  status: string;
  /** 감사 기록과 같은 값. PASSWORDS_CHANGED 는 확인 중 비밀번호가 재발급된 경우다. */
  result: 'READY' | 'FAILED' | 'PASSWORDS_CHANGED';
  checks: AccountCheck[];
}

/** `GET /api/platform/users?q=` 응답 1건. 열거 표면을 넓히지 않도록 최소 3필드다. */
export interface PlatformUserResponse {
  id: number;
  email: string | null;
  name: string;
}

/**
 * `GET /api/platform/accounts` 목록 한 행(#784 → WD-47 페이지 목록). `POST /accounts`(WD-46) 응답도 같은 모양이다. Owner 검색(`PlatformUserResponse`)과 달리 비활성 계정도 나오고
 * 활성·운영자 여부를 싣는다 — 비활성화한 계정을 다시 찾아 재활성화해야 하기 때문이다.
 */
export interface PlatformAccountResponse {
  id: number;
  /** 로그인 아이디. */
  username: string;
  email: string | null;
  name: string;
  /** 전역 계정 활성 여부(`user.is_active`). 워크스페이스 멤버십 상태가 아니다. */
  active: boolean;
  /** 플랫폼 롤 보유자. 이 화면에서 비활성화할 수 없다(서버도 409). */
  operator: boolean;
  /** 소속 워크스페이스 수(멤버십 ACTIVE + 정지, WD-47). 0 이면 "미소속". */
  membershipCount: number;
  /** ISO 8601 + 저장 TZ 오프셋(WD-11). 표시는 formatDateOnly(로컬). */
  createdAt: string;
}

/** `GET /api/platform/accounts` 조회 파라미터(WD-47). q 가 undefined 면 전체 목록(axios 가 쿼리에서 뺀다). */
export interface PlatformAccountQuery {
  q?: string;
  page: number;
  size: number;
}

/** `POST /api/platform/accounts` 요청(WD-46). 서버 `CreatePlatformAccountRequest` 와 1:1. */
export interface CreatePlatformAccountRequest {
  email: string;
  name: string;
  temporaryPassword: string;
}

/** 서버 `PageResponse<T>` 와 1:1. */
export interface PageResponse<T> {
  content: T[];
  page: number;
  size: number;
  totalElements: number;
  totalPages: number;
}

/**
 * `GET /api/platform/audit-logs` 한 행(WD-4). 서버 `AuditLogResponse` 그대로 — 테넌트 감사 로그와 같은 DTO 다.
 * 이 화면에는 tenant_id 가 NULL 인 행(운영자 계정 조치, 워크스페이스가 정해지지 않은 로그인)만 온다.
 */
export interface PlatformAuditLogResponse {
  id: number;
  userId: number | null;
  /** 행위자 username(운영자 조치면 운영자, 로그인이면 그 사용자). */
  username: string;
  actionType: string;
  resource: string;
  resourceId: string | null;
  description: string | null;
  /** ISO 8601 + 저장 TZ 오프셋(예: 2026-09-30T15:30:00Z). 표시는 formatDateTimeSecond(로컬). */
  actionTime: string;
  ipAddress: string | null;
  userAgent: string | null;
  /** 'SUCCESS' | 'FAILURE' */
  result: string;
  errorMessage: string | null;
  /** 운영자 계정 조치는 { plane, targetUsername }, 테넌트 생명주기는 { plane, tenantSlug, tenantName }(WD-12). */
  metadata: Record<string, unknown> | null;
}

/** 조회 파라미터. undefined 는 axios 가 쿼리에서 뺀다. from(이상)·to(미만)는 오프셋 포함 절대 시각(WD-11). */
export interface PlatformAuditLogQuery {
  actor?: string;
  target?: string;
  actionType?: string;
  from?: string;
  to?: string;
  page: number;
  size: number;
}

export interface ErrorResponse {
  status: number;
  error: string;
  message: string;
  errors?: Record<string, string>;
  /** 기계가 읽는 오류 코드(예: ACCOUNT_ALREADY_EXISTS). 대부분의 오류에는 없다. */
  code?: string;
}
