import type { Locator, Page } from '@playwright/test';

import { createChart, createDashboard, createQueryResult, createWidget } from '../../factories/analytics.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 대시보드 파이/도넛 위젯 — 라벨·범례 겹침 회귀 테스트 (#642)
 *
 * PieChartView가 outerRadius 계산 시 범례(Legend) 공간을 확보하지 않아
 * 기본 위젯 크기(4행)에서 카테고리가 많은 파이 차트의 조각 라벨과 범례가
 * 겹쳐 보이던 문제를 재현·검증한다. 스크린샷 비교 대신 DOM 겹침 여부로
 * 판정한다(실제 파이 sector 바운딩 박스가 범례 wrapper 위쪽에 위치하는지).
 */

/** 카테고리 12개짜리 파이 차트 쿼리 결과 — 이슈 본문의 "월별 매출 비중" 재현 */
const PIE_COLUMNS: [string, string] = ['month', 'amount'];
const PIE_ROWS = Array.from({ length: 12 }, (_, i) => ({
  month: `2025-${String(i + 1).padStart(2, '0')}`,
  amount: (i + 1) * 100,
}));

/** 파이·도넛 위젯 하나를 담은 대시보드 목 — 첫 컬럼이 항목, 둘째 컬럼이 값이다. */
async function mockPieDashboard(
  page: Page,
  {
    name,
    columns,
    rows,
    size,
    chartType = 'PIE',
  }: {
    name: string;
    columns: [string, string];
    rows: Record<string, unknown>[];
    size: { width: number; height: number };
    chartType?: 'PIE' | 'DONUT';
  },
) {
  const widget = createWidget({ id: 1, chartId: 1, chartName: name, chartType, ...size });
  const chart = createChart({
    id: 1,
    name,
    chartType,
    config: { xAxis: columns[0], yAxis: [columns[1]], showLegend: true },
  });
  await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', createDashboard({ id: 1, widgets: [widget] }));
  // 위젯 표시 데이터는 단건 `/charts/{id}/data`(실제 ChartDataResponse 형태)로 온다(#778)
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1/data', {
    chart,
    queryResult: createQueryResult({ columns, rows, totalRows: rows.length }),
  });
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1', chart);
  await mockApi(page, 'GET', '/api/v1/analytics/charts', { content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 });
}

/**
 * 진입 애니메이션(recharts 기본 1500ms)이 끝날 때까지 기다린다 — 도중에 재면 조각이 최종보다 작게 측정되어 겹침 판정이 왜곡된다.
 * 고정 대기 대신 조각 경로(d)가 두 번 연속 같아질 때까지 본다. 상자의 위·아래 끝은 펼쳐지는 중에도 한동안 그대로라 쓰지 않는다.
 */
async function waitForPieSettled(page: Page) {
  let previous = '';
  await expect
    .poll(
      async () => {
        const current = await page
          .locator('path.recharts-sector')
          .evaluateAll((els) => els.map((el) => el.getAttribute('d')).join('|'));
        const stable = current !== '' && current === previous;
        previous = current;
        return stable;
      },
      { intervals: [200], timeout: 10_000 },
    )
    .toBe(true);
}

test.describe('대시보드 파이 위젯 — 라벨/범례 겹침 (#642)', { tag: '@layout' }, () => {
  test('카테고리 12개 파이 차트가 기본 크기(4행)에서 슬라이스 라벨을 생략하고 범례와 겹치지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await mockPieDashboard(page, {
      name: '월별 매출 비중(파이)',
      columns: PIE_COLUMNS,
      rows: PIE_ROWS,
      size: { width: 6, height: 4 },
    });

    await page.goto('/analytics/dashboards/1');
    await expect(page.getByText('월별 매출 비중(파이)', { exact: true })).toBeVisible();
    // 라벨 생략·범례 렌더·크래시 없음은 vitest(DashboardEditorPage.widgets.test.tsx)가 본다 — 여기는 겹침 기하만 본다.
    await expect(page.locator('path.recharts-sector')).toHaveCount(12);
    const legend = page.locator('.recharts-legend-wrapper');
    await expect(legend).toBeVisible();
    await waitForPieSettled(page);

    // DOM 겹침 검증: 파이 조각들의 하단이 범례 상단보다 위(또는 같음)이고 그림 칸 안에 있어야 한다.
    await expect.poll(() => measurePieFit(page)).toEqual({ insideDrawing: true, bigEnough: true, clearOfLegend: true });
  });
});

