import type { Locator, Page } from '@playwright/test';

import { createChart, createDashboard, createQueryResult, createWidget } from '../../factories/analytics.factory';
import { setupNewChartBuilderMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { waitForGridSettled } from '../../fixtures/frames';

/**
 * 워터폴·퍼널 차트 행 상한 자르기·안내 — 기하·호버만 남은 E2E (WD-1328)
 *
 * 그린 막대·단계 수, 안내 문구·유무, 넘침 안내, 앞 N행 순서, 표 보기 전환의 안내·캡션은 vitest 로 옮겼다(WD-1437 —
 * src/pages/analytics/chartTypes.test.tsx, src/components/analytics/ChartWidgetDisplay.test.tsx).
 * 여기에는 happy-dom 이 재지 못하는 것만 남는다: 안내·그림이 위젯 카드 안에 드는지·390px 한 줄·라벨 세로 겹침·표 아래 빈칸(@layout), 가려진 단계의 툴팁 호버(@input).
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

/** 위젯 하나(chartType)가 든 대시보드를 모킹하고 연다. rows 는 차트 데이터 응답으로 그대로 쓴다 — 워터폴·퍼널이 함께 쓴다. settleGrid 는 격자 카드 전환 대기 여부 */
async function openChartDashboard(
  page: Page,
  chartType: 'WATERFALL' | 'FUNNEL',
  rows: { name: string; value: number | string }[],
  widgetHeight = 4,
  settleGrid = true,
) {
  const widget = createWidget({ id: 1, chartId: 1, chartName: '많은 단계', chartType, width: 6, height: widgetHeight });
  const chart = createChart({ id: 1, name: '많은 단계', chartType, config: { xAxis: 'name', yAxis: ['value'] } });
  await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', createDashboard({ id: 1, widgets: [widget] }));
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1/data', {
    chart,
    queryResult: createQueryResult({ columns: ['name', 'value'], rows, totalRows: rows.length }),
  });
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1', chart);
  await mockApi(page, 'GET', '/api/v1/analytics/charts', { content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 });
  await page.goto('/analytics/dashboards/1');
  // WD-1396: 처음 폭 1280 배치 뒤 실제 폭으로 줄어드는 카드 폭 전환(200ms)이 끝난 뒤에 위치를 읽게 한다.
  // 390px 처럼 격자 항목이 없는 좁은 화면에서는 기다릴 대상이 없어 settleGrid=false 로 건너뛴다.
  if (settleGrid) await waitForGridSettled(page);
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

/**
 * 「표로 보기」 상태에서 차트 뷰 루트(testId)에 고정 height 인라인 스타일이 없고,
 * figure 가 표 영역보다 크게 부풀지 않는지(표 아래 빈칸 없음) 본다 — WD-1328 리뷰 후속(BarChartView 의 WD-1385 와 같은 기준)
 */
async function expectTableWithoutGap(page: Page, rootTestId: string) {
  const fig = page.getByTestId('chart-figure');
  const region = fig.getByRole('region');
  await expect(region).toBeVisible();
  expect((await fig.getByTestId(rootTestId).getAttribute('style')) ?? '').not.toContain('height');
  const figBox = (await fig.boundingBox())!;
  const regionBox = (await region.boundingBox())!;
  // +2px 는 서브픽셀 반올림만 흡수한다
  expect(figBox.height).toBeLessThanOrEqual(regionBox.height + 2);
}

/** 워터폴의 양수 막대(두 번째 Bar 계열, fill var(--success)) — 투명 base·음수 계열 사각형과 섞이지 않게 fill 로 거른다 */
function positiveBars(page: Page) {
  return page.locator('.recharts-bar-rectangle path[fill="var(--success)"]');
}

test.describe('워터폴 앞 100개 — 첫·마지막 막대 호버 (WD-1328)', { tag: '@input' }, () => {
  test('1,000행 워터폴의 첫·마지막 막대가 앞 100행(n0·n99)이다', async ({ authenticatedPage: page }) => {
    await renderBuilderChart(page, '폭포 차트', makeRows(1000));
    await expect(positiveBars(page)).toHaveCount(100);
    // 첫·마지막 막대가 앞 100행의 처음(n0)·끝(n99)인지 툴팁 라벨로 확인한다
    // n0 막대는 값 1 이라 높이가 1px 미만이어서 막대 가운데를 가리키면 hover 가 불안정했다(WD-1328 리뷰 후속).
    // 툴팁은 X 카테고리 단위로 뜨므로 x 는 막대 가운데, y 는 그리기 영역(격자) 세로 가운데로 고정한다.
    const label = page.locator('.recharts-tooltip-label');
    const grid = (await page.locator('.recharts-cartesian-grid').first().boundingBox())!;
    const midY = grid.y + grid.height / 2;
    for (const [bar, name] of [[positiveBars(page).first(), 'n0'], [positiveBars(page).last(), 'n99']] as const) {
      const box = (await bar.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, midY);
      await expect(label).toHaveText(name);
    }
  });
});

