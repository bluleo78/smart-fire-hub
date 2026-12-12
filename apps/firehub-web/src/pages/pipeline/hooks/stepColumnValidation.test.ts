import { describe, expect, it } from 'vitest';

import { COLUMN_NAME_MAX_MESSAGE, RESERVED_COLUMN_NAME_MESSAGE } from '@/lib/validations/dataset';

import {
  aiOutputColumnNameField,
  API_PAGE_SIZE_MESSAGE,
  apiPageSizeError,
  autoMappingTargetColumns,
  columnNameError,
  EMPTY_MAPPING_ROW_MESSAGE,
  kvRowField,
  mappingRowField,
  mappingSourceField,
  mappingTargetField,
  OUTPUT_COLUMN_NAME_REQUIRED_MESSAGE,
  pythonOutputColumnNameField,
  SOURCE_FIELD_REQUIRED_MESSAGE,
  stripKvRows,
  TARGET_COLUMN_REQUIRED_MESSAGE,
  validateAiOutputColumns,
  validateApiFieldMappings,
  validateKvRows,
  validatePythonOutputColumns,
} from './stepColumnValidation';

// WD-154 — 스텝 출력 컬럼 저장 시점 검증 규칙(서버 PipelineService 와 같은 규칙·문장)
const m = (sourceField: string, targetColumn: string) => ({ sourceField, targetColumn });

describe('validateApiFieldMappings', () => {
  it('정상 매핑은 오류가 없다', () => {
    expect(validateApiFieldMappings([m('a', 'col_a'), m('b', 'col_b')], true, null)).toEqual([]);
  });

  it('매핑이 배열이 아니거나 비어 있으면 검사하지 않는다', () => {
    expect(validateApiFieldMappings(undefined, true, null)).toEqual([]);
    expect(validateApiFieldMappings([], false, ['col1'])).toEqual([]);
  });

  it('양쪽 다 빈 행은 행 단위 오류로 알린다 (조용히 버리지 않는다)', () => {
    expect(validateApiFieldMappings([m('a', 'a'), m(' ', '')], true, null)).toEqual([
      { field: mappingRowField(1), message: EMPTY_MAPPING_ROW_MESSAGE },
    ]);
  });

  it('한쪽만 빈 행은 비어 있는 칸을 알린다', () => {
    expect(validateApiFieldMappings([m('a', ''), m('', 'b')], true, null)).toEqual([
      { field: mappingTargetField(0), message: TARGET_COLUMN_REQUIRED_MESSAGE },
      { field: mappingSourceField(1), message: SOURCE_FIELD_REQUIRED_MESSAGE },
    ]);
  });

  it('대상 컬럼 형식 위반은 규칙과 이름을 담아 알린다', () => {
    expect(validateApiFieldMappings([m('a', 'Bad Col')], false, null)).toEqual([
      {
        field: mappingTargetField(0),
        message: '컬럼 이름은 영문 소문자로 시작하고 영문 소문자·숫자·밑줄만 쓸 수 있습니다: Bad Col',
      },
    ]);
  });

  it('시스템 컬럼은 자동 생성 출력에서만 예약어로 막고, 지정 출력에서는 있는 컬럼으로 본다', () => {
    expect(validateApiFieldMappings([m('id', 'id')], true, null)).toEqual([
      { field: mappingTargetField(0), message: RESERVED_COLUMN_NAME_MESSAGE },
    ]);
    expect(validateApiFieldMappings([m('id', 'id')], false, ['col1'])).toEqual([]);
  });

  it('같은 대상 컬럼은 뒤에 나온 행에 중복으로 알린다', () => {
    expect(validateApiFieldMappings([m('a', 'dup'), m('b', 'dup')], true, null)).toEqual([
      { field: mappingTargetField(1), message: '대상 컬럼이 중복됩니다: dup' },
    ]);
  });

  it('출력 데이터셋 컬럼을 알 때만 없는 컬럼을 알린다', () => {
    const rows = [m('a', 'col1'), m('b', 'no_such_col')];
    expect(validateApiFieldMappings(rows, false, ['col1'])).toEqual([
      { field: mappingTargetField(1), message: '출력 데이터셋에 없는 컬럼입니다: no_such_col' },
    ]);
    // 컬럼을 모르면(볼 수 없음·조회 실패) 건너뛴다 — 서버가 판정한다
    expect(validateApiFieldMappings(rows, false, null)).toEqual([]);
  });
});

