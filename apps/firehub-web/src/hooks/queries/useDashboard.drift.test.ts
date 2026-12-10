import { describe, expect, it } from 'vitest';

import type { ActivityFeedResponse } from '../../types/dashboard';
import { hasActivityFeedDrift } from './useDashboard';

/** 시험용 응답 — items 는 판정에 쓰이지 않으므로 비운다. version 이 undefined 면 옛 서버(listVersion 없음) (WD-1391) */
function resp(total: number, version?: string): ActivityFeedResponse {
  return { items: [], totalCount: total, hasMore: false, listVersion: version };
}

describe('hasActivityFeedDrift (WD-1312/WD-1391)', () => {
  it('총 건수·목록 버전이 모두 같으면 드리프트가 아니다', () => {
    expect(hasActivityFeedDrift([resp(25, 'a'), resp(25, 'a')])).toBe(false);
  });

  it('총 건수가 같아도 목록 버전이 다르면 드리프트다', () => {
    expect(hasActivityFeedDrift([resp(25, 'a'), resp(25, 'b')])).toBe(true);
  });

  it('목록 버전이 같아도 총 건수가 다르면 드리프트다 (WD-1312 유지)', () => {
    expect(hasActivityFeedDrift([resp(25, 'a'), resp(26, 'a')])).toBe(true);
  });

  it('첫 쪽에 목록 버전이 없으면 총 건수로만 판정한다', () => {
    expect(hasActivityFeedDrift([resp(25), resp(25, 'b')])).toBe(false);
  });

  it('둘째 쪽에 목록 버전이 없으면 총 건수로만 판정한다', () => {
    expect(hasActivityFeedDrift([resp(25, 'a'), resp(25)])).toBe(false);
  });

  it('둘 다 목록 버전이 없으면 총 건수로만 판정한다', () => {
    expect(hasActivityFeedDrift([resp(25), resp(25)])).toBe(false);
  });

  it('한 쪽뿐이면 드리프트가 아니다', () => {
    expect(hasActivityFeedDrift([resp(25, 'a')])).toBe(false);
  });
});
