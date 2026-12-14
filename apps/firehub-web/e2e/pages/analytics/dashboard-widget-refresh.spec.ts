import type { Page, Route } from '@playwright/test';

import type { Dashboard } from '../../../src/types/analytics';
import { createChart, createDashboard, createQueryResult, createWidget } from '../../factories/analytics.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 대시보드 위젯 새로고침 — 기하·전역 설정이 필요한 것만 남은 E2E.
 * 데이터 조회 횟수·새로고침 갱신·실패 안내·다시 시도 잠금·제목 단계는 vitest(DashboardEditorPage.widgets.test.tsx)로 옮겼다.
 */

const chartA = createChart({ id: 1, name: '위젯 A', chartType: 'TABLE', config: { xAxis: '', yAxis: [] } });
const chartB = createChart({ id: 2, name: '위젯 B', chartType: 'TABLE', config: { xAxis: '', yAxis: [] } });

/** 정상 응답 — TABLE 차트이므로 셀 값이 화면에 그대로 보인다 */
const rowsBody = (chart: typeof chartA, cat: string) => ({
  chart,
  queryResult: createQueryResult({ columns: ['cat', 'v'], rows: [{ cat, v: 1 }], totalRows: 1 }),
});

/** 호출 순서별로 다른 응답을 주는 단건 데이터 라우트 — 호출 횟수도 함께 센다 */
async function routeChartData(
  page: Page,
  chartId: number,
  responses: Array<{ status?: number; body: unknown }>,
) {
  const counter = { count: 0 };
  await page.route(
    (url) => url.pathname === `/api/v1/analytics/charts/${chartId}/data`,
    (route: Route) => {
      const res = responses[Math.min(counter.count, responses.length - 1)];
      counter.count += 1;
      return route.fulfill({
        status: res.status ?? 200,
        contentType: 'application/json',
        body: JSON.stringify(res.body),
      });
    },
  );
  return counter;
}

/** 위젯 2개(A·B) 대시보드 공통 모킹. 일괄 엔드포인트는 호출 횟수만 센다(호출되면 안 된다). */
async function setupDashboard(page: Page, overrides?: Partial<Dashboard>) {
  const dashboard = createDashboard({
    id: 1,
    widgets: [
      createWidget({ id: 11, chartId: 1, chartName: '위젯 A', chartType: 'TABLE', width: 6, height: 4 }),
      createWidget({ id: 12, chartId: 2, chartName: '위젯 B', chartType: 'TABLE', positionX: 6, width: 6, height: 4 }),
    ],
    ...overrides,
  });
  const metaCapture = await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', dashboard, { capture: true });
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1', chartA);
  await mockApi(page, 'GET', '/api/v1/analytics/charts/2', chartB);
  await mockApi(page, 'GET', '/api/v1/analytics/charts', createPageResponse([]));
  // 과거 코드가 부르던 일괄 엔드포인트 — 실제 계약 형태로 두되, 호출 횟수를 센다
  const batch = { count: 0 };
  await page.route(
    (url) => url.pathname === '/api/v1/analytics/dashboards/1/data',
    (route: Route) => {
      batch.count += 1;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          dashboard,
          widgetData: [
            { widgetId: 11, chartData: rowsBody(chartA, 'batch-a') },
            { widgetId: 12, chartData: rowsBody(chartB, 'batch-b') },
          ],
        }),
      });
    },
  );
  return { batch, metaCapture };
}

/** 위젯 카드(제목으로 식별) */
const card = (page: Page, name: string) =>
  page.locator('[data-slot="card"]').filter({ has: page.getByText(name, { exact: true }) });


const LIMIT_MESSAGE = '동시에 실행 중인 쿼리가 많습니다 — 실행 중인 쿼리가 끝난 뒤 다시 시도하세요.';
/** 동시 실행 상한 응답(HTTP 429) — api GlobalExceptionHandler 의 CodedApiException 응답 형태 */
const limited = { status: 429, body: { status: 429, code: 'QUERY_CONCURRENCY_LIMIT', message: LIMIT_MESSAGE } };

/** 위젯 새로고침 버튼 크기 (WD-423) — 이름·제목 단계·재조회는 vitest */
test('위젯 새로고침 버튼은 24px 이상이다 (WD-423)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await setupDashboard(page);
  await routeChartData(page, 1, [{ body: rowsBody(chartA, 'a-1') }]);
  await routeChartData(page, 2, [{ body: rowsBody(chartB, 'b-1') }]);
  await page.goto('/analytics/dashboards/1');
  await expect(card(page, '위젯 A').getByText('a-1')).toBeVisible();

  // 누르는 영역이 24×24px 이상이다
  const box = await page.getByRole('button', { name: '위젯 A 새로고침', exact: true }).boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(24);
  expect(box?.height).toBeGreaterThanOrEqual(24);
});