test.describe('워터폴 안내 위치 (WD-1328)', { tag: '@layout' }, () => {
  test('대시보드 위젯 1,000행 워터폴도 안내가 위젯 안에 들어간다', async ({ authenticatedPage: page }) => {
    await openChartDashboard(page, 'WATERFALL', makeRows(1000));
    const notice = page.getByTestId('waterfall-truncation-notice');
    await expect(notice).toHaveText('단계 1,000개 중 앞 100개만 표시');
    await expect(page.getByText('위젯 오류')).not.toBeVisible();

    // 안내와 그림 모두 위젯 카드 밖으로 넘치지 않는다
    await expectInsideCard(page, notice);
  });
});

test.describe('퍼널 안내 위치·단계 라벨 (WD-1328)', () => {
  test('1,000행 퍼널의 단계 라벨이 세로로 서로 겹치지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await renderBuilderChart(page, '퍼널', makeRows(1000));
    const labels = page.locator('svg text').filter({ hasText: /^n\d+: / });
    await expect(labels).toHaveCount(20);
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

  test('대시보드 위젯 1,000행 퍼널도 안내가 위젯 안에 들어간다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await openChartDashboard(page, 'FUNNEL', makeRows(1000));
    const notice = page.getByTestId('funnel-truncation-notice');
    await expect(notice).toHaveText('단계 1,000개 중 앞 20개만 표시');
    await expect(page.getByText('위젯 오류')).not.toBeVisible();
    // 안내와 그림 모두 위젯 카드 밖으로 넘치지 않는다
    await expectInsideCard(page, notice);
  });

  test('390px 폭에서 안내가 한 줄로 잘려 보인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openChartDashboard(page, 'FUNNEL', makeRows(1000), 4, false);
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

  for (const widgetHeight of [2, 4]) {
    test(
      '높이 ' + widgetHeight + ' 위젯의 20단계 퍼널은 라벨을 간격을 두고 남겨 겹치지 않게 한다 (WD-1328 리뷰 후속)',
      { tag: ['@layout', '@input'] },
      async ({ authenticatedPage: page }) => {
        await openChartDashboard(page, 'FUNNEL', makeRows(20), widgetHeight);
        await expect(page.locator('.recharts-funnel-trapezoid')).toHaveCount(20);
        const labels = page.locator('svg text').filter({ hasText: /^n\d+: / });
        // 첫 단계 라벨은 늘 남는다 — 라벨이 전부 사라지지 않는다
        await expect(labels.first()).toHaveText('n0: 1');
        const count = await labels.count();
        // 사다리꼴이 글자보다 얇아 모두 그리면 겹치므로 일부만 남는다
        expect(count).toBeGreaterThan(1);
        expect(count).toBeLessThan(20);
        const boxes = await labels.evaluateAll((els) =>
          els.map((e) => {
            const r = e.getBoundingClientRect();
            return { top: r.top, bottom: r.bottom };
          }),
        );
        // 남은 라벨은 세로로 서로 겹치지 않는다
        for (let i = 0; i < boxes.length - 1; i++) {
          expect(boxes[i].bottom).toBeLessThanOrEqual(boxes[i + 1].top + 1);
        }
        // 라벨을 숨긴 단계도 값은 툴팁으로 본다 — 두 번째 단계(n1, 라벨 숨김)를 가리킨다.
        // 가운데는 위 단계(n0) 라벨 글자가 덮고 있을 수 있어, 가로 30% 지점(글자 밖·사다리꼴 안)을 가리킨다
        const second = (await page.locator('.recharts-funnel-trapezoid').nth(1).boundingBox())!;
        await page.mouse.move(second.x + second.width * 0.3, second.y + second.height / 2);
        await expect(page.locator('.recharts-tooltip-wrapper')).toContainText('n1');
      },
    );
  }
});

/**
 * 표 보기 전환 (WD-1328 리뷰 후속) — 표로 보기에서 그림 보기로 돌아와도, 표 보기에서 figure 가 표 영역보다 크게 부풀지 않는다(표 아래 빈칸 없음).
 * 잘림 안내가 사라지고 돌아오는 것·고정 높이 인라인 스타일 없음·표 캡션은 vitest 로 옮겼다.
 */
test.describe('표 보기 전환 — 표 아래 빈칸 없음 (WD-1328 리뷰 후속)', { tag: '@layout' }, () => {
  for (const c of [
    { typeLabel: '폭포 차트', rootId: 'waterfall-chart-root' },
    { typeLabel: '퍼널', rootId: 'funnel-chart-root' },
  ] as const) {
    test(c.typeLabel + ' — 표 보기에서 figure 가 표 영역보다 크게 부풀지 않는다', async ({ authenticatedPage: page }) => {
      await renderBuilderChart(page, c.typeLabel, makeRows(1000));
      await page.getByRole('button', { name: '표로 보기' }).click();
      await expectTableWithoutGap(page, c.rootId);
    });
  }
});
