/**
 * 히트맵 겹친 값 안내·선택 E2E (WD-2022)
 *
 * 합계 계산·안내 문구·설정 저장은 vitest 가 본다. 여기에는 실제 브라우저에서만 잴 수 있는 것만 둔다 —
 * 좁고 낮은 자리에서 안내 줄이 줄바꿈하고 넘치지 않는지(@layout), 「겹친 값 계산」을 키보드로 고를 수 있는지(@input).
 */
import type { Locator, Page } from '@playwright/test';

import { createChart, createDashboard, createQueryResult, createSavedQueryList, createWidget } from '../../factories/analytics.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectWithin, expectWrapped } from '../../fixtures/long-name-layout';

const SUM_NOTICE = '행·열이 같은 데이터가 여러 건인 칸 5개는 합계로 표시됩니다.';
const MAX_NOTICE = '행·열이 같은 데이터가 여러 건인 칸 5개는 최댓값으로 표시됩니다.';
const AVG_NOTICE = '행·열이 같은 데이터가 여러 건인 칸 5개는 평균으로 표시됩니다.';

// 3x3 격자 9칸 중 앞의 5칸만 두 건씩 — 겹친 칸이 정확히 5개다
const CELLS = ['a', 'b', 'c'].flatMap((r) => ['x', 'y', 'z'].map((col) => ({ r, col, val: 10 })));
const ROWS = [...CELLS, ...CELLS.slice(0, 5)];
const RESULT = createQueryResult({ columns: ['r', 'col', 'val'], rows: ROWS, totalRows: ROWS.length });
const CONFIG = { xAxis: 'r', yAxis: ['col'], valueColumn: 'val' };
const CHART = createChart({ id: 1, name: '겹친 히트맵', chartType: 'HEATMAP', config: CONFIG });

/** 저장된 히트맵(차트 1)을 차트 편집에서 열고 쿼리를 실행해 미리보기를 그린다 */
async function openBuilderWithPreview(page: Page, chart = CHART) {
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1', chart);
  await mockApi(page, 'GET', '/api/v1/analytics/queries', createPageResponse(createSavedQueryList(3)));
  await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', RESULT);
  await page.goto('/analytics/charts/1');
  await page.getByRole('button', { name: '쿼리 실행' }).click();
}

/** 히트맵 위젯 하나짜리 대시보드(id 1)를 연다 */
async function openDashboard(page: Page, size: { width: number; height: number }) {
  const widget = createWidget({ id: 1, chartId: 1, chartName: CHART.name, chartType: 'HEATMAP', ...size });
  await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', createDashboard({ id: 1, widgets: [widget] }));
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1/data', { chart: CHART, queryResult: RESULT });
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1', CHART);
  await mockApi(page, 'GET', '/api/v1/analytics/charts', createPageResponse([], { size: 20 }));
  await page.goto('/analytics/dashboards/1');
  // 라우트(lazy 청크)·데이터 로드를 측정 대기와 따로 기다린다(WD-854)
  await expect(page.getByTestId('dashboard-widget-chart-area')).toBeVisible();
}

/** 화면 좌표 상자 — 없으면 시험을 멈춘다 */
async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('상자를 읽지 못했다');
  return box;
}

/** 글자가 상자 밖으로 잘린 곳이 없는지(1px 미만의 반올림 차이는 DOM 정수값이 흡수한다) */
function isUnclipped(notice: Locator) {
  return notice.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight);
}

