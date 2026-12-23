import { describe, expect, it } from 'vitest';

import { createColumn } from '../../e2e/factories/dataset.factory';
import { applyColumnOrder } from './column-order';

describe('applyColumnOrder (WD-1789)', () => {
  const columns = [1, 2, 3].map((id) => createColumn({ id, columnOrder: id - 1 }));
  const result = (ids: number[]) => applyColumnOrder(columns, ids).map((c) => [c.id, c.columnOrder]);

  it('ids 순서로 늘어놓고 columnOrder 를 새 자리로 맞춘다', () => {
    expect(result([3, 1, 2])).toEqual([[3, 0], [1, 1], [2, 2]]);
  });

  it('ids 에 없는 필드는 뒤에 남기고, 없는 필드를 가리키는 id 는 무시한다', () => {
    expect(result([3, 99, 2])).toEqual([[3, 0], [2, 1], [1, 2]]);
  });
});
