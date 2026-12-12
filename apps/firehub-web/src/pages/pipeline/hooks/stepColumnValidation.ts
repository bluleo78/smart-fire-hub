import {
  columnNameLengthError,
  MAX_COLUMN_NAME_LENGTH,
  RESERVED_COLUMN_NAME_MESSAGE,
  SYSTEM_COLUMN_NAMES,
} from '@/lib/validations/dataset';

/**
 * 스텝 출력 컬럼(API_CALL 응답 필드 매핑·AI_CLASSIFY·PYTHON 출력 컬럼) 저장 시점 검증 (WD-154, PYTHON 은 WD-352).
 *
 * 예전에는 빈 매핑 행·빈 출력 컬럼 이름·출력 데이터셋에 없는 대상 컬럼이 그대로 저장되고, 실행 시점에야
 * 영어 원문 오류(`Invalid name: . Must match …`, `bad SQL grammar [INSERT INTO …]`)로 실패했다.
 * 서버(PipelineService)도 같은 규칙·같은 문장으로 거부하므로, 편집기가 먼저 막아 해당 행 아래에 안내한다.
 * 저장할 때만 검사한다 — 방금 「매핑 추가」한 빈 행이 바로 빨갛게 보이거나, 빈 행이 남은 기존 파이프라인을 열기만 해도 오류가 뜨지 않게.
 */

/** 검증 결과 한 건 — field 는 StepConfigPanel 의 오류 조회 키(행 단위) */
export interface StepFieldError {
  field: string;
  message: string;
}

export const EMPTY_MAPPING_ROW_MESSAGE = '비어 있는 매핑 행이 있습니다 — 채우거나 삭제하세요';
export const TARGET_COLUMN_REQUIRED_MESSAGE = '대상 컬럼 이름을 입력하세요';
export const SOURCE_FIELD_REQUIRED_MESSAGE = '응답 필드를 입력하세요';
export const OUTPUT_COLUMN_NAME_REQUIRED_MESSAGE = '출력 컬럼 이름을 입력하세요';

// 데이터셋 이름 규칙(백엔드 DataTableNames.isValid 와 같다)
const COLUMN_NAME_PATTERN = /^[a-z][a-z0-9_]*$/;

/** 형식 위반 안내 — 서버(WD-111 실행 오류 안내와 같은 문장)와 같다 */
export const invalidColumnNameMessage = (name: string) =>
  `컬럼 이름은 영문 소문자로 시작하고 영문 소문자·숫자·밑줄만 쓸 수 있습니다: ${name}`;
export const duplicateTargetColumnMessage = (name: string) => `대상 컬럼이 중복됩니다: ${name}`;
export const duplicateOutputColumnMessage = (name: string) => `출력 컬럼 이름이 중복됩니다: ${name}`;
export const missingOutputColumnMessage = (name: string) => `출력 데이터셋에 없는 컬럼입니다: ${name}`;

/** 단일 칸 오류 키 — 검증·칸 표시·포커스 순서(errorFieldOrder)가 같은 상수를 쓴다(WD-633) */
export const API_CUSTOM_URL_FIELD = 'apiConfig.customUrl';
export const API_PATH_FIELD = 'apiConfig.path';
/**
 * 연결 모드 「추가 경로」 비었을 때의 문구 — 저장 검증(usePipelineValidation)과 「테스트 호출」 토스트가 같은 문장을 쓴다(WD-1465).
 * 서버·실행기가 연결 모드의 path 를 필수로 보므로, 칸 표시와 문구가 어긋나면 어느 칸을 채울지 알 수 없다.
 */
export const API_PATH_REQUIRED_MESSAGE = '추가 경로를 입력하세요';
export const AI_PROMPT_FIELD = 'aiConfig.prompt';
export const AI_OUTPUT_COLUMNS_FIELD = 'aiConfig.outputColumns';

