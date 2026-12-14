import type { Page } from '@playwright/test';

import { createChart, createDashboard, createQueryResult, createWidget } from '../../factories/analytics.factory';
import { setupNewChartBuilderMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 막대 차트 앞 100개 자르기·안내 — 기하만 남은 E2E (WD-1285)
 *
 * 막대 수·안내 문구·유무·앞 100행 순서·표 보기 전환의 안내·캡션·고정 높이 없음은 vitest 로 옮겼다(WD-1437 —
 * src/pages/analytics/chartTypes.test.tsx, src/components/analytics/ChartWidgetDisplay.test.tsx).
 * 여기에는 happy-dom 이 재지 못하는 것만 남는다: 안내가 위젯 카드 안에 드는지·표 보기에서 figure 가 표 영역보다 부풀지 않는지(@layout).
 *
 * 결과 행이 수천 개면 막대를 전부 그리다 화면이 멈춘다. BarChartView 는 막대(행) 앞 100개만 그리고,
 * 잘렸을 때만 「막대 N개 중 앞 100개만 표시」 안내(data-testid=bar-truncation-notice)를 그리는 영역 밖에 띄운다.
 * 차트 빌더 미리보기와 대시보드 위젯 두 경로에서 막대 수·안내 유무·안내 위치를 확인한다.
 */

/** 행 i: { name: 'n'+i, value: i+1 } 로 만든 쿼리 결과 행 */
function makeRows(count: number, withCost = false) {
  return Array.from({ length: count }, (_, i) => ({
    name: `n${i}`,
    value: i + 1,
    ...(withCost ? { cost: (i + 1) * 2 } : {}),
  }));
}

/** 차트 빌더에서 쿼리를 실행해 막대 차트·X축 name 으로 맞춘다. yAxes 는 명시적으로 켜 둘 Y축 컬럼들 */
async function renderBuilderBar(page: Page, rowCount: number, yAxes: string[]) {
  const withCost = yAxes.includes('cost');
  await setupNewChartBuilderMocks(page);
  await mockApi(
    page,
    'POST',
    '/api/v1/analytics/queries/1/execute',
    createQueryResult({
      columns: withCost ? ['name', 'value', 'cost'] : ['name', 'value'],
      rows: makeRows(rowCount, withCost),
      totalRows: rowCount,
    }),
  );
  await page.goto('/analytics/charts/new');
  await page.getByRole('combobox', { name: '저장된 쿼리' }).click();
  await page.getByRole('option', { name: '저장 쿼리 1' }).click();
  await page.getByRole('button', { name: '쿼리 실행' }).click();
  await expect(page.getByText(/행 로드됨/).first()).toBeVisible();
  // 실행 후 자동 추천 차트 종류·축이 달라질 수 있어 막대·X축을 못박는다
  await page.getByRole('group', { name: '차트 타입' }).getByRole('button', { name: '막대 차트' }).click();
  await page.getByRole('combobox', { name: 'X축' }).click();
  await page.getByRole('option', { name: 'name', exact: true }).click();
  const yGroup = page.getByRole('group', { name: 'Y축 (다중 선택)' });
  for (const y of yAxes) {
    await yGroup.getByLabel(y).check();
  }
  // 그린 계열이 yAxes 와 정확히 같아야 막대 수 단언이 뜻을 가진다 — 자동 추천이 켜 둔 다른 컬럼이 남지 않았는지 본다
  const columns = withCost ? ['name', 'value', 'cost'] : ['name', 'value'];
  for (const col of columns) {
    const box = yGroup.getByRole('checkbox', { name: col, exact: true });
    if (yAxes.includes(col)) await expect(box).toBeChecked();
    else await expect(box).not.toBeChecked();
  }
  await expect(page.locator('.recharts-bar-rectangle').first()).toBeVisible();
}

/**
 * 그린 첫 막대·마지막 막대가 결과 앞 100행의 처음(n0)·끝(n99)인지 툴팁 라벨로 확인한다.
 * 막대 수만 세면 뒤 100행(slice(-100))을 그려도 통과하고, X축 눈금은 recharts 가 겹치는 눈금을 건너뛰어(n0 생략) 못 쓴다.
 * hover 는 happy-dom 이 재지 못해 E2E(@input)에 남긴다 — vitest 는 막대 path 의 name 속성으로 같은 데이터를 본다.
 */
async function expectFirstHundredRows(page: Page) {
  const bars = page.locator('.recharts-bar-rectangle');
  const label = page.locator('.recharts-tooltip-label');
  // 첫 막대는 값이 작아 높이가 거의 0 이라 hover() 가 못 잡는다 — 막대 x 위, 막대 바로 위쪽(그림 영역 안)으로 마우스를 옮긴다
  for (const [bar, name] of [[bars.first(), 'n0'], [bars.last(), 'n99']] as const) {
    const box = (await bar.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 10);
    await expect(label).toHaveText(name);
  }
}

test.describe('막대 차트 앞 100개 — 첫·마지막 막대 호버 (WD-1285)', { tag: '@input' }, () => {
  test('1,000행 막대 차트의 첫·마지막 막대가 앞 100행(n0·n99)이다', async ({ authenticatedPage: page }) => {
    await renderBuilderBar(page, 1000, ['value']);
    await expect(page.locator('.recharts-bar-rectangle')).toHaveCount(100);
    await expectFirstHundredRows(page);
  });

  test('계열 2개여도 첫·마지막 막대가 앞 100행(n0·n99)이다', async ({ authenticatedPage: page }) => {
    await renderBuilderBar(page, 1000, ['value', 'cost']);
    await expect(page.locator('.recharts-bar-rectangle')).toHaveCount(200);
    await expectFirstHundredRows(page);
  });
});

test.describe('막대 차트 앞 100개 자르기 — 위치·빈칸 (WD-1285)', { tag: '@layout' }, () => {
  test('표 보기로 바꾸면 빈 높이가 남지 않는다 (WD-1385)', async ({ authenticatedPage: page }) => {
    await renderBuilderBar(page, 1000, ['value']);
    // 표 보기 — 막대 잘림 안내가 사라지고 표 캡션이 대신 알리는 것(문구)과 루트에 고정 height 인라인 스타일이 없는 것은 vitest 가 지킨다
    await page.getByRole('button', { name: '표로 보기' }).click();
    const fig = page.getByTestId('chart-figure');
    const region = fig.getByRole('region');
    await expect(region).toBeVisible();
    // 일반 「빈 공간 없음」 가드 — figure 가 표 영역보다 크게 부풀지 않는다(위 직접 단언이 못 잡는 다른 원인 대비)
    const figBox = (await fig.boundingBox())!;
    const regionBox = (await region.boundingBox())!;
    // 실측 여유는 0px — +2px 는 서브픽셀 반올림만 흡수한다.
    expect(figBox.height).toBeLessThanOrEqual(regionBox.height + 2);
  });

  test('대시보드 위젯 1,000행 막대도 안내를 보이고 위젯 안에 들어간다', async ({ authenticatedPage: page }) => {
    const rows = makeRows(1000);
    const widget = createWidget({ id: 1, chartId: 1, chartName: '많은 막대', chartType: 'BAR', width: 6, height: 4 });
    const chart = createChart({
      id: 1,
      name: '많은 막대',
      chartType: 'BAR',
      config: { xAxis: 'name', yAxis: ['value'] },
    });
    await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', createDashboard({ id: 1, widgets: [widget] }));
    await mockApi(page, 'GET', '/api/v1/analytics/charts/1/data', {
      chart,
      queryResult: createQueryResult({ columns: ['name', 'value'], rows, totalRows: rows.length }),
    });
    await mockApi(page, 'GET', '/api/v1/analytics/charts/1', chart);
    await mockApi(page, 'GET', '/api/v1/analytics/charts', { content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 });

    await page.goto('/analytics/dashboards/1');
    const notice = page.getByTestId('bar-truncation-notice');
    await expect(notice).toHaveText('막대 1,000개 중 앞 100개만 표시');
    await expect(page.getByText('위젯 오류')).not.toBeVisible();

    // 안내가 위젯 카드 밖으로 넘치지 않는다
    const card = page.locator('.react-grid-item').filter({ has: notice });
    const cardBox = (await card.first().boundingBox())!;
    const noticeBox = (await notice.boundingBox())!;
    expect(noticeBox.y).toBeGreaterThanOrEqual(cardBox.y - 1);
    expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(cardBox.y + cardBox.height + 1);
    expect(noticeBox.x).toBeGreaterThanOrEqual(cardBox.x - 1);
    expect(noticeBox.x + noticeBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 1);
  });
});
