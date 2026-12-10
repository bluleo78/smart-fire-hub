import type { Locator, Page } from '@playwright/test';

import { createChart, createDashboard, createQueryResult, createWidget } from '../../factories/analytics.factory';
import { setupNewChartBuilderMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 워터폴·퍼널 차트 행 상한 자르기·안내 E2E (WD-1328)
 *
 * 결과 행이 수천 개면 단계를 전부 그리다 화면이 멈춘다. 워터폴은 앞 100단계, 퍼널은 앞 20단계만 그리고
 * 잘렸을 때만 「단계 N개 중 앞 M개만 표시」 안내를 그리는 영역 밖에 띄운다(BarChartView, WD-1285 와 같은 방식).
 * 차트 빌더 미리보기와 대시보드 위젯 두 경로에서 그린 수·안내 유무·안내 위치를 확인한다.
 */

/** 행 i: { name: 'n'+i, value: i+1 } 로 만든 쿼리 결과 행 */
function makeRows(count: number) {
  return Array.from({ length: count }, (_, i) => ({ name: `n${i}`, value: i + 1 }));
}

/** 차트 빌더에서 쿼리를 실행해 주어진 차트 타입·X축 name·Y축 value 로 맞춘다. 타입 라벨만 바꿔 워터폴·퍼널이 함께 쓴다 */
async function renderBuilderChart(page: Page, typeLabel: '폭포 차트' | '퍼널', rows: { name: string; value: number }[]) {
  await setupNewChartBuilderMocks(page);
  await mockApi(
    page,
    'POST',
    '/api/v1/analytics/queries/1/execute',
    createQueryResult({ columns: ['name', 'value'], rows, totalRows: rows.length }),
  );
  await page.goto('/analytics/charts/new');
  await page.getByRole('combobox', { name: '저장된 쿼리' }).click();
  await page.getByRole('option', { name: '저장 쿼리 1' }).click();
  await page.getByRole('button', { name: '쿼리 실행' }).click();
  await expect(page.getByText(/행 로드됨/).first()).toBeVisible();
  // 실행 후 자동 추천 차트 종류·축이 달라질 수 있어 타입·X축·Y축을 못박는다
  await page.getByRole('group', { name: '차트 타입' }).getByRole('button', { name: typeLabel }).click();
  await page.getByRole('combobox', { name: 'X축' }).click();
  await page.getByRole('option', { name: 'name', exact: true }).click();
  const yGroup = page.getByRole('group', { name: 'Y축 (다중 선택)' });
  await yGroup.getByLabel('value', { exact: true }).check();
  // 자동 추천이 켜 둔 다른 컬럼이 남지 않았는지 본다 — Y 는 value 하나여야 한다
  await expect(yGroup.getByRole('checkbox', { name: 'value', exact: true })).toBeChecked();
  await expect(yGroup.getByRole('checkbox', { name: 'name', exact: true })).not.toBeChecked();
}

/** 워터폴의 양수 막대(두 번째 Bar 계열, fill var(--success)) — 투명 base·음수 계열 사각형과 섞이지 않게 fill 로 거른다 */
function positiveBars(page: Page) {
  return page.locator('.recharts-bar-rectangle path[fill="var(--success)"]');
}

/** 위젯 하나(chartType)가 든 대시보드를 모킹하고 연다. rows 는 차트 데이터 응답으로 그대로 쓴다 — 워터폴·퍼널이 함께 쓴다 */
async function openChartDashboard(
  page: Page,
  chartType: 'WATERFALL' | 'FUNNEL',
  rows: { name: string; value: number | string }[],
) {
  const widget = createWidget({ id: 1, chartId: 1, chartName: '많은 단계', chartType, width: 6, height: 4 });
  const chart = createChart({ id: 1, name: '많은 단계', chartType, config: { xAxis: 'name', yAxis: ['value'] } });
  await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', createDashboard({ id: 1, widgets: [widget] }));
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1/data', {
    chart,
    queryResult: createQueryResult({ columns: ['name', 'value'], rows, totalRows: rows.length }),
  });
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1', chart);
  await mockApi(page, 'GET', '/api/v1/analytics/charts', { content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 });
  await page.goto('/analytics/dashboards/1');
}

