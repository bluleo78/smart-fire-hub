import type { Page } from '@playwright/test';

import { createChart, createDashboard, createQueryResult, createWidget } from '../../factories/analytics.factory';
import { enterDashboardEditMode } from '../../fixtures/analytics.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { CHART_SURFACE } from '../../fixtures/chart-selectors';
import { waitForGridSettled, waitTwoFrames } from '../../fixtures/frames';

/**
 * 대시보드 편집 — 위젯 끌기·크기 조절 뒤 차트 본문 재렌더 회귀 (WD-1396)
 *
 * 위젯을 놓는 순간 onLayoutChange → 페이지 재렌더로 20개 차트 본문이 모두 다시 그려져 화면이 멈췄다.
 * E2E 전용 카운터(window.__chartRenders[위젯 이름] = 차트 본문 커밋 횟수)로 놓은 뒤 늘어난 차트가 없음을 단언한다.
 */

// 위젯 20개가 모두 화면 안에 들도록 키운다(화면 밖 위젯은 조회를 미룬다)
test.use({ viewport: { width: 1280, height: 1400 } });

const WIDGET_COUNT = 20;

/** 카드 폭과 차트 SVG 폭의 허용 차(px) — 카드 좌우 안쪽 여백(padding)만큼은 SVG 가 더 좁다 (WD-1396) */
const CARD_PADDING_SLACK_PX = 40;

/** 위젯 20개(서버 상한) — 6칸 x 3줄 격자, 19·20 번째는 4번째 줄 */
const charts = Array.from({ length: WIDGET_COUNT }, (_, i) =>
  createChart({ id: i + 1, name: `위젯 ${i + 1}`, chartType: 'BAR', config: { xAxis: 'cat', yAxis: ['v'] } }),
);

const rows = Array.from({ length: 12 }, (_, i) => ({ cat: `c${i}`, v: (i * 7) % 100 }));

/** 대시보드·차트 라우트 모킹. 「완료」 저장의 위젯별 PUT 은 받아서 쌓는다. */
async function setupDragDashboard(page: Page) {
  const widgets = charts.map((c, i) =>
    createWidget({
      id: 100 + i,
      chartId: c.id,
      chartName: c.name,
      chartType: 'BAR',
      width: 2,
      height: 3,
      positionX: (i % 6) * 2,
      positionY: Math.floor(i / 6) * 3,
    }),
  );
  // 자동 새로고침이 isFetching 을 토글해 카드 내부 재렌더를 만들지 않게 끈다
  const dashboard = createDashboard({ id: 1, autoRefreshSeconds: null, widgets });
  await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', dashboard);
  await mockApi(page, 'GET', '/api/v1/analytics/charts', createPageResponse([]));
  for (const c of charts) {
    await mockApi(page, 'GET', `/api/v1/analytics/charts/${c.id}`, c);
    await page.route(
      (url) => url.pathname === `/api/v1/analytics/charts/${c.id}/data`,
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            chart: c,
            queryResult: createQueryResult({ columns: ['cat', 'v'], rows, totalRows: rows.length }),
          }),
        }),
    );
  }
  // 위젯마다 PUT 이 따로 가므로 와일드카드 라우트로 받는다
  const saved: { widgetId: string; payload: unknown }[] = [];
  await page.route('**/api/v1/analytics/dashboards/1/widgets/*', async (route) => {
    const request = route.request();
    if (request.method() !== 'PUT') return route.fallback();
    saved.push({ widgetId: new URL(request.url()).pathname.split('/').pop() ?? '', payload: request.postDataJSON() });
    return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  return { saved };
}

/** 위젯 이름별 차트 본문 커밋 횟수 */
const readChartRenders = (page: Page): Promise<Record<string, number>> =>
  page.evaluate(() => ({ ...((window as unknown as { __chartRenders?: Record<string, number> }).__chartRenders ?? {}) }));

/** before 대비 커밋 횟수가 늘어난 위젯 이름 목록 */
const changedCharts = (before: Record<string, number>, after: Record<string, number>): string[] =>
  Object.keys(after).filter((name) => (after[name] ?? 0) !== (before[name] ?? 0));

const gridItem = (page: Page, name: string) =>
  page.locator('.react-grid-item').filter({ has: page.getByRole('heading', { name, exact: true }) });

/** 격자 한 칸의 가로 폭(px) = (위젯 2 x − 위젯 1 x) / 2 */
async function columnPitch(page: Page): Promise<number> {
  const a = (await gridItem(page, '위젯 1').boundingBox())!;
  const b = (await gridItem(page, '위젯 2').boundingBox())!;
  return (b.x - a.x) / 2;
}

/** 머리글 제목을 잡아 오른쪽으로 cols 칸 끌어 놓는다 */
async function dragRight(page: Page, name: string, cols: number) {
  const pitch = await columnPitch(page);
  const handle = gridItem(page, name).getByRole('heading', { name, exact: true });
  await handle.hover();
  const box = (await handle.boundingBox())!;
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + cols * pitch, startY, { steps: 20 });
  await expect.poll(() => page.locator('.react-grid-placeholder').count()).toBeGreaterThan(0);
  return {
    release: async () => {
      await page.mouse.up();
    },
  };
}

