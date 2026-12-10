import type { Locator, Page } from '@playwright/test';

import { createChart, createDashboard, createQueryResult, createWidget } from '../../factories/analytics.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 대시보드 TABLE 위젯 행 가상화 회귀 테스트 (WD-1287)
 *
 * 1,000행이 모두 DOM 에 그려지면 위젯이 무거워진다 — 보이는 행(+overscan)만 그리고,
 * 끝까지 스크롤하면 마지막 행이 나타나야 한다.
 */

const chart = createChart({ id: 1, name: '큰 표', chartType: 'TABLE', config: { xAxis: '', yAxis: [] } });

/** 위젯 1개(6×4)짜리 대시보드와 위젯 데이터(rows)를 모킹한다 */
async function setup(page: Page, rows: Record<string, unknown>[]) {
  const dashboard = createDashboard({
    id: 1,
    widgets: [createWidget({ id: 11, chartId: 1, chartName: '큰 표', chartType: 'TABLE', width: 6, height: 4 })],
  });
  await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', dashboard);
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1', chart);
  await mockApi(page, 'GET', '/api/v1/analytics/charts', createPageResponse([]));
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1/data', {
    chart,
    queryResult: createQueryResult({ columns: ['n', 'v', 'label'], rows, totalRows: rows.length }),
  });
}

const card = (page: Page) =>
  page.locator('[data-slot="card"]').filter({ has: page.getByText('큰 표', { exact: true }) });

/** 1..n 행 데이터 — label 은 기본 row-<번호>, labelAt 으로 행별로 바꿀 수 있다 */
const makeRows = (n: number, labelAt: (k: number) => string = (k) => `row-${k}`) =>
  Array.from({ length: n }, (_, i) => ({ n: i + 1, v: (i + 1) * 2, label: labelAt(i + 1) }));

/** 표의 스크롤 컨테이너(표의 부모 div)를 끝까지 내린다 */
const scrollToEnd = (table: Locator) =>
  table.evaluate((el) => {
    const sc = el.parentElement as HTMLElement;
    sc.scrollTop = sc.scrollHeight;
  });