/** 행 단위 오류 키 — 키 만들기(key)와 읽기(parse: 형식이 맞으면 행 번호, 아니면 null)를 한곳에 둔다(WD-633) */
export interface RowFieldKey {
  key: (i: number) => string;
  parse: (field: string) => number | null;
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `<prefix>.<행 번호><suffix>` 형식의 행 단위 오류 키 */
function rowFieldKey(prefix: string, suffix = ''): RowFieldKey {
  const pattern = new RegExp(`^${escapeRegExp(prefix)}\\.(\\d+)${escapeRegExp(suffix)}$`);
  return {
    key: (i) => `${prefix}.${i}${suffix}`,
    parse: (field) => {
      const m = pattern.exec(field);
      return m ? Number(m[1]) : null;
    },
  };
}

/** 매핑 행 오류 키 — 행 전체(빈 행) / 응답 필드 / 대상 컬럼 */
export const MAPPING_ROW_KEY = rowFieldKey('apiConfig.fieldMappings');
export const MAPPING_SOURCE_KEY = rowFieldKey('apiConfig.fieldMappings', '.sourceField');
export const MAPPING_TARGET_KEY = rowFieldKey('apiConfig.fieldMappings', '.targetColumn');
export const mappingRowField = MAPPING_ROW_KEY.key;
export const mappingSourceField = MAPPING_SOURCE_KEY.key;
export const mappingTargetField = MAPPING_TARGET_KEY.key;
/** AI_CLASSIFY 출력 컬럼 이름 오류 키 */
export const AI_OUTPUT_COLUMN_NAME_KEY = rowFieldKey('aiConfig.outputColumns', '.name');
export const aiOutputColumnNameField = AI_OUTPUT_COLUMN_NAME_KEY.key;
/** PYTHON 출력 컬럼 이름 오류 키(WD-352) */
export const PYTHON_OUTPUT_COLUMN_NAME_KEY = rowFieldKey('pythonConfig.outputColumns', '.name');
export const pythonOutputColumnNameField = PYTHON_OUTPUT_COLUMN_NAME_KEY.key;

const isSystemColumn = (name: string) =>
  (SYSTEM_COLUMN_NAMES as readonly string[]).includes(name.toLowerCase());

/**
 * 컬럼 이름의 예약어·형식·길이 검사. 예약어는 출력을 자동 생성(TEMP)할 때만 막는다 — TEMP 생성이 예약어를 거부하기 때문이다.
 * 지정 출력 데이터셋에는 id 등 시스템 컬럼이 물리적으로 있어 적재할 수 있다(서버 rejectInvalidColumnName 과 같은 규칙).
 */
export function columnNameError(name: string, autoOutput: boolean): string | undefined {
  if (autoOutput && isSystemColumn(name)) return RESERVED_COLUMN_NAME_MESSAGE;
  if (!COLUMN_NAME_PATTERN.test(name)) return invalidColumnNameMessage(name);
  // 63자를 넘으면 TEMP 생성이 실행 시점에 거부한다 — 저장 전에 같은 상한으로 막는다(WD-352)
  return columnNameLengthError(name);
}

/**
 * 저장 검증(`columnNameError`)에 걸린 자동 채움 대상 컬럼을 같은 기준으로 고친다(WD-1464) —
 * 규칙이 갈라지지 않게 형식·예약어·길이 상한은 같은 상수를 쓴다. 이미 통과하는 이름은 건드리지 않는다
 * (`autoMappingTargetColumns` 에서 원본을 그대로 남기는 쪽이 먼저다).
 *
 * 치환 규칙(순서 고정): trim → 케이스 경계에 밑줄 → 소문자 → 허용 밖 문자는 `_` 로 치환·연속 `_` 정리·앞뒤 `_` 제거
 * → 빈 결과는 `field` → 첫 글자가 영문 소문자가 아니면 `c_` 접두 → 63자(MAX_COLUMN_NAME_LENGTH)로 자른다.
 */
function normalizeTargetColumnName(raw: string): string {
  let name = raw.trim();
  // 케이스 경계에 밑줄: 소문자·숫자 다음 대문자(userId, a9A)와 연속 대문자 끝의 어간 다음 소문자
  // (HTMLParser → HTML_Parser, JSONData → JSON_Data — 앞 대문자를 끝까지 끌어오면 HTMLP_arser 로 끊어진다)
  name = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2');
  name = name.toLowerCase();
  // 허용 밖 문자([a-z0-9_] 가 아니면)는 밑줄로 치환하고 연속·앞뒤 밑줄을 정리한다
  name = name.replace(/[^a-z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  // 빈 결과는 대체 이름을, 첫 글자가 소문자 영문이 아니면 패턴(^[a-z]…)에 걸리므로 c_ 접두
  if (!name) name = 'field';
  if (!/^[a-z]/.test(name)) name = `c_${name}`;
  // 63자를 넘으면 저장 검증(길이 상한)에 막힌다 — 같은 상한으로 자른다
  if (name.length > MAX_COLUMN_NAME_LENGTH) name = name.slice(0, MAX_COLUMN_NAME_LENGTH);
  return name;
}

/**
 * 이미 쓰인 이름이랑 겹치면(자동 생성 출력이고 시스템 예약어면) `_1`, `_2` … 접미사로 비켜 최종 대상 컬럼
 * 이름을 정해 점유 목록에 넣는다 — 접미사를 붙여도 63자(MAX_COLUMN_NAME_LENGTH)를 넘지 않는다.
 * 자동 채움 배치(아래 `autoMappingTargetColumns`)와 출력 정책 재계산(ApiCallStepConfig)이 같은 규칙을 쓰게
 * 한 곳에 둔다(WD-1464 리뷰 후속 2).
 *
 * @param base 정규화를 마친 기본 이름
 * @param taken 이미 점유된 이름들(호출 쪽 목록 — 이 안에 추가한다)
 * @param avoidReserved 자동 생성(TEMP) 출력에서 시스템 예약어도 피할지 — 지정 출력에서는 시스템 컬럼을 그대로 쓴다
 */
export function claimTargetColumnName(base: string, taken: Set<string>, avoidReserved: boolean): string {
  let name = base;
  let n = 1;
  while ((avoidReserved && isSystemColumn(name)) || taken.has(name)) {
    const suffix = `_${n}`;
    name = `${base.slice(0, MAX_COLUMN_NAME_LENGTH - suffix.length)}${suffix}`;
    n += 1;
  }
  taken.add(name);
  return name;
}

/**
 * API 호출 스텝 자동 채움(응답 컬럼 → 필드 매핑)이 만들 대상 컬럼 이름들(WD-1464).
 * 입력과 같은 길이·같은 순서로 돌려주며, 각 값은 `columnNameError(그 값, autoOutput)` 를 통과하고 서로 다르다.
 *
 * 이미 저장 검증을 통과하는 이름은 원본을 그대로 남긴다 — 지정 출력 데이터셋에서는 응답 필드명과
 * 데이터셋 컬럼명이 정확히 일치해야 적재·매핑이 성립하므로(예: `a__b` 를 `a_b` 로 바꾸면
 * 「출력 데이터셋에 없는 컬럼」으로 저장이 막힌다). 통과하지 못하는 이름만 저장 검증과 같은 기준으로 정규화한다.
 * 원본을 먼저 점유하는 두 번 돌기라서(1차 점유 → 2차 정규화), 앞 항목의 정규화 결과가 뒤의 유효한 원본을
 * 빼앗아 자리를 바꾸지 않는다(예: `['userId', 'user_id']` → `['user_id_1', 'user_id']`).
 *
 * 회피 루프: 자동 생성(TEMP) 출력일 때만 시스템 예약어를, 그리고 같은 배치에서 앞 행이 쓴 이름을
 * `_1`, `_2` … 접미사로 피한다(서버 TEMP 컬럼 별칭 `id_1` 과 같은 모양). 지정 출력 데이터셋에서는
 * 시스템 컬럼(`id` 등)에 그대로 적재할 수 있으므로 예약어를 피하지 않는다.
 *
 * @param columns 자동 채움할 원본 응답 컬럼 이름들(소스 필드는 건드리지 않는다 — 매핑은 원본 이름이어야 성립)
 * @param autoOutput 출력 데이터셋 미지정(자동 생성) 여부 — `columnNameError` 와 같은 기준
 */
export function autoMappingTargetColumns(columns: readonly string[], autoOutput: boolean): string[] {
  const taken = new Set<string>();
  // 1차(점유): 저장 검증(columnNameError)을 이미 통과하는 이름을 먼저 자리를 잡는다 — 뒤의 정규화 결과가
  // 앞 항목의 유효한 원본(user_id)을 빼앗아 원본만 user_id_1 로 밀리는 일을 막는다(리뷰 후속 1).
  const holdsOriginal = columns.map((column) => {
    if (columnNameError(column, autoOutput) !== undefined || taken.has(column)) return false;
    taken.add(column);
    return true;
  });
  // 2차(정규화): 1차에서 비운 자리에 남은 이름을 저장 검증과 같은 기준으로 정규화·접미사로 채운다.
  return columns.map((column, index) => {
    if (holdsOriginal[index]) return column;
    return claimTargetColumnName(normalizeTargetColumnName(column), taken, autoOutput);
  });
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

/**
 * API_CALL 응답 필드 매핑 검증 — 행마다 첫 번째 오류 하나만 돌려준다(행 아래 오류 자리가 하나라서).
 *
 * @param mappings apiConfig.fieldMappings 원본 값(형식이 어긋나도 깨지지 않게 unknown 으로 받는다)
 * @param autoOutput 출력 데이터셋 미지정(자동 생성) 여부
 * @param outputColumns 지정 출력 데이터셋의 컬럼 이름 — 알 수 없으면(미지정·볼 수 없음·조회 실패) null, 그때는 존재 검사를 건너뛴다(서버가 판정)
 */
export function validateApiFieldMappings(
  mappings: unknown,
  autoOutput: boolean,
  outputColumns: readonly string[] | null,
): StepFieldError[] {
  if (!Array.isArray(mappings)) return [];
  const errors: StepFieldError[] = [];
  const seen = new Set<string>();
  const existing = outputColumns ? new Set([...outputColumns, ...SYSTEM_COLUMN_NAMES]) : null;
  mappings.forEach((raw, i) => {
    const row = (raw ?? {}) as Record<string, unknown>;
    const source = asText(row.sourceField);
    const target = asText(row.targetColumn);
    const sourceBlank = !source.trim();
    const targetBlank = !target.trim();
    if (sourceBlank && targetBlank) {
      errors.push({ field: mappingRowField(i), message: EMPTY_MAPPING_ROW_MESSAGE });
      return;
    }
    if (targetBlank) {
      errors.push({ field: mappingTargetField(i), message: TARGET_COLUMN_REQUIRED_MESSAGE });
      return;
    }
    if (sourceBlank) {
      errors.push({ field: mappingSourceField(i), message: SOURCE_FIELD_REQUIRED_MESSAGE });
      return;
    }
    const nameError = columnNameError(target, autoOutput);
    if (nameError) {
      errors.push({ field: mappingTargetField(i), message: nameError });
      return;
    }
    // 같은 대상 컬럼 둘은 INSERT 컬럼 중복(또는 TEMP 생성 실패)으로 실행이 실패한다 — 뒤에 나온 행에 안내한다.
    if (seen.has(target)) {
      errors.push({ field: mappingTargetField(i), message: duplicateTargetColumnMessage(target) });
      return;
    }
    seen.add(target);
    if (existing && !existing.has(target)) {
      errors.push({ field: mappingTargetField(i), message: missingOutputColumnMessage(target) });
    }
  });
  return errors;
}

/**
 * 출력 컬럼 이름 검증 — 빈 이름·예약어(자동 생성 시)·형식·중복. 행마다 첫 번째 오류 하나만 돌려준다.
 * AI_CLASSIFY·PYTHON 출력 컬럼이 같은 규칙을 쓴다 — 둘 다 이 이름으로 TEMP 를 만들어 실행 시점에 같은 이유로 실패했다.
 *
 * @param fieldOf 행 번호 → 오류 조회 키(스텝 종류마다 설정 경로가 다르다)
 */
function validateOutputColumns(
  columns: unknown,
  autoOutput: boolean,
  fieldOf: (i: number) => string,
): StepFieldError[] {
  if (!Array.isArray(columns)) return [];
  const errors: StepFieldError[] = [];
  const seen = new Set<string>();
  columns.forEach((raw, i) => {
    const name = asText(((raw ?? {}) as Record<string, unknown>).name);
    if (!name.trim()) {
      errors.push({ field: fieldOf(i), message: OUTPUT_COLUMN_NAME_REQUIRED_MESSAGE });
      return;
    }
    const nameError = columnNameError(name, autoOutput);
    if (nameError) {
      errors.push({ field: fieldOf(i), message: nameError });
      return;
    }
    if (seen.has(name)) {
      errors.push({ field: fieldOf(i), message: duplicateOutputColumnMessage(name) });
      return;
    }
    seen.add(name);
  });
  return errors;
}

/** AI_CLASSIFY 출력 컬럼 이름 검증. 컬럼이 0개인 경우는 호출부의 기존 검사가 맡는다. */
export const validateAiOutputColumns = (columns: unknown, autoOutput: boolean) =>
  validateOutputColumns(columns, autoOutput, aiOutputColumnNameField);

/**
 * PYTHON 출력 컬럼 이름 검증(WD-352). 출력 컬럼 정의는 출력을 자동 생성할 때만 쓰이므로(편집기도 그때만 보인다) 호출부는
 * 자동 생성 스텝에만 부른다 — 그래서 예약어도 늘 막는다.
 */
export const validatePythonOutputColumns = (columns: unknown) =>
  validateOutputColumns(columns, true, pythonOutputColumnNameField);

/** API_CALL OFFSET 페이지네이션의 페이지 크기 허용 범위(WD-362) — 서버 PipelineService.MIN/MAX_PAGE_SIZE 와 같다. */
export const API_PAGE_SIZE_RANGE = { min: 1, max: 10_000 } as const;
export const API_PAGE_SIZE_FIELD = 'apiConfig.pagination.pageSize';
export const API_PAGE_SIZE_MESSAGE = `페이지 크기는 ${API_PAGE_SIZE_RANGE.min}~${API_PAGE_SIZE_RANGE.max} 사이의 정수여야 합니다`;

/**
 * API_CALL 페이지 크기 오류 문구(WD-362) — OFFSET 이 아니거나 비어 있으면(실행기 기본값 100) 없음.
 * 0 이하 페이지 크기는 실행기의 「다음 페이지 없음」 판정이 참이 되지 않아 외부 API 를 끝없이 다시 호출하므로 저장 전에 막는다.
 * 재시도·타임아웃처럼 입력 즉시 고치지 않는 이유: 페이지 크기는 외부 API 의 limit 로 그대로 나가 조용히 바꾸면 사용자가 모른다.
 */
export function apiPageSizeError(pagination: unknown): string | undefined {
  const pag = (pagination ?? {}) as Record<string, unknown>;
  if (asText(pag.type).toUpperCase() !== 'OFFSET' || pag.pageSize == null) return undefined;
  const size = pag.pageSize;
  const valid =
    typeof size === 'number' &&
    Number.isInteger(size) &&
    size >= API_PAGE_SIZE_RANGE.min &&
    size <= API_PAGE_SIZE_RANGE.max;
  return valid ? undefined : API_PAGE_SIZE_MESSAGE;
}

/**
 * API_CALL 헤더·쿼리 파라미터 행 편집 중 상태를 저장하는 apiConfig 의 화면 전용 키(WD-359).
 * 서버 설정은 `Record<이름, 값>` 객체라 같은 이름 둘·이름 없는 행을 담을 수 없다 — 객체로 바꿀 때 조용히 버려지지 않도록
 * 편집 중 행 목록을 이 키로 함께 들고 있다가 저장 전에 검증하고, 서버로 보낼 때(usePipelineSave)는 뺀다.
 */
export const KV_ROWS_KEYS = { headers: 'headerRows', queryParams: 'queryParamRows' } as const;
export type KvSection = keyof typeof KV_ROWS_KEYS;

/** 헤더·쿼리 파라미터 행 오류 키 — 행 전체 단위 */
export const KV_ROW_KEY: Record<KvSection, RowFieldKey> = {
  headers: rowFieldKey(`apiConfig.${KV_ROWS_KEYS.headers}`),
  queryParams: rowFieldKey(`apiConfig.${KV_ROWS_KEYS.queryParams}`),
};
export const kvRowField = (section: KvSection, i: number) => KV_ROW_KEY[section].key(i);

const KV_NOUN: Record<KvSection, string> = { headers: '헤더', queryParams: '파라미터' };
export const kvNameRequiredMessage = (section: KvSection) => `${KV_NOUN[section]}명을 입력하세요`;
export const kvDuplicateMessage = (section: KvSection, name: string) =>
  `같은 이름의 ${KV_NOUN[section]}가 있습니다 — 하나만 보낼 수 있습니다: ${name}`;

/**
 * 헤더·쿼리 파라미터 행 검증(WD-359) — 행마다 첫 번째 오류 하나만 돌려준다.
 * - 이름은 비어 있는데 값만 있는 행: 이름을 안내한다(이름도 값도 빈 새 행은 보낼 것이 없어 건너뛴다).
 * - 같은 이름 둘: 뒤에 나온 행에 안내한다. 헤더 이름은 대소문자를 구분하지 않는다(HTTP 규칙).
 * 설정 형식이 객체라 같은 이름 반복 전송은 지원하지 않으므로, 조용히 마지막 값만 남기지 않고 저장 전에 막는다.
 */
export function validateKvRows(section: KvSection, rows: unknown): StepFieldError[] {
  if (!Array.isArray(rows)) return [];
  const errors: StepFieldError[] = [];
  const seen = new Set<string>();
  rows.forEach((raw, i) => {
    const row = (raw ?? {}) as Record<string, unknown>;
    const key = asText(row.key).trim();
    const value = asText(row.value);
    if (!key) {
      if (value.trim()) errors.push({ field: kvRowField(section, i), message: kvNameRequiredMessage(section) });
      return;
    }
    const id = section === 'headers' ? key.toLowerCase() : key;
    if (seen.has(id)) {
      errors.push({ field: kvRowField(section, i), message: kvDuplicateMessage(section, key) });
      return;
    }
    seen.add(id);
  });
  return errors;
}

/** 서버로 보내기 전 화면 전용 행 목록 키를 뺀다(WD-359) — 설정이 없으면 그대로 돌려준다. */
export function stripKvRows<T extends Record<string, unknown> | undefined>(apiConfig: T): T {
  if (!apiConfig) return apiConfig;
  const rest: Record<string, unknown> = { ...apiConfig };
  delete rest[KV_ROWS_KEYS.headers];
  delete rest[KV_ROWS_KEYS.queryParams];
  return rest as T;
}