/**
 * 카테고리 1000개 파이 대시보드 목 설정 — WD-307 시험과 WD-852 툴팁 시험이 같은 데이터를 쓴다.
 * 만든 행을 돌려줘 시험이 기대값을 같은 데이터로 계산하게 한다.
 */
async function setupManyPieDashboard(page: Page) {
  const rows = Array.from({ length: 1000 }, (_, i) => ({ label: `항목 ${i + 1}`, v: ((i + 1) * 7) % 13 + 1 }));
  await mockPieDashboard(page, { name: '많은 항목 파이', columns: ['label', 'v'], rows, size: { width: 6, height: 4 } });
  return rows;
}

/**
 * WD-307: 카테고리가 수백 개면 범례가 위젯(카드) 위로 넘쳐 제목을 덮고 파이를 가렸다.
 * 범례는 위젯 안 상한 높이에서 스크롤되고, 파이는 범례 위에 남으며, 안내가 한 줄인지(기하)를 본다 — 안내 문구·범례 항목·기타 조각·색 구분은 vitest.
 */
test.describe('대시보드 파이 위젯 — 카테고리 1000개 (WD-307)', () => {
  test('범례가 위젯 밖으로 넘치지 않고 스크롤되며, 파이가 범례 위에 있고 안내가 한 줄이다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    // 1000조각 파이 + 범례 1000개의 첫 렌더가 무거워 호스트 부하에서 수십 초 걸린다.
    // 측정(제목 표시까지): 감속 없음 2.7초 / CPU 4배 9.6초 / CPU 8배 24.7초.
    // 느린 단계는 아래 45초 개별 제한이 맡으므로 시험 전체는 그 위에 여유만 둔 60초로 —
    // test.slow()(90초)면 뒤 단계가 멈출 때 시도마다 90초를 쓴다.
    test.setTimeout(60_000);
    await setupManyPieDashboard(page);

    await page.goto('/analytics/dashboards/1');
    const title = page.getByText('많은 항목 파이').first();
    // 위젯 제목은 1000조각 그리기가 끝나야 보인다 — 45초는 위 최악 측정의 약 1.8배라 큰 렌더 회귀는 여전히 실패한다.
    await expect(title).toBeVisible({ timeout: 45_000 });
    // 많은 항목 안내 문구·범례 항목·기타 조각·색 구분은 vitest 가 본다 — 여기는 위젯 안 위치·크기만 본다.
    await expect(page.getByTestId('pie-many-categories-notice')).toBeVisible();

    // 범례는 상한 높이 안에서 스크롤된다(내용이 상자보다 길다)
    const legend = page.locator('.recharts-legend-wrapper');
    await expect(legend).toBeVisible();
    const legendMetrics = await legend.evaluate((el) => ({
      top: el.getBoundingClientRect().top,
      bottom: el.getBoundingClientRect().bottom,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    // WD-852: 범례가 큰 순 50개 + 「기타」로 줄어 이제 넘치지 않을 수도 있다 — 스크롤 여부 대신
    // 「범례 높이가 상한(위젯 높이의 40%) 이하」를 본다. 넘치지 않아도 상한 안이면 위젯 밖으로 나가지 않는다.
    // 상한은 컴포넌트가 쓰는 측정 높이(.recharts-responsive-container) 기준이므로 같은 요소로 잰다.
    const chartHeight = (await page.locator('.recharts-responsive-container').first().boundingBox())!.height;
    expect(legendMetrics.clientHeight).toBeLessThanOrEqual(chartHeight * 0.4 + 1);

    // 범례가 위젯 제목 위로 넘치지 않는다 — 이전에는 범례가 카드 위쪽 경계를 넘어 제목을 덮었다.
    const titleBox = (await title.boundingBox())!;
    expect(legendMetrics.top).toBeGreaterThanOrEqual(titleBox.y + titleBox.height);

    // 파이는 그려져 있고 범례 위에 있다 — 많은 항목이면 진입 애니메이션을 끄므로 기다리지 않는다.
    const sectors = await page.locator('path.recharts-sector').evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom };
      }),
    );
    expect(Math.max(...sectors.map((b) => b.bottom))).toBeLessThanOrEqual(legendMetrics.top + 1);

    // 안내는 한 줄이라 파이를 덮지 않는다
    const noticeBox = (await page.getByTestId('pie-many-categories-notice').boundingBox())!;
    expect(noticeBox.height).toBeLessThan(24);
    expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(Math.min(...sectors.map((b) => b.top)) + 1);

    // 범례 아래쪽도 위젯 칸 안에 있다 — 위·아래 모두 넘치지 않는다.
    const gridItem = page.locator('.react-grid-item').filter({ has: title });
    if ((await gridItem.count()) > 0) {
      const itemBox = (await gridItem.first().boundingBox())!;
      expect(legendMetrics.bottom).toBeLessThanOrEqual(itemBox.y + itemBox.height + 1);
    }
  });

  test('기타 조각에 마우스를 올리면 개수와 합계가 툴팁에 뜬다 (WD-852)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    test.setTimeout(60_000);
    const rows = await setupManyPieDashboard(page);

    await page.goto('/analytics/dashboards/1');
    await expect(page.getByText('많은 항목 파이').first()).toBeVisible({ timeout: 45_000 });

    // 기대값은 같은 데이터로 계산한다 — 0.5° 미만(v*360 < 0.5*합) 조각의 개수와 합.
    const total = rows.reduce((sum, r) => sum + r.v, 0);
    const small = rows.filter((r) => r.v * 360 < 0.5 * total);
    const smallSum = small.reduce((sum, r) => sum + r.v, 0);

    await page.locator('[data-testid="pie-other-slice"]').hover();
    const tooltip = page.locator('.recharts-tooltip-wrapper');
    const otherName = `기타 (${small.length.toLocaleString('ko-KR')}개)`;
    await expect(tooltip).toContainText(otherName);
    // 툴팁 formatter 는 값을 그대로(천 단위 구분 없이) 보인다 — 값 요소 전체가 합계와 정확히 같아야 한다(부분 일치 방지).
    await expect(tooltip.locator('.recharts-tooltip-item-value')).toHaveText(String(smallSum));
    // 툴팁의 기타 개수는 범례의 회색 기타 항목 개수와 같다.
    await expect(page.locator('.recharts-legend-wrapper li').filter({ hasText: otherName })).toHaveCount(1);
  });
});