/** 안내와 그림이 모두 그 안내가 든 위젯 카드(.react-grid-item) 밖으로 넘치지 않는지 본다 */
async function expectInsideCard(page: Page, notice: Locator) {
  const card = page.locator('.react-grid-item').filter({ has: notice });
  const cardBox = (await card.first().boundingBox())!;
  const noticeBox = (await notice.boundingBox())!;
  expect(noticeBox.y).toBeGreaterThanOrEqual(cardBox.y - 1);
  expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(cardBox.y + cardBox.height + 1);
  expect(noticeBox.x).toBeGreaterThanOrEqual(cardBox.x - 1);
  expect(noticeBox.x + noticeBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 1);
  const figureBox = (await card.first().locator('.recharts-responsive-container').first().boundingBox())!;
  expect(figureBox.y + figureBox.height).toBeLessThanOrEqual(cardBox.y + cardBox.height + 1);
}

test.describe('워터폴 앞 100개 자르기 (WD-1328)', () => {
  test('1,000행 워터폴은 막대 100개만 그리고 안내를 보인다', async ({ authenticatedPage: page }) => {
    await renderBuilderChart(page, '폭포 차트', makeRows(1000));
    await expect(positiveBars(page)).toHaveCount(100);
    await expect(page.getByTestId('waterfall-truncation-notice')).toHaveText('단계 1,000개 중 앞 100개만 표시');
    // 첫·마지막 막대가 앞 100행의 처음(n0)·끝(n99)인지 툴팁 라벨로 확인한다
    const label = page.locator('.recharts-tooltip-label');
    for (const [bar, name] of [[positiveBars(page).first(), 'n0'], [positiveBars(page).last(), 'n99']] as const) {
      const box = (await bar.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await expect(label).toHaveText(name);
    }
  });

  test('100행 워터폴은 안내가 없다', async ({ authenticatedPage: page }) => {
    await renderBuilderChart(page, '폭포 차트', makeRows(100));
    await expect(positiveBars(page)).toHaveCount(100);
    await expect(page.getByTestId('waterfall-truncation-notice')).toHaveCount(0);
  });

  test('누적이 넘치는 워터폴은 넘침 안내만 보인다', async ({ authenticatedPage: page }) => {
    // 앞 100행 안에 1e308 두 개 — 누적이 Infinity 가 된다
    const rows = makeRows(1000).map((r, i) => (i < 2 ? { ...r, value: 1e308 } : r));
    await renderBuilderChart(page, '폭포 차트', rows);
    await expect(page.getByTestId('waterfall-overflow-notice')).toBeVisible();
    await expect(page.getByTestId('waterfall-truncation-notice')).toHaveCount(0);
  });

  test('앞 100행 뒤에서만 누적이 넘쳐도 넘침 안내만 보인다', async ({ authenticatedPage: page }) => {
    // 그리지 않는 뒤쪽(500·501번째) 행에서 누적이 Infinity 가 된다 — 넘침 판정은 대체 표처럼 전체 행 기준이라
    // 그림 대신 넘침 안내만 보여야 그림과 「표」 보기·대체 표가 어긋나지 않는다
    const rows = makeRows(1000).map((r, i) => (i === 500 || i === 501 ? { ...r, value: 1e308 } : r));
    await renderBuilderChart(page, '폭포 차트', rows);
    await expect(page.getByTestId('waterfall-overflow-notice')).toBeVisible();
    await expect(page.getByTestId('waterfall-truncation-notice')).toHaveCount(0);
    await expect(positiveBars(page)).toHaveCount(0);
  });

  test('대시보드 위젯 1,000행 워터폴도 안내가 위젯 안에 들어간다', async ({ authenticatedPage: page }) => {
    await openChartDashboard(page, 'WATERFALL', makeRows(1000));
    const notice = page.getByTestId('waterfall-truncation-notice');
    await expect(notice).toHaveText('단계 1,000개 중 앞 100개만 표시');
    await expect(page.getByText('위젯 오류')).not.toBeVisible();

    // 안내와 그림 모두 위젯 카드 밖으로 넘치지 않는다
    await expectInsideCard(page, notice);
  });
});

test.describe('퍼널 앞 20단계 자르기 (WD-1328)', () => {
  test('1,000행 퍼널은 단계 20개만 그리고 안내를 보인다', async ({ authenticatedPage: page }) => {
    await renderBuilderChart(page, '퍼널', makeRows(1000));
    await expect(page.locator('.recharts-funnel-trapezoid')).toHaveCount(20);
    await expect(page.getByTestId('funnel-truncation-notice')).toHaveText('단계 1,000개 중 앞 20개만 표시');
    // LabelList 텍스트("이름: 값") 의 처음·끝이 앞 20행의 n0·n19 인지 확인한다
    const labels = page.locator('svg text').filter({ hasText: /^n\d+: / });
    await expect(labels).toHaveCount(20);
    await expect(labels.first()).toHaveText('n0: 1');
    await expect(labels.last()).toHaveText('n19: 20');
    // 단계 라벨이 세로로 서로 겹치지 않는다
    const boxes = await labels.evaluateAll((els) =>
      els.map((e) => {
        const r = e.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom };
      }),
    );
    for (let i = 0; i < boxes.length - 1; i++) {
      expect(boxes[i].bottom).toBeLessThanOrEqual(boxes[i + 1].top + 1);
    }
  });

  test('20행 퍼널은 안내가 없다', async ({ authenticatedPage: page }) => {
    await renderBuilderChart(page, '퍼널', makeRows(20));
    await expect(page.locator('.recharts-funnel-trapezoid')).toHaveCount(20);
    await expect(page.getByTestId('funnel-truncation-notice')).toHaveCount(0);
  });

  test('숫자 아닌 값이 있는 1,000행 퍼널은 그 안내만 보인다', async ({ authenticatedPage: page }) => {
    // 마지막 행(잘려 나갈 자리)에만 문자 값 — 전체 data 로 판정하므로 안내가 떠야 한다
    const rows: { name: string; value: number | string }[] = makeRows(1000);
    rows[999] = { name: 'n999', value: 'x' };
    await openChartDashboard(page, 'FUNNEL', rows);
    await expect(page.getByTestId('chart-non-numeric-value')).toBeVisible();
    await expect(page.getByTestId('funnel-truncation-notice')).toHaveCount(0);
  });

  test('대시보드 위젯 1,000행 퍼널도 안내가 위젯 안에 들어간다', async ({ authenticatedPage: page }) => {
    await openChartDashboard(page, 'FUNNEL', makeRows(1000));
    const notice = page.getByTestId('funnel-truncation-notice');
    await expect(notice).toHaveText('단계 1,000개 중 앞 20개만 표시');
    await expect(page.getByText('위젯 오류')).not.toBeVisible();
    // 안내와 그림 모두 위젯 카드 밖으로 넘치지 않는다
    await expectInsideCard(page, notice);
  });

  test('390px 폭에서 안내가 한 줄로 잘려 보인다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openChartDashboard(page, 'FUNNEL', makeRows(1000));
    const notice = page.getByTestId('funnel-truncation-notice');
    await expect(notice).toBeVisible();
    // 좁은 폭에서는 그리드 항목 클래스가 없을 수 있어 위젯 차트 영역(카드 안쪽)을 경계로 삼는다
    const card = page.getByTestId('dashboard-widget-chart-area').filter({ has: notice });
    const cardBox = (await card.first().boundingBox())!;
    const noticeBox = (await notice.boundingBox())!;
    // 한 줄(text-xs 줄 높이 16px 안팎)이고 오른쪽 끝이 카드 안이다
    expect(noticeBox.height).toBeLessThanOrEqual(20);
    expect(noticeBox.x + noticeBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 1);
  });
});
