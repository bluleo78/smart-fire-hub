import axios, { AxiosInstance, AxiosError } from 'axios';
import { API_ERROR_PREFIX, INPUT_VALIDATION_FAILED_MARKER } from '../constants.js';
import { createCategoryApi, type CategoryUpdateBody } from './api-client/category-api.js';
import {
  type BindOntologyResult,
  createDatasetApi,
  type DatasetColumnInput,
  type DatasetColumnResponse,
  type DatasetReferences,
  type RowSearchBody,
} from './api-client/dataset-api.js';
import { createDataApi } from './api-client/data-api.js';
import { createPipelineApi } from './api-client/pipeline-api.js';
import { createTriggerApi } from './api-client/trigger-api.js';
import { createConnectionApi, type ApiConnectionListParams } from './api-client/connection-api.js';
import { createMiscApi } from './api-client/misc-api.js';
import { createProactiveApi } from './api-client/proactive-api.js';
import {
  createDataImportApi,
  type ImportParseOptions,
  type ColumnMappingEntry,
  type ImportMode,
  type ImportPreviewResponse,
  type ImportValidateResponse,
  type ImportStartResponse,
  type ImportResponse,
  type AsyncJobStatusResponse,
} from './api-client/dataimport-api.js';
import {
  createAnalyticsApi,
  type CreateSavedQueryParams,
  type CreateChartParams,
  type AnalyticsQueryResult,
  type SavedQuery,
  type SavedQueryList,
  type Chart,
  type ChartList,
  type ChartData,
  type SchemaInfo,
  type CreateDashboardParams,
  type Dashboard,
  type DashboardList,
  type AddDashboardWidgetParams,
  type DashboardWidget,
  type DashboardDetail,
} from './api-client/analytics-api.js';
import {
  createAdminApi,
  type UserDetailResponse,
  type RoleResponse,
  type PermissionResponse,
  type UserPage,
} from './api-client/admin-api.js';
import { createAuditApi, type AuditLogPage } from './api-client/audit-api.js';
import { createDocumentApi, type DocumentSearchHit } from './api-client/document-api.js';
import {
  createDatasetSearchApi,
  type DatasetSearchHit,
} from './api-client/dataset-search-api.js';
import { createGraphSourceApi, type ChunkContent } from './api-client/graph-source-api.js';
import { createPlatformDbApi, type PlatformDbCapabilities, type SearchMode } from './api-client/platform-db-api.js';
import { createReviewApi, type PropertyDefinition } from './api-client/review-api.js';
import {
  createFileObjectApi,
  type ObjectItem,
  type ObjectListResponse,
  type PresignedUrlResponse,
} from './api-client/file-object-api.js';
import type { SerializedOntology, EntityType } from '../graphrag/ontology.js';
import {
  AI_PURPOSE_HEADER,
  ON_BEHALF_OF_HEADER,
  ON_BEHALF_OF_TENANT_HEADER,
  PROACTIVE_EXECUTION_ID_HEADER,
} from '../constants.js';
import { POLICY_BLOCKED_CODE, type PolicyBlockedInfo } from './policy-blocked.js';
import { isValidTenantId } from '../agent/tenant-paths.js';
import { isPositiveInteger } from '../utils.js';
import {
  EMBED_BATCH_SIZE,
  EMBED_MAX_TEXT_LENGTH,
  truncateUtf16,
} from './api-client/request-limits.js';

export type { DocumentSearchHit };
export type { DatasetSearchHit };
export type { ChunkContent };
export type { ObjectItem, ObjectListResponse, PresignedUrlResponse };

/**
 * 대행 호출 목적(S3, X-AI-Purpose). 'share' = 결과가 공유 저장소·발송으로 간다(GraphRAG·Proactive),
 * 'none' = LLM 을 거치지 않는 대행(그래프 뷰어·HITL 승인 — routes/graph.ts 만 쓴다). 생략 = 채팅.
 */
export type AiPurpose = 'share' | 'none';

/**
 * LLM 실행 경로(채팅·Proactive·stdio MCP)가 받을 수 있는 유일한 목적. 'none'(AI 판정 제외)은 LLM 이 부르는 경로에서 쓰이면 안 되므로
 * 타입에서부터 뺀다.
 */
export type SharePurpose = Extract<AiPurpose, 'share'>;

/**
 * 외부 입력(요청 바디·환경 변수)의 목적 값을 해석한다. 정확히 'share' 일 때만 'share', 그 외(대소문자 다름·'none'·없음)는 모두
 * undefined(채팅 = AI 판정만)다 — 특히 'none' 이 들어와도 LLM 실행에 실리지 않게 한 곳에서 거른다.
 */
export function parseSharePurpose(v: unknown): SharePurpose | undefined {
  return v === 'share' ? 'share' : undefined;
}

/**
 * 외부 입력(요청 바디의 숫자·환경 변수의 문자열)의 스마트 작업 실행 id 를 해석한다(WD-198). 양의 정수일 때만 그 값, 그 외는 undefined
 * — 헤더를 싣지 않는다(실행에 묶이지 않은 채팅과 같다). 소수·음수·숫자 아닌 문자열은 버린다.
 */
export function parseProactiveExecutionId(v: unknown): number | undefined {
  if (isPositiveInteger(v)) return v;
  if (typeof v === 'string' && /^[1-9][0-9]*$/.test(v.trim())) {
    const n = Number(v.trim());
    return Number.isSafeInteger(n) ? n : undefined;
  }
  return undefined;
}

/**
 * getOntologyById 캐시 수명. 한 에이전트 턴(수 초~수십 초)을 덮되, UI에서 온톨로지를 고친 뒤
 * 다음 턴에는 반드시 새 값을 보도록 짧게 잡는다.
 */
const ONTOLOGY_CACHE_TTL_MS = 30_000;

/** api 의 Bean Validation 400 기계용 코드 — GlobalExceptionHandler.VALIDATION_FAILED_CODE 와 같은 값(WD-640). */
const VALIDATION_FAILED_CODE = 'VALIDATION_FAILED';

/**
 * api 응답이 입력 검증 실패(Bean Validation 400)인가(WD-640).
 *
 * 응답 모양(400 + code 없음 + 문자열 errors)으로 추측하면 임포트 행 오류(error_N)·필수 파라미터 누락·타입 불일치처럼 모양이 같은 다른 400 도
 * 섞인다. 서버가 Bean Validation 경로에만 싣는 기계용 코드로만 판정한다.
 */
function isInputValidationFailure(
  status: number | undefined,
  data: Record<string, unknown> | undefined,
): boolean {
  return status === 400 && data?.code === VALIDATION_FAILED_CODE;
}