/** 음수·결측 행이 섞인 파이 대시보드 목 설정 — 제외 안내 두 줄이 함께 뜬다(WD-2042). */
async function setupExcludedPieDashboard(
  page: Page,
  size: { width: number; height: number },
  chartType: 'PIE' | 'DONUT' = 'PIE',
) {
  const rows = [
    { cat: '가', v: -5 },
    { cat: '가', v: 10 },
    { cat: null, v: null },
    { cat: '다', v: 0 },
  ];
  await mockPieDashboard(page, { name: '제외 안내 파이', columns: ['cat', 'v'], rows, size, chartType });
}

/** 파이가 그림 칸 위아래 안에 있고 범례(있으면)와 겹치지 않는지 한 번에 잰다(1px 오차 허용). */
const measurePieFit = (page: Page) =>
  page.locator('[data-chart-drawing]').evaluate((drawing) => {
    const area = drawing.getBoundingClientRect();
    const sectors = Array.from(drawing.querySelectorAll('path.recharts-sector')).map((el) => el.getBoundingClientRect());
    const top = Math.min(...sectors.map((b) => b.top));
    const bottom = Math.max(...sectors.map((b) => b.bottom));
    const legend = drawing.querySelector('.recharts-legend-wrapper');
    return {
      insideDrawing: top >= area.top - 1 && bottom <= area.bottom + 1,
      // 겹치지 않으려고 알아볼 수 없게 줄지도 않는다(지름 20px 이상)
      bigEnough: bottom - top >= 20,
      clearOfLegend: legend === null || bottom <= legend.getBoundingClientRect().top + 1,
    };
  });

/** 스크롤 칸이 끝까지 내려갔는지(1px 오차 허용). */
const isScrolledToEnd = (box: Locator) =>
  box.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1);

