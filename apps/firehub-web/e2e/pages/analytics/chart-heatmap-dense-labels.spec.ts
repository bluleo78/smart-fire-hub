/**
 * 히트맵 행·열이 많을 때 이름·값 솎기 E2E (WD-2057)
 *
 * 솎는 규칙·안내 문구는 vitest 가 본다. 여기에는 실제 브라우저에서 실제 글꼴로만 잴 수 있는 것만 둔다 —
 * 남은 이름표가 서로 겹치지 않고, 안내·그림이 겹치거나 위젯 밖으로 넘치지 않는지(@layout).
 */
import type { Locator, Page } from '@playwright/test';

import { createChart, createDashboard, createQueryResult, createSavedQueryList, createWidget } from '../../factories/analytics.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectWithin, expectWrapped } from '../../fixtures/long-name-layout';

const CHART = createChart({
  id: 1,
  name: '빽빽한 히트맵',
  chartType: 'HEATMAP',
  config: { xAxis: 'r', yAxis: ['col'], valueColumn: 'val' },
});

type Row = { r: string; col: string; val: number };

const resultOf = (rows: Row[]) => createQueryResult({ columns: ['r', 'col', 'val'], rows, totalRows: rows.length });
const gridRows = (rows: string[], cols: string[]): Row[] =>
  rows.flatMap((r, i) => cols.map((col, j) => ({ r, col, val: (i + j) % 100 })));

// 330일 × 종류 3개와 행·열을 바꾼 것
// 인자가 epoch 숫자라 KST 해석 문제가 없다(#691 예외)
// eslint-disable-next-line no-restricted-syntax
const DAYS = Array.from({ length: 330 }, (_, i) => new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10));
const KINDS = ['화재', '구조', '구급'];
const CASES = [
  { name: '행 330개 × 열 3개', result: resultOf(gridRows(DAYS, KINDS)) },
  { name: '행 3개 × 열 330개', result: resultOf(gridRows(KINDS, DAYS)) },
];

type QueryResult = ReturnType<typeof resultOf>;

/** 저장된 히트맵(차트 1)을 차트 편집에서 열고 쿼리를 실행해 미리보기를 그린다 */
async function openBuilderWithPreview(page: Page, result: QueryResult) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1', CHART);
  await mockApi(page, 'GET', '/api/v1/analytics/queries', createPageResponse(createSavedQueryList(3)));
  await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', result);
  await page.goto('/analytics/charts/1');
  await page.getByRole('button', { name: '쿼리 실행' }).click();
  return page.getByTestId('chart-builder-preview');
}

/** 히트맵 위젯 하나짜리 대시보드(id 1)를 열고 위젯 본문을 돌려준다 */
async function openDashboard(page: Page, result: QueryResult, size = { width: 6, height: 4 }) {
  const widget = createWidget({ id: 1, chartId: 1, chartName: CHART.name, chartType: 'HEATMAP', ...size });
  await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', createDashboard({ id: 1, widgets: [widget] }));
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1/data', { chart: CHART, queryResult: result });
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1', CHART);
  await mockApi(page, 'GET', '/api/v1/analytics/charts', createPageResponse([], { size: 20 }));
  await page.goto('/analytics/dashboards/1');
  const body = page.getByTestId('dashboard-widget-chart-area');
  // 라우트(lazy 청크)·데이터 로드를 측정 대기와 따로 기다린다(WD-854)
  await expect(body).toBeVisible();
  return body;
}

/** 화면 좌표 상자 — 없으면 시험을 멈춘다 */
async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('상자를 읽지 못했다');
  return box;
}

/** 축 이름표(칸 밖의 글자) — 행 이름은 end, 열 이름은 middle 정렬이다. 상자는 축 방향의 앞·뒤 끝만 담는다 */
function axisLabels(svg: Locator, axis: 'row' | 'col') {
  return svg.evaluate((root, ax) => {
    const anchor = ax === 'row' ? 'end' : 'middle';
    return Array.from(root.querySelectorAll(`text[text-anchor="${anchor}"]`))
      .filter((t) => !t.closest('[data-testid^="cell."]'))
      .map((t) => {
        const r = t.getBoundingClientRect();
        return { text: t.textContent ?? '', start: ax === 'row' ? r.top : r.left, end: ax === 'row' ? r.bottom : r.right };
      })
      .sort((a, b) => a.start - b.start);
  }, axis);
}