export class FireHubApiClient {
  private client: AxiosInstance;
  /** id → 진행 중이거나 방금 끝난 온톨로지 조회. 인스턴스 단위(=테넌트 단위) — getOntologyById 주석 참고. */
  private ontologyCache = new Map<number, { at: number; promise: Promise<SerializedOntology> }>();
  private _categories: ReturnType<typeof createCategoryApi>;
  private _datasets: ReturnType<typeof createDatasetApi>;
  private _data: ReturnType<typeof createDataApi>;
  private _pipelines: ReturnType<typeof createPipelineApi>;
  private _triggers: ReturnType<typeof createTriggerApi>;
  private _connections: ReturnType<typeof createConnectionApi>;
  private _misc: ReturnType<typeof createMiscApi>;
  private _analytics: ReturnType<typeof createAnalyticsApi>;
  private _proactive: ReturnType<typeof createProactiveApi>;
  private _dataImport: ReturnType<typeof createDataImportApi>;
  private _admin: ReturnType<typeof createAdminApi>;
  private _audit: ReturnType<typeof createAuditApi>;
  private _document: ReturnType<typeof createDocumentApi>;
  private _datasetSearch: ReturnType<typeof createDatasetSearchApi>;
  private _platformDb: ReturnType<typeof createPlatformDbApi>;
  private _graphSource: ReturnType<typeof createGraphSourceApi>;
  private _review: ReturnType<typeof createReviewApi>;
  private _fileObject: ReturnType<typeof createFileObjectApi>;
  /**
   * 실제 사용자를 대행하는가(X-On-Behalf-Of 가 양의 정수) — true 일 때만 그래프 읽기 판정(WD-28)을 묻는다.
   * 인스턴스 필드라 프로토타입 기반 목(createMockClient)에는 없어 자동으로 false(읽기 불가)다(fail-closed).
   */
  readonly hasDelegatedUser: boolean;
  /** 원요청 테넌트(생성자 설명 참고). 이 프로세스의 표 투영 실행을 찾는 데 쓴다(WD-1833). */
  readonly tenantId?: number;
  /** withPurpose 가 같은 대행 주체로 새 클라이언트를 만들 때 쓰는 생성자 인자. */
  private readonly ctorArgs: {
    baseURL: string;
    internalToken: string;
    userId: number;
    tenantId?: number;
    proactiveExecutionId?: number;
  };

  /**
   * @param tenantId 원요청 테넌트(웹 세션 JWT 의 tenant 클레임에서 파생). 테넌트 헤더로 api 에
   *   전달해 실행 테넌트를 확정한다 — api 는 이 값을 대행 대상 사용자의 ACTIVE 멤버십과 대조한
   *   뒤에만 쓴다.
   *
   *   <p><b>테넌트 누락 시의 동작(정본)</b>: api 가 멤버십에서 역추론하는 폴백을 타는데, 그 추론은
   *   **ACTIVE 멤버십이 정확히 하나일 때만** 성립한다. 사용자가 두 워크스페이스에 속하면 테넌트
   *   컨텍스트가 비고 권한 조회가 RLS 아래에서 0행이 되어 모든 도구 호출이 403 난다. 따라서 요청
   *   문맥에서 테넌트를 알 수 있는 경로(채팅·파이프라인·검수 승인)는 반드시 넘겨야 하고, 생략은
   *   단일 멤버십이 보장된 개발 스크립트에만 허용된다. 다른 파일들은 이 문단을 가리킨다.
   */
  constructor(
    baseURL: string,
    internalToken: string,
    userId: number,
    tenantId?: number,
    options?: { purpose?: AiPurpose; proactiveExecutionId?: number },
  ) {
    this.ctorArgs = { baseURL, internalToken, userId, tenantId, proactiveExecutionId: options?.proactiveExecutionId };
    this.tenantId = tenantId;
    // 사용자 id 는 테넌트가 아니므로 테넌트 이름의 술어 대신 중립 이름의 양의 정수 검사를 쓴다.
    this.hasDelegatedUser = isPositiveInteger(userId);
    const headers: Record<string, string> = {
      Authorization: `Internal ${internalToken}`,
      [ON_BEHALF_OF_HEADER]: String(userId),
      'Content-Type': 'application/json',
    };
    // 성립하지 않는 값(NaN·0·소수)을 그대로 실으면 api 가 파싱에 실패해 fail-closed 하고 사유는
    // api 로그에만 남는다. 헤더를 빼서 위 문단의 폴백 판정에 맡긴다. 술어는 경로 판정의 권위인
    // isValidTenantId 를 재사용한다(복제하면 강도가 갈린다 — tenant-paths.ts 주석 참고).
    if (isValidTenantId(tenantId)) {
      headers[ON_BEHALF_OF_TENANT_HEADER] = String(tenantId);
    }
    // S3: 목적 헤더 — api(AiCallContext.markAiRequest)가 share 면 SHARE 판정을 더하고, none 이면 AI 경로로 보지 않는다.
    if (options?.purpose) {
      headers[AI_PURPOSE_HEADER] = options.purpose;
    }
    // WD-198: 스마트 작업 실행 중이면 실행 id 를 싣는다 — api 가 이 호출에서 허용한 데이터셋 읽기의 등급을 그 실행(리포트)에 남긴다.
    // 양의 정수가 아니면 싣지 않는다(채팅·그래프 뷰어 등 실행에 묶이지 않은 호출).
    if (isPositiveInteger(options?.proactiveExecutionId)) {
      headers[PROACTIVE_EXECUTION_ID_HEADER] = String(options.proactiveExecutionId);
    }
    this.client = axios.create({ baseURL, headers });

    // Request/Response logging & error extraction
    this.client.interceptors.request.use((config) => {
      console.log(
        `[MCP API] ${config.method?.toUpperCase()} ${config.baseURL}${config.url}`,
        config.params ? `params=${JSON.stringify(config.params)}` : '',
      );
      return config;
    });

    this.client.interceptors.response.use(
      (response) => {
        console.log(
          `[MCP API] ${response.status} ${response.config.method?.toUpperCase()} ${response.config.url}`,
        );
        return response;
      },
      (error: AxiosError) => {
        const status = error.response?.status;
        const data = error.response?.data as Record<string, unknown> | undefined;
        const details = data?.details || data?.errors;
        const detailStr = details ? ` — ${JSON.stringify(details)}` : '';
        const apiMessage = `${data?.message || data?.error || error.message}${detailStr}`;
        console.error(
          `[MCP API] ${status || 'NETWORK_ERROR'} ${error.config?.method?.toUpperCase()} ${error.config?.url} - ${apiMessage}`,
        );
        // 원본 axios 에러의 HTTP status를 status 프로퍼티로 보존해서 던진다.
        // (과거엔 순수 Error로만 재던져 error.response가 유실됐고, 호출부가
        //  "404=아직 없음(정상)" 같은 상태코드 판별을 못 해 항상 재throw하는 결함이 있었다 — #423)
        // S3: 정책 차단은 구조를 보존해 도구 결과 표식으로 옮긴다(policy-blocked.ts). 판정은 api 몫이다.
        const errs = (data?.errors ?? {}) as Record<string, unknown>;
        const policyBlocked: PolicyBlockedInfo | undefined =
          data?.code === POLICY_BLOCKED_CODE
            ? {
                action: String(errs.action ?? ''),
                levelName: String(errs.levelName ?? ''),
                policyKey: String(errs.policyKey ?? ''),
                message: String(data?.message ?? ''),
              }
            : undefined;
        // WD-640: 입력 검증 실패면 표식을 붙여 에이전트가 같은 인자로 재시도하지 않게 한다(판정은 서버의 검증 실패 코드로, 문구는 보지 않는다).
        const marker = isInputValidationFailure(status, data) ? `${INPUT_VALIDATION_FAILED_MARKER} ` : '';
        throw Object.assign(new Error(`${API_ERROR_PREFIX} (${status}): ${marker}${apiMessage}`), {
          status,
          response: error.response,
          ...(policyBlocked ? { policyBlocked } : {}),
        });
      },
    );

    this._categories = createCategoryApi(this.client);
    this._datasets = createDatasetApi(this.client);
    this._data = createDataApi(this.client);
    this._pipelines = createPipelineApi(this.client);
    this._triggers = createTriggerApi(this.client);
    this._connections = createConnectionApi(this.client);
    this._misc = createMiscApi(this.client);
    this._analytics = createAnalyticsApi(this.client);
    this._proactive = createProactiveApi(this.client);
    this._dataImport = createDataImportApi(this.client);
    this._admin = createAdminApi(this.client);
    this._audit = createAuditApi(this.client);
    this._document = createDocumentApi(this.client);
    this._datasetSearch = createDatasetSearchApi(this.client);
    this._platformDb = createPlatformDbApi(this.client);
    this._graphSource = createGraphSourceApi(this.client);
    this._review = createReviewApi(this.client);
    this._fileObject = createFileObjectApi(this.client);
  }

