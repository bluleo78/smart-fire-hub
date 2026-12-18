import { describe, expect, it } from 'vitest';

import { defaultPortFor } from './data-store-labels';

describe('defaultPortFor', () => {
  it('백엔드별 기본 포트를 문자열로 돌려준다 (WD-1514)', () => {
    expect(defaultPortFor('MYSQL')).toBe('3306');
    expect(defaultPortFor('TIBERO')).toBe('8629');
  });
});