/** 오른쪽 아래 핸들을 잡아 오른쪽으로 cols 칸 늘리고, 놓고 끝난 상태까지 기다린다 */
async function resizeRight(page: Page, name: string, cols: number) {
  const pitch = await columnPitch(page);
  const item = gridItem(page, name);
  const handle = item.locator('.react-resizable-handle-se');
  await handle.hover();
  const box = (await handle.boundingBox())!;
  const initialWidth = (await item.boundingBox())!.width;
  const startX = box.x + box.width / 2;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  for (let offset = 30; offset <= cols * pitch; offset += 30) {
    await page.mouse.move(startX + offset, startY, { steps: 3 });
  }
  await expect.poll(async () => (await item.boundingBox())?.width ?? initialWidth).toBeGreaterThan(initialWidth + pitch);
  await page.mouse.up();
  await expect(item).not.toHaveClass(/\bresizing\b/);
  // 놓은 뒤 카드가 칸에 맞춰 폭 전환(200ms)을 마치고 자리가 멈출 때까지 기다린다 —
  // 두 프레임만 기다리면 전환 끝에 오는 늦은 커밋(다른 카드 재렌더 회귀)을 읽기 전에 놓친다 (WD-1396 리뷰 후속)
  await waitForGridSettled(page);
  await waitTwoFrames(page);
}

/** 놓은 위젯 20 이 위젯 17((8,6)) 자리로 옮겨지고 이어지는 커밋까지 흘러갈 때까지 기다린다 */
async function waitDropSettled(page: Page) {
  const target = (await gridItem(page, '위젯 17').boundingBox())!;
  await expect
    .poll(async () => {
      const moved = (await gridItem(page, '위젯 20').boundingBox())!;
      return Math.abs(moved.x - target.x);
    })
    .toBeLessThanOrEqual(4);
  await waitTwoFrames(page);
}

/**
 * 「완료」를 눌러 저장이 끝나고 편집이 닫힐 때까지 기다린다 — PUT 은 한 번만 나가야 한다.
 * PUT 1건을 본 것만으로 끝내면 저장이 끝난 뒤 더 나가는 PUT 을 놓치므로, 편집 버튼이 돌아온 뒤 수를 다시 본다 (WD-1891)
 */
async function finishEditWithSinglePut(page: Page, saved: unknown[]) {
  const toolbar = page.getByTestId('dashboard-toolbar');
  await toolbar.getByRole('button', { name: '완료' }).click();
  await expect.poll(() => saved.length).toBe(1);
  // exact — 부분 일치면 편집 중에도 보이는 「편집 취소」에 걸려 편집 화면이 닫히기 전에 통과한다 (WD-1865)
  await expect(toolbar.getByRole('button', { name: '편집', exact: true })).toBeVisible();
  await waitTwoFrames(page);
  expect(saved).toHaveLength(1);
}

