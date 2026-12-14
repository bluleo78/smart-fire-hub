/**
 * 차트 접근 이름·값 대체 표 — 레이아웃만 남은 E2E (WD-826)
 *
 * figure 이름·값 표·숨긴 그림의 Tab 정지점 없음·안내문 노출·히스토그램/파이/산점도 값 표는 vitest 로 옮겼다(WD-1437 —
 * src/pages/analytics/chartTypes.test.tsx, src/components/analytics/ChartWidgetDisplay.test.tsx).
 * 여기에는 figure 로 감싸도 미리보기 레이아웃(높이)이 유지되는지만 남는다(@layout).
 */

import { createQueryResult } from '../../factories/analytics.factory';
import { setupNewChartBuilderMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

const RESULT = createQueryResult({
  columns: ['region', 'amount'],
  rows: [
    { region: '서울', amount: 10 },
    { region: '부산', amount: 20 },
  ],
  totalRows: 2,
});

test.describe('차트 접근 이름·값 대체 표 (WD-826)', { tag: '@layout' }, () => {
  test('차트 편집 미리보기가 이름 있는 figure 로 감싸도 레이아웃이 유지된다', async ({ authenticatedPage: page }) => {
    await setupNewChartBuilderMocks(page);
    await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', RESULT);
    await page.goto('/analytics/charts/new');
    await page.getByRole('combobox').first().click();
    await page.getByRole('option', { name: '저장 쿼리 1' }).click();
    await page.getByRole('button', { name: '쿼리 실행' }).click();
    await expect(page.getByText('2개 컬럼, 2개 행 로드됨')).toBeVisible();
    // 실행하면 차트 종류가 자동 추천되므로 막대로 고정한다. 저장 전 새 차트는 이름이 없어 축 정보 자동 이름을 쓴다.
    await page.getByRole('button', { name: '막대 차트', exact: true }).click();

    const figure = page.getByRole('figure', { name: '막대 차트: region별 amount' });
    await expect(figure).toBeVisible();
    const box = await figure.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThan(100);
  });
});
