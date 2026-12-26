import type { AxiosInstance } from 'axios';

import type { SearchMode } from './platform-db-api.js';

/** 매핑 저장 기준(WD-1887) — 읽은 매핑의 updatedAt, 또는 「읽을 때 매핑이 없었다」. */
export type MappingSaveBase = { expectedUpdatedAt?: string; expectedAbsent?: true };

/**
 * 데이터셋 수정 요청 본문 — 서버 PUT 은 전체 교체라 name 이 필수이고, 빠진 설명·카테고리는 null 로 저장된다(WD-2109).
 * expectedUpdatedAt 은 읽은 응답의 문자열 그대로 보낸다 — 그 사이 남이 바꿨으면 서버가 409 EDIT_CONFLICT 로 거절한다.
 */
export interface DatasetUpdateBody {
  name: string;
  description?: string | null;
  categoryId?: number | null;
  expectedUpdatedAt?: string;
}

/**
 * 데이터셋 컬럼 추가/조회용 입력 타입.
 * 백엔드 `AddColumnRequest` 레코드와 동일한 필드 셋을 사용한다.
 */
export interface DatasetColumnInput {
  columnName: string;
  displayName: string;
  dataType: string;
  maxLength?: number;
  isNullable?: boolean;
  isIndexed?: boolean;
  isPrimaryKey?: boolean;
  description?: string;
}

/**
 * 백엔드 `DatasetColumnResponse` 레코드의 TypeScript 미러.
 * addColumn 응답 및 기타 컬럼 조회 응답의 형태.
 */
export interface DatasetColumnResponse {
  id: number;
  columnName: string;
  displayName: string;
  dataType: string;
  maxLength?: number | null;
  isNullable: boolean;
  isIndexed: boolean;
  description?: string | null;
  columnOrder: number;
  isPrimaryKey: boolean;
}

/**
 * 백엔드 `DatasetReferencesResponse` 레코드의 TypeScript 미러.
 * 데이터셋을 참조하는 파이프라인/저장 쿼리/차트/대시보드/스마트잡/DATASET_CHANGE 트리거 정보를 반환한다.
 * 삭제 전 영향 범위 확인용.
 *
 * `triggers`(#600): pipeline_trigger 는 FK가 아니라 config JSONB의 datasetIds 배열로
 * 데이터셋을 감시하므로, 다른 참조가 전혀 없어도 트리거만 존재할 수 있다. 이 경우에도
 * "참조 없음"으로 보고하면 안 되며, 소속 파이프라인(pipelineId/pipelineName)까지 고지해야 한다.
 */
export interface DatasetReferences {
  datasetId: number;
  pipelines: Array<{ id: number; name: string }>;
  /** 데이터셋을 읽는 저장 쿼리와 차트(WD-2081) — 볼 수 없는 것은 개수만 오고 totalCount 에는 포함된다. */
  savedQueries: Array<{ id: number; name: string }>;
  hiddenSavedQueryCount: number;
  charts: Array<{ id: number; name: string }>;
  hiddenChartCount: number;
  dashboards: Array<{ id: number; name: string }>;
  /** 조회자가 볼 수 없는(남의 비공개) 대시보드 수 — 이름은 서버가 주지 않는다(WD-143). totalCount 에는 포함된다. */
  hiddenDashboardCount: number;
  proactiveJobs: Array<{ id: number; name: string }>;
  triggers: Array<{ id: number; name: string; pipelineId: number; pipelineName: string }>;
  totalCount: number;
  /** 삭제하면 함께 지워지는 AI 검수 대기 항목 수(WD-1819) — 참조가 아니므로 totalCount 에는 포함되지 않는다. */
  pendingReviewItemCount: number;
}

/**
 * 행 검색 요청 본문 — 백엔드 `RowSearchRequest` 미러. api-client 위임과 search_dataset_rows 도구가 함께 쓴다.
 */
export interface RowSearchBody {
  query: string;
  mode?: SearchMode;
  filters?: { column: string; op: string; value?: unknown }[];
  columns?: string[];
  limit?: number;
}