/** 편집 모드로 들어가 20개 차트가 모두 그려지고 조용해진 기준선을 돌려준다 */
async function enterEditAndBaseline(page: Page) {
  await page.goto('/analytics/dashboards/1');
  await enterDashboardEditMode(page);
  await expect(page.locator('[data-testid="chart-figure"][data-has-drawing="true"]')).toHaveCount(WIDGET_COUNT, {
    timeout: 30_000,
  });
  // 첫 배치(폭 1280 → 실제 폭) 카드 폭 전환이 끝나야 columnPitch 가 안정적이다 (WD-1396)
  await waitForGridSettled(page);
  const before = await readChartRenders(page);
  // 카운터가 켜져 있음을 먼저 보장한다
  expect(Object.keys(before)).toHaveLength(WIDGET_COUNT);
  await waitTwoFrames(page);
  // 조용한 기준선 — 늦은 조회·차례 큐 잔여 커밋이 없음을 확인한다
  expect(changedCharts(before, await readChartRenders(page))).toEqual([]);
  return before;
}

test.describe('대시보드 편집 — 위젯 끌기·크기 조절 때 차트를 다시 그리지 않는다 (WD-1396)', { tag: ['@input', '@layout'] }, () => {
  // 위젯 20개 렌더·끌기·저장을 한 테스트에서 하므로 기본 제한 시간보다 길게 잡는다
  test.describe.configure({ timeout: 90_000 });

  test('격자 측정 표시는 실제 폭을 잰 뒤에야 붙는다 (WD-1396 리뷰)', async ({ authenticatedPage: page }) => {
    await setupDragDashboard(page);
    // 표시가 처음부터 붙어 있으면 「붙는」 속성 변경 기록이 생기지 않는다 — 없던 표시가 나중에 붙은 기록을 모은다
    await page.addInitScript(() => {
      const added: string[] = [];
      (window as unknown as { __measuredAdds: string[] }).__measuredAdds = added;
      new MutationObserver((records) => {
        for (const r of records) {
          if (r.type === 'attributes' && r.oldValue === null) added.push(r.attributeName ?? '');
        }
      }).observe(document, { subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['data-grid-measured'] });
    });
    await page.goto('/analytics/dashboards/1');
    await expect(page.locator('[data-grid-measured]')).toHaveCount(1);
    expect(await page.evaluate(() => (window as unknown as { __measuredAdds: string[] }).__measuredAdds)).toEqual([
      'data-grid-measured',
    ]);
  });

  test('위젯을 끌어 놓아도 차트 본문을 다시 그리지 않는다', async ({ authenticatedPage: page }) => {
    await setupDragDashboard(page);
    const before = await enterEditAndBaseline(page);

    const drag = await dragRight(page, '위젯 20', 6);
    // 끄는 중에는 다시 그리지 않는다(원인 1 — 고치기 전에도 통과 예상)
    const midDrag = await readChartRenders(page);
    expect(changedCharts(before, midDrag)).toEqual([]);

    await drag.release();
    await expect(gridItem(page, '위젯 20')).not.toHaveClass(/\breact-draggable-dragging\b/);
    await waitDropSettled(page);

    // 고치기 전 코드에서 실패해야 하는 단언 — 놓을 때 페이지 재렌더로 20개 차트가 모두 늘어난다
    expect(changedCharts(before, await readChartRenders(page))).toEqual([]);
  });

  test('위젯 크기를 조절해도 다른 차트 본문을 다시 그리지 않는다', async ({ authenticatedPage: page }) => {
    await setupDragDashboard(page);
    const before = await enterEditAndBaseline(page);

    // 크기 조절 커밋이 차트까지 흘러왔음을 확인할 신호 — 위젯 20 의 차트 SVG 폭이 늘어나야 한다.
    // (ChartRenderer 커밋 수는 ResponsiveContainer 가 안에서 폭을 맞춰 늘지 않으므로 SVG 폭을 신호로 쓴다)
    // 처음 SVG 는 카드보다 넓은 최소 폭이라 「카드 폭을 따라감」만으로는 조절 전에도 참이다 — 조절 전 폭보다 커졌는지 본다
    const resizedSurface = gridItem(page, '위젯 20').locator(`[data-chart-drawing] ${CHART_SURFACE}`);
    const surfaceBefore = (await resizedSurface.boundingBox())!.width;
    const pitch = await columnPitch(page);

    await resizeRight(page, '위젯 20', 2);
    // 이 신호 없이 바로 읽으면 커밋이 아직 오지 않아 다른 카드의 재렌더 회귀도 0 으로 보여 통과할 수 있다 (WD-1396 리뷰 후속)
    await expect
      .poll(async () => (await resizedSurface.boundingBox())?.width ?? 0)
      .toBeGreaterThan(surfaceBefore + pitch * 0.5);
    await waitTwoFrames(page);

    // 크기를 바꾼 위젯 20 자신은 판정에서 뺀다
    expect(changedCharts(before, await readChartRenders(page)).filter((n) => n !== '위젯 20')).toEqual([]);
  });

  // 아래 두 테스트는 가드다 — 카드를 memo 로 감싼 뒤에도 레이아웃 변경이 저장·차트 크기에 반영되는지 보장한다

  test('끌어 놓은 위젯 좌표만 「완료」 PUT 에 실린다', async ({ authenticatedPage: page }) => {
    const { saved } = await setupDragDashboard(page);
    await enterEditAndBaseline(page);

    const drag = await dragRight(page, '위젯 20', 6);
    await drag.release();
    await expect(gridItem(page, '위젯 20')).not.toHaveClass(/\breact-draggable-dragging\b/);
    await waitDropSettled(page);

    await finishEditWithSinglePut(page, saved);
    // 빈 칸 (8,9) 로 옮겼으니 밀림·압축 없이 값이 정확하다. expected 는 편집을 시작한 때의 배치다(WD-2001)
    expect(saved[0]).toEqual({
      widgetId: '119',
      payload: { positionX: 8, positionY: 9, width: 2, height: 3, expected: { positionX: 2, positionY: 9, width: 2, height: 3 } },
    });
  });

  test('크기 조절하면 차트가 새 폭으로 다시 맞춰지고 저장 크기가 맞다', async ({ authenticatedPage: page }) => {
    const { saved } = await setupDragDashboard(page);
    await enterEditAndBaseline(page);

    // 범례 아이콘도 svg.recharts-surface 라 주 차트 SVG 만 좁혀 집는다
    const surface = gridItem(page, '위젯 20').locator(`[data-chart-drawing] ${CHART_SURFACE}`);
    const w0 = (await surface.boundingBox())!.width;
    const pitch = await columnPitch(page);

    await resizeRight(page, '위젯 20', 2);
    // memo 뒤에도 ResponsiveContainer 가 새 폭을 따른다
    // 처음 폭 w0 는 카드보다 넓은 최소 폭(200)이라 w0 + 칸 수로는 비교할 수 없다 —
    // 대신 조절 뒤 SVG 폭이 w0 보다 커지고 카드 안쪽 폭(카드 − 안쪽 여백)을 따라가는지 본다
    const item = gridItem(page, '위젯 20');
    await expect.poll(async () => (await surface.boundingBox())?.width ?? 0).toBeGreaterThan(w0 + pitch * 0.5);
    await expect
      .poll(async () => (await item.boundingBox())!.width - ((await surface.boundingBox())?.width ?? 0))
      .toBeLessThanOrEqual(CARD_PADDING_SLACK_PX);

    await finishEditWithSinglePut(page, saved);
    // expected 는 편집을 시작한 때의 배치다(WD-2001)
    expect(saved[0]).toEqual({
      widgetId: '119',
      payload: { positionX: 2, positionY: 9, width: 4, height: 3, expected: { positionX: 2, positionY: 9, width: 2, height: 3 } },
    });
  });
});
