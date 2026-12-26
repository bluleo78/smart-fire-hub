import { describe, expect, it } from 'vitest';

import {
  addColumnSchema,
  COLUMN_NAME_DUPLICATE_MESSAGE,
  COLUMN_NAME_MAX_MESSAGE,
  columnNameLengthError,
  createDatasetSchema,
  FIELD_NAME_DUPLICATE_MESSAGE,
  FIELD_NAME_MESSAGES,
  findDuplicateColumnIndexes,
  makeCreateDatasetSchema,
  makeDatasetColumnSchema,
  makeUpdateColumnSchema,
  MAX_COLUMN_NAME_LENGTH,
  MAX_TABLE_NAME_LENGTH,
  RESERVED_COLUMN_NAME_MESSAGE,
  reservedColumnNameError,
  updateColumnSchema,
  updateDatasetSchema,
} from './dataset';

/**
 * 테이블명·컬럼명 길이 상한 (WD-95) — 백엔드 DataTableService 의 상한(56/63)과 같은지, 경계에서 정확히 갈리는지 고정한다.
 */

/** prefix 뒤를 'x' 로 채워 정확히 length 자인 이름을 만든다. */
const nameOf = (prefix: string, length: number) => prefix + 'x'.repeat(length - prefix.length);

const column = (columnName: string) => ({
  columnName,
  displayName: '',
  dataType: 'TEXT' as const,
  isNullable: true,
  isIndexed: false,
  isPrimaryKey: false,
  description: '',
});

const dataset = (tableName: string, columnName = 'col1') => ({
  name: '데이터셋',
  tableName,
  description: '',
  storageType: 'TABLE' as const,
  originType: 'SOURCE' as const,
  columns: [column(columnName)],
});

/** 실패 시 해당 경로의 첫 메시지를 꺼낸다. */
const messageAt = (
  result: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } },
  key: string,
) => result.error?.issues.find((i) => i.path.includes(key))?.message;

describe('데이터셋 이름 길이 상한 (WD-95)', () => {
  it('백엔드와 같은 상한 값이다', () => {
    expect(MAX_TABLE_NAME_LENGTH).toBe(56);
    expect(MAX_COLUMN_NAME_LENGTH).toBe(63);
  });

  it('테이블명 56자는 통과, 57자는 거부된다', () => {
    expect(createDatasetSchema.safeParse(dataset(nameOf('t_', 56))).success).toBe(true);
    const r = createDatasetSchema.safeParse(dataset(nameOf('t_', 57)));
    expect(r.success).toBe(false);
    expect(messageAt(r, 'tableName')).toBe('테이블명은 56자 이하여야 합니다');
  });

  it('생성 폼 컬럼명 63자는 통과, 64자는 거부된다', () => {
    expect(createDatasetSchema.safeParse(dataset('t1', nameOf('c_', 63))).success).toBe(true);
    const r = createDatasetSchema.safeParse(dataset('t1', nameOf('c_', 64)));
    expect(r.success).toBe(false);
    expect(messageAt(r, 'columnName')).toBe('컬럼명은 63자 이하여야 합니다');
  });

  it('컬럼 추가·수정 스키마도 63자 경계를 따른다', () => {
    expect(addColumnSchema.safeParse(column(nameOf('c_', 63))).success).toBe(true);
    expect(addColumnSchema.safeParse(column(nameOf('c_', 64))).success).toBe(false);
    expect(updateColumnSchema.safeParse(column(nameOf('c_', 63))).success).toBe(true);
    const r = updateColumnSchema.safeParse(column(nameOf('c_', 64)));
    expect(r.success).toBe(false);
    expect(messageAt(r, 'columnName')).toBe('컬럼명은 63자 이하여야 합니다');
  });

  it('필드 대화상자 스키마는 빈 값·길이 초과를 「필드명」으로 안내한다', () => {
    const schemas = [
      makeDatasetColumnSchema(undefined, FIELD_NAME_MESSAGES),
      makeUpdateColumnSchema(undefined, { nameMessages: FIELD_NAME_MESSAGES }),
    ];
    for (const schema of schemas) {
      expect(messageAt(schema.safeParse(column('')), 'columnName')).toBe('필드명을 입력하세요');
      expect(messageAt(schema.safeParse(column(nameOf('c_', 64))), 'columnName')).toBe('필드명은 63자 이하여야 합니다');
    }
  });

  it('즉시 반영 입력용 columnNameLengthError 는 63자 경계에서 같은 문구를 돌려준다', () => {
    expect(columnNameLengthError(nameOf('c_', 63))).toBeUndefined();
    expect(columnNameLengthError(nameOf('c_', 64))).toBe(COLUMN_NAME_MAX_MESSAGE);
    expect(COLUMN_NAME_MAX_MESSAGE).toBe('컬럼명은 63자 이하여야 합니다');
  });
});

/**
 * 생성 폼 필드 목록의 이름 중복 (WD-99) — 서버의 영어 「duplicate entry」 대신 뒤에 나온 칸에 한국어 안내가 뜨고 제출이 막혀야 한다.
 */
