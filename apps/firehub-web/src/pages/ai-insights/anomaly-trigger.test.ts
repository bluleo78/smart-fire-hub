import { describe, expect, it } from 'vitest';

import { isAnomalyTrigger } from './anomaly-trigger';

describe('isAnomalyTrigger (WD-1470)', () => {
  it('ANOMALY·BOTH 만 이상 탐지 폴러 대상이다', () => {
    expect(isAnomalyTrigger('ANOMALY')).toBe(true);
    expect(isAnomalyTrigger('BOTH')).toBe(true);
  });

  it('SCHEDULE·null·undefined·빈 문자열은 대상이 아니다', () => {
    expect(isAnomalyTrigger('SCHEDULE')).toBe(false);
    expect(isAnomalyTrigger(null)).toBe(false);
    expect(isAnomalyTrigger(undefined)).toBe(false);
    expect(isAnomalyTrigger('')).toBe(false);
  });
});
