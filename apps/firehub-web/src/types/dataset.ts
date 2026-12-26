import type { SecurityLevelSummary } from './security-level';

export interface CategoryResponse {
  id: number;
  name: string;
  description: string | null;
}

export interface DatasetResponse {
  id: number;
  name: string;
  tableName: string;
  description: string | null;
  category: CategoryResponse | null;
  storageType: 'TABLE' | 'DOCUMENT' | 'FILE';
  originType: 'SOURCE' | 'DERIVED' | 'TEMP';
  createdAt: string;
  isFavorite: boolean;
  tags: string[];
  status: 'NONE' | 'CERTIFIED' | 'DEPRECATED';
  statusNote: string | null;
  statusUpdatedBy: string | null;
  statusUpdatedAt: string | null;
  /** 보안 등급(S1). 서버가 항상 채우지만 구버전 응답·목 호환을 위해 optional. 생성 응답은 null 가능. */
  securityLevel?: SecurityLevelSummary | null;
  /** 파이프라인 입력 등급에 따른 자동 상향 시각(「보안」 탭 배너). */
  securityLevelAutoRaisedAt?: string | null;
  /**
   * 조회자 기준 내보내기 가능(EXPORT 정책 AND data:export 권한, S4). 웹은 `=== true` 일 때만 다운로드 UI 를 연다 —
   * 없거나 null 이면(구버전 응답·다른 생성 경로) 막는다(fail-closed, 스펙 §5-4).
   */
  exportAllowed?: boolean | null;
}

export interface FavoriteToggleResponse {
  favorited: boolean;
}

export interface UpdateStatusRequest {
  status: string;
  note?: string;
  /** 입력을 채울 때 본 상태·노트 — 서버의 지금 값과 다르면 409 EDIT_CONFLICT. 없으면 견주지 않고 저장한다(WD-1914) */
  expected?: { status: string; note: string | null };
}

export interface TagRequest {
  tagName: string;
}

export interface DatasetColumnResponse {
  id: number;
  columnName: string;
  displayName: string | null;
  dataType: 'TEXT' | 'VARCHAR' | 'INTEGER' | 'DECIMAL' | 'BOOLEAN' | 'DATE' | 'TIMESTAMP' | 'GEOMETRY';
  maxLength: number | null;
  isNullable: boolean;
  isIndexed: boolean;
  isPrimaryKey: boolean;
  description: string | null;
  columnOrder: number;
  /**
   * 서버 응답에는 없는 화면 전용 값 — 저장에 성공했지만 상세 재조회가 아직 성공하지 않아 일부 칸이 옛 값이다 (WD-1870).
   * 있으면 그 필드의 수정 창을 잠근다. 값은 저장이 바꾼 칸들이고, 그때 연 창의 편집 기준이 된다(toColumnEditBase, WD-1953).
   * useUpdateColumn 이 상세 캐시에 달고, 재조회가 성공하면 필드가 통째로 바뀌며 사라진다.
   */
  awaitingRefetch?: Partial<ColumnEditBase>;
}

export interface DatasetDetailResponse {
  id: number;
  name: string;
  tableName: string;
  description: string | null;
  category: CategoryResponse | null;
  storageType: 'TABLE' | 'DOCUMENT' | 'FILE';
  originType: 'SOURCE' | 'DERIVED' | 'TEMP';
  createdBy: string;
  columns: DatasetColumnResponse[];
  // DOCUMENT 데이터셋은 동적 테이블이 없어 백엔드가 null을 반환한다.
  rowCount: number | null;
  createdAt: string;
  updatedAt: string | null;
  updatedBy: string | null;
  isFavorite: boolean;
  tags: string[];
  status: 'NONE' | 'CERTIFIED' | 'DEPRECATED';
  statusNote: string | null;
  statusUpdatedBy: string | null;
  statusUpdatedAt: string | null;
  linkedPipelines: LinkedPipelineInfo[];
  /** 보안 등급(S1). 서버가 항상 채우지만 구버전 응답·목 호환을 위해 optional. 생성 응답은 null 가능. */
  securityLevel?: SecurityLevelSummary | null;
  /** 파이프라인 입력 등급에 따른 자동 상향 시각(「보안」 탭 배너). */
  securityLevelAutoRaisedAt?: string | null;
  /**
   * 조회자 기준 내보내기 가능(EXPORT 정책 AND data:export 권한, S4). 웹은 `=== true` 일 때만 다운로드 UI 를 연다 —
   * 없거나 null 이면(구버전 응답·다른 생성 경로) 막는다(fail-closed, 스펙 §5-4).
   */
  exportAllowed?: boolean | null;
}

export interface CreateDatasetRequest {
  name: string;
  tableName: string;
  description?: string;
  categoryId?: number;
  storageType: 'TABLE' | 'DOCUMENT' | 'FILE';
  originType: 'SOURCE' | 'DERIVED' | 'TEMP';
  columns: DatasetColumnRequest[];
  sourcePipelineStepId?: number;
  // FILE 타입 전용: 오브젝트 스토리지 버킷(미전송 시 백엔드 기본값). 프리픽스는 서버가 datasets/<id>/ 로 만들며 지정할 수 없다.
  bucket?: string;
}

