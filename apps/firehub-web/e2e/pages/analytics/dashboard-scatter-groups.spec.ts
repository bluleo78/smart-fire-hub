import { createChart, createDashboard, createQueryResult, createWidget } from '../../factories/analytics.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 대시보드 산점도 위젯 — 그룹이 많은 범례의 높이 상한 (WD-2058)
 *
 * 「그룹」 값이 많으면 범례가 카드를 넘고 플롯이 눌려 점이 사라졌다. 범례가 그림 영역의 40% 안에서
 * 스크롤되고 점·격자가 남는지(기하)를 본다 — 묶기 규칙·안내 문구·그리기 순서는 vitest 가 본다.
 */
async function setupScatterDashboard(page: import('@playwright/test').Page, groupCount: number) {
  // 그룹마다 점 2개, 이름은 길게 — 범례가 상한보다 확실히 길어지도록
  const rows = Array.from({ length: groupCount * 2 }, (_, i) => ({
    x: i % 37,
    y: (i * 7) % 101,
    region: `수도권 남부 광역 소방 관할 구역 ${(i % groupCount) + 1}`,
  }));
  const widget = createWidget({ id: 1, chartId: 1, chartName: '그룹 산점도', chartType: 'SCATTER', width: 6, height: 4 });
  const chart = createChart({
    id: 1,
    name: '그룹 산점도',
    chartType: 'SCATTER',
    config: { xAxis: 'x', yAxis: ['y'], groupBy: 'region', showLegend: true },
  });
  await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', createDashboard({ id: 1, widgets: [widget] }));
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1/data', {
    chart,
    queryResult: createQueryResult({ columns: ['x', 'y', 'region'], rows, totalRows: rows.length }),
  });
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1', chart);
  await mockApi(page, 'GET', '/api/v1/analytics/charts', { content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 });
}

/** 위젯 카드·그림 영역·범례·플롯 격자의 화면 좌표를 한 번에 잰다 */
function measure(page: import('@playwright/test').Page) {
  return page.locator('.react-grid-item').evaluate((card) => {
    const box = (el: Element) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height };
    };
    const legend = card.querySelector('.recharts-legend-wrapper')!;
    const scroller = card.querySelector('[data-testid="scatter-legend-scroll"]')!;
    const grid = box(card.querySelector('.recharts-cartesian-grid')!);
    const symbols = Array.from(card.querySelectorAll('.recharts-scatter-symbol'), box);
    return {
      card: box(card),
      drawing: box(card.querySelector('.recharts-responsive-container')!),
      legend: box(legend),
      legendScroll: scroller.scrollHeight,
      legendClient: scroller.clientHeight,
      grid,
      // 플롯 안에 온전히 놓인 점 수(반지름 만큼의 걸침은 허용)
      visibleSymbols: symbols.filter(
        (s) => s.top >= grid.top - 5 && s.bottom <= grid.bottom + 5 && s.left >= grid.left - 5 && s.right <= grid.right + 5,
      ).length,
    };
  });
}

/** 좌표가 두 번 연속 같고 ready 를 만족할 때까지 기다려 그 값을 돌려준다 */
async function measureWhenStable(
  page: import('@playwright/test').Page,
  ready: (m: Awaited<ReturnType<typeof measure>>) => boolean = () => true,
) {
  let previous = '';
  let latest!: Awaited<ReturnType<typeof measure>>;
  await expect
    .poll(
      async () => {
        latest = await measure(page);
        const now = JSON.stringify(latest);
        const stable = now === previous && ready(latest);
        previous = now;
        return stable;
      },
      { intervals: [300], timeout: 15_000 },
    )
    .toBe(true);
  return latest;
}