test.describe('대시보드 TABLE 위젯 — 행 가상화 (WD-1287)', () => {
  test('1,000행 표 위젯은 보이는 행만 DOM 에 그린다 (WD-1287)', async ({ authenticatedPage: page }) => {
    const rows = makeRows(1000);
    await setup(page, rows);
    await page.goto('/analytics/dashboards/1');

    const table = card(page).locator('table');
    await expect(table.getByRole('cell', { name: '1', exact: true })).toBeVisible();

    const drawn = await table.locator('tbody tr:not([aria-hidden="true"])').count();
    expect(drawn, `그려진 데이터 행 ${drawn}개`).toBeLessThan(100);

    // 스크롤 컨테이너를 끝까지 내리면 마지막 행이 나타난다
    await scrollToEnd(table);
    await expect(table.getByRole('cell', { name: '1000', exact: true })).toBeVisible();
  });

  test('스크롤해도 열 폭이 바뀌지 않는다 (WD-1287)', async ({ authenticatedPage: page }) => {
    // 마지막 10행의 label 만 긴 값 — 가상화로 처음엔 그려지지 않다가 스크롤 시 나타난다
    const rows = makeRows(1000, (k) => (k > 990 ? 'x'.repeat(40) : `row-${k}`));
    await setup(page, rows);
    await page.goto('/analytics/dashboards/1');

    const table = card(page).locator('table');
    await expect(table.getByRole('cell', { name: '1', exact: true })).toBeVisible();

    const labelWidth = () =>
      table.locator('th', { hasText: 'label' }).evaluate((el) => el.getBoundingClientRect().width);
    // 위젯 크기 전환(애니메이션)이 끝나 연속 3번 잰 폭이 같아질 때까지 기다린 뒤 마지막 값을 기준으로 삼는다
    const samples: number[] = [];
    await expect
      .poll(async () => {
        samples.push(await labelWidth());
        const [a, b, c] = samples.slice(-3);
        return samples.length >= 3 && Math.abs(a - b) < 0.5 && Math.abs(b - c) < 0.5;
      }, { intervals: [150] })
      .toBe(true);
    const before = samples[samples.length - 1];

    await scrollToEnd(table);
    await expect(table.getByRole('cell', { name: '1000', exact: true })).toBeVisible();
    await expect(table.getByRole('cell', { name: 'x'.repeat(40), exact: true }).first()).toBeVisible();

    const after = await labelWidth();
    expect(Math.abs(after - before), `label 열 폭 ${before} -> ${after}`).toBeLessThanOrEqual(1);
  });

  test('행이 적으면 모두 그리고 여백 행이 없다 (WD-1287)', async ({ authenticatedPage: page }) => {
    const rows = [1, 2, 3].map((k) => ({ n: k, v: k * 2, label: `row-${k}` }));
    await setup(page, rows);
    await page.goto('/analytics/dashboards/1');

    const table = card(page).locator('table');
    await expect(table.getByRole('cell', { name: 'row-3', exact: true })).toBeVisible();
    await expect(table.locator('tbody tr:not([aria-hidden="true"])')).toHaveCount(3);
    await expect(table.locator('tr[aria-hidden="true"]')).toHaveCount(0);
  });

  test('스크린리더용 행 수·위치(aria-rowcount/rowindex)가 전체 행 기준이다 (WD-1287)', async ({ authenticatedPage: page }) => {
    const rows = makeRows(1000);
    await setup(page, rows);
    await page.goto('/analytics/dashboards/1');

    const table = card(page).locator('table');
    await expect(table.getByRole('cell', { name: '1', exact: true })).toBeVisible();
    await expect(table).toHaveAttribute('aria-rowcount', '1001');

    await scrollToEnd(table);
    await expect(table.getByRole('cell', { name: '1000', exact: true })).toBeVisible();
    await expect(table.locator('tbody tr[aria-rowindex]').last()).toHaveAttribute('aria-rowindex', '1001');
  });

  test('한글 열은 같은 글자 수의 영문 열보다 넓고 머리글이 넘치지 않는다 (WD-1287)', async ({ authenticatedPage: page }) => {
    const rows = [1, 2, 3].map((k) => ({ n: k, v: 'a'.repeat(8), label: '가'.repeat(8) }));
    await setup(page, rows);
    await page.goto('/analytics/dashboards/1');

    const table = card(page).locator('table');
    await expect(table.getByRole('cell', { name: '가'.repeat(8), exact: true }).first()).toBeVisible();

    const widthOf = (name: string) =>
      table.locator('th', { hasText: name }).evaluate((el) => el.getBoundingClientRect().width);
    const korean = await widthOf('label');
    const ascii = await widthOf('v');
    expect(korean, `한글 열 ${korean} vs 영문 열 ${ascii}`).toBeGreaterThan(ascii);

    const overflow = await table
      .locator('th')
      .evaluateAll((els) => els.some((el) => el.scrollWidth > el.clientWidth + 1));
    expect(overflow).toBe(false);
  });

  test('긴 열 이름 머리글은 칸 값 폭 상한에 잘리지 않는다 (WD-1287)', async ({ authenticatedPage: page }) => {
    // 열이 여러 개라 표가 위젯 폭을 넘어야(남는 폭 분배 없이) 열 폭 규칙이 그대로 드러난다
    const names = ['average_response_time_seconds_by_station', 'maximum_response_time_seconds_by_station', 'minimum_response_time_seconds_by_station', 'median_response_time_seconds_by_station'];
    const longName = names[0];
    const rows = [1, 2, 3].map((k) => Object.fromEntries(names.map((nm) => [nm, k + 100])));
    const dashboard = createDashboard({
      id: 1,
      widgets: [createWidget({ id: 11, chartId: 1, chartName: '큰 표', chartType: 'TABLE', width: 6, height: 4 })],
    });
    await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', dashboard);
    await mockApi(page, 'GET', '/api/v1/analytics/charts/1', chart);
    await mockApi(page, 'GET', '/api/v1/analytics/charts', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/analytics/charts/1/data', {
      chart,
      queryResult: createQueryResult({ columns: names, rows, totalRows: rows.length }),
    });
    await page.goto('/analytics/dashboards/1');

    const table = card(page).locator('table');
    await expect(table.getByRole('cell', { name: '103', exact: true }).first()).toBeVisible();
    const th = table.locator('th', { hasText: longName });
    // 위젯 크기 전환이 끝난 뒤에도 머리글이 말줄임 없이 모두 보여야 한다
    await expect
      .poll(() => th.evaluate((el) => el.scrollWidth - el.clientWidth), { intervals: [150] })
      .toBeLessThanOrEqual(0);
  });
});