// WD-1464 — 자동 채움이 만드는 대상 컬럼이 저장 검증(columnNameError)과 같은 기준을 만족해야 한다
describe('autoMappingTargetColumns', () => {
  it('camelCase 를 밑줄로 바꾸고 이미 유효한 이름은 그대로 둔다', () => {
    expect(autoMappingTargetColumns(['userId', 'title', 'item_id'], true)).toEqual([
      'user_id', 'title', 'item_id',
    ]);
  });

  it('자동 생성(TEMP)일 때만 시스템 예약어를 피해 간다', () => {
    expect(autoMappingTargetColumns(['id', 'import_id'], true)).toEqual(['id_1', 'import_id_1']);
    expect(autoMappingTargetColumns(['id'], false)).toEqual(['id']);
  });

  it('정규화가 필요한 이름은 바꾸고 이미 유효한 이름은 그대로 둔다(고유성 유지)', () => {
    expect(autoMappingTargetColumns(['userId', 'title'], true)).toEqual(['user_id', 'title']);
  });

  it('유효한 원본이 정규화 결과에 자리를 빼앗기지 않는다 — 원본을 먼저 점유한다(리뷰 후속 1)', () => {
    // 앞 항목 userId 가 정규화돼 user_id 를 먼저 쓰면, 원본이 곧 그대로 저장되는 user_id 만 user_id_1 로 밀린다
    expect(autoMappingTargetColumns(['userId', 'user_id'], true)).toEqual(['user_id_1', 'user_id']);
    expect(autoMappingTargetColumns(['userId', 'user_id'], false)).toEqual(['user_id_1', 'user_id']);
    // 원본이 중복이면 뒤의 원본은 점유하지 못하고 정규화·접미사로 간다
    expect(autoMappingTargetColumns(['user_id', 'user_id'], true)).toEqual(['user_id', 'user_id_1']);
  });

  it('연속 대문자 끝 어간을 가운데서 끊지 않는다 — HTMLParser → html_parser(리뷰 후속 3)', () => {
    expect(autoMappingTargetColumns(['HTMLParser'], true)).toEqual(['html_parser']);
    expect(autoMappingTargetColumns(['JSONData'], true)).toEqual(['json_data']);
    expect(autoMappingTargetColumns(['IDCard'], true)).toEqual(['id_card']);
  });

  it('저장 검증을 이미 통과하는 이름은 정규화하지 않고 원본을 그대로 둔다', () => {
    // 지정 출력 데이터셋의 컬럼명(a__b)을 치환하면「출력 데이터셋에 없는 컬럼」으로 저장이 막힌다
    expect(autoMappingTargetColumns(['a__b', 'abc_'], false)).toEqual(['a__b', 'abc_']);
    // 자동 생성(TEMP) 출력에서도 형식 통과·예약어가 아니면 원본이 곧 그대로 저장되는 값이다
    expect(autoMappingTargetColumns(['a__b', 'abc_'], true)).toEqual(['a__b', 'abc_']);
  });

  it('허용 밖 문자·숫자 시작·빈 이름·긴 이름을 규칙에 맞춘다', () => {
    expect(autoMappingTargetColumns(['2fa token'], true)).toEqual(['c_2fa_token']);
    expect(autoMappingTargetColumns(['  '], true)).toEqual(['field']);
    expect(autoMappingTargetColumns(['a'.repeat(70)], true)).toEqual(['a'.repeat(63)]);
  });

  it('접미사를 붙여도 결과가 63자 상한을 넘지 않아 저장 검증을 그대로 통과한다', () => {
    // 62자로 정규화되는 두 입력이 배치에서 겹치면 접미사로 64자가 되던 결함 재현(WD-1464)
    const outputs = autoMappingTargetColumns([`${'x'.repeat(62)}!`, `${'x'.repeat(62)}-`], true);
    expect(new Set(outputs).size).toBe(outputs.length);
    for (const name of outputs) {
      expect(name.length).toBeLessThanOrEqual(63);
      expect(columnNameError(name, true)).toBeUndefined();
    }
    // 예약어 회피 접미사도 상한 안에 머문다
    const suffixed = autoMappingTargetColumns(['id'], true);
    expect(suffixed).toEqual(['id_1']);
    expect(suffixed[0].length).toBeLessThanOrEqual(63);
    expect(columnNameError(suffixed[0], true)).toBeUndefined();
  });
});

describe('validateAiOutputColumns', () => {
  const c = (name: string) => ({ name, type: 'TEXT' });

  it('정상 이름은 오류가 없다', () => {
    expect(validateAiOutputColumns([c('label'), c('score_1')], true)).toEqual([]);
  });

  it('빈 이름은 출력 컬럼 이름 입력을 안내한다', () => {
    expect(validateAiOutputColumns([c('label'), c('  ')], true)).toEqual([
      { field: aiOutputColumnNameField(1), message: OUTPUT_COLUMN_NAME_REQUIRED_MESSAGE },
    ]);
  });

  it('형식 위반·중복·자동 생성 출력의 예약어를 알린다', () => {
    expect(validateAiOutputColumns([c('Label'), c('x'), c('x'), c('created_at')], true)).toEqual([
      {
        field: aiOutputColumnNameField(0),
        message: '컬럼 이름은 영문 소문자로 시작하고 영문 소문자·숫자·밑줄만 쓸 수 있습니다: Label',
      },
      { field: aiOutputColumnNameField(2), message: '출력 컬럼 이름이 중복됩니다: x' },
      { field: aiOutputColumnNameField(3), message: RESERVED_COLUMN_NAME_MESSAGE },
    ]);
  });
});