/**
 * WD-2042: 좁은 위젯에서 안내 문구가 한 줄로 잘려(말줄임표도 없이) 뒷부분을 읽을 수 없었다.
 * 줄바꿈·아이콘 위치·파이와의 겹침(기하)만 본다 — 안내 문구 자체는 vitest.
 */
test.describe('대시보드 파이 위젯 — 좁은 폭 안내 (WD-2042)', { tag: '@layout' }, () => {
  test('좁은 위젯에서 제외 안내가 줄바꿈되어 끝까지 보이고 파이와 겹치지 않는다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 800, height: 700 });
    await setupExcludedPieDashboard(page, { width: 6, height: 4 });
    await page.goto('/analytics/dashboards/1');

    const negative = page.getByTestId('pie-negative-notice');
    const missing = page.getByTestId('pie-missing-notice');
    await expect(negative).toBeVisible();
    await expect(missing).toBeVisible();

    // 격자가 자리 잡기 전에 재면 폭·높이가 어긋나므로 모두 한 번에 재고, 값이 맞을 때까지 다시 잰다
    const measure = () =>
      page.getByTestId('chart-figure').evaluate((figure) => {
        const box = (selector: string) => figure.querySelector(selector)!.getBoundingClientRect();
        const paragraph = box('[data-testid="pie-negative-notice"]');
        const icon = box('[data-testid="pie-negative-notice"] svg');
        const notices = ['pie-negative-notice', 'pie-missing-notice'].map(
          (id) => figure.querySelector(`[data-testid="${id}"]`)!,
        );
        return {
          // 두 줄 이상 — 폭이 실제로 좁다는 전제이자, 잘리지 않고 감겼다는 결과
          noticesMultiLine: notices.every((el) => el.getBoundingClientRect().height > 24),
          noticesNotClipped: notices.every((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth),
          // 감긴 줄의 경고 아이콘은 줄어들지 않고 첫 줄(16px) 안에 있다
          iconKeepsSize: Math.abs(icon.width - 14) <= 1,
          iconOnFirstLine: icon.top >= paragraph.top - 1 && icon.bottom <= paragraph.top + 16 + 1,
          // 그림 영역은 안내 아래에서 시작한다
          drawingBelowNotice: box('[data-chart-drawing]').top >= box('[data-testid="pie-missing-notice"]').bottom - 1,
        };
      });
    await expect.poll(measure).toEqual({
      noticesMultiLine: true,
      noticesNotClipped: true,
      iconKeepsSize: true,
      iconOnFirstLine: true,
      drawingBelowNotice: true,
    });
  });

  test('좁은 위젯에서 안내가 감겨 그림이 낮아져도 도넛 고리가 남는다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 800, height: 700 });
    await setupExcludedPieDashboard(page, { width: 6, height: 4 }, 'DONUT');
    await page.goto('/analytics/dashboards/1');

    await expect(page.getByTestId('pie-negative-notice')).toBeVisible();
    // 바깥 반지름이 안쪽보다 작아지면 recharts 가 조각을 하나도 그리지 않는다
    await expect(page.locator('[data-chart-drawing] path.recharts-sector').first()).toBeVisible();
  });

  test('가장 작은 위젯에서도 안내가 그림을 밀어내지 않고 칸 안에서 스크롤된다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupExcludedPieDashboard(page, { width: 2, height: 2 });
    await page.goto('/analytics/dashboards/1');

    const notices = page.getByTestId('pie-notices');
    await expect(notices).toBeVisible();
    // 격자 배치가 움직이는 중에 재지 않게 값이 맞을 때까지 다시 잰다 — 안내 칸은 차트의 절반 이하이면서 넘친다
    const measure = () =>
      notices.evaluate((el) => {
        const root = el.parentElement!;
        const drawing = root.querySelector('[data-chart-drawing]')!;
        const rootHeight = root.getBoundingClientRect().height;
        return {
          noticeRatioOk: el.getBoundingClientRect().height <= rootHeight * 0.5 + 1,
          drawingRatioOk: drawing.getBoundingClientRect().height >= rootHeight * 0.5 - 1,
          overflows: el.scrollHeight > el.clientHeight,
        };
      });
    await expect.poll(measure).toEqual({ noticeRatioOk: true, drawingRatioOk: true, overflows: true });

    // 넘친 안내는 마우스 휠로 끝까지 읽을 수 있다
    await notices.hover();
    await page.mouse.wheel(0, 500);
    await expect.poll(() => isScrolledToEnd(notices)).toBe(true);

    // 키보드로도 읽는다 — 안내 칸이 초점을 받고 End 로 끝까지 내려간다(Safari 는 스크롤 칸에 자동 초점이 없다)
    await notices.evaluate((el) => el.scrollTo(0, 0));
    await notices.focus();
    await expect(notices).toBeFocused();
    await page.keyboard.press('End');
    await expect.poll(() => isScrolledToEnd(notices)).toBe(true);
  });

  test('가장 작은 위젯에서 안내가 감겨도 파이 위아래가 그림 칸 안에 있고, 자리가 없는 범례는 숨는다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupExcludedPieDashboard(page, { width: 2, height: 2 });
    await page.goto('/analytics/dashboards/1');

    await expect(page.getByTestId('pie-notices')).toBeVisible();
    await waitForPieSettled(page);
    await expect.poll(() => measurePieFit(page)).toEqual({ insideDrawing: true, bigEnough: true, clearOfLegend: true });
    await expect(page.locator('.recharts-legend-wrapper')).toHaveCount(0);
  });

  test('안내가 없는 가장 작은 위젯은 범례를 그대로 두고 파이와 겹치지 않는다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockPieDashboard(page, {
      name: '작은 파이',
      columns: ['cat', 'v'],
      rows: [
        { cat: '가', v: 5 },
        { cat: '나', v: 10 },
        { cat: '다', v: 3 },
      ],
      size: { width: 2, height: 2 },
    });
    await page.goto('/analytics/dashboards/1');

    await expect(page.locator('.recharts-legend-wrapper')).toBeVisible();
    await waitForPieSettled(page);
    await expect.poll(() => measurePieFit(page)).toEqual({ insideDrawing: true, bigEnough: true, clearOfLegend: true });
  });

  test('표로 보기에서도 값 표가 절반 가까이 남고 안내는 스크롤해 끝까지 읽는다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setupExcludedPieDashboard(page, { width: 2, height: 2 });
    await page.goto('/analytics/dashboards/1');

    const toggle = page.getByRole('button', { name: '표로 보기' });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');

    const notices = page.getByTestId('pie-notices');
    await expect(notices).toBeVisible();
    // 안내가 감겨 길어도 값 표는 카드의 절반이 남고, 안내 스크롤 칸은 표 영역 위에서 끝난다(카드 밖·버튼과 겹치지 않는다)
    const measure = () =>
      page.getByTestId('chart-figure').evaluate((figure) => {
        const region = figure.querySelector('[role="region"]')!.getBoundingClientRect();
        // 안내를 감싼 스크롤 칸 = figure 의 첫 자식 래퍼
        const wrapper = figure.firstElementChild!.getBoundingClientRect();
        const figureHeight = figure.getBoundingClientRect().height;
        return {
          tableRatioOk: region.height >= figureHeight * 0.5 - 1,
          noticeAboveTable: wrapper.bottom <= region.top + 1,
        };
      });
    await expect.poll(measure).toEqual({ tableRatioOk: true, noticeAboveTable: true });

    // 안내는 마우스 휠로 끝까지 읽을 수 있다 — 표 모드에서는 바깥 래퍼가 스크롤한다
    await notices.hover();
    await page.mouse.wheel(0, 500);
    const wrapper = page.getByTestId('chart-figure').locator(':scope > div').first();
    await expect.poll(() => isScrolledToEnd(wrapper)).toBe(true);
  });
});