describe('생성 폼 컬럼명 중복 (WD-99)', () => {
  const withColumns = (...names: string[]) => ({
    ...dataset('t1'),
    columns: names.map((n) => column(n)),
  });

  /** columns.<index>.columnName 경로의 메시지 목록. */
  const columnNameIssues = (names: string[]) => {
    const r = createDatasetSchema.safeParse(withColumns(...names));
    return (r.error?.issues ?? [])
      .filter((i) => i.path[0] === 'columns' && i.path[2] === 'columnName')
      .map((i) => ({ index: i.path[1], message: i.message }));
  };

  it('같은 이름이 둘이면 뒤에 나온 칸에만 안내하고 실패한다', () => {
    expect(createDatasetSchema.safeParse(withColumns('code', 'code')).success).toBe(false);
    expect(columnNameIssues(['code', 'code'])).toEqual([
      { index: 1, message: COLUMN_NAME_DUPLICATE_MESSAGE },
    ]);
  });

  it('셋 이상 겹치면 첫 칸을 뺀 나머지 모두에 안내한다', () => {
    expect(columnNameIssues(['code', 'name', 'code', 'code'])).toEqual([
      { index: 2, message: COLUMN_NAME_DUPLICATE_MESSAGE },
      { index: 3, message: COLUMN_NAME_DUPLICATE_MESSAGE },
    ]);
  });

  it('서로 다른 이름은 통과한다', () => {
    expect(createDatasetSchema.safeParse(withColumns('code', 'name')).success).toBe(true);
  });

  it('빈 이름끼리는 중복으로 세지 않는다(입력 필요 안내만)', () => {
    expect(findDuplicateColumnIndexes(['', ''])).toEqual([]);
    const messages = columnNameIssues(['', '']).map((i) => i.message);
    expect(messages).not.toContain(COLUMN_NAME_DUPLICATE_MESSAGE);
  });
});

describe('이름 안내 문구·예약어 (WD-99)', () => {
  it('중복 문구는 화면 라벨을 따른다(생성=컬럼명, 다이얼로그=필드명)', () => {
    expect(COLUMN_NAME_DUPLICATE_MESSAGE).toBe('이미 있는 컬럼명입니다');
    expect(FIELD_NAME_DUPLICATE_MESSAGE).toBe('이미 있는 필드명입니다');
  });

  it('시스템 예약어(백엔드 SYSTEM_COLUMNS 와 같은 4개)는 대소문자 없이 예약어 안내를 돌려준다', () => {
    for (const name of ['id', 'import_id', 'created_at', '_updated_at', 'ID']) {
      expect(reservedColumnNameError(name)).toBe(RESERVED_COLUMN_NAME_MESSAGE);
    }
    expect(reservedColumnNameError('user_id')).toBeUndefined();
  });

  it('예약어는 중복으로 세지 않아 예약어 안내가 중복 안내에 가려지지 않는다', () => {
    expect(findDuplicateColumnIndexes(['id', 'id', 'code', 'code'])).toEqual([3]);
  });
});

/**
 * 이름·설명 길이 한도 메시지 (WD-360) — 메시지 없는 max() 는 zod 영어 기본 문구를 화면에 그대로 낸다.
 */
describe('길이 한도 메시지는 한국어다 (WD-360)', () => {
  it('데이터셋 이름 100자 초과는 한국어로 안내한다', () => {
    const r = createDatasetSchema.safeParse({ name: '가'.repeat(101), tableName: 'ok_table', columns: [] });
    const msgs = r.success ? [] : r.error.issues.filter((i) => i.path[0] === 'name').map((i) => i.message);
    expect(msgs).toContain('이름은 100자 이하여야 합니다');
  });
});

/**
 * 공백만 넣은 이름 (WD-502) — trim 없이 길이만 보면 통과해 서버 400 영어 토스트로 이어졌다.
 */
describe('데이터셋 이름은 앞뒤 공백을 빼고 검사한다 (WD-502)', () => {
  const nameMessages = (r: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) =>
    r.success ? [] : r.error!.issues.filter((i) => i.path[0] === 'name').map((i) => i.message);

  it('만들기: 공백만 있는 이름은 한국어 안내로 거절한다', () => {
    const r = createDatasetSchema.safeParse({ name: '   ', tableName: 'ok_table', storageType: 'TABLE', originType: 'SOURCE', columns: [] });
    expect(nameMessages(r)).toContain('데이터셋 이름을 입력하세요');
  });

  it('정보 수정: 공백만 있는 이름은 한국어 안내로 거절한다', () => {
    const r = updateDatasetSchema.safeParse({ name: '   ' });
    expect(nameMessages(r)).toContain('데이터셋 이름을 입력하세요');
  });

  // (WD-2067) 폭 없는 공백(U+200B)은 trim 이 걷지 못해 서버 400 까지 갔다
  it('만들기: 보이지 않는 글자만 있는 이름은 거절한다', () => {
    const r = createDatasetSchema.safeParse({ name: '\u200B', tableName: 'ok_table', storageType: 'TABLE', originType: 'SOURCE', columns: [] });
    expect(nameMessages(r)).toContain('데이터셋 이름을 입력하세요');
  });

  it('정보 수정: 보이지 않는 글자만 있는 이름은 거절한다', () => {
    const r = updateDatasetSchema.safeParse({ name: '\u200B' });
    expect(nameMessages(r)).toContain('데이터셋 이름을 입력하세요');
  });

  it('보이는 글자가 섞인 이름은 값을 바꾸지 않고 받는다 (WD-2067)', () => {
    const r = updateDatasetSchema.safeParse({ name: '\u200B매출' });
    expect(r.success && r.data.name).toBe('\u200B매출');
  });

  it('앞뒤 공백은 잘라서 넘긴다', () => {
    const r = updateDatasetSchema.safeParse({ name: '  매출 데이터  ' });
    expect(r.success && r.data.name).toBe('매출 데이터');
  });
});

