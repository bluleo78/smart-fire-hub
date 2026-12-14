import { createChart, createDashboard, createQueryResult, createWidget } from '../../factories/analytics.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * WD-195 — 볼 수 없는 차트의 위젯: 자리(위치·크기)가 남는지.
 * 안내 문구·조회 없음·삭제 동작은 vitest(DashboardEditorPage.widgets.test.tsx)로 옮겼다 — 여기는 칸의 화면 위치(boundingBox)만 본다.
 */
test.describe('대시보드 위젯 — 볼 수 없는 차트 자리 (WD-195)', { tag: '@layout' }, () => {
  test('볼 수 없는 위젯이 정상 위젯 오른쪽 같은 줄에 자리를 유지한다', async ({ authenticatedPage: page }) => {
    const hidden = createWidget({
      id: 3,
      chartId: 7,
      chartName: null,
      chartType: null,
      accessible: false,
      positionX: 6,
      width: 6,
      height: 4,
    });
    const ok = createWidget({ id: 2, chartId: 2, chartName: '출동 건수', positionX: 0, width: 6, height: 4 });
    const okChart = createChart({ id: 2, name: '출동 건수', config: { xAxis: 'm', yAxis: ['v'] } });
    await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', createDashboard({ id: 1, isShared: true, widgets: [ok, hidden] }));
    await mockApi(page, 'GET', '/api/v1/analytics/charts/2', okChart);
    await mockApi(page, 'GET', '/api/v1/analytics/charts/2/data', {
      chart: okChart,
      queryResult: createQueryResult({ columns: ['m', 'v'], rows: [{ m: '1월', v: 3 }], totalRows: 1 }),
      exportAllowed: true,
    });
    await mockApi(page, 'GET', '/api/v1/analytics/charts', { content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 });

    await page.goto('/analytics/dashboards/1');
    const hiddenCard = page.locator('[data-slot="card"]').filter({ has: page.getByTestId('widget-inaccessible') });
    await expect(hiddenCard).toBeVisible();
    const okCard = page.locator('[data-slot="card"]').filter({ hasText: '출동 건수' });
    await expect(okCard).toBeVisible();

    // 자리 유지 — 볼 수 없는 위젯(positionX=6)이 정상 위젯(positionX=0) 오른쪽 같은 줄에 있다
    const okBox = await okCard.boundingBox();
    const hiddenBox = await hiddenCard.boundingBox();
    expect(okBox && hiddenBox).toBeTruthy();
    expect(hiddenBox!.x).toBeGreaterThan(okBox!.x + okBox!.width / 2);
    expect(Math.abs(hiddenBox!.y - okBox!.y)).toBeLessThan(5);
  });
});