// WD-352 — PYTHON 출력 컬럼도 AI 분류와 같은 규칙(자동 생성 출력 전용이라 예약어는 늘 막는다)
describe('validatePythonOutputColumns', () => {
  const c = (name: string) => ({ name, type: 'TEXT' });

  it('정상 이름은 오류가 없다', () => {
    expect(validatePythonOutputColumns([c('val'), c('score_1')])).toEqual([]);
  });

  it('빈 이름·형식 위반·중복·예약어를 PYTHON 오류 키로 알린다', () => {
    expect(validatePythonOutputColumns([c(' '), c('my col'), c('val'), c('val'), c('id')])).toEqual([
      { field: pythonOutputColumnNameField(0), message: OUTPUT_COLUMN_NAME_REQUIRED_MESSAGE },
      {
        field: pythonOutputColumnNameField(1),
        message: '컬럼 이름은 영문 소문자로 시작하고 영문 소문자·숫자·밑줄만 쓸 수 있습니다: my col',
      },
      { field: pythonOutputColumnNameField(3), message: '출력 컬럼 이름이 중복됩니다: val' },
      { field: pythonOutputColumnNameField(4), message: RESERVED_COLUMN_NAME_MESSAGE },
    ]);
  });

  it('63자를 넘는 이름은 길이 상한을 알린다', () => {
    expect(validatePythonOutputColumns([c('a'.repeat(64))])).toEqual([
      { field: pythonOutputColumnNameField(0), message: COLUMN_NAME_MAX_MESSAGE },
    ]);
  });

  it('배열이 아니면(설정 없음) 검사하지 않는다', () => {
    expect(validatePythonOutputColumns(undefined)).toEqual([]);
  });
});

// WD-362 — OFFSET 페이지 크기 범위(1~10000 정수, 서버 PipelineService 와 같은 규칙·문장)
describe('apiPageSizeError', () => {
  const offset = (pageSize: unknown) => ({ type: 'OFFSET', pageSize });

  it('범위 안의 정수와 경계값은 오류가 없다', () => {
    expect(apiPageSizeError(offset(1))).toBeUndefined();
    expect(apiPageSizeError(offset(100))).toBeUndefined();
    expect(apiPageSizeError(offset(10_000))).toBeUndefined();
  });

  it('0 이하·상한 초과·소수·숫자 아님은 범위 문구를 낸다', () => {
    for (const bad of [-5, 0, 10_001, 2.5, 'abc', Number.NaN]) {
      expect(apiPageSizeError(offset(bad))).toBe(API_PAGE_SIZE_MESSAGE);
    }
  });

  it('OFFSET 이 아니거나 페이지 크기가 비어 있으면 검사하지 않는다', () => {
    expect(apiPageSizeError({ type: 'NONE', pageSize: -5 })).toBeUndefined();
    expect(apiPageSizeError(offset(undefined))).toBeUndefined();
    expect(apiPageSizeError(undefined)).toBeUndefined();
  });
});

// WD-359 — 헤더·쿼리 파라미터 행 검증
describe('validateKvRows', () => {
  const kv = (key: string, value: string) => ({ key, value });

  it('정상 행·비어 있는 새 행(이름·값 모두 빈)은 오류가 없다', () => {
    expect(validateKvRows('queryParams', [kv('a', '1'), kv('b', ''), kv('', '')])).toEqual([]);
    expect(validateKvRows('queryParams', undefined)).toEqual([]);
  });

  it('이름은 비고 값만 있는 행은 이름 입력을 안내한다', () => {
    expect(validateKvRows('queryParams', [kv('a', '1'), kv(' ', 'orphan')])).toEqual([
      { field: kvRowField('queryParams', 1), message: '파라미터명을 입력하세요' },
    ]);
    expect(validateKvRows('headers', [kv('', 'v')])).toEqual([
      { field: kvRowField('headers', 0), message: '헤더명을 입력하세요' },
    ]);
  });

  it('같은 이름은 뒤에 나온 행에 안내한다', () => {
    expect(validateKvRows('queryParams', [kv('tag', 'fire'), kv('tag', 'rescue')])).toEqual([
      {
        field: kvRowField('queryParams', 1),
        message: '같은 이름의 파라미터가 있습니다 — 하나만 보낼 수 있습니다: tag',
      },
    ]);
  });

  it('쿼리 파라미터 이름은 대소문자를 구분하고 헤더 이름은 구분하지 않는다', () => {
    expect(validateKvRows('queryParams', [kv('Tag', '1'), kv('tag', '2')])).toEqual([]);
    expect(validateKvRows('headers', [kv('X-Token', '1'), kv('x-token', '2')])).toHaveLength(1);
  });
});

describe('stripKvRows', () => {
  it('화면 전용 행 목록 키만 빼고 나머지 설정은 그대로 둔다', () => {
    expect(
      stripKvRows({ path: '/a', queryParams: { a: '1' }, queryParamRows: [{ key: 'a', value: '1' }], headerRows: [] }),
    ).toEqual({ path: '/a', queryParams: { a: '1' } });
    expect(stripKvRows(undefined)).toBeUndefined();
  });
});