/**
 * 데이터셋↔온톨로지 바인딩 결과 — 백엔드 `BindOntologyResponse` 미러(WD-184).
 * mappingRemoved=true 면 다른 모델로 재연결하면서 이전 모델(previousOntologyName) 기준 매핑을 지웠다는 뜻이다.
 * previousOntologyId/Name 은 이번 연결 직전의 연결 모델이고 첫 연결이면 null 이다.
 */
export interface BindOntologyResult {
  datasetId: number;
  ontologyId: number;
  mappingRemoved: boolean;
  previousOntologyId: number | null;
  previousOntologyName: string | null;
}

/** 임대 얻기·심장박동·끝내기의 호출 제한 시간. */
const GRAPH_SYNC_TIMEOUT_MS = 10_000;

export function createDatasetApi(client: AxiosInstance) {
  return {
    /**
     * 데이터셋 목록. WD-754: 서버 기본값은 임시(TEMP) 데이터셋 숨김(includeTemp=false)이지만, AI 도구 결과가 바뀌지 않도록
     * 호출자가 따로 정하지 않으면 includeTemp=true 를 실어 지금처럼 임시까지 받는다(AI 쪽 기본값 변경은 후속 판단).
     */
    async listDatasets(params?: {
      categoryId?: number;
      storageType?: string;
      originType?: string;
      includeTemp?: boolean;
      search?: string;
      status?: string;
      favoriteOnly?: boolean;
      page?: number;
      size?: number;
    }): Promise<unknown> {
      const response = await client.get('/datasets', {
        params: { ...params, includeTemp: params?.includeTemp ?? true },
      });
      return response.data;
    },
    async getDataset(id: number): Promise<unknown> {
      const response = await client.get(`/datasets/${id}`);
      return response.data;
    },
    async queryDatasetData(
      id: number,
      params?: {
        search?: string;
        sortBy?: string;
        sortDir?: string;
        includeTotalCount?: boolean;
        page?: number;
        size?: number;
      },
    ): Promise<unknown> {
      const response = await client.get(`/datasets/${id}/data`, { params });
      return response.data;
    },
    /** 행 검색(의미+키워드 하이브리드). 검색 대상 필드 미설정이면 400. */
    async searchDatasetRows(id: number, body: RowSearchBody): Promise<unknown> {
      const response = await client.post(`/datasets/${id}/rows/search`, body);
      return response.data;
    },
    /** 검색 대상 필드·색인 상태. 에이전트가 행 검색 가능 여부를 판단하는 데 쓴다. */
    async getDatasetSearchIndex(id: number): Promise<unknown> {
      const response = await client.get(`/datasets/${id}/search-index`);
      return response.data;
    },
    async createDataset(data: {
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
    }): Promise<unknown> {
      const response = await client.post('/datasets', data);
      return response.data;
    },
    async updateDataset(id: number, data: DatasetUpdateBody): Promise<unknown> {
      const response = await client.put(`/datasets/${id}`, data);
      return response.data;
    },
    /** 데이터셋 삭제. data 스키마의 물리 테이블도 함께 DROP된다. */
    async deleteDataset(id: number): Promise<{ success: true }> {
      await client.delete(`/datasets/${id}`);
      return { success: true };
    },
    /**
     * 데이터셋에 컬럼을 추가한다.
     * 백엔드는 201 + DatasetColumnResponse 를 반환한다.
     */
    async addDatasetColumn(
      datasetId: number,
      column: DatasetColumnInput,
    ): Promise<DatasetColumnResponse> {
      const { data } = await client.post(`/datasets/${datasetId}/columns`, column);
      return data;
    },
    /**
     * 데이터셋에서 컬럼을 제거한다. 실제 data 스키마 테이블의 컬럼도
     * 함께 DROP되므로 파괴 작업이다. 호출자는 사용자 확인 후 호출해야 한다.
     */
    async dropDatasetColumn(datasetId: number, columnId: number): Promise<{ success: true }> {
      await client.delete(`/datasets/${datasetId}/columns/${columnId}`);
      return { success: true };
    },
    /**
     * 데이터셋을 참조하는 파이프라인/저장 쿼리/차트/대시보드/스마트잡 목록을 조회한다.
     * 데이터셋 삭제 전 영향 범위를 확인하는 용도로 사용한다.
     */
    async getDatasetReferences(id: number): Promise<DatasetReferences> {
      const { data } = await client.get(`/datasets/${id}/references`);
      return data;
    },
    // 데이터셋에 저장된 표→그래프 매핑 조회(GET /datasets/{id}/mapping). 표 투영이 소비.
    // updatedAt 은 저장 기준 버전(WD-1887) — 서버 문자열 그대로 둔다(Date 로 바꾸면 마이크로초가 잘린다).
    async getDatasetMapping(
      id: number,
    ): Promise<{ datasetId: number; ontologyId: number; spec: unknown; status: string; updatedAt?: string }> {
      const response = await client.get(`/datasets/${id}/mapping`);
      return response.data;
    },
    // 표 투영의 그래프 반영 임대(WD-1833) — 자동 반영과 겹치지 않게 투영 전에 얻는다. 409=이미 도는 중, 404=활성 매핑 없음.
    // graphOntologyIds: 이 데이터셋이 그래프에 썼던 온톨로지 전부(지금 것 포함, WD-1880).
    async acquireGraphSyncLease(id: number): Promise<{ token: string; graphOntologyIds?: number[] }> {
      const response = await client.post(`/datasets/${id}/graph-sync/lease`, undefined, { timeout: GRAPH_SYNC_TIMEOUT_MS });
      return response.data;
    },
    // 임대 유지. 409=잃음. 걸린 호출이 다음 심장박동을 막지 않게 짧은 제한 시간을 둔다.
    async heartbeatGraphSyncLease(id: number, token: string, rowsDone: number): Promise<void> {
      await client.post(`/datasets/${id}/graph-sync/lease/${token}/heartbeat`, { rowsDone }, { timeout: GRAPH_SYNC_TIMEOUT_MS });
    },
    // 임대 끝내기 — error 는 저장돼 화면에 보이므로 정해 둔 사용자 문구만 넣는다.
    async finishGraphSyncLease(
      id: number, token: string, result: { outcome: import('../../graphrag/table-projection-run.js').ProjectionOutcome; error?: string },
    ): Promise<void> {
      await client.post(`/datasets/${id}/graph-sync/lease/${token}/finish`, result, { timeout: GRAPH_SYNC_TIMEOUT_MS });
    },
    // 데이터셋↔온톨로지 바인딩 조회(GET /datasets/{id}/ontology). ontologyId=null이면 미바인딩.
    async getDatasetOntology(id: number): Promise<{ datasetId: number; ontologyId: number | null }> {
      const response = await client.get(`/datasets/${id}/ontology`);
      return response.data;
    },
    // 추론된 매핑을 draft로 저장(PUT /datasets/{id}/mapping). body는 MappingSpec 에 저장 기준(WD-1887)을 합친 한 객체.
    // 기준을 주면 읽은 뒤 매핑이 바뀌었을 때 서버가 409 EDIT_CONFLICT 로 거절하고, 없으면 비교 없이 저장한다.
    async saveDatasetMapping(id: number, spec: object, base?: MappingSaveBase): Promise<void> {
      await client.put(`/datasets/${id}/mapping`, { ...spec, ...base });
    },
    // 데이터셋↔온톨로지 바인딩 설정(PUT /datasets/{id}/ontology, UPSERT).
    // 왜 필요한가: 매핑 추론(graphrag_infer_mapping)이 바인딩 없으면 거부하므로, 바인딩 수단이
    // 없으면 에이전트 단독으로는 구축 파이프라인을 시작조차 못 하는 데드엔드가 된다.
    // WD-184: 다른 모델로 다시 연결하면 백엔드가 옛 모델 기준 매핑을 지우고 200 본문으로 알린다(mappingRemoved·이전 모델).
    async bindDatasetOntology(id: number, ontologyId: number): Promise<BindOntologyResult> {
      const response = await client.put(`/datasets/${id}/ontology`, { ontologyId });
      return response.data;
    },
    // draft 매핑을 활성화(POST /datasets/{id}/mapping/activate). 백엔드가 conformance 재검증 후 전환.
    // 표 투영(graphrag_project_table)이 active 만 허용하므로 파이프라인 완결에 필수.
    async activateDatasetMapping(
      id: number,
    ): Promise<{ datasetId: number; ontologyId: number; spec: unknown; status: string }> {
      const response = await client.post(`/datasets/${id}/mapping/activate`);
      return response.data;
    },
  };
}
