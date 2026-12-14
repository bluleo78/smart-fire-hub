import type { Page } from '@playwright/test';

import { createChart, createDashboard, createQueryResult, createWidget } from '../../factories/analytics.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 대시보드 위젯 높이 채우기 (WD-845, WD-846)
 *
 * 폭포·트리맵·박스플롯·레이더·히스토그램·퍼널·캔들·히트맵 8개 뷰가 `height = 300` 기본값을, 게이지가
 * 280px 고정(WD-846)을 가져 위젯 높이와 상관없이 그림이 그 값으로 고정되던 문제를 검증한다. 위젯 행 수를 작게/크게 두 번 그려
 * 그림 높이가 (a) 300 이 아니고 (b) 큰 위젯이 더 크며 (c) 위젯 본문을 넘지 않는지 본다.
 */

type Case = {
  type: string;
  columns: string[];
  rows: Record<string, unknown>[];
  config: Record<string, unknown>;
  /** 그림 영역 선택자(드로잉 영역 안) */
  target: string;
};

const CATS = ['A', 'B', 'C', 'D'];
const cat = (fn: (i: number) => Record<string, unknown>) => CATS.map((c, i) => ({ name: c, ...fn(i) }));

const CASES: Case[] = [
  { type: 'WATERFALL', columns: ['name', 'v'], rows: cat((i) => ({ v: (i + 1) * 10 - 15 })), config: { xAxis: 'name', yAxis: ['v'] }, target: '.recharts-wrapper' },
  { type: 'TREEMAP', columns: ['name', 'v'], rows: cat((i) => ({ v: (i + 1) * 10 })), config: { xAxis: 'name', yAxis: ['v'] }, target: '.recharts-wrapper' },
  {
    type: 'BOXPLOT',
    columns: ['name', 'min', 'q1', 'median', 'q3', 'max'],
    rows: cat((i) => ({ min: 1, q1: 2 + i, median: 4 + i, q3: 6 + i, max: 10 + i })),
    config: { xAxis: 'name', yAxis: ['median'] },
    target: 'svg',
  },
  { type: 'RADAR', columns: ['name', 'v'], rows: cat((i) => ({ v: (i + 1) * 10 })), config: { xAxis: 'name', yAxis: ['v'] }, target: '.recharts-wrapper' },
  { type: 'HISTOGRAM', columns: ['v'], rows: Array.from({ length: 30 }, (_, i) => ({ v: i * 3 })), config: { xAxis: 'v', yAxis: ['v'], bins: 5 }, target: '.recharts-wrapper' },
  { type: 'FUNNEL', columns: ['name', 'v'], rows: cat((i) => ({ v: 100 - i * 20 })), config: { xAxis: 'name', yAxis: ['v'] }, target: '.recharts-wrapper' },
  {
    type: 'CANDLESTICK',
    columns: ['name', 'o', 'h', 'l', 'c'],
    rows: cat((i) => ({ o: 10 + i, h: 15 + i, l: 8 + i, c: 12 + i })),
    config: { xAxis: 'name', yAxis: ['c'], open: 'o', high: 'h', low: 'l', close: 'c' },
    target: 'svg',
  },
  {
    type: 'HEATMAP',
    columns: ['r', 'col', 'val'],
    rows: ['a', 'b', 'c'].flatMap((r) => ['x', 'y', 'z'].map((c, i) => ({ r, col: c, val: i + 1 }))),
    config: { xAxis: 'r', yAxis: ['col'], valueColumn: 'val' },
    target: 'svg',
  },
  // WD-846: 게이지도 280px 고정이 아니라 위젯 높이를 채운다
  { type: 'GAUGE', columns: ['name', 'v'], rows: [{ name: 'A', v: 70 }], config: { xAxis: 'name', yAxis: ['v'], min: 0, max: 100 }, target: '.recharts-wrapper' },
];

// 위젯 하나짜리 대시보드를 모킹한다 — rows·columns 는 차트 데이터, widgetWidth 는 격자 칸 수(기본 6칸)
async function setup(
  page: Page,
  c: Case,
  widgetHeight: number,
  { rows = c.rows, columns = c.columns, widgetWidth = 6 }: { rows?: Case['rows']; columns?: Case['columns']; widgetWidth?: number } = {},
) {
  const widget = createWidget({ id: 1, chartId: 1, chartName: `위젯-${c.type}`, chartType: c.type as never, width: widgetWidth, height: widgetHeight });
  const chart = createChart({ id: 1, name: `위젯-${c.type}`, chartType: c.type as never, config: c.config as never });
  await mockApi(page, 'GET', '/api/v1/analytics/dashboards/1', createDashboard({ id: 1, widgets: [widget] }));
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1/data', {
    chart,
    queryResult: createQueryResult({ columns, rows: rows as never, totalRows: rows.length }),
  });
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1', chart);
  await mockApi(page, 'GET', '/api/v1/analytics/charts', createPageResponse([], { size: 20 }));
}

/** 위젯 본문(차트 영역) testid */
const BODY = 'dashboard-widget-chart-area';