test.describe('대시보드 산점도 위젯 — 많은 그룹 (WD-2058)', { tag: '@layout' }, () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  for (const groupCount of [150, 30]) {
    test(`그룹 ${groupCount}개: 범례가 그림 영역의 40% 안에서 스크롤되고 점과 격자가 남는다`, async ({
      authenticatedPage: page,
    }) => {
      await setupScatterDashboard(page, groupCount);
      await page.goto('/analytics/dashboards/1');
      await expect(page.locator('.recharts-scatter-symbol').first()).toBeVisible();
      await expect(page.getByTestId('scatter-group-notice')).toHaveCount(groupCount > 51 ? 1 : 0);

      // 범례를 잰 뒤 플롯이 다시 배치되므로 좌표가 안정될 때까지 기다린다
      const m = await measureWhenStable(page);

      // 범례는 카드 안에 있고 그림 영역의 40% 를 넘지 않으며, 넘치는 항목은 스크롤된다
      expect(m.legend.top).toBeGreaterThanOrEqual(m.drawing.top - 1);
      expect(m.legend.bottom).toBeLessThanOrEqual(m.card.bottom + 1);
      expect(m.legend.height).toBeLessThanOrEqual(m.drawing.height * 0.4 + 1);
      expect(m.legendScroll).toBeGreaterThan(m.legendClient);
      // 플롯은 눌리지 않고 범례 위에 남으며 점이 보인다
      expect(m.grid.height).toBeGreaterThanOrEqual(80);
      expect(m.grid.bottom).toBeLessThanOrEqual(m.legend.top + 1);
      expect(m.visibleSymbols).toBeGreaterThanOrEqual(1);
    });
  }
  test('위젯 높이를 바꿔도 범례가 점을 덮지 않고, 숨긴 그림 안에는 Tab 이 멈추지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await setupScatterDashboard(page, 150);
    await page.goto('/analytics/dashboards/1');
    await expect(page.locator('.recharts-scatter-symbol').first()).toBeVisible();

    // 편집기의 크기 조절처럼 카드 높이만 바꾼다 — 창 크기는 그대로다
    for (const cardHeight of ['700px', '260px', '420px']) {
      await page.locator('.react-grid-item').evaluate((el, v) => {
        (el as HTMLElement).style.height = v;
      }, cardHeight);
      await expect
        .poll(async () => {
          const m = await measure(page);
          return (
            m.legend.height <= m.drawing.height * 0.4 + 1 &&
            m.legend.bottom <= m.card.bottom + 1 &&
            m.grid.bottom <= m.legend.top + 1
          );
        })
        .toBe(true);
    }

    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      expect(await page.evaluate(() => !!document.activeElement?.closest('[aria-hidden="true"]'))).toBe(false);
    }
  });

  test('폭이 좁아져 범례 줄이 늘어도 범례가 점을 덮지 않는다', async ({ authenticatedPage: page }) => {
    // 상한보다 짧은 범례 — 폭에 따라 줄 수가 달라진다
    await setupScatterDashboard(page, 8);
    await page.goto('/analytics/dashboards/1');
    await expect(page.locator('.recharts-scatter-symbol').first()).toBeVisible();

    const legendHeights: number[] = [];
    for (const [cardWidth, cardHeight] of [['900px', '600px'], ['300px', '600px'], ['900px', '600px']]) {
      await page.locator('.react-grid-item').evaluate((el, [w, h]) => {
        Object.assign((el as HTMLElement).style, { width: w, height: h });
      }, [cardWidth, cardHeight]);
      // 새 폭에 맞춰 배치가 끝난 뒤에 본다 — 바꾸기 전 좌표로 통과하지 않게
      const m = await measureWhenStable(page, (v) => Math.abs(v.card.right - v.card.left - parseInt(cardWidth)) <= 2);
      expect(m.grid.bottom).toBeLessThanOrEqual(m.legend.top + 1);
      expect(m.legend.bottom).toBeLessThanOrEqual(m.card.bottom + 1);
      // 플롯이 범례 바로 위까지 쓴다 — 옛(더 긴) 범례 자리가 빈칸으로 남지 않는다
      expect(m.legend.top - m.grid.bottom).toBeLessThanOrEqual(60);
      legendHeights.push(m.legend.height);
    }
    // 좁아졌을 때 실제로 줄이 늘었어야 이 시험에 뜻이 있다
    expect(legendHeights[1]).toBeGreaterThan(legendHeights[0]);
    expect(legendHeights[2]).toBe(legendHeights[0]);
  });
});
