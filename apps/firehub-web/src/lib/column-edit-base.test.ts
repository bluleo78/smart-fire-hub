import { describe, expect, it } from 'vitest';

import type { ColumnEditBase } from '../types/dataset';
import { savedColumnChanges } from './column-edit-base';

const seen: ColumnEditBase = {
  columnName: 'memo',
  displayName: null,
  dataType: 'VARCHAR',
  maxLength: 100,
  isNullable: true,
  isIndexed: false,
  description: '처음 설명',
};

describe('savedColumnChanges — 저장이 바꾼 칸 (WD-1953)', () => {
  it('본 값과 같은 칸과 싣지 않은 칸은 빼고, 빈 글과 false 로 바꾼 칸은 남긴다', () => {
    expect(
      savedColumnChanges({
        columnName: 'memo',
        displayName: '',
        maxLength: undefined,
        isNullable: false,
        description: '',
        expected: seen,
      }),
    ).toEqual({ isNullable: false, description: '' });
  });

  it('VARCHAR 가 아닌 타입으로 바꾸면 길이도 비운 것이다 — 서버가 지운다', () => {
    expect(savedColumnChanges({ dataType: 'TEXT', expected: seen })).toEqual({ dataType: 'TEXT', maxLength: null });
  });

  it('기준 없는 덮어쓰기는 보낸 칸이 모두 바꾼 칸이다', () => {
    expect(savedColumnChanges({ columnName: 'memo', isIndexed: false })).toEqual({ columnName: 'memo', isIndexed: false });
  });
});