// 라우트(lazy 청크)·데이터 로드를 그림·측정 대기와 따로 기다려 부하에서 10초 하나로 흔들리지 않게 한다(WD-854)
async function gotoDashboard(page: Page) {
  await page.goto('/analytics/dashboards/1');
  await expect(page.getByTestId(BODY)).toBeVisible();
}

/** 측정 대상의 높이와, 그것을 담는 위젯 본문 높이. 레이아웃이 안정(두 번 연속 같은 값)될 때까지 poll 한다. */
async function measure(page: Page, selector: string) {
  const body = page.getByTestId(BODY);
  const el = page.locator(`[data-chart-drawing] ${selector}`).first();
  await expect(el).toBeVisible();
  const read = async () => ({
    h: (await el.boundingBox())?.height ?? 0,
    body: (await body.boundingBox())?.height ?? 0,
  });
  let last = { h: -1, body: -1 };
  await expect
    .poll(async () => {
      const cur = await read();
      const stable = cur.h === last.h && cur.body === last.body && cur.h > 0;
      last = cur;
      return stable;
    })
    .toBe(true);
  return last;
}

test.describe('대시보드 위젯 높이 채우기 (WD-845)', { tag: '@layout' }, () => {
  for (const c of CASES) {
    test(`${c.type} 그림이 위젯 높이를 채운다(300px 고정 아님)`, async ({ authenticatedPage: page }) => {
      await setup(page, c, 3);
      await gotoDashboard(page);
      const small = await measure(page, c.target);

      await setup(page, c, 7);
      await gotoDashboard(page);
      const large = await measure(page, c.target);

      // 그림 높이가 위젯 본문 높이와 거의 같고(300 고정이 아님), 큰 위젯이 더 크다
      expect(Math.abs(small.h - small.body)).toBeLessThanOrEqual(8);
      expect(Math.abs(large.h - large.body)).toBeLessThanOrEqual(8);
      expect(large.h).toBeGreaterThan(small.h);
    });
  }

  // 박스플롯·캔들·히트맵: 본문이 위·아래 여백 합(60px) 이하인 아주 낮은 위젯(1행)에서는 뒤집혀 그리지 않는다.
  // 측정·레이아웃이 실제 브라우저에서만 의미가 있어 E2E 로 검증한다(WD-846) — 측정이 끝난 뒤에도 svg 를 하나도 그리면 안 된다.
  // 그릴 높이가 여백 합 이하면 그리지 않는 가드가 있는 차트들(WD-845). 게이지는 잰 폭·높이 중 작은 쪽이 80px 미만이면 그리지 않는다(WD-846)
  const LOW_GUARD_TYPES = ['BOXPLOT', 'CANDLESTICK', 'HEATMAP', 'GAUGE'];
  const GUARD_CASES = CASES.filter((x) => LOW_GUARD_TYPES.includes(x.type));
  for (const c of GUARD_CASES) {
    test(`${c.type} 아주 낮은 위젯에서는 음수 높이로 그리지 않는다`, async ({ authenticatedPage: page }) => {
      await setup(page, c, 1);
      await gotoDashboard(page);
      const body = page.getByTestId(BODY);
      await expect.poll(async () => (await body.boundingBox())?.height ?? 0).toBeGreaterThan(0);
      const bodyH = (await body.boundingBox())?.height ?? 0;
      expect(bodyH).toBeLessThanOrEqual(60);
      // 측정이 끝난 뒤에 검사한다 — 측정 전의 빈 상태로 통과하지 않게(WD-845). 빈 div 라 visible 이 아닐 수 있어 개수로 본다
      await expect(body.locator('[data-chart-measured="true"]')).toHaveCount(1);
      await expect(body.locator('[data-chart-drawing] svg')).toHaveCount(0);
    });
  }

  // WD-846: 높이는 넉넉한데 폭만 좌우 여백 합 이하인 위젯 — 높이 가드는 통과해도 plotW 가 0 이하라 음수 폭이 된다.
  // 실제 대시보드 격자로 만든다: 폭 1칸 위젯 + 900px 뷰포트. 보기 모드는 격자 컨테이너가 640px 미만이면 한 줄에 하나씩
  // 쌓아 위젯이 전체 폭을 쓰므로(320·700px 에서는 본문 222·602px 라 재현되지 않았다), 12열 격자가 유지되는 폭이어야 한다.
  // 측정한 본문 폭은 34~56px 다.
  // 본문 폭이 각 차트 여백 합(박스플롯 70·캔들 80·히트맵 140·게이지 최소 크기 80)보다 엄격히 작음을 단언한다(같은 값은 가드 경계라 따로 다루지 않는다).
  const MARGIN_SUM: Record<string, number> = { BOXPLOT: 70, CANDLESTICK: 80, HEATMAP: 140, GAUGE: 80 };
  for (const c of GUARD_CASES) {
    test(`${c.type} 아주 좁은 위젯에서는 음수 폭으로 그리지 않는다`, async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 900, height: 800 });
      await setup(page, c, 5, { widgetWidth: 1 });
      await gotoDashboard(page);
      const body = page.getByTestId(BODY);
      // 측정이 끝난 뒤에 폭을 읽는다 — 측정 전 레이아웃의 폭으로 판단하지 않게(WD-846)
      await expect(body.locator('[data-chart-measured="true"]')).toHaveCount(1);
      const box = await body.boundingBox();
      expect(box?.width ?? 0).toBeLessThan(MARGIN_SUM[c.type]);
      // 높이는 넉넉해야 높이 가드가 아니라 폭 가드를 검증한다
      expect(box?.height ?? 0).toBeGreaterThan(100);
      await expect(body.locator('[data-chart-drawing] svg')).toHaveCount(0);
    });
  }

  // WD-846 리뷰 후속: 게이지 오버레이는 축소 없는 픽셀이라, 그릴 만큼(80px 이상)은 되지만 좁은 위젯에서 큰 값이
  // 양쪽으로 잘렸다 — 값 글자가 폭에 맞게 줄어 위젯 본문 안에 들어오는지 실제 브라우저 글꼴로 본다.
  test('GAUGE 좁은 위젯에서 큰 값 글자가 본문 폭 안에 들어온다', async ({ authenticatedPage: page }) => {
    const c = CASES.find((x) => x.type === 'GAUGE')!;
    await page.setViewportSize({ width: 900, height: 800 });
    await setup(page, { ...c, config: { ...c.config, max: 20000000 } }, 5, {
      rows: [{ name: 'A', v: 12345678 }],
      widgetWidth: 2,
    });
    await gotoDashboard(page);
    const body = page.getByTestId(BODY);
    await expect(body.locator('[data-chart-measured="true"]')).toHaveCount(1);
    const valueText = body.locator('text', { hasText: '12,345,678' });
    await expect(valueText).toHaveCount(1);
    // 측정 표식은 첫 폭에 붙고 그 뒤에도 격자가 다시 배치되므로, poll 간격을 둔 두 읽기가 같아질 때까지 기다린다(WD-854).
    // 읽은 값 없음(null)에서 시작해야 첫 콜백이 몇 ms 사이 두 값을 견줘 바로 통과하지 않는다. 상자가 잠깐 null 이면 다시 읽는다.
    // 콜백에서 바꾸는 값은 객체에 담는다 — let 은 TS 가 null 로 좁혀 `!` 를 강요한다.
    type Boxes = { bodyBox: { x: number; width: number }; textBox: { x: number; width: number } };
    const read: { last: Boxes | null } = { last: null };
    await expect
      .poll(async () => {
        const [bodyBox, textBox] = await Promise.all([body.boundingBox(), valueText.boundingBox()]);
        const prev = read.last;
        const cur = bodyBox && textBox ? { bodyBox, textBox } : null;
        read.last = cur;
        if (!prev || !cur) return false;
        return (['bodyBox', 'textBox'] as const).every((k) => cur[k].x === prev[k].x && cur[k].width === prev[k].width);
      })
      .toBe(true);
    // 타입 좁히기용 — poll 을 통과했으면 늘 값이 있다
    if (!read.last) throw new Error('안정된 상자를 읽지 못했다');
    const { bodyBox, textBox } = read.last;
    // 그릴 만큼은 되는 좁은 폭이어야 이 시험이 의미가 있다(80px 이상, 값 글자를 줄이지 않으면 넘치는 폭)
    expect(bodyBox.width).toBeGreaterThanOrEqual(80);
    expect(bodyBox.width).toBeLessThan(140);
    expect(textBox.x).toBeGreaterThanOrEqual(bodyBox.x);
    expect(textBox.x + textBox.width).toBeLessThanOrEqual(bodyBox.x + bodyBox.width);
  });

  test('폭포 넘침 안내가 위젯 높이를 채운다', async ({ authenticatedPage: page }) => {
    const c = CASES.find((x) => x.type === 'WATERFALL')!;
    const rows = [{ name: 'A', v: 1e308 }, { name: 'B', v: 1e308 }, { name: 'C', v: -5 }];
    const get = async (h: number) => {
      await setup(page, c, h, { rows });
      await gotoDashboard(page);
      const el = page.getByTestId('waterfall-overflow-notice');
      await expect(el).toBeVisible();
      const read = async () => ({
        h: (await el.boundingBox())?.height ?? 0,
        body: (await page.getByTestId(BODY).boundingBox())?.height ?? 0,
      });
      // 폴링 한 번에 read() 를 한 번만 부르고, 마지막으로 읽은 값을 그대로 돌려준다
      let last = await read();
      await expect.poll(async () => {
        last = await read();
        return Math.abs(last.h - last.body);
      }).toBeLessThanOrEqual(8);
      return last;
    };
    const small = await get(3);
    const large = await get(7);
    expect(Math.abs(small.h - small.body)).toBeLessThanOrEqual(8);
    expect(Math.abs(large.h - large.body)).toBeLessThanOrEqual(8);
    expect(large.h).toBeGreaterThan(small.h);
  });
});
