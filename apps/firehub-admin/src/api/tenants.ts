import type {
  AddTenantMemberRequest,
  AddTenantMemberResponse,
  ConnectionTestResult,
  CreateTenantRequest,
  DataStoreBackendOption,
  DataStoreVerifyResponse,
  TenantCreatedResponse,
  TenantDataStoreResponse,
  TenantMemberResponse,
  TenantSummaryResponse,
  TenantVectorStoreResponse,
  VectorStoreOptions,
  VectorStoreSetupRequest,
  VectorStoreTestResult,
} from '../types/platform';
import { client } from './client';

/**
 * 테넌트 멤버 목록 쿼리 키의 머리 — `[TENANT_MEMBERS_KEY, tenantId]`. 테넌트 상세의 멤버 표와 멤버 추가 대화상자가 같은 캐시를
 * 쓰고, 멤버 추가 뒤 무효화도 이 키로 한다(WD-773).
 */
export const TENANT_MEMBERS_KEY = 'platform-tenant-members';

export const tenantsApi = {
  /** 쿼리 파라미터가 없다 — 검색·정렬·페이징은 전부 클라이언트 몫이다. */
  list: () => client.get<TenantSummaryResponse[]>('/tenants'),
  get: (id: number) => client.get<TenantSummaryResponse>(`/tenants/${id}`),
  create: (data: CreateTenantRequest) => client.post<TenantCreatedResponse>('/tenants', data),
  /** 204. 즉시 차단이 아니다 — 발급된 액세스 토큰은 만료(기본 30분)까지 유효하다. */
  suspend: (id: number) => client.post<void>(`/tenants/${id}/suspend`),
  activate: (id: number) => client.post<void>(`/tenants/${id}/activate`),
  members: (id: number) => client.get<TenantMemberResponse[]>(`/tenants/${id}/members`),
  /**
   * 테넌트에 멤버를 넣는다(WD-750). 201 `{ userId, created }`. 409 code: MEMBER_ALREADY_EXISTS·MEMBER_SUSPENDED(errors.userId)·
   * TENANT_SUSPENDED. 권한 `platform:tenant:create`.
   */
  addMember: (id: number, body: AddTenantMemberRequest) =>
    client.post<AddTenantMemberResponse>(`/tenants/${id}/members`, body),
  /**
   * 멤버를 워크스페이스 유일한 소유자로 지정한다(WD-1132). 204. 400 확인 이름 불일치, 404 멤버 아님·없는 테넌트,
   * 409 이미 유일한 소유자·비활성 대상. 정지된 테넌트도 허용한다.
   */
  assignOwner: (id: number, userId: number, confirmName: string) =>
    client.post<void>(`/tenants/${id}/owner`, { userId, confirmName }),
  /** 선택 가능한 저장소 백엔드 목록. 플래그가 꺼진 백엔드는 available=false. */
  dataStoreBackends: () => client.get<DataStoreBackendOption[]>('/tenants/data-store/backends'),
  /** 생성 전 연결 테스트(DBA_AUTO 전용). 접속 실패도 200 + ok=false 로 온다. */
  testDataStore: (req: {
    backend: string;
    host: string;
    port: number;
    /** Tibero SID. MySQL 은 보내지 않는다. */
    database?: string;
    credentials: { username: string; password: string };
  }) => client.post<ConnectionTestResult>('/tenants/data-store/test', req),
  dataStore: (id: number) => client.get<TenantDataStoreResponse>(`/tenants/${id}/data-store`),
  verifyDataStore: (id: number) =>
    client.post<DataStoreVerifyResponse>(`/tenants/${id}/data-store/verify`),
  /** PENDING 에서만(409 DATA_STORE_NOT_PENDING). 계정 비밀번호가 교체되고 새 스크립트가 온다. */
  reissueDataStoreScript: (id: number) =>
    client.post<{ script: string }>(`/tenants/${id}/data-store/script`),
  /** 전용 Qdrant 선택 가능 여부(WD-742). 설치가 Qdrant 가 아니면 dedicatedSupported=false. */
  vectorStoreOptions: () => client.get<VectorStoreOptions>('/tenants/vector-store/options'),
  /** 생성 전 전용 Qdrant 연결 확인. 접속 실패도 200 + ok=false 로 온다. */
  testVectorStore: (req: VectorStoreSetupRequest) =>
    client.post<VectorStoreTestResult>('/tenants/vector-store/test', req),
  getTenantVectorStore: (id: number) =>
    client.get<TenantVectorStoreResponse>(`/tenants/${id}/vector-store`),
};
