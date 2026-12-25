import type { ColumnEditBase, DatasetColumnResponse, UpdateColumnRequest } from '../types/dataset';
import { isSameFormValue } from './form-equality';

/**
 * 필드에서 충돌 비교 기준 7칸만 뽑는다 (WD-1953). 저장했지만 재조회 전이라 아직 옛 값인 칸은 저장한 값(awaitingRefetch)이 기준이다 —
 * 옛 값이면 내 저장과 충돌한다.
 */
export const toColumnEditBase = (column: DatasetColumnResponse): ColumnEditBase => ({
  columnName: column.columnName,
  displayName: column.displayName,
  dataType: column.dataType,
  maxLength: column.maxLength,
  isNullable: column.isNullable,
  isIndexed: column.isIndexed,
  description: column.description,
  ...column.awaitingRefetch,
});

/**
 * 저장이 실제로 바꾼 칸과 그 값 (WD-1953). 편집 기준에는 이것만 반영한다 — 필드 창은 고치지 않은 칸도 함께 보내므로, 통째로 반영하면
 * 다른 창·칸에서 고치던 중 남이 바꾼 값까지 「본 값」이 되어 알림 없이 덮는다. 기준 없는 덮어쓰기는 보낸 칸이 모두 바꾼 칸이다.
 */
export function savedColumnChanges({ expected, ...sent }: UpdateColumnRequest): Partial<ColumnEditBase> {
  // 기본 키는 비교하지 않는 칸이다
  const changes = { ...sent, isPrimaryKey: undefined } as Partial<ColumnEditBase>;
  for (const key of Object.keys(changes) as (keyof ColumnEditBase)[]) {
    if (changes[key] === undefined || (expected && isSameFormValue(changes[key], expected[key]))) delete changes[key];
  }
  // VARCHAR 가 아닌 타입으로 바꾸면 서버가 길이를 지운다
  return changes.dataType && changes.dataType !== 'VARCHAR' ? { ...changes, maxLength: null } : changes;
}
