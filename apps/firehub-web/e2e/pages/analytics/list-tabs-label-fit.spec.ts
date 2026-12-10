import type { Page } from '@playwright/test';

import {
  mockAnalyticsAdminPermissions,
  setupChartListMocks,
  setupDashboardListMocks,
  setupQueryListMocks,
} from '../../fixtures/analytics.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 목록 페이지 탭 라벨 폭 회귀 (WD-1356)
 * - 공용 TabsTrigger 가 flex-1(basis 0)이라 w-fit 목록 폭을 균등 분할해 긴 라벨이 칸 밖으로 넘쳤다.
 * - 각 탭의 글자 오른쪽 끝이 버튼 오른쪽 끝을 넘지 않는지 실제 레이아웃으로 측정한다.
 */
async function measureTabs(page: Page) {
  // 웹폰트가 늦게 붙으면 글자 폭이 바뀌므로 폰트 적용 뒤에 잰다(WD-650 과 같은 이유)
  await page.evaluate(() => document.fonts.ready);
  return page.evaluate(() =>
    Array.from(document.querySelectorAll('[role=tab]')).map((tab) => {
      const box = tab.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(tab);
      return { label: (tab.textContent ?? '').trim(), w: box.width, spill: range.getBoundingClientRect().right - box.right };
    }),
  );
}

const CASES = [
  { path: '/analytics/queries', setup: setupQueryListMocks },
  { path: '/analytics/charts', setup: setupChartListMocks },
  { path: '/analytics/dashboards', setup: setupDashboardListMocks },
];

test.describe('목록 탭 라벨이 탭 버튼 안에 들어온다 (WD-1356)', () => {
  for (const { path, setup } of CASES) {
    test(`${path} 의 모든 탭 라벨이 버튼 안에 들어온다`, async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await setup(page);
      // 「워크스페이스 전체」 탭은 analytics:admin 에게만 보인다(WD-199)
      await mockAnalyticsAdminPermissions(page);
      await page.goto(path);
      await expect(page.getByRole('tab', { name: '워크스페이스 전체' })).toBeVisible();

      for (const t of await measureTabs(page)) {
        expect(t.spill, `${t.label} 넘침`).toBeLessThanOrEqual(0.5);
        expect(t.w, `${t.label} 최소 폭`).toBeGreaterThanOrEqual(72);
      }
    });
  }
});