  /**
   * 같은 대행 주체(사용자·테넌트)로 목적 헤더만 다른 클라이언트를 만든다(S3). GraphRAG 적재·추론처럼 결과가 공유 저장소로
   * 가는 도구가 'share' 로 부른다 — 목적은 api 판정을 좁히기만 하므로(SHARE 추가) 빠뜨리면 막혀야 할 것이 통과하는 쪽이다.
   * 그래서 해당 도구는 데이터 읽기 전에 반드시 이 클라이언트를 쓴다. 온톨로지 캐시는 새 인스턴스라 공유하지 않는다.
   */
  withPurpose(purpose: AiPurpose): FireHubApiClient {
    const { baseURL, internalToken, userId, tenantId, proactiveExecutionId } = this.ctorArgs;
    // 실행 id 는 그대로 잇는다(WD-198) — GraphRAG 공유 목적 클라이언트로 읽은 데이터도 리포트 등급에 들어가야 한다.
    return new FireHubApiClient(baseURL, internalToken, userId, tenantId, { purpose, proactiveExecutionId });
  }

  listCategories() {
    return this._categories.listCategories();
  }
  createCategory(data: { name: string; description?: string }) {
    return this._categories.createCategory(data);
  }
  updateCategory(id: number, data: CategoryUpdateBody) {
    return this._categories.updateCategory(id, data);
  }

  /** 데이터셋 목록 — includeTemp 를 주지 않으면 임시(TEMP)까지 받는다(WD-754, dataset-api 참고). */
  listDatasets(params?: {
    categoryId?: number;
    storageType?: string;
    originType?: string;
    includeTemp?: boolean;
    search?: string;
    status?: string;
    favoriteOnly?: boolean;
    page?: number;
    size?: number;
  }) {
    return this._datasets.listDatasets(params);
  }
  getDataset(id: number) {
    return this._datasets.getDataset(id);
  }
  queryDatasetData(
    id: number,
    params?: {
      search?: string;
      sortBy?: string;
      sortDir?: string;
      includeTotalCount?: boolean;
      page?: number;
      size?: number;
    },
  ) {
    return this._datasets.queryDatasetData(id, params);
  }
  // 행 검색 위임 — search_dataset_rows 도구가 사용한다.
  searchDatasetRows(id: number, body: RowSearchBody) {
    return this._datasets.searchDatasetRows(id, body);
  }
  // 검색 색인 상태 위임 — get_dataset 응답에 searchIndex 로 병합된다.
  getDatasetSearchIndex(id: number) {
    return this._datasets.getDatasetSearchIndex(id);
  }
  // 표→그래프 매핑 조회 위임. spec/status/ontologyId를 표 투영 툴에 노출한다.
  // updatedAt 은 저장 기준 버전(WD-1887) — 추론 툴이 saveDatasetMapping 에 되돌려 보낸다.
  async getDatasetMapping(id: number): Promise<{ spec: import('../graphrag/table-projection.js').MappingSpec; status: string; ontologyId: number; updatedAt?: string }> {
    const m = await this._datasets.getDatasetMapping(id);
    return { spec: m.spec as import('../graphrag/table-projection.js').MappingSpec, status: m.status, ontologyId: m.ontologyId, updatedAt: m.updatedAt };
  }
  // 그래프 반영 임대 위임(WD-1833, 표 투영 도구) — table-projection-lease.ts 가 쓴다.
  acquireGraphSyncLease(id: number): Promise<{ token: string; graphOntologyIds?: number[] }> {
    return this._datasets.acquireGraphSyncLease(id);
  }
  heartbeatGraphSyncLease(id: number, token: string, rowsDone: number): Promise<void> {
    return this._datasets.heartbeatGraphSyncLease(id, token, rowsDone);
  }
  finishGraphSyncLease(id: number, token: string, result: { outcome: import('../graphrag/table-projection-run.js').ProjectionOutcome; error?: string }): Promise<void> {
    return this._datasets.finishGraphSyncLease(id, token, result);
  }
  // 데이터셋↔온톨로지 바인딩 조회 위임(추론 툴이 소비). ontologyId=null이면 미바인딩.
  async getDatasetOntology(id: number): Promise<{ datasetId: number; ontologyId: number | null }> {
    return this._datasets.getDatasetOntology(id);
  }

  // 추론된 매핑 draft 저장 위임. spec은 MappingSpec, base 는 저장 기준(WD-1887).
  async saveDatasetMapping(
    id: number,
    spec: import('../graphrag/table-projection.js').MappingSpec,
    base?: import('./api-client/dataset-api.js').MappingSaveBase,
  ): Promise<void> {
    await this._datasets.saveDatasetMapping(id, spec, base);
  }

  // 데이터셋↔온톨로지 바인딩 설정 위임(구축 파이프라인 1단계). WD-184: 재연결로 지운 매핑이 있으면 결과가 알린다.
  async bindDatasetOntology(id: number, ontologyId: number): Promise<BindOntologyResult> {
    return this._datasets.bindDatasetOntology(id, ontologyId);
  }

