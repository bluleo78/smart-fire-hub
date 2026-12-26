import { z } from 'zod/v4';
import { descriptionParam } from './shared-schemas.js';
import type { FireHubApiClient } from '../api-client.js';
import { DEFAULT_DB_DIALECT, type DbDialect } from '../../agent/db-dialect.js';
import type { SafeToolFn, JsonResultFn } from '../firehub-mcp-server.js';

/** 스텝 최소 1개 검증 문구 — API 의 거절 문구와 같게 맞춘다(WD-1185). */
const MIN_STEPS_MESSAGE = '최소 1개의 스텝을 정의하세요.';

/** create_pipeline 스텝 scriptContent 설명의 공통 앞부분(방언 무관). */
const CREATE_SCRIPT_CONTENT_PREFIX =
  'SQL 또는 Python 스크립트 (API_CALL, AI_CLASSIFY은 불필요). SQL: SELECT 문 결과가 자동으로 출력 데이터셋에 적재됨 (INSERT INTO 불필요). 다른 스텝 출력을 {{#번호}}로 참조 가능. Python: stdout에 JSON 배열을 출력하면 자동으로 출력 데이터셋에 적재됨 (예: print(json.dumps([{"col": "val"}]))). 로그는 stderr로 출력 (print("...", file=sys.stderr)). ';
/** update_pipeline 스텝 scriptContent 설명의 공통 앞부분(방언 무관). */
const UPDATE_SCRIPT_CONTENT_PREFIX =
  'SQL 또는 Python 스크립트. SQL 스텝에서 다른 스텝 출력을 {{#번호}}로 참조 가능 (예: SELECT * FROM {{#1}}). ';
/** 명시적 데이터셋 참조 안내 — PG 는 data 스키마, Tibero 는 get_data_schema 가 돌려준 테넌트 스키마(WD-79). */
const PG_DATASET_REF = '명시적 데이터셋은 data."tableName" 사용';
const TIBERO_DATASET_REF = '명시적 데이터셋은 get_data_schema 가 돌려준 schema 로 genia_t{id}.{tableName} 사용';
/** MySQL(WD-1513) — get_data_schema 가 돌려준 tableName 을 백틱으로 감싸 쓴다(행 제한은 LIMIT). */
const MYSQL_DATASET_REF = '명시적 데이터셋은 get_data_schema 가 돌려준 tableName 을 백틱으로 감싸 사용 (예: `tableName`)';

/**
 * API_CALL 인라인 인증(inlineAuth) 필드 설명 — 파이프라인 스텝과 미리보기 도구가 같은 문구를 쓴다.
 * (WD-681) 서버가 인라인 인증에서도 BASIC(username·password)을 받으므로 지원 방식과 필드 모양을 함께 알려 주고,
 * URL 에 아이디:비밀번호@ 를 넣는 우회를 막는다.
 */
const INLINE_AUTH_DESCRIPTION =
  '인라인 인증 정보 — { authType, ... }. API_KEY: { placement, headerName/paramName, apiKey }, BEARER: { token }, BASIC: { username, password }. URL 에 사용자 정보(아이디:비밀번호@)를 넣지 말 것. 가능하면 저장된 apiConnectionId 를 쓰세요';