export interface DatasetColumnRequest {
  columnName: string;
  displayName?: string;
  dataType: 'TEXT' | 'VARCHAR' | 'INTEGER' | 'DECIMAL' | 'BOOLEAN' | 'DATE' | 'TIMESTAMP' | 'GEOMETRY';
  maxLength?: number;
  isNullable: boolean;
  isIndexed: boolean;
  isPrimaryKey: boolean;
  description?: string;
}

export interface UpdateDatasetRequest {
  name: string;
  description?: string;
  categoryId?: number;
  /** 편집을 시작할 때 읽은 데이터셋의 updatedAt(WD-575) — 서버 값과 다르면 409 EDIT_CONFLICT. 빼면 비교하지 않는다(덮어쓰기). */
  expectedUpdatedAt?: string | null;
}

export interface AddColumnRequest {
  columnName: string;
  displayName?: string;
  dataType: 'TEXT' | 'VARCHAR' | 'INTEGER' | 'DECIMAL' | 'BOOLEAN' | 'DATE' | 'TIMESTAMP' | 'GEOMETRY';
  maxLength?: number;
  isNullable: boolean;
  isIndexed: boolean;
  isPrimaryKey: boolean;
  description?: string;
}

export interface UpdateColumnRequest {
  columnName?: string;
  displayName?: string;
  dataType?: string;
  maxLength?: number | null;
  isNullable?: boolean;
  isIndexed?: boolean;
  isPrimaryKey?: boolean;
  description?: string;
  /**
   * 화면에서 본 값(WD-1953) — 그사이 바뀌었으면 서버가 409 EDIT_CONFLICT. 없으면 비교하지 않는다(덮어쓰기).
   * 서버는 요청에 실은 칸만 비교하므로 한 칸만 고치는 곳(설명 칸)은 그 칸만 싣는다
   */
  expected?: Partial<ColumnEditBase>;
}

/** 필드 수정의 충돌 비교 기준 7칸(WD-1953) — 「필드 수정」 창에서 고치거나 함께 보내는 값 */
export type ColumnEditBase = Pick<
  DatasetColumnResponse,
  'columnName' | 'displayName' | 'dataType' | 'maxLength' | 'isNullable' | 'isIndexed' | 'description'
>;

export interface CategoryRequest {
  name: string;
  description?: string;
  /** 수정 창을 열 때 본 값(WD-1953) — 그사이 바뀌었으면 서버가 409 EDIT_CONFLICT. 없으면 비교하지 않는다(덮어쓰기) */
  expected?: { name: string; description: string | null };
}

export interface DataQueryResponse {
  columns: DatasetColumnResponse[];
  rows: Record<string, unknown>[];
  page: number;
  size: number;
  totalElements: number;
  totalPages: number;
}

export interface DataDeleteRequest {
  rowIds: number[];
}

export interface DataDeleteResponse {
  deletedCount: number;
}

// Phase 1: SQL Query
export interface SqlQueryRequest {
  sql: string;
  maxRows?: number;
}

export interface SqlQueryResponse {
  queryType: 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE' | 'OTHER';
  columns: string[];
  rows: Record<string, unknown>[];
  affectedRows: number;
  executionTimeMs: number;
  error: string | null;
  /** (WD-2039) 서버 행 상한에서 잘렸을 때만 true — rows 는 전체가 아니라 상위 행이다 */
  truncated: boolean;
}

export interface QueryHistoryResponse {
  id: number;
  /** WD-1409: 열람 권한 없는 데이터셋을 참조해 서버가 가린 행은 null */
  sql: string | null;
  /** WD-1409: true 면 sql·error 를 서버가 가렸다 */
  sqlHidden: boolean;
  queryType: string;
  affectedRows: number;
  executionTimeMs: number;
  success: boolean;
  error: string | null;
  executedAt: string;
}

// Phase 2: Manual Row Entry
export interface RowDataRequest {
  data: Record<string, unknown>;
}

export interface RowDataResponse {
  id: number;
  data: Record<string, unknown>;
  createdAt: string;
}

// Phase 3: Clone Dataset
export interface CloneDatasetRequest {
  name: string;
  tableName: string;
  description?: string;
  includeData: boolean;
  includeTags: boolean;
}

export interface ColumnStatsValueCount {
  value: string;
  count: number;
}

export interface ColumnStatsResponse {
  columnName: string;
  dataType: string;
  totalCount: number;
  nullCount: number;
  nullPercent: number;
  distinctCount: number;
  minValue: string | null;
  maxValue: string | null;
  avgValue: number | null;
  topValues: ColumnStatsValueCount[];
  sampled: boolean;
}

// Phase 3: API Import
export interface LinkedPipelineInfo {
  id: number;
  name: string;
  isActive: boolean;
}