/** 조각 라벨 수와, 그림 영역 좌우 밖으로 나간 라벨 글자(1px 오차 허용, 빈 라벨은 폭 0 이라 뺀다) — 상자는 한 번에 잰다. */
const measurePieLabels = (page: Page) =>
  page.locator('[data-chart-drawing]').evaluate((drawing) => {
    const box = drawing.getBoundingClientRect();
    const labels = Array.from(drawing.querySelectorAll('.recharts-pie-label-text'));
    return {
      count: labels.length,
      overflowing: labels
        .filter((label) => {
          const r = label.getBoundingClientRect();
          return r.width > 0 && (r.left < box.left - 1 || r.right > box.right + 1);
        })
        .map((label) => label.textContent),
    };
  });

/** 긴 이름 두 조각(60%·40%)의 파이 대시보드를 창 폭 width 로 연다. */
async function openLongNamePie(
  page: Page,
  width: number,
  {
    chartType = 'PIE',
    size = { width: 6, height: 4 },
    rows = [
      { region: '서울특별시 종로구', amount: 60 },
      { region: '부산광역시 해운대구', amount: 40 },
    ],
  }: { chartType?: 'PIE' | 'DONUT'; size?: { width: number; height: number }; rows?: Record<string, unknown>[] } = {},
) {
  await page.setViewportSize({ width, height: 900 });
  await mockPieDashboard(page, { name: '긴 이름 파이', columns: ['region', 'amount'], rows, size, chartType });
  await page.goto('/analytics/dashboards/1');
}

