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

/**
 * 고른 차트의 범례 글자는 시리즈 색이 아니라 --foreground 다
 *
 * 미리보기는 useDeferredValue 로 늦게 바뀌어(WD-1359) 타입을 고른 직후에는 이전 차트의 범례가 잠깐 남고,
 * 그 사이 잡은 요소는 화면에서 떨어지면 계산값이 빈 문자열이 된다(WD-1866). 그래서 그림과 같은 커밋에서 이름이
 * 바뀌는 figure 안에서만 범례를 찾고, 요소를 다시 찾아 가며 재시도하는 toHaveCSS 로 색을 비교한다.
 */
async function expectForegroundLegendText(page: Page, chartLabel: string) {
  // --foreground 의 계산값은 임시 span 에 칠해 잰다
  const foreground = await page.evaluate(() => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--foreground)';
    document.body.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  const legendText = page
    .getByRole('figure', { name: new RegExp(`^${chartLabel}`) })
    .locator('.recharts-legend-item-text')
    .first();
  await expect(legendText).toHaveCSS('color', foreground);
}

test.describe('차트 범례 글자색 (WD-414)', { tag: '@layout' }, () => {
  // 레이더는 계열이 둘 이상일 때만 범례를 그려 자동 설정에 따라 달라지므로 뺀다 — 같은 Legend 기본 렌더러를 쓴다
  // button 은 타입 버튼 이름, chartLabel 은 미리보기 figure 이름의 앞머리 — 선 차트만 서로 다르다
  const types = [
    { button: '막대 차트', chartLabel: '막대 차트' },
    { button: '선 차트', chartLabel: '꺾은선 차트' },
    { button: '영역 차트', chartLabel: '영역 차트' },
    { button: '파이 차트', chartLabel: '파이 차트' },
    { button: '산점도', chartLabel: '산점도' },
  ];
  for (const { button, chartLabel } of types) {
    test(`${button} 범례 글자는 본문색이다`, async ({ authenticatedPage: page }) => {
      await runQuery(page);
      await page.getByRole('button', { name: button, exact: true }).click();
      await expectForegroundLegendText(page, chartLabel);
    });
  }
});
