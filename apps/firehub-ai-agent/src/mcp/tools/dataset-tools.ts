import { z } from 'zod/v4';
import { descriptionParam } from './shared-schemas.js';
import type { FireHubApiClient } from '../api-client.js';
import type { DatasetUpdateBody, RowSearchBody } from '../api-client/dataset-api.js';
import { isEditConflictError } from '../api-errors.js';
import type { SafeToolFn, JsonResultFn } from '../firehub-mcp-server.js';
import { DEFAULT_DB_DIALECT, resolveRowSearch, type DbDialect } from '../../agent/db-dialect.js';
import { formatKst } from './kst-time.js';

/** 테이블·컬럼 이름 규칙의 공통 앞부분(방언과 무관한 패턴). 뒤에 방언별 길이 상한이 붙는다. */
const NAME_PATTERN_PREFIX = '([a-z][a-z0-9_]* 패턴, 최대 ';

/**
 * add_dataset_column 이 받는 컬럼 타입(#597). 백엔드 DB 제약조건(V29__enable_postgis.sql)·프론트엔드 검증 스키마와 같은 허용 목록이다.
 * Tibero 는 GEOMETRY 를 뺀 목록이다(WD-79) — PG 목록의 순서는 예전 그대로다(GEOMETRY 가 끝).
 */
const TIBERO_COLUMN_TYPES = ['TEXT', 'INTEGER', 'DECIMAL', 'BOOLEAN', 'DATE', 'TIMESTAMP', 'VARCHAR'] as const;
const PG_COLUMN_TYPES = [...TIBERO_COLUMN_TYPES, 'GEOMETRY'] as const;

/** add_dataset_column 설명의 공통 앞부분. PG 는 뒤에 GEOMETRY SRID 권장이 붙는다. */
const ADD_COLUMN_DESCRIPTION = '데이터셋에 컬럼을 추가합니다.';

/** 상세 응답에서 update_dataset 이 생략한 칸을 채우는 데 필요한 부분만 본 모양. */
type ExistingDataset = {
  name?: string;
  description?: string | null;
  category?: { id: number } | null;
  updatedAt?: string;
};

