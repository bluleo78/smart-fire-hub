/** 「지금 그 작업의 상세에 있는가」 판정 — 늦게 온 삭제 결과의 알림·이동이 이 판정에 달려 있다 (WD-1895) */
import { afterEach, describe, expect, it } from 'vitest';

import { isAtJob } from './job-tab-nav';

describe('isAtJob (WD-1895)', () => {
  afterEach(() => window.history.replaceState({}, '', '/'));

  it.each(['/ai-insights/jobs/7', '/ai-insights/jobs/7/', '/ai-insights/jobs/7?tab=executions'])(
    '%s 는 작업 7 의 상세다',
    (url) => {
      window.history.replaceState({}, '', url);

      expect(isAtJob(7)).toBe(true);
    },
  );

  it.each([
    '/ai-insights/jobs/70',
    '/ai-insights/jobs',
    '/ai-insights/jobs/new',
    '/ai-insights/jobs/7/executions/3',
  ])('%s 는 작업 7 의 상세가 아니다', (url) => {
    window.history.replaceState({}, '', url);

    expect(isAtJob(7)).toBe(false);
  });
});