  // draft 매핑 활성화 위임(구축 파이프라인 3단계). 활성화된 매핑 상태를 반환한다.
  async activateDatasetMapping(id: number): Promise<{ datasetId: number; ontologyId: number; status: string }> {
    const m = await this._datasets.activateDatasetMapping(id);
    return { datasetId: m.datasetId, ontologyId: m.ontologyId, status: m.status };
  }
  createDataset(data: {
    name: string;
    tableName: string;
    description?: string;
    categoryId?: number;
    storageType?: string;
    originType?: string;
    columns: Array<{
      columnName: string;
      displayName: string;
      dataType: string;
      maxLength?: number;
      isNullable?: boolean;
      isIndexed?: boolean;
      isPrimaryKey?: boolean;
      description?: string;
    }>;
  }) {
    return this._datasets.createDataset(data);
  }
  updateDataset(
    id: number,
    data: {
      name?: string;
      description?: string;
      categoryId?: number;
    },
  ) {
    return this._datasets.updateDataset(id, data);
  }
  /** 데이터셋 삭제. data 스키마의 물리 테이블도 함께 DROP된다. */
  deleteDataset(id: number) {
    return this._datasets.deleteDataset(id);
  }
  /** 데이터셋에 컬럼 추가. 물리 테이블에 ALTER TABLE ADD COLUMN이 수행된다. */
  addDatasetColumn(datasetId: number, column: DatasetColumnInput): Promise<DatasetColumnResponse> {
    return this._datasets.addDatasetColumn(datasetId, column);
  }
  /** 데이터셋 컬럼 제거. 물리 테이블에 ALTER TABLE DROP COLUMN이 수행된다 (파괴 작업). */
  dropDatasetColumn(datasetId: number, columnId: number) {
    return this._datasets.dropDatasetColumn(datasetId, columnId);
  }
  /** 데이터셋을 참조하는 파이프라인/저장 쿼리/차트/대시보드/스마트잡을 조회. 삭제 전 영향 범위 확인용. */
  getDatasetReferences(id: number): Promise<DatasetReferences> {
    return this._datasets.getDatasetReferences(id);
  }

  listPipelines(params?: { page?: number; size?: number }) {
    return this._pipelines.listPipelines(params);
  }
  getPipeline(id: number) {
    return this._pipelines.getPipeline(id);
  }
  createPipeline(data: {
    name: string;
    description?: string;
    steps: Array<{
      name: string;
      description?: string;
      scriptType: string;
      scriptContent?: string;
      outputDatasetId?: number;
      inputDatasetIds?: number[];
      dependsOnStepNames?: string[];
      loadStrategy?: string;
      apiConfig?: Record<string, unknown>;
      aiConfig?: Record<string, unknown>;
      apiConnectionId?: number;
    }>;
  }) {
    return this._pipelines.createPipeline(data);
  }
  updatePipeline(
    id: number,
    data: {
      name?: string;
      description?: string;
      isActive?: boolean;
      steps?: Array<{
        id?: number;
        name: string;
        description?: string;
        scriptType: string;
        scriptContent?: string | null;
        outputDatasetId?: number;
        inputDatasetIds?: number[];
        dependsOnStepNames?: string[];
        loadStrategy?: string;
        apiConfig?: Record<string, unknown> | null;
        aiConfig?: Record<string, unknown> | null;
        apiConnectionId?: number;
      }>;
    },
  ) {
    return this._pipelines.updatePipeline(id, data);
  }
  deletePipeline(id: number) {
    return this._pipelines.deletePipeline(id);
  }
  /** API 호출 미리보기. apiConnectionId 있으면 path, 없으면 customUrl 사용. */
  previewApiCall(data: {
    path?: string;
    customUrl?: string;
    method?: string;
    headers?: Record<string, string>;
    queryParams?: Record<string, string>;
    body?: string;
    dataPath: string;
    fieldMappings?: Array<{ sourceField: string; targetColumn: string; dataType?: string }>;
    apiConnectionId?: number;
    inlineAuth?: Record<string, string>;
    timeoutMs?: number;
  }) {
    return this._pipelines.previewApiCall(data);
  }
  executePipeline(id: number) {
    return this._pipelines.executePipeline(id);
  }
  getExecutionStatus(pipelineId: number, executionId: number) {
    return this._pipelines.getExecutionStatus(pipelineId, executionId);
  }

  listTriggers(pipelineId: number) {
    return this._triggers.listTriggers(pipelineId);
  }
  /** 트리거 단건 조회 — update_trigger 의 이름 채움·config 합치기에 쓴다(WD-227). */
  getTrigger(pipelineId: number, triggerId: number) {
    return this._triggers.getTrigger(pipelineId, triggerId);
  }
  createTrigger(
    pipelineId: number,
    data: {
      name: string;
      triggerType: string;
      description?: string;
      config: Record<string, unknown>;
    },
  ) {
    return this._triggers.createTrigger(pipelineId, data);
  }
  updateTrigger(
    pipelineId: number,
    triggerId: number,
    data: {
      name?: string;
      isEnabled?: boolean;
      description?: string;
      config?: Record<string, unknown>;
      expectedUpdatedAt?: string;
    },
  ) {
    return this._triggers.updateTrigger(pipelineId, triggerId, data);
  }
  deleteTrigger(pipelineId: number, triggerId: number) {
    return this._triggers.deleteTrigger(pipelineId, triggerId);
  }

  listApiConnections(params?: ApiConnectionListParams) {
    return this._connections.listApiConnections(params);
  }
  getApiConnection(id: number) {
    return this._connections.getApiConnection(id);
  }
  createApiConnection(data: {
    name: string;
    description?: string;
    authType: string;
    authConfig: Record<string, string>;
    baseUrl: string;
    healthCheckPath?: string;
  }) {
    return this._connections.createApiConnection(data);
  }
  updateApiConnection(
    id: number,
    data: {
      name?: string;
      description?: string;
      authType?: string;
      authConfig?: Record<string, string>;
      baseUrl?: string;
      healthCheckPath?: string;
    },
  ) {
    return this._connections.updateApiConnection(id, data);
  }
  deleteApiConnection(id: number) {
    return this._connections.deleteApiConnection(id);
  }
  /** 저장된 API 연결을 즉시 테스트하고 UP/DOWN 결과를 반환한다. */
  testApiConnection(id: number) {
    return this._connections.testApiConnection(id);
  }
  /** 이 API 연결을 참조하는 파이프라인 목록을 조회한다. 삭제 전 영향 범위 확인용(#605). */
  getApiConnectionReferences(id: number) {
    return this._connections.getApiConnectionReferences(id);
  }
  /** 파이프라인 스텝 참조용 slim 연결 목록을 반환한다. */
  listSelectableConnections() {
    return this._connections.listSelectableConnections();
  }