// 예외(@platform): 429 를 자동 재시도하지 않는 규칙은 main.tsx 안에 인라인으로 박힌 QueryClient retry 정책이라 import 하면 앱이 부팅된다(시험 렌더러는 재시도를 꺼 둠).
// 정책만 떼어 내려면 제품 코드를 바꿔야 해 옮기지 않고, 앱의 실제 재시도 정책·실제 네트워크 타이밍으로 도는 E2E 로 남긴다.
test('위젯 단건 조회가 429 면 자동 재시도 없이 그 위젯 안에 상한 문구가 보인다 (WD-686)', { tag: '@platform' }, async ({
  authenticatedPage: page,
}) => {
  await setupDashboard(page);
  await routeChartData(page, 1, [{ body: rowsBody(chartA, 'a-1') }]);
  const b = await routeChartData(page, 2, [limited]);

  await page.goto('/analytics/dashboards/1');
  await expect(card(page, '위젯 B').getByRole('alert')).toContainText(LIMIT_MESSAGE);
  // 429 는 전역 재시도(1회)에서 빠진다 — 첫 조회 한 번뿐. 「재시도가 없다」는 기다릴 신호가 없는 부재 확인이라, 재시도가 났다면 1초(TanStack 기본 지연) 뒤에 올 요청을 보려고 고정 시간(2초)을 둔다
  await page.waitForTimeout(2000);
  await expect(card(page, '위젯 A').getByText('a-1')).toBeVisible();
  expect(b.count).toBe(1);
});

// WD-926: 「다시 시도」 className 의 h-7 이 size="sm"(h-8) 높이를 28px 로 덮어써 클릭 영역이 좁았다(홈 카드 WD-914 와 같은 결함).
// 높이 2칸 위젯에서도 32px 버튼이 안내 상자(overflow-auto — 넘치면 잘리고 스크롤)의 보이는 영역 안에 다 보여야 한다 — 높이를 키운 부작용 확인.
// 카드 전체가 아니라 실제로 잘리는 상자와 비교한다(카드 아래에는 신선도 바가 있어 카드 안이어도 잘릴 수 있다).
// 가로 2칸(격자 최소)은 고치기 전(28px)에도 오류 문구가 두 줄로 감겨 버튼이 잘렸던 기존 결함이라 후속 이슈 WD-959 로 따로 다룬다.
test('위젯 조회 실패 안내의 「다시 시도」는 32×32px 이상이고, 높이 2칸 위젯에서도 잘리지 않고 다 보인다 (WD-926)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await setupDashboard(page, {
    widgets: [
      createWidget({ id: 11, chartId: 1, chartName: '위젯 A', chartType: 'TABLE', width: 3, height: 2 }),
      createWidget({ id: 12, chartId: 2, chartName: '위젯 B', chartType: 'TABLE', positionX: 6, width: 6, height: 4 }),
    ],
  });
  await routeChartData(page, 1, [{ status: 500, body: { message: '위젯 A 원본 조회 실패' } }]);
  await routeChartData(page, 2, [{ status: 200, body: rowsBody(chartB, 'b-1') }]);

  await page.goto('/analytics/dashboards/1');
  const retry = card(page, '위젯 A').getByRole('button', { name: '다시 시도' });
  await expect(retry).toBeVisible();
  // 버튼과, 버튼을 잘라 낼 수 있는 가장 가까운 overflow 상자의 화면 위치를 함께 잰다
  const m = await retry.evaluate((el) => {
    let clip = el.parentElement;
    while (clip && !['auto', 'hidden', 'scroll'].includes(getComputedStyle(clip).overflowY)) clip = clip.parentElement;
    const b = el.getBoundingClientRect();
    const c = (clip ?? document.documentElement).getBoundingClientRect();
    return { width: b.width, height: b.height, bottom: b.bottom, right: b.right, clipBottom: c.bottom, clipRight: c.right };
  });
  const sizes = JSON.stringify(m);
  expect(m.height, `버튼 높이 32px 이상 — ${sizes}`).toBeGreaterThanOrEqual(32);
  expect(m.width, `버튼 너비 32px 이상 — ${sizes}`).toBeGreaterThanOrEqual(32);
  expect(m.bottom, `안내 상자 아래로 잘리지 않음 — ${sizes}`).toBeLessThanOrEqual(m.clipBottom);
  expect(m.right, `안내 상자 오른쪽으로 잘리지 않음 — ${sizes}`).toBeLessThanOrEqual(m.clipRight);
});
