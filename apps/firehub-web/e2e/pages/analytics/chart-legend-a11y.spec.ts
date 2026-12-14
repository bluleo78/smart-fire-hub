/**
 * 차트 범례 글자색 E2E (WD-414, #375) — CSS 계산값만 남은 시험
 *
 * 범례 아이콘 이름이 「[object Object] legend icon」이 아니라 계열 이름으로 읽히는지는 vitest 로 옮겼다(WD-1437 —
 * src/pages/analytics/chartTypes.test.tsx). 여기에는 글자색이 본문 전경색(--foreground)으로 계산되는지만 남는다 —
 * 스타일시트가 없는 happy-dom 은 계산된 색을 줄 수 없다(@layout).
 */

import type { Page } from '@playwright/test';

import { createQueryResult } from '../../factories/analytics.factory';
import { setupNewChartBuilderMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/** 숫자 두 계열(amount·cnt)을 가진 쿼리를 실행해 미리보기를 그린다 */
async function runQuery(page: Page) {
  await setupNewChartBuilderMocks(page);
  await mockApi(
    page,
    'POST',
    '/api/v1/analytics/queries/1/execute',
    createQueryResult({
      columns: ['region', 'amount', 'cnt'],
      rows: [
        { region: '서울', amount: 10, cnt: 3 },
        { region: '부산', amount: 20, cnt: 5 },
      ],
      totalRows: 2,
    }),
  );
  await page.goto('/analytics/charts/new');
  await page.getByRole('combobox').first().click();
  await page.getByRole('option', { name: '저장 쿼리 1' }).click();
  await page.getByRole('button', { name: '쿼리 실행' }).click();
  await expect(page.getByText('3개 컬럼, 2개 행 로드됨')).toBeVisible();
}

/** 범례 글자는 시리즈 색이 아니라 --foreground 다 */
async function expectForegroundLegendText(page: Page) {
  const legend = page.locator('.recharts-legend-wrapper');
  await expect(legend.locator('.recharts-legend-item-text').first()).toBeAttached();
  const [textColor, foreground] = await legend
    .locator('.recharts-legend-item-text')
    .first()
    .evaluate((el) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--foreground)';
      document.body.appendChild(probe);
      const fg = getComputedStyle(probe).color;
      probe.remove();
      return [getComputedStyle(el).color, fg];
    });
  expect(textColor).toBe(foreground);
}

test.describe('차트 범례 글자색 (WD-414)', { tag: '@layout' }, () => {
  // 레이더는 계열이 둘 이상일 때만 범례를 그려 자동 설정에 따라 달라지므로 뺀다 — 같은 Legend 기본 렌더러를 쓴다
  for (const type of ['막대 차트', '선 차트', '영역 차트', '파이 차트', '산점도']) {
    test(`${type} 범례 글자는 본문색이다`, async ({ authenticatedPage: page }) => {
      await runQuery(page);
      await page.getByRole('button', { name: type, exact: true }).click();
      await expectForegroundLegendText(page);
    });
  }
});