export function registerPipelineTools(
  apiClient: FireHubApiClient,
  safeTool: SafeToolFn,
  jsonResult: JsonResultFn,
  // WD-79: 테넌트 저장소 방언 — Tibero 일 때만 도구 설명을 Tibero 용으로 바꾼다(PG 는 기존 설명 그대로).
  dialect: DbDialect = DEFAULT_DB_DIALECT,
) {
  const isTibero = dialect === 'TIBERO';
  const isMysql = dialect === 'MYSQL';
  // WD-77: Tibero 도 출력 데이터셋 없는 SQL 단계에 TEMP 임시 데이터셋을 자동 생성하므로 PG 와 같은 설명을 쓴다
  // (PG 설명은 기존 문자열 그대로 — PG 도구 설명 픽스처 테스트).
  const outputDatasetIdDescription = '출력 데이터셋 ID (미지정 시 실행할 때 TEMP 타입 임시 데이터셋이 자동 생성됨)';
  // pythonConfig.outputColumns 설명 — Tibero 도 Python 단계를 실행하므로(WD-78) PG 와 같은 문구다(PG 도구 설명 픽스처).
  const pythonOutputColumnsDescription = '출력 컬럼 정의. 출력 데이터셋 미지정 시 임시 데이터셋 자동 생성에 사용';
  // scriptContent 설명은 공통 앞부분 + 방언별 "명시적 데이터셋 참조" 뒷부분이다 — PG 결과 문자열은 예전과 같다(픽스처).
  const explicitDatasetRef = isTibero ? TIBERO_DATASET_REF : isMysql ? MYSQL_DATASET_REF : PG_DATASET_REF;
  // 출력 컬럼 이름 규칙 — 길이 상한만 방언별(PG 63바이트 식별자, Tibero 30자 + 예약어 불가).
  const outputColumnNameDescription = `컬럼명 (snake_case, 최대 ${isTibero ? '30자, Tibero 예약어 불가' : '63자'})`;
  return [
    safeTool(
      'list_pipelines',
      '파이프라인 목록을 조회합니다',
      {
        page: z.number().optional().describe('페이지 번호 (0부터 시작)'),
        size: z.number().optional().describe('페이지 크기'),
      },
      async (args: { page?: number; size?: number }) => {
        const result = await apiClient.listPipelines(args);
        return jsonResult(result);
      },
    ),

    safeTool(
      'get_pipeline',
      '파이프라인 상세 정보를 조회합니다',
      {
        id: z.number().describe('파이프라인 ID'),
      },
      async (args: { id: number }) => {
        const result = await apiClient.getPipeline(args.id);
        return jsonResult(result);
      },
    ),

    safeTool(
      'create_pipeline',
      '새 파이프라인을 생성합니다. 스텝(SQL/PYTHON/API_CALL)과 DAG 의존성을 포함합니다.',
      {
        name: z.string().describe('파이프라인 이름'),
        description: descriptionParam('파이프라인'),
        steps: z
          .array(
            z.object({
              name: z.string().describe('스텝 이름 (의존성 참조에 사용)'),
              description: z.string().optional().describe('스텝 설명'),
              scriptType: z.enum(['SQL', 'PYTHON', 'API_CALL', 'AI_CLASSIFY']).describe('스텝 유형'),
              scriptContent: z
                .string()
                .optional()
                .describe(CREATE_SCRIPT_CONTENT_PREFIX + explicitDatasetRef),
              outputDatasetId: z.number().optional().describe(outputDatasetIdDescription),
              inputDatasetIds: z.array(z.number()).optional().describe('입력 데이터셋 ID 목록'),
              dependsOnStepNames: z
                .array(z.string())
                .optional()
                .describe('의존하는 스텝 이름 목록 (DAG)'),
              loadStrategy: z
                .enum(['REPLACE', 'APPEND', 'MERGE'])
                .optional()
                .describe('적재 전략 (기본: REPLACE). MERGE: 출력 데이터셋 PK 기준 upsert(SQL 스텝 전용)'),
              apiConfig: z
                .object({
                  path: z
                    .string()
                    .regex(/^\//)
                    .optional()
                    .describe('apiConnectionId 설정 시 사용. baseUrl 뒤에 결합됨 (예: /v1/scenarios/123/run)'),
                  customUrl: z
                    .string()
                    .url()
                    .optional()
                    .describe('apiConnectionId 없이 호출할 때의 full URL'),
                  method: z.enum(['GET', 'POST', 'PUT', 'DELETE']).describe('HTTP 메서드'),
                  headers: z.record(z.string(), z.string()).optional().describe('커스텀 헤더'),
                  queryParams: z
                    .record(z.string(), z.string())
                    .optional()
                    .describe('쿼리 파라미터'),
                  body: z.string().optional().describe('요청 본문 (POST/PUT)'),
                  responseFormat: z.string().optional().describe('응답 형식 (기본: JSON)'),
                  dataPath: z.string().describe('JSONPath로 데이터 배열 추출 (예: $.items)'),
                  fieldMappings: z
                    .array(
                      z.object({
                        sourceField: z.string().describe('소스 필드명'),
                        targetColumn: z.string().describe('대상 컬럼명'),
                        dataType: z.string().optional().describe('데이터 타입'),
                        dateFormat: z.string().optional().describe('날짜 형식'),
                      }),
                    )
                    .optional()
                    .describe('필드 매핑 목록'),
                  sourceTimezone: z.string().optional().describe('시간대 없는 값을 읽을 원본 시간대(예: UTC). 저장은 한국 시간'),
                  pagination: z
                    .object({
                      type: z.enum(['OFFSET']).describe('페이지네이션 유형'),
                      // 서버 저장 검증과 같은 범위(WD-362) — 범위 밖 값은 저장이 400 으로 거절된다
                      pageSize: z.number().int().min(1).max(10_000).describe('페이지 크기 (1~10000 정수)'),
                      offsetParam: z.string().optional().describe('오프셋 파라미터명'),
                      limitParam: z.string().optional().describe('리밋 파라미터명'),
                      totalPath: z.string().optional().describe('전체 수 JSONPath'),
                    })
                    .optional()
                    .describe('페이지네이션 설정'),
                  retry: z
                    .object({
                      maxRetries: z.number().optional().describe('최대 재시도 횟수'),
                      initialBackoffMs: z.number().optional().describe('초기 백오프(ms)'),
                      maxBackoffMs: z.number().optional().describe('최대 백오프(ms)'),
                    })
                    .optional()
                    .describe('재시도 설정'),
                  timeoutMs: z.number().optional().describe('요청 타임아웃(ms)'),
                  maxDurationMs: z.number().optional().describe('최대 실행 시간(ms)'),
                  maxResponseSizeMb: z
                    .number()
                    .int()
                    .min(1)
                    .max(100)
                    .optional()
                    .describe('최대 응답 크기(MB, 1~100 정수, 기본 10)'),
                  inlineAuth: z
                    .record(z.string(), z.string())
                    .optional()
                    .describe(INLINE_AUTH_DESCRIPTION),
                })
                .optional()
                .describe('API_CALL 스텝 설정'),
              aiConfig: z
                .object({
                  prompt: z.string().min(1).describe('AI 처리 프롬프트. 입력 데이터의 어떤 컬럼을 읽고 어떤 결과를 생성할지 기술'),
                  outputColumns: z.array(z.object({
                    name: z.string().min(1).describe('출력 컬럼명'),
                    type: z.enum(['TEXT', 'INTEGER', 'DECIMAL', 'BOOLEAN', 'DATE', 'TIMESTAMP']).describe('컬럼 타입'),
                  })).min(1).describe('출력 컬럼 스키마. source_id(INTEGER)는 자동 추가됨'),
                  inputColumns: z.array(z.string()).optional().describe('LLM에 전달할 입력 컬럼 필터 (미지정 시 전체 컬럼 전달, 토큰 비용 절감용)'),
                  batchSize: z.number().min(1).max(100).optional().describe('배치 크기 (1~100, 기본: 20)'),
                  onError: z
                    .enum(['CONTINUE', 'RETRY_BATCH', 'FAIL_STEP'])
                    .optional()
                    .describe('에러 처리 방식 (기본: CONTINUE)'),
                })
                .optional()
                .describe('AI_CLASSIFY 스텝 설정'),
              pythonConfig: z
                .object({
                  outputColumns: z.array(z.object({
                    name: z.string().describe(outputColumnNameDescription),
                    type: z.enum(['TEXT', 'INTEGER', 'DECIMAL', 'BOOLEAN', 'DATE', 'TIMESTAMP']).describe('컬럼 타입'),
                  })).optional().describe(pythonOutputColumnsDescription),
                })
                .optional()
                .describe('Python 스텝 설정'),
              apiConnectionId: z.number().optional().describe('저장된 API 연결 ID'),
            }),
          )
          // WD-1185: API 가 스텝 0개 저장을 400 으로 거절하므로 도구 단계에서 먼저 막는다.
          .min(1, MIN_STEPS_MESSAGE)
          .describe('파이프라인 스텝 목록'),
      },
      async (args: {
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
          pythonConfig?: Record<string, unknown>;
          apiConnectionId?: number;
        }>;
      }) => {
        const result = await apiClient.createPipeline(args);
        return jsonResult(result);
      },
    ),

    safeTool(
      'update_pipeline',
      '파이프라인을 수정합니다. steps를 제공하면 전체 스텝이 교체됩니다. 현재 스텝을 유지하려면 steps를 생략해야 하며, 빈 목록([])은 보낼 수 없습니다(최소 1개). get_pipeline 이 돌려준 스텝 중 scriptMasked 가 true 인 스텝(조회자가 볼 수 없는 데이터셋을 다뤄 원문이 가려진 스텝)은 id·scriptType 을 그대로 두고 scriptContent 를 비워(null 또는 생략) 보내세요 — 서버가 저장된 원문을 유지합니다. 새 SQL 로 덮어쓰지 마세요. scriptMasked 스텝은 loadStrategy 도 get_pipeline 이 준 값을 대문자로만 바꿔 그대로 보내세요(예: append → APPEND — 서버가 표준 이름으로 저장합니다. REPLACE·APPEND·MERGE 가 아닌 레거시 값은 실행기가 해석하는 대로 SQL 스텝이면 REPLACE, PYTHON·API_CALL·AI_CLASSIFY 스텝이면 APPEND 로 보내세요. 생략하면 REPLACE 로 보아 저장값과 다르면 거부될 수 있습니다). 그 스텝의 outputDatasetId·inputDatasetIds 도 get_pipeline 이 준 값 그대로 보내야 합니다(바꾸면 서버가 거부합니다). AI_CLASSIFY·API_CALL 스텝이 scriptMasked 면 aiConfig·apiConfig 를 비워(null) 보내면 서버가 저장 설정을 유지합니다(apiConnectionId 도 그대로 보내야 하며 바꾸면 거부됩니다).',
      {
        id: z.number().describe('파이프라인 ID'),
        name: z.string().describe('파이프라인 이름 (필수)'),
        description: descriptionParam('파이프라인'),
        isActive: z.boolean().optional().describe('활성화 여부'),
        steps: z
          .array(
            z.object({
              // WD-1306: 가린 스텝(scriptMasked=true)을 서버가 id 로 짝지어 저장 원문으로 되채우려면 get_pipeline 이 준 id 를 되돌려 보내야 한다.
              id: z
                .number()
                .optional()
                .describe('기존 스텝 ID (get_pipeline 이 돌려준 값). scriptMasked 스텝은 반드시 그대로 보낸다'),
              name: z.string().describe('스텝 이름'),
              description: z.string().optional().describe('스텝 설명'),
              scriptType: z.enum(['SQL', 'PYTHON', 'API_CALL', 'AI_CLASSIFY']).describe('스텝 유형'),
              // get_pipeline 이 가린 스텝의 scriptContent 를 null 로 주므로 그대로 되돌려 보낼 수 있게 nullable 을 허용한다(WD-1306).
              scriptContent: z
                .string()
                .nullable()
                .optional()
                .describe(
                  UPDATE_SCRIPT_CONTENT_PREFIX +
                    explicitDatasetRef +
                    '. scriptMasked 스텝은 비워(null 또는 생략) 보내면 서버가 저장 원문을 유지한다',
                ),
              outputDatasetId: z.number().optional().describe(outputDatasetIdDescription),
              inputDatasetIds: z.array(z.number()).optional().describe('입력 데이터셋 ID 목록'),
              dependsOnStepNames: z.array(z.string()).optional().describe('의존 스텝 이름 목록'),
              loadStrategy: z
                .enum(['REPLACE', 'APPEND', 'MERGE'])
                .optional()
                .describe(
                  '적재 전략. MERGE: 출력 데이터셋 PK 기준 upsert(SQL 스텝 전용). scriptMasked 스텝은 get_pipeline 이 준 loadStrategy 를 대문자로만 바꿔 그대로 보낸다(예: append → APPEND. 생략하면 REPLACE 로 보아 거부될 수 있다)',
                ),
              apiConfig: z
                .record(z.string(), z.unknown())
                .nullable()
                .optional()
                .describe(
                  'API_CALL 설정. apiConfig.maxResponseSizeMb 는 1~100 정수(기본 10)여야 한다. 100 을 넘거나 소수로 저장된 옛 값은 스텝을 고칠 때 1~100 정수로 바로잡아 보낸다. scriptMasked 스텝은 null 로 보내면 서버가 저장 설정을 유지한다',
                ),
              aiConfig: z
                .object({
                  prompt: z.string().min(1).describe('AI 처리 프롬프트'),
                  outputColumns: z.array(z.object({
                    name: z.string().min(1).describe('출력 컬럼명'),
                    type: z.enum(['TEXT', 'INTEGER', 'DECIMAL', 'BOOLEAN', 'DATE', 'TIMESTAMP']).describe('컬럼 타입'),
                  })).min(1).describe('출력 컬럼 스키마. source_id(INTEGER)는 자동 추가됨'),
                  inputColumns: z.array(z.string()).optional().describe('LLM에 전달할 입력 컬럼 필터 (미지정 시 전체)'),
                  batchSize: z.number().min(1).max(100).optional().describe('배치 크기'),
                  onError: z
                    .enum(['CONTINUE', 'RETRY_BATCH', 'FAIL_STEP'])
                    .optional()
                    .describe('에러 처리 방식'),
                })
                .nullable()
                .optional()
                .describe('AI_CLASSIFY 스텝 설정. scriptMasked 스텝은 null 로 보내면 서버가 저장 설정을 유지한다'),
              pythonConfig: z
                .object({
                  outputColumns: z.array(z.object({
                    name: z.string().describe(outputColumnNameDescription),
                    type: z.enum(['TEXT', 'INTEGER', 'DECIMAL', 'BOOLEAN', 'DATE', 'TIMESTAMP']).describe('컬럼 타입'),
                  })).optional().describe(pythonOutputColumnsDescription),
                })
                .optional()
                .describe('Python 스텝 설정'),
              apiConnectionId: z.number().optional().describe('API 연결 ID'),
            }),
          )
          // WD-1185: 스텝 유지는 steps 생략으로 표현한다. 빈 배열은 API 가 400 으로 거절한다.
          .min(1, MIN_STEPS_MESSAGE)
          .optional()
          .describe('스텝 목록 (전체 교체, 생략하면 현재 스텝 유지)'),
      },
      async (args: {
        id: number;
        name: string;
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
          pythonConfig?: Record<string, unknown>;
          apiConnectionId?: number;
        }>;
      }) => {
        const { id, ...data } = args;
        const result = await apiClient.updatePipeline(id, data);
        return jsonResult(result);
      },
    ),

    safeTool(
      'delete_pipeline',
      '파이프라인을 삭제합니다. 이 파이프라인을 상위(upstream)로 참조하는 PIPELINE_CHAIN 트리거는 비활성화되지만, 이 파이프라인이 직접 소유한 트리거(SCHEDULE/API/WEBHOOK/DATASET_CHANGE 등)는 DB FK ON DELETE CASCADE로 영구 삭제됩니다(복구 불가). 삭제 전 list_triggers(pipelineId)로 실제 연결된 트리거를 조회해 개수·종류를 사용자에게 정확히 고지하세요. 함께 지워질 자동 생성 임시 데이터셋 중 사용자가 볼 수 없는 것이 있으면 403(PIPELINE_HIDDEN_TEMP_DATASET)으로 거부되고 아무것도 지워지지 않으니, 그 경우 관리자에게 삭제를 요청하라고 안내하세요. 대기·실행 중인 실행이 있으면 409로 거부되고 아무것도 지워지지 않습니다 — 응답 문구(「실행 중에는 삭제할 수 없습니다. 실행을 취소한 뒤 삭제하세요」 또는 취소가 이미 진행 중이면 「실행 취소가 진행 중입니다. 취소가 끝난 뒤 다시 삭제하세요」)를 그대로 사용자에게 안내하세요.',
      {
        id: z.number().describe('파이프라인 ID'),
      },
      async (args: { id: number }) => {
        const result = await apiClient.deletePipeline(args.id);
        return jsonResult(result);
      },
    ),

    safeTool(
      'preview_api_call',
      'API 호출을 미리보기합니다. 파이프라인에 저장하기 전에 응답 데이터를 확인할 수 있습니다. apiConnectionId 설정 시 path, 미설정 시 customUrl을 사용합니다. GET 요청만 보냅니다. POST·PUT·DELETE 는 보낼 수 없고, X-HTTP-Method-Override 같은 메서드 변경 헤더나 `_method` 쿼리로 GET 을 바꿔 우회하는 시도도 거절됩니다. POST API 는 사용자가 파이프라인 편집기의 「테스트 호출」로 확인하도록 안내하고, PUT·DELETE 는 편집기에서도 미리볼 수 없다고 알립니다. 객체가 아닌 항목(숫자·문자열 배열)은 열로 매핑할 수 없어 행에 넣지 않습니다(실행하면 모든 열이 NULL 인 행으로 들어갑니다. rawJson 에서 봅니다). 비밀 값이 들었거나 이름이 너무 긴(500자 초과) 키는 빼고 그 수를 hiddenColumns 로 알립니다. totalColumns 가 columns 수보다 크면 앞 100개만 보인 것입니다.',
      {
        path: z
          .string()
          .regex(/^\//)
          .optional()
          .describe('apiConnectionId 설정 시 사용. baseUrl 뒤에 결합됨 (예: /v1/users)'),
        customUrl: z
          .string()
          .url()
          .optional()
          .describe('apiConnectionId 없이 호출할 때의 full URL'),
        method: z
          .enum(['GET'], {
            error:
              "method 는 'GET' 이거나 생략해야 합니다. POST 는 사용자가 파이프라인 편집기의 「테스트 호출」로 확인하고, PUT·DELETE 는 미리볼 수 없습니다",
          })
          .optional()
          .describe('HTTP 메서드. GET 만 가능하며 생략하면 GET'),
        headers: z.record(z.string(), z.string()).optional().describe('커스텀 헤더'),
        queryParams: z.record(z.string(), z.string()).optional().describe('쿼리 파라미터'),
        body: z.string().optional().describe('요청 본문(GET 만 보내므로 미리보기에는 실리지 않음)'),
        dataPath: z.string().describe('JSONPath로 데이터 배열 추출 (예: $.data)'),
        fieldMappings: z
          .array(
            z.object({
              sourceField: z.string().describe('소스 필드명'),
              targetColumn: z.string().describe('대상 컬럼명'),
              dataType: z.string().optional().describe('데이터 타입'),
              dateFormat: z.string().optional().describe('날짜 형식(선택) — 실행과 같은 형식 검사를 받는다'),
              sourceTimezone: z.string().optional().describe('(선택) 시간대 없는 값을 읽을 원본 시간대(예: UTC). 저장은 한국 시간'),
            }),
          )
          .optional()
          .describe(
            '필드 매핑. 생략하거나 비우면 항목의 최상위 필드가 그대로 행으로 오고 columns 에 필드 이름이 온다 — 그 이름으로 매핑을 만든다. 항목이 배열을 감싼 객체 하나로 오면 dataPath 를 그 배열로 지정한다(중첩 값은 500자까지만 보인다)',
          ),
        apiConnectionId: z.number().optional().describe('저장된 API 연결 ID'),
        inlineAuth: z.record(z.string(), z.string()).optional().describe(INLINE_AUTH_DESCRIPTION),
        timeoutMs: z.number().optional().describe('타임아웃(ms)'),
      },
      async (args: {
        path?: string;
        customUrl?: string;
        method?: 'GET';
        headers?: Record<string, string>;
        queryParams?: Record<string, string>;
        body?: string;
        dataPath: string;
        fieldMappings?: Array<{
          sourceField: string;
          targetColumn: string;
          dataType?: string;
          dateFormat?: string;
          sourceTimezone?: string;
        }>;
        apiConnectionId?: number;
        inlineAuth?: Record<string, string>;
        timeoutMs?: number;
      }) => {
        const result = await apiClient.previewApiCall(args);
        return jsonResult(result);
      },
    ),

    safeTool(
      'execute_pipeline',
      // WD-825: 같은 파이프라인이 이미 대기·실행 중이면 서버가 409 로 거절하므로 재시도 금지를 설명에 명시한다.
      '파이프라인을 실행합니다. 같은 파이프라인이 이미 대기·실행 중이면 409(PIPELINE_ALREADY_RUNNING)로 거부됩니다 — 재시도하지 말고 응답 문구(「이미 실행 중인 파이프라인입니다. 끝나면 실행 이력에서 결과를 확인하세요.」 또는 취소가 진행 중이면 「실행 취소가 진행 중입니다. 취소가 끝난 뒤 다시 실행하세요.」)를 그대로 사용자에게 안내하세요.',
      {
        id: z.number().describe('파이프라인 ID'),
      },
      async (args: { id: number }) => {
        const result = await apiClient.executePipeline(args.id);
        return jsonResult(result);
      },
    ),

    safeTool(
      'get_execution_status',
      '파이프라인 실행 상태를 조회합니다',
      {
        pipelineId: z.number().describe('파이프라인 ID'),
        executionId: z.number().describe('실행 ID'),
      },
      async (args: { pipelineId: number; executionId: number }) => {
        const result = await apiClient.getExecutionStatus(args.pipelineId, args.executionId);
        return jsonResult(result);
      },
    ),
  ];
}