/**
 * WD-2075: 좁은 위젯에서 조각 라벨이 그림 밖으로 잘렸다. 라벨 상자의 기하와, 줄였을 때 말줄임표가 보이는지만 본다.
 * 라벨은 진입 애니메이션 뒤에 나오므로 값이 맞을 때까지 다시 잰다.
 */
test.describe('대시보드 파이 위젯 — 조각 라벨 폭 (WD-2075)', { tag: '@layout' }, () => {
  const labelTexts = (page: Page) => page.locator('[data-chart-drawing] .recharts-pie-label-text');

  for (const width of [1024, 375]) {
    for (const chartType of ['PIE', 'DONUT'] as const) {
      test(`창 ${width}px ${chartType} 위젯에서 라벨이 그림 안에 있고 이름은 말줄임된다`, async ({ authenticatedPage: page }) => {
        await openLongNamePie(page, width, { chartType });
        await expect.poll(() => measurePieLabels(page)).toEqual({ count: 2, overflowing: [] });
        await expect(labelTexts(page)).toHaveText([/^.+… \(60%\)$/, /^.+… \(40%\)$/]);
      });
    }
  }

  test('넓은 창에서는 이름 전체가 말줄임 없이 보인다', async ({ authenticatedPage: page }) => {
    await openLongNamePie(page, 1440);
    await expect.poll(() => measurePieLabels(page)).toEqual({ count: 2, overflowing: [] });
    await expect(labelTexts(page).first()).toHaveText('서울특별시 종로구 (60%)');
  });

  test('가장 좁은 2칸 위젯에서는 잘린 라벨 대신 라벨을 생략한다', async ({ authenticatedPage: page }) => {
    await openLongNamePie(page, 1024, { size: { width: 2, height: 4 } });
    await expect.poll(() => measurePieLabels(page)).toEqual({ count: 2, overflowing: [] });
    // 이 폭에서는 파이 옆에 비율도 들어갈 자리가 없어 라벨을 생략한다(이름은 범례에서 읽는다)
    await expect(labelTexts(page)).toHaveText(['', '']);
  });

  // 조각이 하나면 라벨이 파이 왼쪽 가운데에 온다. 375px 에서는 그 자리(약 28px)에 「100%」도 안 들어가 라벨을 생략한다.
  test('조각이 하나(100%)인 좁은 창에서도 라벨이 그림 밖으로 넘치지 않는다', async ({ authenticatedPage: page }) => {
    await openLongNamePie(page, 375, { rows: [{ region: '서울특별시 종로구', amount: 60 }] });
    await expect.poll(() => measurePieLabels(page)).toEqual({ count: 1, overflowing: [] });
    await expect(labelTexts(page)).toHaveText('');
  });

  test('조각이 하나(100%)여도 비율이 그림 안에 보인다', async ({ authenticatedPage: page }) => {
    await openLongNamePie(page, 1024, { rows: [{ region: '서울특별시 종로구', amount: 60 }] });
    await expect.poll(() => measurePieLabels(page)).toEqual({ count: 1, overflowing: [] });
    await expect(labelTexts(page)).toContainText('100%');
  });
});