export interface ApiImportRequest {
  pipelineName?: string;
  pipelineDescription?: string;
  apiConfig: Record<string, unknown>;
  apiConnectionId?: number | null;
  loadStrategy?: string;
  executeImmediately: boolean;
  schedule?: {
    cronExpression: string;
    name?: string;
    description?: string;
  } | null;
}

export interface ApiImportResponse {
  pipelineId: number;
  executionId: number | null;
  triggerId: number | null;
}

// Phase 1-3: GeoJSON types (frontend conversion)
export interface GeoJsonFeature {
  type: 'Feature';
  geometry: Record<string, unknown>;
  properties: Record<string, unknown>;
}

export interface GeoJsonFeatureCollection {
  type: 'FeatureCollection';
  features: GeoJsonFeature[];
}

/** 데이터셋 행 검색 색인 상태(검색 탭). status: OFF | SYNCING | IDLE | ERROR */
export interface SearchIndexStatus {
  enabled: boolean;
  fields: string[];
  status: 'OFF' | 'SYNCING' | 'IDLE' | 'ERROR';
  indexedRows: number;
  totalRows: number;
  lastSyncedAt: string | null;
  lastError: string | null;
  embeddingModel: string | null;
}


/** 데이터셋을 쓰는 곳 한 건 — 파이프라인·저장 쿼리·차트·대시보드·스마트 작업 공통(서버 DatasetReferencesResponse.ReferenceItem). */
export interface DatasetReferenceItem {
  id: number;
  name: string;
}

/** 이 데이터셋을 감시하는 DATASET_CHANGE 트리거 — 어느 파이프라인의 트리거인지 함께 준다. */
export interface DatasetTriggerReferenceItem {
  id: number;
  name: string;
  pipelineId: number;
  pipelineName: string;
}

/**
 * 데이터셋 참조 집계(GET /datasets/{id}/references, WD-143) — 삭제 확인 창이 "이 데이터셋을 쓰는 곳"을 보여 주는 데 쓴다.
 * pipelines 는 출력·입력(pipeline_step_input) 참조를 모두 포함한다(같은 파이프라인은 한 번).
 * savedQueries·charts·dashboards 는 조회자가 볼 수 있는 것(본인 소유 또는 공유)만 이름이 오고, 볼 수 없는 것은 각 hidden…Count 로
 * 개수만 온다(쿼리·차트는 따로 판정). totalCount 는 볼 수 없는 것까지 센다.
 */
export interface DatasetReferencesResponse {
  datasetId: number;
  pipelines: DatasetReferenceItem[];
  /** 이 데이터셋을 병합(MERGE) 적재 출력으로 쓰는 파이프라인(WD-441) — pipelines 의 부분집합. 기본 키를 해제하면 매 실행 실패한다. */
  mergeOutputPipelines: DatasetReferenceItem[];
  /** 이 데이터셋을 읽는 저장 쿼리(WD-2081) — 연결(dataset_id) 또는 SQL 본문. */
  savedQueries: DatasetReferenceItem[];
  hiddenSavedQueryCount: number;
  /** 위 저장 쿼리를 쓰는 차트(WD-2081). */
  charts: DatasetReferenceItem[];
  hiddenChartCount: number;
  dashboards: DatasetReferenceItem[];
  hiddenDashboardCount: number;
  proactiveJobs: DatasetReferenceItem[];
  triggers: DatasetTriggerReferenceItem[];
  totalCount: number;
  /** 이 데이터셋의 AI 검수 대기 항목 수(WD-1819) — 삭제하면 함께 지워진다. 「쓰는 곳」이 아니라 totalCount 에는 들지 않는다. */
  pendingReviewItemCount: number;
}

/**
 * 데이터 저장소 기능 지원 여부 (GET /data-store/capabilities).
 * Tibero 처럼 일부 기능을 지원하지 않는 저장소일 때 화면이 해당 진입점을 숨기는 근거다. (WD-80)
 */
export interface DataStoreCapabilities {
  /** 저장소 백엔드 — api 가 DataStoreBackend 이름을 그대로 내려주므로 MYSQL 도 올 수 있다(WD-1512 로 행 저장소 구현됨). */
  backend: 'POSTGRESQL' | 'TIBERO' | 'MYSQL';
  /** GEOMETRY 컬럼 타입 지원 여부 */
  geometry: boolean;
  /** 데이터셋 행 검색(검색 탭) 지원 여부 */
  rowSearch: boolean;
  /** 문자열(VARCHAR) 필드 최대 길이 — PG 10000, Tibero·MySQL 4000. 생성 폼·필드 대화상자의 길이 입력 상한이다. (WD-636) */
  maxVarcharLength: number;
  /**
   * 길이 미지정 VARCHAR 필드의 실제 길이 — PG·MySQL 255, Tibero 4000. 행 추가·수정 폼의 길이 검사 한도다.
   * 단일 출처는 서버 DataStoreBackend.defaultVarcharLength. (WD-659)
   */
  defaultVarcharLength: number;
}