describe('VARCHAR 길이 상한은 저장소 값을 받는다 (WD-636)', () => {
  const varchar = (maxLength: number) => ({
    columnName: 'title',
    dataType: 'VARCHAR' as const,
    maxLength,
    isNullable: true,
    isIndexed: false,
    isPrimaryKey: false,
  });
  const messages = (r: { success: boolean; error?: { issues: { message: string }[] } }) =>
    r.success ? [] : (r.error?.issues ?? []).map((i) => i.message);

  it('기본 상한은 PG 10000 이다', () => {
    expect(addColumnSchema.safeParse(varchar(10000)).success).toBe(true);
    expect(messages(addColumnSchema.safeParse(varchar(10001)))).toContain('최대 10000');
  });

  it('Tibero 상한 4000 — 추가·수정·생성 스키마 모두 4001 을 「최대 4000」으로 막는다', () => {
    expect(makeDatasetColumnSchema(4000).safeParse(varchar(4000)).success).toBe(true);
    expect(messages(makeDatasetColumnSchema(4000).safeParse(varchar(4001)))).toContain('최대 4000');
    expect(messages(makeUpdateColumnSchema(4000).safeParse(varchar(4001)))).toContain('최대 4000');
    const created = makeCreateDatasetSchema(4000).safeParse({
      name: '이름',
      tableName: 'tbl',
      storageType: 'TABLE',
      originType: 'SOURCE',
      columns: [varchar(5000)],
    });
    expect(messages(created)).toContain('최대 4000');
  });
});

describe('필드 수정 스키마는 컬럼 정의와 같은 바탕이다 (WD-636)', () => {
  const base = { columnName: 'title', dataType: 'TEXT' as const, isNullable: true, isIndexed: false };

  it('기본 키는 수정에서만 생략할 수 있다', () => {
    expect(makeUpdateColumnSchema().safeParse(base).success).toBe(true);
    expect(makeDatasetColumnSchema().safeParse(base).success).toBe(false);
  });

  it('컬럼 간 규칙(VARCHAR 길이 필수·기본 키 NOT NULL)은 수정에도 그대로 적용된다', () => {
    const r1 = makeUpdateColumnSchema().safeParse({ ...base, dataType: 'VARCHAR', maxLength: null });
    expect(r1.success ? [] : r1.error.issues.map((i) => i.message)).toContain('VARCHAR 타입은 길이를 입력해야 합니다');
    const r2 = makeUpdateColumnSchema().safeParse({ ...base, isPrimaryKey: true, isNullable: true });
    expect(r2.success ? [] : r2.error.issues.map((i) => i.message)).toContain('기본 키 컬럼은 NULL을 허용할 수 없습니다');
  });

  // (WD-1923) 숫자 칸을 비우면 폼 값이 NaN 이다 — zod 기본 영어 문구 대신 길이 필수 안내 하나만 나와야 한다
  it('VARCHAR 길이가 빈 칸(NaN)이면 길이 필수 안내만 낸다', () => {
    for (const schema of [makeUpdateColumnSchema(), makeDatasetColumnSchema()]) {
      const r = schema.safeParse({ ...base, isPrimaryKey: false, dataType: 'VARCHAR', maxLength: NaN });
      expect(r.success ? [] : r.error.issues.map((i) => i.message)).toEqual(['VARCHAR 타입은 길이를 입력해야 합니다']);
    }
  });

  // (WD-1923) 길이 칸이 잠긴 수정은 길이를 고칠 수 없으므로 길이를 요구하지 않는다
  it('길이가 잠긴 수정은 길이 없는 VARCHAR 를 통과시키고 다른 규칙은 그대로 본다', () => {
    const locked = makeUpdateColumnSchema(undefined, { lengthLocked: true });
    expect(locked.safeParse({ ...base, dataType: 'VARCHAR' }).success).toBe(true);
    expect(locked.safeParse({ ...base, dataType: 'VARCHAR', isPrimaryKey: true }).success).toBe(false);
  });
});