export function registerDatasetTools(
  apiClient: FireHubApiClient,
  safeTool: SafeToolFn,
  jsonResult: JsonResultFn,
  // WD-79: 테넌트 저장소 방언 — Tibero 일 때만 도구 설명을 Tibero 용으로 바꾼다(PG 는 기존 설명 그대로).
  dialect: DbDialect = DEFAULT_DB_DIALECT,
  // WD-744: 행 검색 가능 여부 — 꺼져 있으면 get_dataset 이 searchIndex 를 조회하지 않는다. 기본값은 방언 기준(후방호환).
  rowSearch: boolean = resolveRowSearch(dialect, undefined),
) {
  const isTibero = dialect === 'TIBERO';
  const isMysql = dialect === 'MYSQL';
  // WD-79: 방언별 설명은 공통 앞부분 + 방언별 뒷부분으로 만든다 — PG 결과 문자열은 예전과 바이트 단위로 같다(PG 도구 설명 픽스처).
  // 이름 규칙의 길이 상한만 다르다: PG 는 63바이트 식별자(테이블은 서버 상한 56자), Tibero 는 30자 + 예약어 불가.
  const nameLimitSuffix = (pgLimit: string) => (isTibero ? '30자, Tibero 예약어 불가)' : `${pgLimit})`);
  const tableNameDescription = `테이블 이름 ${NAME_PATTERN_PREFIX}${nameLimitSuffix('56자')}`;
  const columnNameDescription = `컬럼 이름 ${NAME_PATTERN_PREFIX}${nameLimitSuffix('63자')}`;
  // Tibero·MySQL 저장소는 GEOMETRY 타입이 없다(웹도 같은 이유로 숨긴다) — 열거값과 SRID 권장 문구를 함께 뺀다(WD-1513).
  const noGeometry = isTibero || isMysql;
  const addColumnTypes = noGeometry ? TIBERO_COLUMN_TYPES : PG_COLUMN_TYPES;
  const addColumnDescription = noGeometry
    ? ADD_COLUMN_DESCRIPTION
    : `${ADD_COLUMN_DESCRIPTION} GEOMETRY 컬럼의 경우 SRID 4326을 권장합니다.`;
  return [
    safeTool(
      'list_datasets',
      '데이터셋 목록을 필터/페이징으로 조회합니다(목록·필터·CRUD 용도). 분석 대상을 찾는 검색은 find_datasets를 사용하세요.',
      {
        categoryId: z.number().optional().describe('카테고리 ID'),
        storageType: z
          .enum(['TABLE', 'DOCUMENT', 'FILE'])
          .optional()
          .describe('저장 방식 (TABLE=정형 테이블, DOCUMENT=비정형 문서, FILE=파일 오브젝트)'),
        originType: z
          .enum(['SOURCE', 'DERIVED', 'TEMP'])
          .optional()
          .describe('출처 (SOURCE=원본, DERIVED=파생, TEMP=임시)'),
        search: z
          .string()
          .optional()
          .describe('검색어 — 이름·설명·테이블명·컬럼명·태그·카테고리명에 매칭. 디스커버리 시 후보를 좁히는 데 사용'),
        status: z.string().optional().describe('상태 (NONE, CERTIFIED, DEPRECATED)'),
        favoriteOnly: z.boolean().optional().describe('즐겨찾기만 조회 (기본값: false)'),
        page: z.number().optional().describe('페이지 번호 (0부터 시작)'),
        size: z.number().optional().describe('페이지 크기'),
      },
      async (args: {
        categoryId?: number;
        storageType?: string;
        originType?: string;
        search?: string;
        status?: string;
        favoriteOnly?: boolean;
        page?: number;
        size?: number;
      }) => {
        const result = await apiClient.listDatasets(args);
        return jsonResult(result);
      },
    ),

    safeTool(
      'get_dataset',
      '데이터셋 상세 정보를 조회합니다. 컬럼 정보도 포함됩니다.',
      {
        id: z.number().describe('데이터셋 ID'),
      },
      async (args: { id: number }) => {
        const result = (await apiClient.getDataset(args.id)) as Record<string, unknown>;
        // 행 검색 가능 여부(검색 대상 필드·색인 상태)를 함께 준다. 실패해도 상세 조회는 막지 않는다.
        // 행 검색은 TABLE 데이터셋 전용이다 — DOCUMENT/FILE 에 조회하면 매번 400 이므로 아예 부르지 않는다.
        // 행 검색이 꺼진 테넌트(예: platform 조합의 Tibero)도 매번 422 라 부르지 않는다(WD-79 → WD-744: 방언 대신 플래그).
        const searchIndex =
          result.storageType === 'TABLE' && rowSearch
            ? await apiClient.getDatasetSearchIndex(args.id).catch(() => null)
            : null;
        return jsonResult({ ...result, searchIndex });
      },
    ),

    safeTool(
      'query_dataset_data',
      '데이터셋의 데이터를 조회합니다',
      {
        id: z.number().describe('데이터셋 ID'),
        search: z.string().optional().describe('검색어'),
        sortBy: z.string().optional().describe('정렬 기준 컬럼명'),
        sortDir: z.string().optional().describe('정렬 방향 (ASC 또는 DESC, 기본값: ASC)'),
        includeTotalCount: z.boolean().optional().describe('전체 행 수 포함 여부 (기본값: true)'),
        page: z.number().optional().describe('페이지 번호 (0부터 시작)'),
        size: z.number().optional().describe('페이지 크기'),
      },
      async (args: {
        id: number;
        search?: string;
        sortBy?: string;
        sortDir?: string;
        includeTotalCount?: boolean;
        page?: number;
        size?: number;
      }) => {
        const { id, ...params } = args;
        const result = await apiClient.queryDatasetData(id, params);
        return jsonResult(result);
      },
    ),

    // 행 검색 — 텍스트 필드의 의미+키워드 하이브리드 검색. 결과는 원본 행이므로 PII 정책 대상이다.
    safeTool(
      'search_dataset_rows',
      '데이터셋 행을 텍스트 내용으로 찾습니다(의미+키워드 하이브리드). "누수 관련 신고", "이 민원과 비슷한 건"처럼 ' +
        '내용·의미로 찾을 때 사용합니다. 정확한 조건 조회·집계는 execute_analytics_query, 데이터셋 자체를 찾을 때는 ' +
        'find_datasets 를 쓰세요. get_dataset 의 searchIndex.enabled 가 false 면 사용할 수 없습니다(사용자에게 ' +
        '데이터셋 상세의 "검색" 탭에서 필드를 지정하도록 안내). indexStatus.status 가 SYNCING 이면 일부만 색인된 결과, ' +
        'STALE 이면 원본이 방금 교체되어 잠시 후 다시 시도해야 함을, UNAVAILABLE 이면 검색 저장소가 일시 중단되어 ' +
        '잠시 뒤 다시 시도해야 함을(결과가 없다고 답하지 마세요), degraded 가 true 면 키워드 검색만 수행됐음을 알리세요. ' +
        'TIMESTAMP 필터 값은 시간대(Z/+09:00) 없이 데이터에 저장된 현지 시각 그대로 보내세요.',
      {
        datasetId: z.number().describe('데이터셋 ID'),
        query: z.string().min(1).describe('찾을 내용(자연어 또는 키워드)'),
        mode: z
          .enum(['HYBRID', 'SEMANTIC', 'KEYWORD'])
          .optional()
          .describe('HYBRID(기본)=의미+키워드, SEMANTIC=의미만, KEYWORD=정확 문자열(번호·코드)'),
        filters: z
          .array(
            z.object({
              column: z.string().describe('컬럼명(get_dataset 의 columnName)'),
              op: z.enum(['eq', 'neq', 'in', 'gt', 'gte', 'lt', 'lte', 'is_null', 'is_not_null']),
              value: z.unknown().optional().describe('비교 값. in 은 배열, is_null/is_not_null 은 생략'),
            }),
          )
          .optional()
          .describe('AND 로 결합되는 조건 필터'),
        columns: z.array(z.string()).optional().describe('반환할 컬럼(생략 시 전체)'),
        limit: z.number().int().min(1).max(100).optional().describe('최대 결과 수(기본 20)'),
      },
      async (args: RowSearchBody & { datasetId: number }) => {
        const { datasetId, ...body } = args;
        const result = await apiClient.searchDatasetRows(datasetId, body);
        return jsonResult(result);
      },
    ),

    safeTool(
      'create_dataset',
      isTibero
        ? '새 데이터셋을 생성합니다. 데이터셋 생성 시 테넌트 저장소(Tibero)의 스키마 genia_t{id} 에 실제 테이블이 생성됩니다.'
        : isMysql
          ? '새 데이터셋을 생성합니다. 데이터셋 생성 시 테넌트 저장소(MySQL)의 데이터베이스 GENIA_T{id} 에 실제 테이블이 생성됩니다.'
          : '새 데이터셋을 생성합니다. 데이터셋 생성 시 data 스키마에 실제 PostgreSQL 테이블이 생성됩니다.',
      {
        name: z.string().describe('데이터셋 이름'),
        // WD-95: 서버 상한(56자)을 넘으면 400 — PostgreSQL 이 63바이트에서 이름을 잘라 기존 테이블과 겹치는 것을 막는 상한이다.
        tableName: z.string().describe(tableNameDescription),
        description: descriptionParam('데이터셋'),
        categoryId: z.number().optional().describe('카테고리 ID'),
        originType: z
          .enum(['SOURCE', 'DERIVED'])
          .optional()
          .describe('출처 (SOURCE=원본, DERIVED=파생, 기본값: SOURCE). 저장 방식은 항상 TABLE(정형 테이블)입니다.'),
        columns: z
          .array(
            z.object({
              columnName: z.string().describe(columnNameDescription),
              displayName: z.string().describe('표시 이름'),
              dataType: z
                .string()
                .describe(
                  '데이터 타입 (TEXT, INTEGER, DECIMAL, BOOLEAN, DATE, TIMESTAMP, VARCHAR)',
                ),
              maxLength: z.number().optional().describe('VARCHAR 타입의 최대 길이'),
              isNullable: z.boolean().optional().describe('NULL 허용 여부 (기본값: true, 기본키면 false)'),
              isIndexed: z.boolean().optional().describe('인덱스 생성 여부 (기본값: false)'),
              isPrimaryKey: z
                .boolean()
                .optional()
                .describe(
                  '기본키 여부 (기본값: false). 기본키 컬럼은 isNullable이 false여야 합니다',
                ),
              description: z.string().optional().describe('컬럼 설명'),
            }),
          )
          .describe('컬럼 목록 (필수)'),
      },
      async (args: {
        name: string;
        tableName: string;
        description?: string;
        categoryId?: number;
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
      }) => {
        // 에이전트는 정형 데이터셋만 생성하므로 storageType 은 항상 TABLE 로 고정한다.
        // (비정형 DOCUMENT 데이터셋은 파일 업로드가 필요해 이 도구로 생성할 수 없다.)
        const result = await apiClient.createDataset({ ...args, storageType: 'TABLE' });
        return jsonResult(result);
      },
    ),

    safeTool(
      'update_dataset',
      '데이터셋의 이름·설명·카테고리를 수정합니다. 바꿀 칸만 보내세요 — 생략한 name·description·categoryId 는 기존 값을 유지합니다(모두 생략하면 오류). 비우는 것은 사용자가 비워 달라고 했을 때만 합니다 — 설명은 빈 문자열(""), 카테고리는 null 로 보냅니다.',
      {
        id: z.number().describe('데이터셋 ID'),
        name: z.string().optional().describe('데이터셋 이름 (생략 시 유지)'),
        description: descriptionParam('데이터셋').describe(
          '데이터셋 설명 (최대 2,000자, 생략 시 유지, 빈 문자열 "" 이면 설명을 지움)',
        ),
        categoryId: z
          .number()
          .nullable()
          .optional()
          .describe('카테고리 ID (생략 시 유지, null 이면 카테고리를 비움)'),
      },
      async (args: {
        id: number;
        name?: string;
        description?: string;
        categoryId?: number | null;
      }) => {
        const { id, name, description, categoryId } = args;
        if (name === undefined && description === undefined && categoryId === undefined) {
          throw new Error(
            '수정할 내용이 없습니다. name·description·categoryId 중 하나 이상을 보내세요.',
          );
        }
        let data: DatasetUpdateBody;
        // 서버 PUT 은 전체 교체라 name 이 필수이고 설명·카테고리를 빼면 null 로 저장된다 — 생략한 칸은 현재 값으로 채운다(WD-2109).
        // 조회에 실패하면 예외가 그대로 나가 PUT 을 보내지 않는다.
        // 읽은 updatedAt 은 expectedUpdatedAt 으로 함께 보내, 읽은 뒤 남이 바꾼 값을 옛 값으로 덮지 않게 한다.
        if (name === undefined || description === undefined || categoryId === undefined) {
          const current = (await apiClient.getDataset(id)) as ExistingDataset | undefined;
          if (!current?.name) {
            throw new Error(
              `데이터셋 ${id}번의 현재 정보를 확인하지 못해 수정하지 않았습니다. 다시 조회해 확인하세요.`,
            );
          }
          data = {
            name: name ?? current.name,
            description: description ?? current.description ?? null,
            // null 은 「비움」이라 ?? 로 합치지 않고 생략(undefined)일 때만 현재 값을 쓴다.
            categoryId: categoryId === undefined ? (current.category?.id ?? null) : categoryId,
            ...(current.updatedAt ? { expectedUpdatedAt: current.updatedAt } : {}),
          };
        } else {
          data = { name, description, categoryId };
        }
        try {
          const result = await apiClient.updateDataset(id, data);
          return jsonResult(result);
        } catch (error) {
          // 편집 충돌은 에이전트가 할 일을 알 수 있게 풀어 쓴다.
          if (isEditConflictError(error)) {
            throw new Error(
              `데이터셋 ${id}번은 조회한 뒤 다른 곳(사용자 화면 등)에서 먼저 변경되어 수정하지 않았습니다. ` +
                '최신 상태를 다시 조회해 사용자에게 바뀐 내용을 알리고 확인받은 뒤 다시 시도하세요.',
            );
          }
          throw error;
        }
      },
    ),

    safeTool(
      'delete_dataset',
      '데이터셋을 삭제합니다. 물리 테이블과 모든 데이터가 영구 제거됩니다. 사용자의 명시적 평문 확인 없이는 호출하지 마세요.',
      {
        id: z.number().describe('삭제할 데이터셋 ID'),
      },
      async (args: { id: number }) => {
        // dataset-manager rules.md의 "실행 후 요약" 절이 삭제된 객체 이름·시각을
        // 응답에 반드시 포함하도록 요구하지만, 삭제 후에는 이름을 다시 조회할 수 없으므로
        // 삭제 직전에 이름을 확보해 둔다 (#571).
        const dataset = (await apiClient.getDataset(args.id)) as { name?: string } | undefined;
        await apiClient.deleteDataset(args.id);
        // 백엔드 DELETE 응답은 본문이 없어(204) 삭제 시각을 제공하지 않는다.
        // ai-agent 서버가 삭제 요청을 처리 완료한 시각을 서버 타임스탬프로 기록해 반환한다.
        // WD-68: 약한 모델이 ISO(UTC)를 KST 로 직접 옮기다 월을 틀렸다 — 같은 순간의 KST 표기를 병기해
        // 모델은 deletedAtKst 를 그대로 인용만 하게 한다. 두 필드가 어긋나지 않도록 Date 는 한 번만 만든다.
        const deletedAt = new Date();
        return jsonResult({
          success: true,
          datasetId: args.id,
          datasetName: dataset?.name ?? null,
          deletedAt: deletedAt.toISOString(),
          deletedAtKst: formatKst(deletedAt),
        });
      },
    ),

    safeTool(
      'add_dataset_column',
      addColumnDescription,
      {
        datasetId: z.number().describe('데이터셋 ID'),
        columnName: z.string().describe(columnNameDescription),
        displayName: z.string().describe('표시 이름'),
        // #597: 자유 문자열이면 지원하지 않는 값(예: MONEY)이 그대로 백엔드로 전달되어
        // DB CHECK 제약조건 위반(409, opaque 메시지)으로만 걸러졌다.
        // 백엔드 DB 제약조건(V29__enable_postgis.sql)·프론트엔드 검증 스키마와 동일한
        // 허용 목록을 z.enum으로 강제해 MCP 레이어에서 즉시 명확한 오류를 반환한다.
        dataType: z.enum(addColumnTypes).describe(`데이터 타입 (${addColumnTypes.join(', ')})`),
        maxLength: z.number().optional().describe('VARCHAR 최대 길이'),
        isNullable: z.boolean().optional().describe('NULL 허용 여부 (기본값: true)'),
        isIndexed: z.boolean().optional().describe('인덱스 생성 여부'),
        description: z.string().optional().describe('컬럼 설명'),
      },
      async (args: {
        datasetId: number;
        columnName: string;
        displayName: string;
        dataType: (typeof PG_COLUMN_TYPES)[number];
        maxLength?: number;
        isNullable?: boolean;
        isIndexed?: boolean;
        description?: string;
      }) => {
        const { datasetId, ...column } = args;
        const result = await apiClient.addDatasetColumn(datasetId, column);
        return jsonResult(result);
      },
    ),

    safeTool(
      'drop_dataset_column',
      '데이터셋에서 컬럼을 제거합니다. 해당 컬럼의 모든 데이터가 영구 삭제됩니다. 사용자의 명시적 평문 확인 없이 호출하지 마세요.',
      {
        datasetId: z.number().describe('데이터셋 ID'),
        columnId: z.number().describe('컬럼 ID'),
      },
      async (args: { datasetId: number; columnId: number }) => {
        await apiClient.dropDatasetColumn(args.datasetId, args.columnId);
        return jsonResult({ success: true });
      },
    ),

    safeTool(
      'get_dataset_references',
      '데이터셋을 참조하는 파이프라인/저장 쿼리/차트/대시보드/스마트잡/DATASET_CHANGE 트리거를 조회합니다. 삭제 전 영향 범위 확인 필수. hiddenSavedQueryCount·hiddenChartCount·hiddenDashboardCount는 사용자가 볼 수 없는 항목 수 — 이름 없이 개수만 고지할 것. triggers는 FK가 아니라 트리거 config의 datasetIds 배열로만 연결되므로 다른 참조가 없어도 존재할 수 있다 — totalCount=0이 아니면 반드시 고지할 것. pendingReviewItemCount(함께 지워지는 AI 검수 대기 항목 수, totalCount에 미포함)가 1 이상이면 totalCount=0이어도 삭제 확인 문구에 "AI 검수 대기 항목 {N}건도 함께 삭제됩니다(복구 불가)"를 넣을 것.',
      { id: z.number().describe('데이터셋 ID') },
      async (args: { id: number }) => {
        const result = await apiClient.getDatasetReferences(args.id);
        return jsonResult(result);
      },
    ),
  ];
}