  listImports(datasetId: number, params?: { page?: number; size?: number }) {
    return this._misc.listImports(datasetId, params);
  }

  /**
   * CSV/XLSX 임포트 미리보기. fileId 로 첨부 파일을 다운로드하여 multipart 로
   * 백엔드에 전달하고, 헤더/샘플/추론 매핑을 반환한다.
   */
  async previewImport(
    datasetId: number,
    fileId: number,
    parseOptions?: ImportParseOptions,
  ): Promise<ImportPreviewResponse> {
    const { fileBytes, fileName } = await this.fetchChatFile(fileId);
    return this._dataImport.previewImport({ datasetId, fileBytes, fileName, parseOptions });
  }

  /** 임포트 전 검증. 파일 + 컬럼 매핑으로 각 행의 유효성을 검사한다. */
  async validateImport(
    datasetId: number,
    fileId: number,
    mappings: ColumnMappingEntry[],
    parseOptions?: ImportParseOptions,
  ): Promise<ImportValidateResponse> {
    const { fileBytes, fileName } = await this.fetchChatFile(fileId);
    return this._dataImport.validateImport({
      datasetId,
      fileBytes,
      fileName,
      mappings,
      parseOptions,
    });
  }

  /** 실제 임포트 시작. Jobrunr 백그라운드 작업의 jobId 를 반환한다. */
  async startImport(
    datasetId: number,
    fileId: number,
    options: {
      mappings?: ColumnMappingEntry[];
      importMode?: ImportMode;
      parseOptions?: ImportParseOptions;
    } = {},
  ): Promise<ImportStartResponse> {
    const { fileBytes, fileName } = await this.fetchChatFile(fileId);
    return this._dataImport.startImport({
      datasetId,
      fileBytes,
      fileName,
      mappings: options.mappings,
      importMode: options.importMode,
      parseOptions: options.parseOptions,
    });
  }

  /** 임포트 상태 조회. 진행률/실패 행 수 등을 확인할 때 사용. */
  getImportStatus(datasetId: number, importId: number): Promise<ImportResponse> {
    return this._dataImport.getImportStatus(datasetId, importId);
  }

  /** start_import 가 준 jobId 로 임포트 작업의 단계·진행률·결과를 조회한다(WD-254). */
  getImportJobStatus(jobId: string): Promise<AsyncJobStatusResponse> {
    return this._dataImport.getImportJobStatus(jobId);
  }

  /**
   * 채팅에 첨부된 fileId 로부터 파일 바이트와 원본 이름을 가져온다.
   * 백엔드 임포트 API 가 multipart 를 요구하므로 ai-agent 가 먼저 파일을 다운로드한 뒤
   * 다시 multipart 로 업로드하는 브리지 용도.
   */
  private async fetchChatFile(
    fileId: number,
  ): Promise<{ fileBytes: Buffer; fileName: string }> {
    const [info, fileBytes] = await Promise.all([
      this.getFileInfo(fileId),
      this.downloadFile(fileId),
    ]);
    return { fileBytes, fileName: info.originalName };
  }

  getDashboard() {
    return this._misc.getDashboard();
  }

  executeQuery(datasetId: number, sql: string, maxRows?: number) {
    return this._data.executeQuery(datasetId, sql, maxRows);
  }
  addRow(datasetId: number, data: Record<string, unknown>) {
    return this._data.addRow(datasetId, data);
  }
  addRowsBatch(datasetId: number, rows: Record<string, unknown>[]) {
    return this._data.addRowsBatch(datasetId, rows);
  }
  updateRow(datasetId: number, rowId: number, data: Record<string, unknown>) {
    return this._data.updateRow(datasetId, rowId, data);
  }
  deleteRows(datasetId: number, rowIds: number[]) {
    return this._data.deleteRows(datasetId, rowIds);
  }
  truncateDataset(datasetId: number) {
    return this._data.truncateDataset(datasetId);
  }
  getRowCount(datasetId: number) {
    return this._data.getRowCount(datasetId);
  }
  replaceDatasetData(datasetId: number, rows: Record<string, unknown>[]) {
    return this._data.replaceDatasetData(datasetId, rows);
  }

  /** 사용자 목록 조회 */
  listUsers(params?: { search?: string; page?: number; size?: number }): Promise<UserPage> {
    return this._admin.listUsers(params);
  }

  /** 사용자 상세 조회 */
  getUser(id: number): Promise<UserDetailResponse> {
    return this._admin.getUser(id);
  }

  /** 사용자 역할 교체 */
  setUserRoles(userId: number, roleIds: number[]): Promise<void> {
    return this._admin.setUserRoles(userId, roleIds);
  }

  /** 이 워크스페이스 멤버십 정지/재활성화 (admin-api 참고) */
  setUserActive(userId: number, active: boolean): Promise<void> {
    return this._admin.setUserActive(userId, active);
  }

  /** 역할 목록 조회 */
  listRoles(): Promise<RoleResponse[]> {
    return this._admin.listRoles();
  }

  /** 권한 목록 조회 */
  listPermissions(params?: { category?: string }): Promise<PermissionResponse[]> {
    return this._admin.listPermissions(params);
  }

  /** 감사 로그 목록 조회 */
  listAuditLogs(params?: {
    search?: string;
    /** 사용자 ID 정확 일치 필터 (#657) */
    userId?: number;
    actionType?: string;
    resource?: string;
    result?: string;
    startDate?: string;
    endDate?: string;
    page?: number;
    size?: number;
  }): Promise<AuditLogPage> {
    return this._audit.listAuditLogs(params);
  }

  /**
   * 현재 세션 사용자의 권한 코드 목록을 조회한다.
   * MCP 파괴적 도구(delete_dataset 등) 필터링(fail-closed)에 사용되며,
   * 호출부에서 실패 시 빈 배열로 폴백하여 도구가 기본 차단되도록 한다.
   *
   * @param timeoutMs 요청 타임아웃(ms). 공용 axios 클라이언트엔 타임아웃이 없어, 이 값이 없으면 api 가
   *   멈췄을 때 호출부(stdio MCP 핸드셰이크 등)가 함께 멈춘다. 초과 시 요청을 취소하고 reject 한다.
   */
  async getSessionPermissions(timeoutMs?: number): Promise<string[]> {
    const { data } = await this.client.get<string[]>('/auth/me/permissions', { timeout: timeoutMs });
    return data;
  }

  /**
   * 온톨로지 목록 요약을 조회한다(GET /api/v1/ontologies, dataset:read).
   * 바인딩 대상 ontologyId 를 에이전트가 스스로 고를 수 있게 하는 discovery 진입점.
   * status 미지정 시 서버 기본값(active만)이 적용된다 — 바인딩 후보로 쓰는 것이 이 목록의 주 용도다.
   */
  async listOntologies(
    status?: 'active' | 'draft' | 'archived' | 'all',
  ): Promise<{ id: number; domain: string; schemaVersion: number; status: string }[]> {
    const { data } = await this.client.get<
      { id: number; domain: string; schemaVersion: number; status: string }[]
    >('/ontologies', { params: status ? { status } : undefined });
    return data;
  }