test.describe('히트맵 겹친 값 안내·선택 (WD-2022)', () => {
  test('390 폭 차트 편집 미리보기에서 안내가 줄바꿈하고 잘리거나 그림과 겹치지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    // 합계 문구는 390 폭에서 한 줄에 들어가 줄바꿈을 검증하지 못한다 — 가장 긴 「최댓값으로」로 저장된 차트를 연다
    await openBuilderWithPreview(page, createChart({ ...CHART, config: { ...CONFIG, valueAggregation: 'max' } }));

    const notice = page.getByTestId('heatmap-aggregation-notice');
    const svg = page.getByTestId('chart-builder-preview').locator('[data-chart-drawing] svg');
    await expect(notice).toHaveText(MAX_NOTICE);
    await expect(svg).toBeVisible();

    // 배치가 안정되기 전의 값을 보지 않게 조건 전체를 다시 잰다
    await expect(async () => {
      expect(await isUnclipped(notice)).toBe(true);
      // 실제로 두 줄 이상이어야 줄바꿈을 검증한 것이다
      expect(await notice.evaluate((el) => el.clientHeight >= 2 * parseFloat(getComputedStyle(el).lineHeight))).toBe(true);
      const n = await boxOf(notice);
      const s = await boxOf(svg);
      expect(n.x).toBeGreaterThanOrEqual(0);
      expect(n.x + n.width).toBeLessThanOrEqual(390);
      expect(n.y + n.height).toBeLessThanOrEqual(s.y);
    }).toPass();
  });

  test('「겹친 값 계산」을 키보드로 평균으로 바꾸면 안내가 따라 바뀐다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openBuilderWithPreview(page);
    const notice = page.getByTestId('heatmap-aggregation-notice');
    await expect(notice).toHaveText(SUM_NOTICE);

    const select = page.getByRole('combobox', { name: '겹친 값 계산' });
    await select.focus();
    await page.keyboard.press('Enter');
    // 목록이 열려 지금 값에 초점이 온 뒤에 화살표를 누른다
    await expect(page.getByRole('option', { name: '합계' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('option', { name: '평균' })).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(select).toHaveText('평균');
    await expect(select).toBeFocused();
    await expect(notice).toHaveText(AVG_NOTICE);
  });

  // 안내 줄이 자리를 거의 다 차지하는 위젯 — 그림은 그리지 않고 안내는 본문 안에 있어야 한다
  const TIGHT = [
    // 1칸 위젯은 그림 자리가 0px 라 측정 표식(data-chart-measured)이 붙지 않는다. 안내가 본문 높이에서 잘려 보이는 것은 예상한 모습이다
    { name: '높이 1칸 위젯', viewport: { width: 1280, height: 720 }, size: { width: 6, height: 1 }, measured: false },
    // 보기 모드는 격자 컨테이너가 640px 미만이면 쌓이므로, 12열이 유지되는 900px 에서 폭 1칸을 만든다(WD-846)
    { name: '900px 화면의 폭 1칸·높이 5칸 위젯', viewport: { width: 900, height: 800 }, size: { width: 1, height: 5 }, measured: true },
  ];
  for (const t of TIGHT) {
    test(`${t.name}에서 안내가 본문 아래로 넘치지 않고 그림은 그리지 않는다`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      await page.setViewportSize(t.viewport);
      await openDashboard(page, t.size);
      const body = page.getByTestId('dashboard-widget-chart-area');
      const notice = body.getByTestId('heatmap-aggregation-notice');
      await expect(notice).toHaveText(SUM_NOTICE);
      // 그림 자리가 놓이고(측정되는 자리는 크기를 잰 뒤에) 검사한다 — 측정 전의 빈 상태로 svg 0개가 통과하지 않게.
      // 0px 자리는 측정 표식이 없으므로 자리 자체만 기다린다
      await expect(body.locator('[data-chart-drawing]')).toBeAttached();
      if (t.measured) await expect(body.locator('[data-chart-measured="true"]')).toBeAttached();
      await expect(body.locator('[data-chart-drawing] svg')).toHaveCount(0);
      await expect(async () => {
        // 좁은 폭에서는 낱말 중간에서라도 줄을 바꿔 글자가 옆으로 잘리지 않는다(세로는 낮은 위젯에서 잘릴 수 있다)
        await expectWrapped(notice);
        await expectWithin(notice, body);
        const b = await boxOf(body);
        const n = await boxOf(notice);
        expect(n.y + n.height).toBeLessThanOrEqual(b.y + b.height);      }).toPass();
    });
  }

  test('높이 4칸 위젯에서는 안내와 그림이 함께 본문 안에 보인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await openDashboard(page, { width: 6, height: 4 });
    const body = page.getByTestId('dashboard-widget-chart-area');
    const notice = body.getByTestId('heatmap-aggregation-notice');
    const svg = body.locator('[data-chart-drawing] svg');
    await expect(notice).toBeVisible();
    await expect(svg).toBeVisible();
    await expect(async () => {
      expect(await isUnclipped(notice)).toBe(true);
      const b = await boxOf(body);
      const n = await boxOf(notice);
      const s = await boxOf(svg);
      expect(n.y + n.height).toBeLessThanOrEqual(s.y);
      expect(s.y + s.height).toBeLessThanOrEqual(b.y + b.height);
    }).toPass();
  });
});