/** 이웃한 이름표끼리 겹치지 않는다 — 0~1개면 검사가 헛통과하므로 2개 이상인지도 본다 */
async function expectNoOverlap(svg: Locator, axis: 'row' | 'col') {
  const labels = await axisLabels(svg, axis);
  expect(labels.length).toBeGreaterThanOrEqual(2);
  for (let i = 1; i < labels.length; i++) {
    expect(labels[i - 1].end, `${labels[i - 1].text} / ${labels[i].text}`).toBeLessThanOrEqual(labels[i].start + 0.5);
  }
}

test.describe('히트맵 — 행·열이 많으면 이름·값을 솎는다 (WD-2057)', () => {
  for (const c of CASES) {
    test(`차트 편집 미리보기에서 ${c.name}의 이름표가 겹치지 않고 값은 숨는다`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      const preview = await openBuilderWithPreview(page, c.result);
      const svg = preview.locator('[data-chart-drawing] svg');
      await expect(preview.getByTestId('heatmap-dense-notice')).toBeVisible();
      await expect(async () => {
        await expectNoOverlap(svg, 'row');
        await expectNoOverlap(svg, 'col');
        await expect(svg.locator('[data-testid^="cell."]')).toHaveCount(990);
        await expect(svg.locator('[data-testid^="cell."] text')).toHaveCount(0);
      }).toPass();
    });

    test(`대시보드 위젯에서 ${c.name}의 이름표가 겹치지 않고 안내·그림이 본문 안에 있다`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      const body = await openDashboard(page, c.result);
      const svg = body.locator('[data-chart-drawing] svg');
      const notice = body.getByTestId('heatmap-dense-notice');
      await expect(notice).toBeVisible();
      await expect(async () => {
        await expectNoOverlap(svg, 'row');
        await expectNoOverlap(svg, 'col');
        await expectWithin(notice, body);
        const b = await boxOf(body);
        const n = await boxOf(notice);
        const s = await boxOf(svg);
        expect(n.y).toBeGreaterThanOrEqual(b.y);
        expect(n.y + n.height).toBeLessThanOrEqual(s.y + 0.5);
        expect(s.y + s.height).toBeLessThanOrEqual(b.y + b.height + 0.5);
        expect(s.x).toBeGreaterThanOrEqual(b.x);
        expect(s.x + s.width).toBeLessThanOrEqual(b.x + b.width + 0.5);
      }).toPass();
    });
  }

  // 폭 3칸 위젯의 차트는 AI 챗 패널의 차트(약 245px)와 비슷하게 좁고, 2칸(약 153px)은 그림이 그려지는 가장 좁은 폭에 가깝다
  for (const { width, text, max } of [
    { width: 3, text: '칸이 작아 이름 일부와 값을 숨겼습니다.', max: 300 },
    { width: 2, text: '이름 일부·값 숨김', max: 200 },
  ]) {
    test(`폭 ${width}칸 위젯에서도 안내 문구가 잘리지 않는다`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      const body = await openDashboard(page, CASES[0].result, { width, height: 4 });
      const notice = body.getByTestId('heatmap-dense-notice');
      await expect(notice).toHaveText(text);
      await expect(async () => {
        expect((await boxOf(notice)).width).toBeLessThan(max);
        await expectWrapped(notice);
      }).toPass();
    });
  }

  test('낮은 위젯에서는 안내를 빼고 그림을 살린다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const body = await openDashboard(page, CASES[0].result, { width: 6, height: 2 });
    const svg = body.locator('[data-chart-drawing] svg');
    await expect(svg).toBeVisible();
    await expect(async () => {
      // 격자가 이름 한두 줄 높이라 행 이름이 330개에서 그만큼으로 준다
      const rowNames = (await axisLabels(svg, 'row')).length;
      expect(rowNames).toBeGreaterThanOrEqual(1);
      expect(rowNames).toBeLessThanOrEqual(2);
      await expectNoOverlap(svg, 'col');
      await expect(svg.locator('[data-testid^="cell."]')).toHaveCount(990);
      await expect(body.getByTestId('heatmap-dense-notice')).toHaveCount(0);
    }).toPass();
  });

  test('겹친 값 안내와 솎음 안내가 서로 겹치지 않고 둘 다 그림 위에 있다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const rows = gridRows(DAYS, KINDS);
    const preview = await openBuilderWithPreview(page, resultOf([...rows, ...rows.slice(0, 5)]));
    const merged = preview.getByTestId('heatmap-aggregation-notice');
    const dense = preview.getByTestId('heatmap-dense-notice');
    const svg = preview.locator('[data-chart-drawing] svg');
    await expect(merged).toBeVisible();
    await expect(dense).toBeVisible();
    await expect(async () => {
      const m = await boxOf(merged);
      const d = await boxOf(dense);
      const s = await boxOf(svg);
      expect(m.y + m.height).toBeLessThanOrEqual(d.y + 0.5);
      expect(d.y + d.height).toBeLessThanOrEqual(s.y + 0.5);
    }).toPass();
  });

  test('긴 열 이름은 말줄임표로 줄고 이웃 이름과 겹치지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 솎이면 step 배수 자리만 남으므로 긴 이름은 첫 열에 둔다
    const long = '아주긴열이름'.repeat(7).slice(0, 40);
    const cols = [long, ...Array.from({ length: 9 }, (_, i) => `열${i + 1}`)];
    const preview = await openBuilderWithPreview(page, resultOf(gridRows(['가', '나'], cols)));
    const svg = preview.locator('[data-chart-drawing] svg');
    await expect(svg).toBeVisible();
    await expect(async () => {
      await expectNoOverlap(svg, 'col');
      const [first, ...rest] = (await axisLabels(svg, 'col')).map((l) => l.text);
      expect(first.startsWith('아주긴')).toBe(true);
      expect(first.endsWith('…')).toBe(true);
      // 나머지 짧은 이름은 줄지 않고 온전하다
      expect(rest.every((name) => cols.includes(name))).toBe(true);
    }).toPass();
  });

  test('긴 행 이름은 여백을 넓혀 다 보이고, 자리가 없으면 말줄임표로 줄어 그림 왼쪽 밖으로 나가지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 앞부분만 다른 이름(앞이 잘리면 똑같이 보인다)과 끝만 다른 이름(줄이면 똑같이 보인다)
    const rows = ['서울특별시 강남구 역삼119안전센터', '부산광역시 강남구 역삼119안전센터', '2026-01-01 08:00', '2026-01-01 09:00'];
    const result = resultOf(gridRows(rows, KINDS));
    const expectInside = async (svg: Locator, expected: (string | RegExp)[]) => {
      await expect(svg).toBeVisible();
      await expect(async () => {
        const names = (await axisLabels(svg, 'row')).map((l) => l.text);
        expect(names).toHaveLength(expected.length);
        expected.forEach((e, i) => (typeof e === 'string' ? expect(names[i]).toBe(e) : expect(names[i]).toMatch(e)));
        const left = (await boxOf(svg)).x;
        for (const name of names) expect((await boxOf(svg.getByText(name, { exact: true }))).x).toBeGreaterThanOrEqual(left - 0.5);
      }).toPass();
    };

    const preview = await openBuilderWithPreview(page, result);
    await expectInside(preview.locator('[data-chart-drawing] svg'), rows);

    // 폭 3칸(약 246px) — 시각은 다 들어가고 긴 이름만 준다
    const body = await openDashboard(page, result, { width: 3, height: 4 });
    await expectInside(body.locator('[data-chart-drawing] svg'), [/^서울특별시.*…$/, /^부산광역시.*…$/, rows[2], rows[3]]);
  });
});