  /**
   * 신규 온톨로지를 생성한다(POST /api/v1/ontologies, ontology:write=ADMIN).
   * 기존 온톨로지 편집은 의도적으로 노출하지 않는다 — 편집은 요소 단위 편집 API
   * (firehub-web 전용, S2)가 담당하며 MCP는 신규 생성만 허용한다. (S2 Task 7에서 이전에 있던
   * full-document 교체 PUT과 renames 힌트 자체가 서버에서 삭제됐다.)
   * 인가 주체는 X-On-Behalf-Of 헤더의 사용자이므로, 비-ADMIN이 부르면 백엔드가 403을 낸다.
   */
  async createOntology(body: {
    domain: string;
    entities: unknown[];
    relations: unknown[];
    status: 'draft' | 'active';
    /** S3(WD-31⑤): 추론 근거 데이터셋 — api 가 공유 정책으로 판정하고 출처로 기록한다. */
    sourceDatasetIds?: number[];
  }): Promise<number> {
    const { data } = await this.client.post<number>('/ontologies', body);
    return data;
  }

  /**
   * 특정 온톨로지를 id로 조회한다(GET /api/v1/ontology/{id}).
   *
   * 한 에이전트 턴에서 이 조회는 여러 번 일어난다 — 그래프 읽기/구조질의/적재 도구가 각자
   * 온톨로지를 해소하고, 그 해소 자체가 테넌트 소유권 확인(RLS 경계)을 겸하기 때문이다.
   * 같은 id를 짧은 창 안에서 다시 물을 때는 진행 중인 약속(Promise)을 그대로 돌려준다:
   * 결과가 아니라 Promise를 캐시해야 동시 호출까지 한 번의 왕복으로 합쳐진다.
   *
   * TTL이 필요한 이유: 이 클라이언트 인스턴스는 채팅 경로에서는 턴 단위로 새로 만들어지지만,
   * stdio MCP 서버에서는 프로세스 수명만큼 산다. 무기한 캐시하면 사용자가 UI에서 온톨로지를
   * 고친 뒤에도 에이전트가 낡은 스키마를 계속 본다.
   *
   * 테넌트 격리: 캐시는 인스턴스 단위이고 인스턴스는 (userId, tenantId)에 고정 바인딩돼 있다
   * (생성자 참고). 따라서 캐시 적중이 남의 테넌트 응답을 돌려줄 수 없다 — 모듈 단위 캐시로
   * 옮기면 그 순간 크로스테넌트 캐시가 되므로 절대 끌어올리지 말 것.
   *
   * opts.bypassCache(WD-1657): 적재 마무리 맞추기처럼 "지금" 스키마가 필요한 호출은 캐시 적중 분기만 건너뛰고
   * 새로 요청한다. 요청·실패 시 삭제·캐시 등록은 일반 경로와 같다 — 새 약속을 캐시에 넣어 같은 턴의 뒤 읽기가
   * 낡은 값을 보지 않게 한다.
   */
  async getOntologyById(id: number, opts?: { bypassCache?: boolean }): Promise<SerializedOntology> {
    const cached = this.ontologyCache.get(id);
    if (cached && !opts?.bypassCache) {
      if (Date.now() - cached.at < ONTOLOGY_CACHE_TTL_MS) return cached.promise;
      // 만료된 엔트리는 즉시 버린다 — 여기서 지우지 않으면 한 번 조회하고 다시 묻지 않은 id 가
      // 프로세스 수명 내내(stdio MCP 서버) 응답 본문을 붙들고 남는다.
      this.ontologyCache.delete(id);
    }
    const promise = this.client
      .get<SerializedOntology>(`/ontology/${id}`)
      .then((r) => r.data);
    // 실패는 캐시에 남기지 않는다 — 일시적 오류가 TTL 동안 고정되면 재시도가 무의미해진다.
    promise.catch(() => {
      if (this.ontologyCache.get(id)?.promise === promise) this.ontologyCache.delete(id);
    });
    this.ontologyCache.set(id, { at: Date.now(), promise });
    return promise;
  }

  /**
   * 현재 대행 사용자가 이 온톨로지의 그래프를 읽을 수 있는가(GET /api/v1/ontology/{id}/graph-access, WD-28).
   * getOntologyById 와 달리 **캐시하지 않는다** — 등급·허용 목록 변경이 다음 호출에 바로 반영돼야 한다.
   */
  async getOntologyGraphAccess(id: number): Promise<{ graphReadable: boolean }> {
    const { data } = await this.client.get<{ graphReadable: boolean }>(`/ontology/${id}/graph-access`);
    return data;
  }

