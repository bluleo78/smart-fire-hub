import type { Locator, Page } from '@playwright/test';

import type { ChartType } from '@/types/analytics';

import { createChart, createDashboard, createQueryResult, createWidget } from '../../factories/analytics.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectInsideHorizontally } from '../../fixtures/long-unbroken-name';

/**
 * WD-2048: 좁은 대시보드 위젯에서 직교 좌표 차트가 그림 칸 밖으로 잘리는 회귀 테스트.
 * ResponsiveContainer 의 최소 폭 200px 때문에 칸보다 넓게 그려지던 것을 기하로 판정한다.
 */

/** 큰 수라 Y축 눈금이 「1400만」처럼 길어진다 — 좁은 칸에서 Y축 글자 잘림까지 함께 본다 */
const ROWS = [
  { region: '나', amount: 12500000 },
  { region: '가', amount: 8300000 },
];

/** 좁은 모양에서 격자 왼쪽 거리의 상한(px) — 고정 모양의 88 과 여유를 둬 소수점 오차로 통과하지 않게 한다 */
const NARROW_GRID_LEFT_MAX = 60;

/** 차트 종류와 위젯 폭(12칸 그리드) 목록대로 대시보드를 목 처리한다. 위젯은 왼쪽부터 한 줄에 놓는다. */
async function setupCartesianDashboard(page: Page, widgets: { chartType: ChartType; width: number }[]) {
  const items = widgets.map((w, i) => ({
    ...w,
    id: i + 1,
    name: `${w.chartType} ${w.width}칸`,
    positionX: widgets.slice(0, i).reduce((sum, prev) => sum + prev.width, 0),
  }));
  const dashboard = createDashboard({
    id: 1,
    widgets: items.map((w) =>
      createWidget({
        id: w.id,
        chartId: w.id,
        chartName: w.name,
        chartType: w.chartType,
        positionX: w.positionX,
        width: w.width,
        height: 4,
      }),
    ),
  });
  await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', dashboard);
  for (const w of items) {
    const chart = createChart({
      id: w.id,
      name: w.name,
      chartType: w.chartType,
      config: { xAxis: 'region', yAxis: ['amount'] },
    });
    await mockApi(page, 'GET', `/api/v1/analytics/charts/${w.id}/data`, {
      chart,
      queryResult: createQueryResult({ columns: ['region', 'amount'], rows: ROWS, totalRows: ROWS.length }),
    });
  }
  return items;
}

/** 이름으로 위젯 카드를 찾는다 */
function widgetCard(page: Page, name: string): Locator {
  return page.locator('.react-grid-item').filter({ has: page.getByText(name, { exact: true }) });
}

/** 고른 요소가 하나 이상 있고 모두 그림 칸 안에 있는지 확인한다 — SVG 요소라 내용 넘침(scrollWidth)은 보지 않는다 */
async function expectAllInside(drawing: Locator, target: Locator) {
  const els = await target.all();
  expect(els.length).toBeGreaterThan(0);
  for (const el of els) await expectInsideHorizontally(el, drawing, '차트 요소', { content: false });
}

/** 그림 왼쪽 끝에서 격자까지의 거리(왼쪽 여백 + Y축 폭) */
async function gridOffset(card: Locator): Promise<number> {
  const drawingBox = (await card.locator('[data-chart-drawing]').boundingBox())!;
  const gridBox = (await card.locator('.recharts-cartesian-grid').boundingBox())!;
  return gridBox.x - drawingBox.x;
}

