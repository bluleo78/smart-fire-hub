import { isSystemColumn } from '@/lib/validations/dataset';

import { isEmptyValue } from './numeric-columns';

/** 셋이 모두 있으면 데이터셋 행을 그대로 읽은 결과(SELECT *)로 본다 — 하나만 보면 쿼리가 직접 고른 컬럼과 가를 수 없다 */
const RAW_ROW_MARKERS = ['id', 'import_id', 'created_at'];

/**
 * 자동 추천·기본 축에 쓸 수 있는 후보 컬럼을 원래 순서대로 고른다(WD-1955).
 *
 * 값이 모두 빈 컬럼이나 적재용 시스템 컬럼을 축으로 잡으면 뜻 없는 차트가 나오기 때문이다.
 * - 시스템 컬럼은 데이터셋 행을 그대로 읽은 결과일 때만 뺀다. `SELECT import_id, COUNT(*)` 처럼 쿼리가 직접 고른
 *   시스템 컬럼은 사용자가 보려는 값이라 남긴다.
 * - 빈 컬럼은 전체 행을 보고 판정한다(뒤쪽 행에만 값이 있는 컬럼을 잃지 않게). 모두 비었거나 행이 없으면
 *   고를 근거가 없으므로 빼지 않는다 — 그래야 기본 축이 시스템 컬럼으로 밀리지 않는다.
 */
export function chartAxisCandidates(columns: string[], rows: Record<string, unknown>[]): string[] {
  const lowerColumns = columns.map((col) => col.toLowerCase());
  const isRawDatasetRows = RAW_ROW_MARKERS.every((name) => lowerColumns.includes(name));

  const userColumns = isRawDatasetRows ? columns.filter((col) => !isSystemColumn(col)) : columns;
  const filledColumns = userColumns.filter((col) => rows.some((row) => !isEmptyValue(row[col])));
  return filledColumns.length > 0 ? filledColumns : userColumns;
}