  /**
   * 텍스트 배치를 firehub-api 의 활성 임베딩 provider(system_settings 기반)로 벡터화한다
   * (POST /api/v1/admin/embedding/embed, dataset:write). provider/모델/API 키는 api 가 소유하므로
   * ai-agent 는 이를 알 필요 없이 위임만 한다 — GraphRAG 엔티티 해소의 시맨틱 클러스터링에서 사용.
   *
   * api 가 요청당 개수를 EMBED_BATCH_SIZE 로 제한하므로(WD-600), 큰 데이터셋의 엔티티 이름 수천 개를
   * 이 크기씩 나눠 **순서대로** 호출하고 결과를 입력 순서 그대로 이어 붙인다. 중간 배치가 하나라도 실패하면
   * 예외를 그대로 던진다 — 부분 결과를 섞어 names[]↔vectors[] 인덱스 정렬이 깨지는 것을 막기 위해서다.
   * 배치마다 돌아온 벡터 수가 보낸 텍스트 수와 다르면 역시 예외다 — 벡터를 밀거나 채워 맞추면 엉뚱한 이름끼리 병합된다.
   * 빈 입력은 api 를 부르지 않고 빈 배열을 돌려준다(불필요한 호출 방지).
   *
   * 항목은 api 항목 상한(EMBED_MAX_TEXT_LENGTH, 2,000자)으로 잘라 보낸다. 엔티티 이름 하나가 길다고 LLM 추출 비용을
   * 다 쓴 graphrag_ingest 전체가 400 으로 실패하는 것보다, 앞 2,000자로 임베딩해 클러스터링하는 편이 낫다.
   * 결과 벡터의 순서·개수는 입력과 같다(자르기만 하고 빼지 않는다).
   */
  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const result: number[][] = [];
    // 병렬이 아니라 순차 — provider 쪽 동시 호출 폭주를 피하고 결과 순서를 단순하게 보장한다.
    for (let start = 0; start < texts.length; start += EMBED_BATCH_SIZE) {
      const batch = texts
        .slice(start, start + EMBED_BATCH_SIZE)
        .map((t) => truncateUtf16(t, EMBED_MAX_TEXT_LENGTH));
      const { data } = await this.client.post<{
        model: string;
        dimension: number;
        embeddings: number[][];
      }>('/admin/embedding/embed', { texts: batch });
      const embeddings = Array.isArray(data?.embeddings) ? data.embeddings : [];
      if (embeddings.length !== batch.length) {
        throw new Error(
          `임베딩 응답 개수가 요청과 다릅니다(요청 ${batch.length}개, 응답 ${embeddings.length}개, 시작 위치 ${start}).`,
        );
      }
      result.push(...embeddings);
    }
    return result;
  }

  // GraphRAG 적재 이력을 api에 기록한다(best-effort — 호출부에서 실패를 삼킨다).
  async recordGraphIngest(datasetId: number, body: {
    schemaVersionAtIngest: number; chunkCount: number; nodeCount: number;
    edgeCount: number; extractionFailures: number; status: string;
  }): Promise<void> {
    await this.client.post(`/datasets/${datasetId}/graph-ingests`, body);
  }

  async getFileInfo(fileId: number): Promise<{
    id: number;
    originalName: string;
    mimeType: string;
    fileSize: number;
    fileCategory: string;
  }> {
    const { data } = await this.client.get(`/files/${fileId}`);
    return data;
  }

  async downloadFile(fileId: number): Promise<Buffer> {
    const { data } = await this.client.get(`/files/${fileId}/content`, {
      responseType: 'arraybuffer',
    });
    return Buffer.from(data);
  }

  executeAnalyticsQuery(sql: string, maxRows?: number): Promise<AnalyticsQueryResult> {
    return this._analytics.executeAnalyticsQuery(sql, maxRows);
  }

  createSavedQuery(data: CreateSavedQueryParams): Promise<SavedQuery> {
    return this._analytics.createSavedQuery(data);
  }

  listSavedQueries(params?: { search?: string; folder?: string }): Promise<SavedQueryList> {
    return this._analytics.listSavedQueries(params);
  }

  executeSavedQuery(id: number): Promise<AnalyticsQueryResult> {
    return this._analytics.executeSavedQuery(id);
  }

  getDataSchema(datasetIds?: number[]): Promise<SchemaInfo> {
    return this._analytics.getDataSchema(datasetIds);
  }

  createChart(data: CreateChartParams): Promise<Chart> {
    return this._analytics.createChart(data);
  }

  listCharts(params?: { search?: string }): Promise<ChartList> {
    return this._analytics.listCharts(params);
  }

  getChartData(id: number): Promise<ChartData> {
    return this._analytics.getChartData(id);
  }

  createDashboard(data: CreateDashboardParams): Promise<Dashboard> {
    return this._analytics.createDashboard(data);
  }

  listDashboards(params?: { search?: string }): Promise<DashboardList> {
    return this._analytics.listDashboards(params);
  }

  /** 대시보드 단건 상세(위젯 좌표 포함) 조회 (이슈 #583) */
  getDashboardDetail(dashboardId: number): Promise<DashboardDetail> {
    return this._analytics.getDashboardDetail(dashboardId);
  }

  addDashboardWidget(dashboardId: number, data: AddDashboardWidgetParams): Promise<DashboardWidget> {
    return this._analytics.addDashboardWidget(dashboardId, data);
  }

  /** 문서 RAG 검색. 의미 기반으로 매칭되는 문서 청크 목록을 반환한다. */
  searchDocuments(
    query: string,
    datasetIds?: number[],
    topK?: number,
    mode?: SearchMode,
  ): Promise<DocumentSearchHit[]> {
    return this._document.searchDocuments(query, datasetIds, topK, mode);
  }

  /** 데이터셋 카탈로그 통합 Discovery 검색. 시맨틱+키워드 하이브리드로 후보 데이터셋을 반환한다. */
  searchDatasets(
    query: string,
    mode?: SearchMode,
    topK?: number,
    storageType?: 'TABLE' | 'DOCUMENT' | 'FILE',
  ): Promise<DatasetSearchHit[]> {
    return this._datasetSearch.searchDatasets(query, mode, topK, storageType);
  }

  /**
   * 플랫폼 DB 기능 상태(벡터·트라이그램 검색 켜짐 여부, WD-495). 설치본 단위라 프로세스 캐시하며,
   * 조회 실패 시 모두 켜짐(PG 기본)으로 간주한다 — 던지지 않는다.
   */
  getPlatformDbCapabilities(): Promise<PlatformDbCapabilities> {
    return this._platformDb.getPlatformDbCapabilities();
  }

  /**
   * FILE(오브젝트) 데이터셋의 오브젝트 목록을 한 페이지 조회한다.
   * FILE 데이터셋은 파일을 DB 행으로 관리하지 않아 목록은 S3 ListObjects 로 실시간 계산된다.
   */
  listDatasetObjects(
    datasetId: number,
    token?: string,
    size?: number,
  ): Promise<ObjectListResponse> {
    return this._fileObject.listObjects(datasetId, token, size);
  }

  /** FILE 데이터셋 오브젝트의 단기 presigned GET URL 을 발급한다(다운로드/미리보기). */
  getDatasetObjectUrl(datasetId: number, key: string): Promise<PresignedUrlResponse> {
    return this._fileObject.getObjectUrl(datasetId, key);
  }

  /** GraphRAG 추출용 — datasetId의 문서 청크 전체를 가져온다. */
  listDocumentChunks(datasetId: number): Promise<ChunkContent[]> {
    return this._graphSource.listDocumentChunks(datasetId);
  }

  /** 동의어 근접쌍 기존 결정 조회 — 결정 없으면 undefined. */
  lookupSynonymDecision(entityType: EntityType, nameA: string, nameB: string): Promise<'approved' | 'rejected' | undefined> {
    return this._review.lookupSynonymDecision(entityType, nameA, nameB);
  }

  /** LLM "같다" 판정 근접쌍을 검수 대기열에 등록. datasetId/sourceChunkIds는 원문 근거용(선택). */
  recordPendingSynonym(
    entityType: EntityType, nameA: string, nameB: string, similarity: number, rationale: string,
    datasetId?: number, sourceChunkIds?: number[],
  ): Promise<void> {
    return this._review.recordPendingSynonym(entityType, nameA, nameB, similarity, rationale, datasetId, sourceChunkIds);
  }

  /** 정규화 실패 속성을 검수 대기열에 등록. entityName 은 추출 원래 표기, unit 은 number 속성의 단위, propertyId 는 속성 id(모두 선택). */
  recordPropertyReview(
    datasetId: number, chunkId: number, entityKey: string, entityType: EntityType,
    propertyName: string, dataType: 'text' | 'number' | 'date', rawText: string,
    entityName?: string, unit?: string, propertyId?: number,
  ): Promise<void> {
    return this._review.recordPropertyReview(datasetId, chunkId, entityKey, entityType, propertyName, dataType, rawText, entityName, unit, propertyId);
  }

  /** 저신뢰 엔티티 기존 검수 결정 조회 — 없으면 undefined. */
  lookupEntityDecision(entityType: EntityType, name: string): Promise<'approved' | 'rejected' | undefined> {
    return this._review.lookupEntityDecision(entityType, name);
  }

  /** 저신뢰 엔티티(+보류 관계)를 검수 대기열에 등록. */
  recordPendingEntity(item: {
    datasetId: number; entityType: EntityType; entityTypeId: number; name: string;
    properties?: Record<string, number | string>; sourceChunkIds: number[];
    // 속성 이름 → 속성 정의 id(WD-1922, 선택).
    propertyIds?: Record<string, number>;
    confidence: number; reason?: string;
    relations: { relType: string; direction: 'out' | 'in'; otherKey: string; relationId?: number }[];
  }): Promise<void> {
    return this._review.recordPendingEntity(item);
  }

  /** 저신뢰 관계 기존 검수 결정 조회 — 없으면 undefined. */
  lookupRelationDecision(subjectKey: string, relType: string, objectKey: string): Promise<'approved' | 'rejected' | undefined> {
    return this._review.lookupRelationDecision(subjectKey, relType, objectKey);
  }

  /** 저신뢰 관계를 검수 대기열에 등록. */
  recordPendingRelation(item: {
    datasetId: number; subjectKey: string; relType: string; objectKey: string;
    subjectName: string; objectName: string; sourceChunkIds: number[];
    confidence: number; reason?: string; relationId?: number;
  }): Promise<void> {
    return this._review.recordPendingRelation(item);
  }

  /** 근거가 사라진 대기 항목 정리(WD-1764). */
  cleanupLostEvidence(datasetId: number, chunkIds: number[]) {
    return this._review.cleanupLostEvidence(datasetId, chunkIds);
  }

  /** 검수 인박스 목록(status 생략 시 서버 기본 pending). */
  listReviewItems(status?: string, itemType?: string, opts?: { checkTargets?: boolean }) {
    return this._review.listReviewItems(status, itemType, opts);
  }

  /** 검수 항목의 원문 청크 근거. */
  getReviewItemEvidence(id: number) {
    return this._review.getReviewItemEvidence(id);
  }

  /** 검수 승인 — 그래프를 실제로 변경한다(비가역). */
  approveReviewItem(id: number, correctedValue?: string, shownProperty?: PropertyDefinition) {
    return this._review.approveReviewItem(id, correctedValue, shownProperty);
  }

  /** 검수 거부 — 그래프 변경 없이 상태만 갱신. */
  rejectReviewItem(id: number) {
    return this._review.rejectReviewItem(id);
  }

  /** 데이터셋 그래프 적재 이력(GET /datasets/{id}/graph-ingests, dataset:read). */
  async listGraphIngests(datasetId: number): Promise<GraphIngestHistory[]> {
    const { data } = await this.client.get<GraphIngestHistory[]>(`/datasets/${datasetId}/graph-ingests`);
    return data;
  }

  /**
   * 온톨로지 스키마가 적재 시점보다 앞선(=재적재 필요) 데이터셋 목록
   * (GET /graph-ingests/stale, dataset:read).
   */
  async listStaleGraphIngests(): Promise<StaleGraphIngest[]> {
    const { data } = await this.client.get<StaleGraphIngest[]>('/graph-ingests/stale');
    return data;
  }

  listSmartJobs() {
    return this._proactive.listSmartJobs();
  }
  createSmartJob(data: {
    name: string;
    prompt: string;
    cronExpression: string;
    timezone?: string;
    templateId?: number;
    channels?: string[];
    config?: Record<string, unknown>;
  }) {
    return this._proactive.createSmartJob(data);
  }
  updateSmartJob(
    id: number,
    data: {
      name?: string;
      prompt?: string;
      cronExpression?: string;
      timezone?: string;
      templateId?: number;
      channels?: string[];
      enabled?: boolean;
      config?: Record<string, unknown>;
      // 편집을 시작할 때 읽은 작업의 updatedAt(WD-364 낙관적 잠금, WD-1480)
      expectedUpdatedAt?: string;
    },
  ) {
    return this._proactive.updateSmartJob(id, data);
  }
  deleteSmartJob(id: number) {
    return this._proactive.deleteSmartJob(id);
  }
  executeSmartJob(id: number) {
    return this._proactive.executeSmartJob(id);
  }
  listReportTemplates(params?: { page?: number; size?: number }) {
    return this._proactive.listReportTemplates(params);
  }
  createReportTemplate(data: {
    name: string;
    description?: string;
    style?: string;
    structure: {
      sections: Array<{
        key: string;
        label: string;
        required?: boolean;
        type?: string;
        instruction?: string;
      }>;
      output_format: string;
    };
  }) {
    return this._proactive.createReportTemplate(data);
  }
  createSmartJobWithTemplate(data: {
    name: string;
    prompt: string;
    cronExpression?: string;
    timezone?: string;
    channels?: string[];
    templateName: string;
    templateStructure: {
      sections: Array<{
        key: string;
        label: string;
        required?: boolean;
        type?: string;
        instruction?: string;
        children?: unknown[];
      }>;
      output_format: string;
    };
    templateStyle?: string;
  }) {
    return this._proactive.createSmartJobWithTemplate(data);
  }
  getReportTemplate(id: number) {
    return this._proactive.getReportTemplate(id);
  }
  updateReportTemplate(
    id: number,
    data: {
      name?: string;
      description?: string;
      style?: string;
      structure?: {
        sections?: Array<{
          key: string;
          label: string;
          required?: boolean;
          type?: string;
          instruction?: string;
        }>;
        output_format?: string;
      };
    },
  ) {
    return this._proactive.updateReportTemplate(id, data);
  }
  deleteReportTemplate(id: number) {
    return this._proactive.deleteReportTemplate(id);
  }
  listJobExecutions(jobId: number, params?: { limit?: number; offset?: number }) {
    return this._proactive.listJobExecutions(jobId, params);
  }
  getExecution(jobId: number, executionId: number) {
    return this._proactive.getExecution(jobId, executionId);
  }
}

/** GraphRAG 적재 이력 한 건(GET /datasets/{id}/graph-ingests). */
export interface GraphIngestHistory {
  id: number;
  datasetId: number;
  ingestedAt: string;
  schemaVersionAtIngest: number;
  chunkCount: number;
  nodeCount: number;
  edgeCount: number;
  extractionFailures: number;
  status: string;
}

/** 재적재 필요(stale) 데이터셋 — 적재 시점 스키마가 현재 온톨로지 버전보다 낮다. */
export interface StaleGraphIngest {
  datasetId: number;
  latestIngestedAt: string;
  schemaVersionAtIngest: number;
  currentSchemaVersion: number;
}