test.describe('대시보드 좁은 위젯 — 직교 좌표 차트 (WD-2048)', { tag: '@layout' }, () => {
  test.use({ viewport: { width: 1024, height: 900 } });

  test('좁은 위젯(3칸·2칸)의 막대 차트가 그림 칸 안에 전부 그려진다', async ({ authenticatedPage: page }) => {
    const widgets = await setupCartesianDashboard(page, [
      { chartType: 'BAR', width: 3 },
      { chartType: 'BAR', width: 2 },
    ]);
    await page.goto('/analytics/dashboards/1');

    for (const widget of widgets) {
      const card = widgetCard(page, widget.name);
      const drawing = card.locator('[data-chart-drawing]');
      const bars = card.locator('.recharts-bar-rectangle path');
      // 측정·애니메이션이 끝나기 전 값을 읽지 않게 통과할 때까지 다시 잰다
      await expect(async () => {
        await expect(bars).toHaveCount(ROWS.length, { timeout: 500 });
        await expectAllInside(drawing, card.locator('.recharts-wrapper'));
        await expectAllInside(drawing, bars);
        await expectAllInside(drawing, card.locator('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value'));
        const widths = await bars.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width));
        for (const width of widths) expect(width).toBeGreaterThan(3);
      }).toPass({ timeout: 10_000 });
    }

    await expect(
      widgetCard(page, widgets[0].name).locator('.recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value'),
    ).toHaveText(['나', '가']);
  });

  test('넓은 위젯(6칸)은 Y축 폭 80px 을 그대로 쓴다', async ({ authenticatedPage: page }) => {
    const [widget] = await setupCartesianDashboard(page, [{ chartType: 'BAR', width: 6 }]);
    await page.goto('/analytics/dashboards/1');

    const card = widgetCard(page, widget.name);
    await expect(card.locator('.recharts-bar-rectangle path')).toHaveCount(ROWS.length);
    // 그림 왼쪽 끝에서 격자까지 = 왼쪽 여백 8 + Y축 폭 80
    await expect(async () => {
      expect(Math.abs((await gridOffset(card)) - 88)).toBeLessThanOrEqual(1);
    }).toPass({ timeout: 10_000 });
  });

  test('좁은 위젯(3칸·2칸)의 꺾은선·영역 차트가 그림 칸 안에 전부 그려진다', async ({ authenticatedPage: page }) => {
    const widgets = await setupCartesianDashboard(page, [
      { chartType: 'LINE', width: 3 },
      { chartType: 'LINE', width: 2 },
      { chartType: 'AREA', width: 3 },
      { chartType: 'AREA', width: 2 },
    ]);
    await page.goto('/analytics/dashboards/1');

    for (const widget of widgets) {
      const card = widgetCard(page, widget.name);
      const drawing = card.locator('[data-chart-drawing]');
      const curve = card.locator(widget.chartType === 'LINE' ? '.recharts-line-curve' : '.recharts-area-curve');
      // 측정·애니메이션이 끝나기 전 값을 읽지 않게 통과할 때까지 다시 잰다
      await expect(async () => {
        await expect(curve).toHaveCount(1, { timeout: 500 });
        await expectAllInside(drawing, card.locator('.recharts-wrapper'));
        await expectAllInside(drawing, curve);
        await expectAllInside(drawing, card.locator('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value'));
        const width = await curve.evaluate((el) => el.getBoundingClientRect().width);
        expect(width).toBeGreaterThan(3);
      }).toPass({ timeout: 10_000 });
    }
  });

  test('창을 넓히면 넓은 모양으로, 다시 좁히면 좁은 모양으로 돌아온다', async ({ authenticatedPage: page }) => {
    const [widget] = await setupCartesianDashboard(page, [{ chartType: 'LINE', width: 3 }]);
    await page.goto('/analytics/dashboards/1');

    const card = widgetCard(page, widget.name);
    await expect(card.locator('.recharts-line-curve')).toHaveCount(1);
    const gridLeft = () => gridOffset(card);

    // 좁은 모양: 여백 0 + 눈금 글자 「1400만」 폭(40px 남짓)이라 넓은 모양(88)보다 뚜렷이 작다
    await expect.poll(gridLeft, { timeout: 10_000 }).toBeLessThan(NARROW_GRID_LEFT_MAX);

    await page.setViewportSize({ width: 1920, height: 900 });
    await expect(async () => {
      expect(Math.abs((await gridLeft()) - 88)).toBeLessThanOrEqual(1);
    }).toPass({ timeout: 10_000 });

    await page.setViewportSize({ width: 1024, height: 900 });
    await expect.poll(gridLeft, { timeout: 10_000 }).toBeLessThan(NARROW_GRID_LEFT_MAX);
  });

  // 표로 보기는 그림을 display:none 으로 숨겨 폭·글자 크기가 모두 0 이 된다 — 자동 Y축 폭이 0 으로 굳으면 눈금이 사라진다
  test('좁은 위젯에서 표로 보기를 켰다 꺼도 Y축 눈금과 좁은 모양이 그대로다', async ({ authenticatedPage: page }) => {
    const [widget] = await setupCartesianDashboard(page, [{ chartType: 'BAR', width: 3 }]);
    await page.goto('/analytics/dashboards/1');

    const card = widgetCard(page, widget.name);
    const drawing = card.locator('[data-chart-drawing]');
    const ticks = card.locator('.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value');
    await expect.poll(() => gridOffset(card), { timeout: 10_000 }).toBeLessThan(NARROW_GRID_LEFT_MAX);
    const before = { offset: await gridOffset(card), ticks: await ticks.allTextContents() };

    const toggle = card.getByRole('button', { name: '표로 보기' });
    await toggle.click();
    await expect(drawing).toBeHidden();
    await toggle.click();
    await expect(drawing).toBeVisible();

    await expect(ticks).toHaveText(before.ticks);
    await expect(async () => {
      expect(Math.abs((await gridOffset(card)) - before.offset)).toBeLessThanOrEqual(1);
      await expectAllInside(drawing, ticks);
    }).toPass({ timeout: 10_000 });
  });
});
