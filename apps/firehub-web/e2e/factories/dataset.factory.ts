/**
 * 데이터셋 도메인 모킹 데이터 팩토리
 * src/types/dataset.ts 타입 기반으로 테스트용 객체를 생성한다.
 * overrides 파라미터로 특정 필드만 덮어쓸 수 있다.
 */

import type {
  CategoryResponse,
  ColumnStatsResponse,
  DatasetColumnResponse,
  DatasetDetailResponse,
  DatasetReferencesResponse,
  DatasetResponse,
} from '@/types/dataset';

/** 카테고리 응답 객체 생성 */
export function createCategory(overrides?: Partial<CategoryResponse>): CategoryResponse {
  return {
    id: 1,
    name: '기본 카테고리',
    description: '테스트용 기본 카테고리',
    ...overrides,
  };
}

/** 데이터셋 컬럼 응답 객체 생성 */
export function createColumn(overrides?: Partial<DatasetColumnResponse>): DatasetColumnResponse {
  return {
    id: 1,
    columnName: 'id',
    displayName: 'ID',
    dataType: 'INTEGER',
    maxLength: null,
    isNullable: false,
    isIndexed: true,
    isPrimaryKey: true,
    description: '기본 키',
    columnOrder: 0,
    ...overrides,
  };
}

/** 데이터셋 목록용 응답 객체 생성 */
export function createDataset(overrides?: Partial<DatasetResponse>): DatasetResponse {
  return {
    id: 1,
    name: '테스트 데이터셋',
    tableName: 'test_dataset',
    description: '테스트용 데이터셋',
    category: createCategory(),
    storageType: 'TABLE',
    originType: 'SOURCE',
    createdAt: '2024-01-01T00:00:00Z',
    isFavorite: false,
    tags: [],
    status: 'NONE',
    statusNote: null,
    statusUpdatedBy: null,
    statusUpdatedAt: null,
    // S4: 서버가 조회자 기준으로 채운다. 기본은 허용 — 차단 시나리오는 overrides 로 false/undefined 를 준다.
    exportAllowed: true,
    ...overrides,
  };
}

/** 컬럼 및 태그를 포함한 데이터셋 상세 응답 객체 생성 */
export function createDatasetDetail(overrides?: Partial<DatasetDetailResponse>): DatasetDetailResponse {
  return {
    id: 1,
    name: '테스트 데이터셋',
    tableName: 'test_dataset',
    description: '테스트용 데이터셋',
    category: createCategory(),
    storageType: 'TABLE',
    originType: 'SOURCE',
    createdBy: 'testuser',
    columns: [
      createColumn(),
      createColumn({ id: 2, columnName: 'name', displayName: '이름', dataType: 'TEXT', isPrimaryKey: false, columnOrder: 1 }),
    ],
    rowCount: 100,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: null,
    updatedBy: null,
    isFavorite: false,
    tags: ['테스트', '샘플'],
    status: 'NONE',
    statusNote: null,
    statusUpdatedBy: null,
    statusUpdatedAt: null,
    linkedPipelines: [],
    // S4: 서버가 조회자 기준으로 채운다. 기본은 허용 — 차단 시나리오는 overrides 로 false/undefined 를 준다.
    exportAllowed: true,
    ...overrides,
  };
}

/** FILE 유형 데이터셋 목록용 응답 객체 생성 — 대량 이미지·파일 오브젝트 스토리지 데이터셋 */
export function createFileDataset(overrides?: Partial<DatasetResponse>): DatasetResponse {
  return createDataset({
    name: '파일 데이터셋',
    tableName: 'file_dataset',
    storageType: 'FILE',
    ...overrides,
  });
}

/** FILE 유형 데이터셋 상세 응답 객체 생성 — 동적 컬럼/행이 없어 columns: [], rowCount: null */
export function createFileDatasetDetail(overrides?: Partial<DatasetDetailResponse>): DatasetDetailResponse {
  return createDatasetDetail({
    name: '파일 데이터셋',
    tableName: 'file_dataset',
    storageType: 'FILE',
    columns: [],
    rowCount: null,
    ...overrides,
  });
}

/** DatasetResponse 여러 개를 한 번에 생성 */
export function createDatasets(count: number): DatasetResponse[] {
  return Array.from({ length: count }, (_, i) =>
    createDataset({
      id: i + 1,
      name: `데이터셋 ${i + 1}`,
      tableName: `dataset_${i + 1}`,
    }),
  );
}

/** 기본 카테고리 목록 3개 생성 */
export function createCategories(): CategoryResponse[] {
  return [
    createCategory({ id: 1, name: '소방 데이터', description: '소방 관련 데이터 카테고리' }),
    createCategory({ id: 2, name: '통계 데이터', description: '통계 분석용 데이터 카테고리' }),
    createCategory({ id: 3, name: '기타', description: '기타 데이터 카테고리' }),
  ];
}

/**
 * 데이터셋 참조 집계 응답 생성(WD-143) — 기본은 쓰는 곳 없음. totalCount 는 넘긴 목록 길이 합으로 맞춘다(서버 계산과 같게).
 */
export function createDatasetReferences(overrides?: Partial<DatasetReferencesResponse>): DatasetReferencesResponse {
  const base: DatasetReferencesResponse = {
    datasetId: 1,
    pipelines: [],
    mergeOutputPipelines: [],
    dashboards: [],
    hiddenDashboardCount: 0,
    proactiveJobs: [],
    triggers: [],
    savedQueries: [],
    hiddenSavedQueryCount: 0,
    charts: [],
    hiddenChartCount: 0,
    totalCount: 0,
    // 대기 항목은 「쓰는 곳」이 아니라 아래 totalCount 합에 넣지 않는다(WD-1819)
    pendingReviewItemCount: 0,
    ...overrides,
  };
  return {
    ...base,
    totalCount:
      overrides?.totalCount ??
      base.pipelines.length +
        base.dashboards.length +
        base.hiddenDashboardCount +
        base.proactiveJobs.length +
        base.triggers.length +
        base.savedQueries.length +
        base.hiddenSavedQueryCount +
        base.charts.length +
        base.hiddenChartCount,
  };
}

/**
 * 컬럼 통계 응답(GET /datasets/{id}/stats) 생성 — 기본 상세(createDatasetDetail)의 두 컬럼 id(INTEGER)·name(TEXT) 통계.
 * overrides 는 컬럼 이름별로 특정 필드만 덮어쓴다(예: name 을 100% NULL 로 — WD-755 경계 단계 E2E).
 */
export function createColumnStats(overrides?: {
  id?: Partial<ColumnStatsResponse>;
  name?: Partial<ColumnStatsResponse>;
}): ColumnStatsResponse[] {
  return [
    {
      columnName: 'id',
      dataType: 'INTEGER',
      totalCount: 100,
      nullCount: 0,
      nullPercent: 0,
      distinctCount: 100,
      minValue: '1',
      maxValue: '100',
      avgValue: 50.5,
      topValues: [
        { value: '1', count: 1 },
        { value: '2', count: 1 },
      ],
      sampled: false,
      ...overrides?.id,
    },
    {
      columnName: 'name',
      dataType: 'TEXT',
      totalCount: 100,
      nullCount: 5,
      nullPercent: 5.0,
      distinctCount: 95,
      minValue: null,
      maxValue: null,
      avgValue: null,
      topValues: [
        { value: '항목 A', count: 10 },
        { value: '항목 B', count: 8 },
      ],
      sampled: false,
      ...overrides?.name,
    },
  ];
}
