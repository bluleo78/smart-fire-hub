/**
 * 차트 위젯 표시 vitest (WD-1437) — E2E 의 대시보드 위젯 차트 시험(pie-negative-values·gauge-invalid-range·chart-bar-truncation·
 * chart-waterfall-funnel-truncation·chart-a11y-figure·chart-table-toggle·chart-missing-columns·chart-malformed-config·chart-truncated-notice)을
 * 대시보드 화면 없이 위젯 카드(DashboardWidgetCard)와 MSW 로 옮긴 것이다.
 * 왜 카드만 그리나: 이 시험들이 지키는 것은 「차트 데이터 → 위젯이 그리는 그림·안내·값 표」이지 대시보드 화면의 격자·편집 흐름이 아니다.
 * 카드는 실제 데이터 조회 훅(useChartData)을 써서 응답 → 그림 경로가 E2E 와 같다. recharts 는 요소 크기를 알아야 그리므로 mockChartSize 로 고정한다.
 * 옮기지 않은 것(E2E 에 판정 태그로 남음): 안내·그림이 위젯 카드 밖으로 넘치는지·390px 한 줄·표 아래 빈칸(boundingBox, @layout),
 * 가려진 퍼널 단계의 hover 툴팁(@input), 키보드로 표 토글·표 영역에 닿고 스크롤(@input), 편집 모드 두 버튼의 겹침(@layout).
 * 숨긴 그림의 Tab 정지점 시험은 실제 Tab 이동이 아니라 tabindex·버튼 등 속성만 본다(Tab 순서 자체는 시험하지 않는다).
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { mockChartSize, mockOffsetSize, renderAnalytics } from '@/pages/analytics/analyticsTest.test-helpers';
import type { ChartConfig, ChartType } from '@/types/analytics';

import { createChart, createQueryResult, createWidget } from '../../../e2e/factories/analytics.factory';
import { __widgetRenderQueueTestApi } from '../../lib/widget-render-queue';
import { DashboardWidgetCard } from './DashboardWidgetCard';
import { PieChartView } from './PieChartView';
import { TableView } from './TableView';

/** 차트 본체 svg(범례 아이콘 svg 와 구분) — e2e/fixtures/chart-selectors 와 같은 기준 */
const CHART_SURFACE = '.recharts-wrapper > svg.recharts-surface';
/** 숨긴 영역 안에서 Tab 정지점이 될 수 있는 요소(WD-826 — axe aria-hidden-focus 와 같은 기준) */
const TABBABLE = '[tabindex]:not([tabindex="-1"]), button, a[href], input, select, textarea';

let restoreSize: (() => void) | undefined;
beforeEach(() => {
  // 그리기 차례 큐는 모듈 상태라 시험 사이에 비운다(WD-1072)
  __widgetRenderQueueTestApi!.reset();
  restoreSize = mockChartSize(800, 400);
});
afterEach(() => {
  restoreSize?.();
  restoreSize = undefined;
});

type QueryResult = ReturnType<typeof createQueryResult>;
type Row = Record<string, unknown>;

/** 위젯 하나(차트 id 1)를 그린다 — 차트 상세·차트 데이터를 MSW 로 준다. config 는 타입이 틀린 것도 그대로 실을 수 있게 unknown 으로 받는다 */
function renderWidget(opts: { chartType: ChartType; config: unknown; result: QueryResult; name?: string; height?: number }) {
  const name = opts.name ?? '테스트 위젯';
  const chart = createChart({ id: 1, name, chartType: opts.chartType, config: opts.config as ChartConfig });
  const widget = createWidget({ id: 1, chartId: 1, chartName: name, chartType: opts.chartType, width: 6, height: opts.height ?? 4 });
  return renderAnalytics(<DashboardWidgetCard widget={widget} isEditing={false} />, {
    path: '/analytics/dashboards/1',
    handlers: [
      http.get('/api/v1/analytics/charts/1/data', () => HttpResponse.json({ chart, queryResult: opts.result })),
      http.get('/api/v1/analytics/charts/1', () => HttpResponse.json(chart)),
    ],
  });
}

/** 컬럼·행으로 쿼리 결과를 만든다 */
function result(columns: string[], rows: Row[], extra: Partial<QueryResult> = {}): QueryResult {
  return createQueryResult({ columns, rows: rows as never, totalRows: rows.length, ...extra });
}

/** 위젯 카드 안의 figure(차트 접근 이름·값 표를 묶는 요소) */
const figureEl = () => screen.getByTestId('chart-figure');
/** 그림이 그려진 figure 를 기다린다 */
async function findDrawnFigure(name?: string | RegExp) {
  return screen.findByRole('figure', name ? { name } : undefined, { timeout: 5000 });
}
const legendTexts = () => Array.from(document.querySelectorAll('.recharts-legend-item-text')).map((e) => e.textContent);
const surface = () => document.querySelector(CHART_SURFACE);
/** 첫 조회 응답이 그려질 때까지(위젯 제목 + 본문) 기다린다 */
async function waitDrawn() {
  await waitFor(() => expect(surface()).not.toBeNull(), { timeout: 5000 });
}

// ───────────────────────── 파이·도넛 음수·결측 (pie-negative-values) ─────────────────────────

/** 이슈 재현 데이터 — delta = -5.5, 3.2, 0, 12.75, -1 (양수 합계 15.95 → 인천 80%, 부산 20%) */
const PIE_ROWS: Row[] = [
  { city: '서울', delta: -5.5 },
  { city: '부산', delta: 3.2 },
  { city: '대구', delta: 0 },
  { city: '인천', delta: 12.75 },
  { city: '서울2', delta: '-1' }, // NUMERIC 은 문자열로 올 수 있다 — 문자열 음수도 음수로 본다
];
const PIE_CONFIG: ChartConfig = { xAxis: 'city', yAxis: ['delta'], showLegend: true };
const pieWidget = (chartType: 'PIE' | 'DONUT', rows: Row[]) =>
  renderWidget({ chartType, config: PIE_CONFIG, result: result(['city', 'delta'], rows) });
/** 조각 위 라벨 글자 — 「이름 (N%)」 */
const pieLabels = () => Array.from(document.querySelectorAll('.recharts-pie-label-text')).map((e) => e.textContent);

describe.each([
  ['PIE', '파이'],
  ['DONUT', '도넛'],
] as const)('%s 차트 — 음수·결측 행 (WD-303·WD-835)', (chartType, label) => {
  it('음수 행을 빼고 비율을 계산하며, 뺀 개수를 안내한다', async () => {
    pieWidget(chartType, PIE_ROWS);
    const notice = await screen.findByTestId('pie-negative-notice', {}, { timeout: 5000 });
    // 음수 2개(서울 -5.5, 서울2 "-1")를 뺐다는 안내
    expect(notice.textContent).toBe(
      '음수 값 2개는 ' + label + ' 차트에 표시되지 않습니다. 음수까지 보려면 막대 차트를 쓰세요.',
    );
    // 비율은 양수 합계(15.95) 기준 — 인천 80%, 부산 20%. 100% 를 넘는 라벨은 없다.
    await waitFor(() => expect(pieLabels()).toContain('인천 (80%)'), { timeout: 5000 });
    expect(pieLabels()).toContain('부산 (20%)');
    const percents = pieLabels().map((t) => /\((\d+)%\)/.exec(t ?? '')?.[1]).filter((v): v is string => v !== undefined).map(Number);
    expect(percents.length).toBeGreaterThan(0);
    expect(Math.max(...percents)).toBeLessThanOrEqual(100);
    // 음수 행은 범례에서도 빠진다(그리지 않은 조각을 범례에 남기지 않음)
    expect(legendTexts()).toContain('인천');
    expect(legendTexts()).not.toContain('서울');
    expect(legendTexts()).not.toContain('서울2');
  });

  it('값이 비었거나 숫자가 아닌 행을 빼고 뺀 개수를 안내한다 (WD-835)', async () => {
    pieWidget(chartType, [
      { city: '서울', delta: 30 },
      { city: '부산', delta: null },
      { city: '대구', delta: '측정 안 함' },
      { city: '인천', delta: 10 },
      { city: '광주', delta: -5 },
    ]);
    const notice = await screen.findByTestId('pie-missing-notice', {}, { timeout: 5000 });
    expect(notice.textContent).toBe('값이 없거나 숫자가 아닌 항목 2개는 ' + label + ' 차트에 표시되지 않습니다.');
    // 음수 1개 안내도 함께 보인다
    expect(screen.getByTestId('pie-negative-notice')).toBeInTheDocument();
    // 결측 행은 범례에서도 빠진다
    expect(legendTexts()).toContain('서울');
    expect(legendTexts()).toContain('인천');
    expect(legendTexts()).not.toContain('부산');
    expect(legendTexts()).not.toContain('대구');
  });

  it('값이 전부 null 이면 빈 안내를 보이고 조각을 그리지 않는다 (WD-838)', async () => {
    pieWidget(chartType, [
      { city: '서울', delta: null },
      { city: '부산', delta: null },
      { city: '대구', delta: null },
    ]);
    const empty = await screen.findByTestId('pie-empty-notice', {}, { timeout: 5000 });
    expect(empty.textContent).toBe(label + ' 차트로 그릴 값이 없습니다.');
    // null 은 「숫자 아닌 값」이 아니므로 텍스트 컬럼 안내가 아니다. 결측 안내 줄은 그대로 보인다.
    expect(screen.queryByTestId('chart-non-numeric-value')).not.toBeInTheDocument();
    expect(screen.getByTestId('pie-missing-notice')).toBeInTheDocument();
    expect(document.querySelectorAll('.recharts-pie-sector')).toHaveLength(0);
  });

  it('값의 합이 무한대로 넘치면 넘침 안내를 보이고 조각을 그리지 않는다 (WD-843)', async () => {
    pieWidget(chartType, [
      { city: '서울', delta: 1e308 },
      { city: '부산', delta: 1e308 },
    ]);
    const empty = await screen.findByTestId('pie-empty-notice', {}, { timeout: 5000 });
    expect(empty.textContent).toBe('값의 합이 너무 커서 ' + label + ' 차트로 그릴 수 없습니다.');
    expect(document.querySelectorAll('.recharts-pie-sector')).toHaveLength(0);
  });

  it('좁아서 라벨이 안 들어가면 비율은 지키고 이름을 말줄임하며, 전체 이름은 범례에 남는다 (WD-2075)', async () => {
    restoreSize?.();
    restoreSize = mockChartSize(300, 400);
    pieWidget(chartType, [
      { city: '서울특별시 종로구', delta: 60 },
      { city: '부산광역시 해운대구', delta: 40 },
    ]);
    await waitFor(() => expect(pieLabels()).toHaveLength(2), { timeout: 5000 });
    expect(pieLabels().every((t) => /^.+… \((60|40)%\)$/.test(t ?? ''))).toBe(true);
    expect(legendTexts()).toEqual(expect.arrayContaining(['서울특별시 종로구', '부산광역시 해운대구']));
  });

  it('라벨 폭을 상속 글꼴 크기로 잰다 — 글자가 작으면 같은 폭에서 이름 전체가 보인다 (WD-2075)', async () => {
    restoreSize?.();
    restoreSize = mockChartSize(300, 400);
    document.body.style.fontSize = '6px';
    try {
      pieWidget(chartType, [
        { city: '서울특별시 종로구', delta: 60 },
        { city: '부산광역시 해운대구', delta: 40 },
      ]);
      await waitFor(() => expect(pieLabels()).toContain('서울특별시 종로구 (60%)'), { timeout: 5000 });
      expect(pieLabels()).toContain('부산광역시 해운대구 (40%)');
    } finally {
      document.body.style.fontSize = '';
    }
  });
});

/** React 가 「key 가 겹친다」고 알리지 않았는지 본다 — consoleError 는 console.error 의 spy */
const expectNoDuplicateKey = (consoleError: { mock: { calls: unknown[][] } }) =>
  expect(consoleError.mock.calls.filter(([message]) => String(message).includes('same key'))).toEqual([]);

describe.each(['PIE', 'DONUT'] as const)('%s 차트 — 빈 이름 (WD-1945)', (chartType) => {
  it('이름이 NULL·빈 문자열인 조각은 범례·라벨에 (비어 있음) 으로 보인다', async () => {
    pieWidget(chartType, [
      { city: '서울', delta: 40 },
      { city: null, delta: 25 },
      { city: '', delta: 20 },
      { city: '부산', delta: 15 },
    ]);
    await waitFor(() => expect(pieLabels()).toContain('(비어 있음) (25%)'), { timeout: 5000 });
    expect(pieLabels()).toContain('(비어 있음) (20%)');
    // recharts 는 falsy 이름을 값 컬럼 이름(delta)으로 대신한다 — NULL 행과 '' 행은 따로 두 항목이다
    expect(legendTexts().filter((t) => t === '(비어 있음)')).toHaveLength(2);
    expect(legendTexts()).not.toContain('delta');
    // 툴팁도 같은 이름을 쓴다 — 조각에 마우스를 올리면 「이름 : 값」
    const sectors = document.querySelectorAll('.recharts-pie-sector');
    fireEvent.mouseEnter(sectors[1], { clientX: 400, clientY: 200 });
    await waitFor(() => expect(document.querySelector('.recharts-tooltip-wrapper')?.textContent).toBe('(비어 있음) : 25'));
  });

  it('숫자 0·false 이름은 값 컬럼 이름이 아니라 그 값으로 보인다', async () => {
    pieWidget(chartType, [
      { city: 0, delta: 50 },
      { city: false, delta: 30 },
      { city: 1, delta: 20 },
    ]);
    await waitFor(() => expect(legendTexts()).toHaveLength(3), { timeout: 5000 });
    expect([...legendTexts()].sort()).toEqual(['0', '1', 'false']);
  });

  it('이름 컬럼이 name 이어도 라벨에 빈 이름이 (비어 있음) 으로 보인다', async () => {
    renderWidget({
      chartType,
      config: { xAxis: 'name', yAxis: ['delta'], showLegend: true },
      result: result(['name', 'delta'], [
        { name: '서울', delta: 40 },
        { name: null, delta: 35 },
        { name: '', delta: 25 },
      ]),
    });
    await waitFor(() => expect(pieLabels()).toContain('서울 (40%)'), { timeout: 5000 });
    expect(pieLabels()).toContain('(비어 있음) (35%)');
    expect(pieLabels()).toContain('(비어 있음) (25%)');
  });

  it('행에 name 컬럼이 따로 있어도 라벨은 이름 축 컬럼 값을 쓴다', async () => {
    renderWidget({
      chartType,
      config: PIE_CONFIG,
      result: result(['city', 'name', 'delta'], [
        { city: '서울', name: '다른 값', delta: 60 },
        { city: '부산', name: '다른 값', delta: 40 },
      ]),
    });
    await waitFor(() => expect(pieLabels()).toHaveLength(2), { timeout: 5000 });
    expect(pieLabels()).toEqual(['서울 (60%)', '부산 (40%)']);
  });

  it('이름 컬럼이 fill 이어도 라벨에 조각 색이 아니라 이름이 보인다', async () => {
    renderWidget({
      chartType,
      config: { xAxis: 'fill', yAxis: ['delta'], showLegend: true },
      result: result(['fill', 'delta'], [
        { fill: '서울', delta: 60 },
        { fill: '부산', delta: 40 },
      ]),
    });
    await waitFor(() => expect(pieLabels()).toHaveLength(2), { timeout: 5000 });
    expect(pieLabels()).toEqual(['서울 (60%)', '부산 (40%)']);
  });

  it('조각이 다 그려진 뒤 새로고침으로 행이 줄어도 오류 없이 새 라벨이 보인다', async () => {
    // recharts 는 데이터가 바뀐 첫 렌더에 새 라벨 함수를 옛 조각 목록으로 부른다 — 라벨이 새 행을 index 로 찾으면 줄어든 행에서 죽는다
    const { rerender } = render(
      <PieChartView
        chartType={chartType}
        config={PIE_CONFIG}
        data={[
          { city: '서울', delta: 40 },
          { city: null, delta: 25 },
          { city: '대구', delta: 20 },
          { city: '부산', delta: 15 },
        ]}
        height={400}
      />,
    );
    await waitFor(() => expect(pieLabels()).toHaveLength(4), { timeout: 5000 });
    rerender(
      <PieChartView
        chartType={chartType}
        config={PIE_CONFIG}
        data={[
          { city: '인천', delta: 70 },
          { city: null, delta: 30 },
        ]}
        height={400}
      />,
    );
    await waitFor(() => expect(pieLabels()).toEqual(['인천 (70%)', '(비어 있음) (30%)']), { timeout: 5000 });
  });

  it('행에 percent 컬럼이 있어도 라벨은 값으로 계산한 비율을 쓴다', async () => {
    renderWidget({
      chartType,
      config: PIE_CONFIG,
      result: result(['city', 'percent', 'delta'], [
        { city: '서울', percent: 40, delta: 60 },
        { city: '부산', percent: 0, delta: 40 },
      ]),
    });
    await waitFor(() => expect(pieLabels()).toHaveLength(2), { timeout: 5000 });
    expect(pieLabels()).toEqual(['서울 (60%)', '부산 (40%)']);
  });

  it('행에 라벨 글자의 모양 속성과 이름이 같은 컬럼이 있어도 라벨이 돌아가거나 깨지지 않는다', async () => {
    // recharts 는 행의 컬럼을 라벨 <text> 속성까지 펼쳐 넘긴다 — angle·tooltipPayload 같은 컬럼이 라벨에 섞이면 안 된다
    renderWidget({
      chartType,
      config: PIE_CONFIG,
      result: result(['city', 'angle', 'tooltipPayload', 'delta'], [
        { city: '서울', angle: 90, tooltipPayload: 'x', delta: 60 },
        { city: '부산', angle: 45, tooltipPayload: 'y', delta: 40 },
      ]),
    });
    await waitFor(() => expect(pieLabels()).toEqual(['서울 (60%)', '부산 (40%)']), { timeout: 5000 });
    expect(document.querySelectorAll('.recharts-pie-labels text[transform]')).toHaveLength(0);
  });

  it('묶은 범례에 이름과 색이 같은 항목이 여럿이어도 key 가 겹치지 않는다', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      pieWidget(chartType, Array.from({ length: 60 }, () => ({ city: null, delta: 10 })));
      await screen.findByTestId('pie-many-categories-notice', {}, { timeout: 5000 });
      await waitFor(() => expect(legendTexts().filter((t) => t === '(비어 있음)')).toHaveLength(50), { timeout: 5000 });
      expectNoDuplicateKey(consoleError);
    } finally {
      consoleError.mockRestore();
    }
  });

  it('항목이 50개를 넘어도 빈 이름이 (비어 있음) 으로 보인다', async () => {
    pieWidget(chartType, [
      { city: null, delta: 100 },
      ...Array.from({ length: 50 }, (_, i) => ({ city: '지역' + (i + 1), delta: 10 })),
    ]);
    await screen.findByTestId('pie-many-categories-notice', {}, { timeout: 5000 });
    await waitFor(() => expect(legendTexts().filter((t) => t === '(비어 있음)')).toHaveLength(1), { timeout: 5000 });
  });
});

// ───────────────────────── 파이 밖 차트의 빈 이름 (WD-1981) ─────────────────────────

/** 이름이 NULL·''·0·false 인 행 — 뒤 행이 NULL 행 때문에 밀리지 않는지도 함께 본다 */
const EMPTY_NAME_ROWS: Row[] = [
  { city: '서울', delta: 40 },
  { city: null, delta: 25 },
  { city: '', delta: 20 },
  { city: 0, delta: 15 },
  { city: false, delta: 10 },
];
/**
 * recharts 는 눈금 글자 폭을 화면 밖 span 으로 재 겹치는 눈금을 숨긴다. mockChartSize 는 그 span 도 차트 크기(800px)로 알려
 * 눈금이 하나만 남으므로, 그 span 만 작게 알린다.
 * 되돌리기는 파일 공용 afterEach(restoreSize)가 같은 spy 를 풀면서 한다.
 */
function mockTickTextSize() {
  const spy = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
  const chartSize = spy.getMockImplementation()!;
  spy.mockImplementation(function (this: HTMLElement) {
    if (this.id !== 'recharts_measurement_span') return chartSize.call(this);
    return { width: 20, height: 14, top: 0, left: 0, right: 20, bottom: 14, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
}
/** X축 눈금 글자 */
const xTicks = () =>
  Array.from(document.querySelectorAll('.recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value')).map(
    (e) => e.textContent,
  );

/** 그림의 한 자리에 마우스를 올리면 툴팁이 그 행의 이름과 값을 보이는지 본다 */
const expectTooltipAt = async (clientX: number, clientY: number, name: string, value: string) => {
  fireEvent.mouseMove(document.querySelector('.recharts-wrapper')!, { clientX, clientY });
  await waitFor(() => expect(document.querySelector('.recharts-tooltip-item-value')?.textContent).toBe(value));
  expect(document.querySelector('.recharts-tooltip-label')?.textContent).toBe(name);
};

describe.each(['BAR', 'LINE', 'AREA', 'WATERFALL'] as const)('%s 차트 — 빈 이름 (WD-1981)', (chartType) => {
  // 마우스 위치는 요소의 offset 크기로 환산되는데 happy-dom 은 0 이라 늘 그림 밖이 되므로 함께 고정한다
  let restoreOffset: (() => void) | undefined;
  beforeEach(() => {
    mockTickTextSize();
    restoreOffset = mockOffsetSize(800, 400);
  });
  afterEach(() => restoreOffset?.());
  const draw = (config: ChartConfig, columns: string[], rows: Row[]) =>
    renderWidget({ chartType, config, result: result(columns, rows) });

  it('NULL·빈 문자열 이름은 (비어 있음) 눈금으로, 0·false 는 그 값으로 보이고 행마다 제자리에 그린다', async () => {
    draw(PIE_CONFIG, ['city', 'delta'], EMPTY_NAME_ROWS);
    await waitFor(() => expect(xTicks()).toEqual(['서울', '(비어 있음)', '(비어 있음)', '0', 'false']), {
      timeout: 5000,
    });
    // NULL 행이 빠지지 않는다 — 영역·폭포는 행마다 세기 좋은 표식이 없어 눈금 수와 아래 툴팁 값으로 본다
    if (chartType === 'BAR') expect(document.querySelectorAll('.recharts-bar-rectangle')).toHaveLength(5);
    if (chartType === 'LINE') expect(document.querySelectorAll('.recharts-line-dot')).toHaveLength(5);
  });

  // 보이는 글자가 같은 항목이 둘이어도(NULL 행·'' 행, 같은 이름 두 행) 툴팁은 마우스를 올린 그 행의 값이어야 한다 —
  // recharts 는 축에 dataKey 가 있으면 이름으로 행을 찾아 늘 첫 행의 값을 보인다.
  it.each([
    ['NULL 행', 1, '(비어 있음)', '25'],
    ["'' 행", 2, '(비어 있음)', '20'],
    ['0 행', 3, '0', '15'],
    ['이름이 겹친 두 번째 행', 5, '서울', '5'],
  ])('%s 의 툴팁은 그 행의 이름과 값을 보인다', async (_label, index, name, value) => {
    const rows = [...EMPTY_NAME_ROWS, { city: '서울', delta: 5 }];
    draw(PIE_CONFIG, ['city', 'delta'], rows);
    await waitFor(() => expect(xTicks()).toHaveLength(rows.length), { timeout: 5000 });
    const tick = document.querySelectorAll('.recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value')[index];
    const clientX = Number(tick.getAttribute('x'));
    await expectTooltipAt(clientX, 200, name, value);
  });

  it('X·Y 가 같은 컬럼이어도 값은 그대로이고 눈금만 (비어 있음) 이다', async () => {
    draw({ xAxis: 'delta', yAxis: ['delta'] }, ['delta'], [{ delta: 5 }, { delta: null }, { delta: 7 }]);
    await waitFor(() => expect(xTicks()).toEqual(['5', '(비어 있음)', '7']), { timeout: 5000 });
    if (chartType === 'AREA' || chartType === 'WATERFALL') return;
    // null 값 자리에는 막대도 점도 그리지 않는다. 막대 path 는 애니메이션이 시작돼야 생겨 기다린다
    const drawn = chartType === 'BAR' ? '.recharts-bar-rectangle path' : '.recharts-line-dot';
    await waitFor(() => expect(document.querySelectorAll(drawn)).toHaveLength(2));
  });
});

describe('레이더 차트 — 빈 이름 (WD-1981)', () => {
  let restoreOffset: (() => void) | undefined;
  beforeEach(() => {
    restoreOffset = mockOffsetSize(800, 400);
  });
  afterEach(() => restoreOffset?.());

  it('빈 이름은 (비어 있음) 눈금이고, 툴팁은 마우스를 올린 그 행의 이름과 값을 보인다', async () => {
    // 네 행이면 축이 위·오른쪽·아래·왼쪽에 온다(중심 400,200)
    renderWidget({
      chartType: 'RADAR',
      config: PIE_CONFIG,
      result: result(['city', 'delta'], EMPTY_NAME_ROWS.slice(0, 4)),
    });
    const ticks = () =>
      Array.from(document.querySelectorAll('.recharts-polar-angle-axis-tick-value')).map((e) => e.textContent);
    await waitFor(() => expect(ticks()).toEqual(['서울', '(비어 있음)', '(비어 있음)', '0']), { timeout: 5000 });
    await expectTooltipAt(450, 200, '(비어 있음)', '25');
    await expectTooltipAt(400, 250, '(비어 있음)', '20');
  });
});

describe('퍼널·캔들·박스 플롯·히트맵 — 빈 이름 (WD-1981)', () => {
  const box = { min: 1, q1: 2, median: 3, q3: 4, max: 5 };
  const ohlc = { o: 1, h: 4, l: 1, c: 3 };
  const names = [null, '', 0];
  const HEATMAP_CONFIG = { xAxis: 'city', yAxis: ['day'], valueColumn: 'delta' };
  it.each([
    ['FUNNEL', PIE_CONFIG, { delta: 20 }, ['(비어 있음): 20', '(비어 있음): 20', '0: 20']],
    ['CANDLESTICK', { xAxis: 'city', yAxis: [], open: 'o', high: 'h', low: 'l', close: 'c' }, ohlc, ['(비어 있음)', '(비어 있음)', '0']],
    ['BOXPLOT', { xAxis: 'city', yAxis: [] }, box, ['(비어 있음)', '(비어 있음)', '0']],
    // 히트맵은 행 이름 셋에 빈 열 이름 하나가 더 있다
    ['HEATMAP', HEATMAP_CONFIG, { day: null, delta: 7 }, ['(비어 있음)', '(비어 있음)', '(비어 있음)', '0']],
  ] as const)('%s: 이름이 비면 (비어 있음), 0 은 그대로', async (chartType, config, values, expected) => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const rows: Row[] = names.map((city) => ({ city, ...values }));
      renderWidget({ chartType, config, result: result(Object.keys(rows[0]), rows) });
      // 축의 숫자 눈금(1.00 등)은 빼고 이름 글자만 본다
      const texts = () =>
        Array.from(document.querySelectorAll('svg text'))
          .map((e) => e.textContent ?? '')
          .filter((t) => t.startsWith('(비어') || t === '0' || t.startsWith('0:'));
      await waitFor(() => expect(texts().sort()).toEqual([...expected].sort()), { timeout: 5000 });
      expectNoDuplicateKey(consoleError);
    } finally {
      consoleError.mockRestore();
    }
  });

  it('히트맵: NULL·빈 문자열·공백 행이 한 칸으로 겹치지 않고 툴팁은 이름을 보인다', async () => {
    renderWidget({
      chartType: 'HEATMAP',
      config: HEATMAP_CONFIG,
      result: result(['city', 'day', 'delta'], [
        { city: null, day: '월', delta: 7 },
        { city: '', day: '월', delta: 13 },
        { city: '  ', day: '월', delta: 20 },
      ]),
    });
    const cells = () => Array.from(document.querySelectorAll('svg text')).map((e) => e.textContent);
    await waitFor(() => expect(cells()).toEqual(expect.arrayContaining(['7', '13', '20'])), { timeout: 5000 });
    // 칸 글자는 그 칸의 rect 와 한 묶음(g)이고, 마우스 처리는 rect 가 한다
    const label = Array.from(document.querySelectorAll('svg text')).find((e) => e.textContent === '13')!;
    fireEvent.mouseEnter(label.parentElement!.querySelector('rect')!, { clientX: 300, clientY: 200 });
    expect((await screen.findByTestId('heatmap-tooltip')).textContent).toBe('(비어 있음) - 월: 13');
  });
});

describe('트리맵 차트 — 빈 이름 (WD-1981)', () => {
  it('NULL·빈 문자열 이름 칸은 (비어 있음), 0·false 는 그 값이 보인다', async () => {
    // 칸 글자는 폭 60·높이 30 을 넘는 칸에만 나오므로 크기를 고르게 둔다
    renderWidget({
      chartType: 'TREEMAP',
      config: PIE_CONFIG,
      result: result(['city', 'delta'], EMPTY_NAME_ROWS.map((r) => ({ ...r, delta: 20 }))),
    });
    const labels = () =>
      Array.from(document.querySelectorAll('.recharts-wrapper svg text')).map((e) => e.textContent);
    await waitFor(() => expect(labels().sort()).toEqual(['(비어 있음)', '(비어 있음)', '0', 'false', '서울'].sort()), {
      timeout: 5000,
    });
  });
});

describe('파이·도넛 차트 — 안내 문구 경계 (WD-303·WD-841·WD-838)', () => {
  it('음수가 1000행 이상이면 안내 개수에 천 단위 쉼표를 쓴다 (WD-841)', async () => {
    const rows: Row[] = Array.from({ length: 1000 }, (_, i) => ({ city: '음수' + i, delta: -1 }));
    rows.push({ city: '서울', delta: 5 });
    pieWidget('PIE', rows);
    const notice = await screen.findByTestId('pie-negative-notice', {}, { timeout: 5000 });
    expect(notice.textContent).toContain('음수 값 1,000개');
  });

  it('음수가 없으면 안내 없이 모든 행을 그린다', async () => {
    pieWidget('PIE', [
      { city: '부산', delta: 25 },
      { city: '인천', delta: 75 },
    ]);
    await waitFor(() => expect(pieLabels()).toContain('인천 (75%)'), { timeout: 5000 });
    expect(pieLabels()).toContain('부산 (25%)');
    expect(screen.queryByTestId('pie-negative-notice')).not.toBeInTheDocument();
    // WD-835: 결측도 없으면 결측 안내도 없다
    expect(screen.queryByTestId('pie-missing-notice')).not.toBeInTheDocument();
  });

  it('값이 전부 0 이면 조각이 없어 빈 안내를 보인다', async () => {
    pieWidget('PIE', [
      { city: '서울', delta: 0 },
      { city: '부산', delta: '0' },
    ]);
    const empty = await screen.findByTestId('pie-empty-notice', {}, { timeout: 5000 });
    expect(empty.textContent).toBe('파이 차트로 그릴 값이 없습니다.');
    expect(document.querySelectorAll('.recharts-pie-sector')).toHaveLength(0);
  });

  it('값 컬럼이 전부 문자열이면 숫자 값 컬럼 안내를 보인다', async () => {
    pieWidget('PIE', [
      { city: '서울', delta: '서울' },
      { city: '부산', delta: '부산' },
    ]);
    const notice = await screen.findByTestId('chart-non-numeric-value', {}, { timeout: 5000 });
    expect(notice.textContent).toBe('숫자 값 컬럼을 선택하세요.');
    expect(screen.queryByTestId('pie-empty-notice')).not.toBeInTheDocument();
    expect(document.querySelectorAll('.recharts-pie-sector')).toHaveLength(0);
  });

  it('항목이 51개인 도넛은 도넛 차트로 읽기 어렵다고 안내한다', async () => {
    pieWidget('DONUT', Array.from({ length: 51 }, (_, i) => ({ city: '도시' + (i + 1), delta: i + 1 })));
    const notice = await screen.findByTestId('pie-many-categories-notice', {}, { timeout: 5000 });
    expect(notice.textContent).toContain('도넛 차트로 읽기 어렵습니다');
  });

  it('값이 전부 0 인 항목 51개 파이는 빈 안내만 보이고 많은 항목 안내는 없다', async () => {
    pieWidget('PIE', Array.from({ length: 51 }, (_, i) => ({ city: '도시' + (i + 1), delta: 0 })));
    await screen.findByTestId('pie-empty-notice', {}, { timeout: 5000 });
    expect(screen.queryByTestId('pie-many-categories-notice')).not.toBeInTheDocument();
  });

  it('값 컬럼이 공백 문자열뿐이면 텍스트 컬럼 안내가 아니라 빈 안내를 보인다', async () => {
    pieWidget('PIE', [
      { city: '서울', delta: ' ' },
      { city: '부산', delta: '  ' },
    ]);
    await screen.findByTestId('pie-empty-notice', {}, { timeout: 5000 });
    expect(screen.queryByTestId('chart-non-numeric-value')).not.toBeInTheDocument();
  });
});

// ───────────────────────── 값 컬럼이 모두 빈 차트 (empty-value-column) ─────────────────────────

describe('값 컬럼이 모두 비어 있으면 안내 (WD-1944)', () => {
  const draw = (chartType: ChartType, ...values: unknown[]) =>
    renderWidget({
      chartType,
      config: { xAxis: 'region', yAxis: ['empty'] },
      result: result(['region', 'empty'], values.map((empty, i) => ({ region: ['중구', '서구'][i], empty }))),
    });
  const emptyNotice = () => screen.findByTestId('chart-empty-value', {}, { timeout: 5000 });

  it.each([
    ['GAUGE', '게이지'],
    ['TREEMAP', '트리맵'],
    ['FUNNEL', '퍼널'],
    ['WATERFALL', '폭포'],
  ] as const)('%s: 그림 대신 「그릴 값이 없습니다」를 보인다', async (chartType, label) => {
    draw(chartType, null, null);
    expect((await emptyNotice()).textContent).toBe(label + ' 차트로 그릴 값이 없습니다.');
    expect(document.querySelector('.recharts-wrapper')).toBeNull();
    expect(screen.queryByRole('figure')).not.toBeInTheDocument();
  });

  it('값이 실제 0 인 게이지는 그대로 그린다', async () => {
    draw('GAUGE', 0);
    await findDrawnFigure();
    expect(screen.queryByTestId('chart-empty-value')).not.toBeInTheDocument();
  });

  it.each([
    ['FUNNEL', ['서울']],
    ['TREEMAP', ['서울', '부산']],
    ['WATERFALL', ['서울', '부산']],
    // 첫 행이 비고 뒤 행만 문자여도 문자 컬럼이다
    ['TREEMAP', [null, '부산']],
    ['WATERFALL', [null, '부산']],
  ] as const)('%s: 문자 컬럼(%j)은 그림 대신 숫자 컬럼 선택 안내를 보인다', async (chartType, values) => {
    draw(chartType, ...values);
    const notice = await screen.findByTestId('chart-non-numeric-value', {}, { timeout: 5000 });
    expect(notice.textContent).toBe('숫자 값 컬럼을 선택하세요.');
    expect(screen.queryByTestId('chart-empty-value')).not.toBeInTheDocument();
    expect(document.querySelector('.recharts-wrapper')).toBeNull();
  });

  it.each(['TREEMAP', 'WATERFALL'] as const)('%s: 문자열로 온 숫자(DECIMAL)는 그대로 그린다', async (chartType) => {
    draw(chartType, '10.5', '20');
    await findDrawnFigure();
    expect(screen.queryByTestId('chart-non-numeric-value')).not.toBeInTheDocument();
  });

  it('표로 보기를 켜도 표 없이 안내만 보인다', async () => {
    const { user } = draw('GAUGE', null, null);
    await user.click(await screen.findByRole('button', { name: '표로 보기' }));
    expect(await emptyNotice()).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});

// ───────────────────────── 게이지 한쪽 범위 (gauge-invalid-range) ─────────────────────────

describe('게이지 한쪽 범위 설정 (WD-848)', () => {
  /** 한쪽만 설정한 경우 빠진 끝을 설정된 끝에 맞춰 정상 게이지로 그린다. side: 값이 범위 밖일 때 바늘 끝이 중심(x1)의 어느 쪽인지 */
  const cases = [
    { name: 'min 만 설정해 자동 max 보다 크면 max 를 맞춘다', config: { min: 200 }, value: 100, rangeText: '200 ~ 240', side: 'left' },
    { name: 'min 만 설정해 자동 max 가 min 을 겨우 넘으면 폭을 확보한다', config: { min: 99 }, value: 83, rangeText: '99 ~ 119', side: 'left' },
    { name: 'max 만 음수로 설정하면 min 을 아래로 맞춘다', config: { max: -10 }, value: 5, rangeText: '-12 ~ -10', side: 'right' },
  ] as const;

  const gauge = (config: Record<string, unknown>, value: number) =>
    renderWidget({ chartType: 'GAUGE', config: { xAxis: 'name', yAxis: ['v'], ...config }, result: result(['name', 'v'], [{ name: 'A', v: value }]) });
  const needles = () => document.querySelectorAll('[data-chart-drawing] line');

  it.each(cases)('$name: 안내 없이 정상 게이지를 그린다', async (c) => {
    gauge(c.config, c.value);
    await waitFor(() => expect(needles()).toHaveLength(1), { timeout: 5000 });
    expect(screen.queryByTestId('chart-gauge-invalid-range')).not.toBeInTheDocument();
    expect(screen.getByText(c.rangeText)).toBeInTheDocument();
    const needle = needles()[0];
    const x1 = Number(needle.getAttribute('x1'));
    const x2 = Number(needle.getAttribute('x2'));
    if (c.side === 'left') expect(x2).toBeLessThan(x1);
    else expect(x2).toBeGreaterThan(x1);
  });

  it('대조군: 정상 범위면 안내 없이 바늘 하나를 그린다', async () => {
    gauge({ min: 0, max: 100 }, 70);
    await waitFor(() => expect(needles()).toHaveLength(1), { timeout: 5000 });
    expect(screen.queryByTestId('chart-gauge-invalid-range')).not.toBeInTheDocument();
  });
});

// ───────────────────────── 접근 이름·값 대체 표 (chart-a11y-figure) ─────────────────────────

const REGION_RESULT = result(['region', 'amount'], [
  { region: '서울', amount: 10 },
  { region: '부산', amount: 20 },
]);

/** 숨긴 그림의 recharts svg 에 조작 요소가 남지 않았는지 본다(WD-826) — role=application·tabindex 가 없어야 한다 */
function expectInertSurface(figure: HTMLElement) {
  const svg = figure.querySelector(CHART_SURFACE);
  expect(svg, '차트 본체 svg 가 있어야 한다').not.toBeNull();
  expect(svg!.closest('[aria-hidden="true"]')).not.toBeNull();
  expect(svg).not.toHaveAttribute('tabindex');
  expect(figure.querySelectorAll('svg[role="application"]')).toHaveLength(0);
  expect(figure.querySelectorAll('[aria-hidden="true"] ' + TABBABLE.split(', ').join(', [aria-hidden="true"] '))).toHaveLength(0);
}

describe('차트 접근 이름·값 대체 표 (WD-826)', () => {
  it('대시보드 막대 위젯이 차트 이름의 figure 와 값 표를 갖는다', async () => {
    renderWidget({ chartType: 'BAR', config: { xAxis: 'region', yAxis: ['amount'] }, result: REGION_RESULT, name: '월별 매출' });
    const figure = await findDrawnFigure('「월별 매출」 막대 차트');
    const table = within(figure).getByRole('table');
    for (const name of ['10', '20', '서울']) expect(within(table).getByRole('cell', { name })).toBeInTheDocument();
    expectInertSurface(figure);
  });

  it('폭포 누적이 무한대로 넘치면 넘침 안내만 보이고 Infinity·NaN 은 어디에도 없다 (WD-844)', async () => {
    renderWidget({
      chartType: 'WATERFALL',
      config: { xAxis: 'region', yAxis: ['amount'] },
      result: result(['region', 'amount'], [
        { region: '서울', amount: 1e308 },
        { region: '부산', amount: 1e308 },
        { region: '대구', amount: -5 },
      ]),
      name: '증감 폭포',
    });
    const notice = await screen.findByTestId('waterfall-overflow-notice', {}, { timeout: 5000 });
    expect(notice.textContent).toBe('값의 누적이 너무 커서 폭포 차트로 그릴 수 없습니다.');
    expect(document.body.textContent).not.toMatch(/Infinity|NaN/);
  });

  it('폭포 누적은 유한해도 Y축 범위가 넘치면 넘침 안내만 보이고 Infinity·NaN 은 없다 (WD-844)', async () => {
    renderWidget({
      chartType: 'WATERFALL',
      config: { xAxis: 'region', yAxis: ['amount'] },
      result: result(['region', 'amount'], [
        { region: '서울', amount: -1e308 },
        { region: '부산', amount: 1e308 },
        { region: '대구', amount: 1e308 },
      ]),
      name: '증감 폭포',
    });
    await screen.findByTestId('waterfall-overflow-notice', {}, { timeout: 5000 });
    expect(document.body.textContent).not.toMatch(/Infinity|NaN/);
  });

  it('파이 음수 제외 안내는 figure 안에서 숨기지 않아 스크린리더가 읽는다', async () => {
    renderWidget({
      chartType: 'PIE',
      config: { xAxis: 'region', yAxis: ['amount'] },
      result: result(['region', 'amount'], [
        { region: '서울', amount: 10 },
        { region: '부산', amount: 20 },
        { region: '인천', amount: -5 },
      ]),
      name: '지역 비중',
    });
    const figure = await findDrawnFigure('「지역 비중」 파이 차트');
    // 안내문은 figure 안에 있고 aria-hidden 조상이 없다 — 보조기술 트리에도 문장으로 노출된다
    const notice = within(figure).getByTestId('pie-negative-notice');
    expect(notice.closest('[aria-hidden="true"]')).toBeNull();
    expect(figure.textContent).toContain('음수 값 1개는 파이 차트에 표시되지 않습니다');
    // 파이 그림은 숨겨지고 svg 에 role=application·Tab 정지점이 없다
    expectInertSurface(figure);
  });

  // WD-826: recharts 는 svg(tabindex=0)·Pie 조각 묶음(rootTabIndex=0)에 Tab 정지점을 만든다 — 차트 종류마다 막았는지 본다
  const MULTI = result(['region', 'cat', 'amount'], [
    { region: '서울', cat: 'A', amount: 10 },
    { region: '부산', cat: 'B', amount: 20 },
    { region: '대구', cat: 'A', amount: 15 },
  ]);
  const XY: ChartConfig = { xAxis: 'region', yAxis: ['amount'] };
  // 박스 플롯·캔들스틱은 직접 그리는 svg 라 각자 필요한 통계·시가/고가/저가/종가 컬럼이 있는 결과를 쓴다
  const BOX = result(['region', 'min', 'q1', 'median', 'q3', 'max'], [
    { region: '서울', min: 1, q1: 2, median: 3, q3: 4, max: 5 },
    { region: '부산', min: 2, q1: 3, median: 4, q3: 5, max: 6 },
  ]);
  const OHLC = result(['day', 'o', 'h', 'l', 'c'], [
    { day: '월', o: 10, h: 15, l: 8, c: 12 },
    { day: '화', o: 12, h: 14, l: 9, c: 10 },
  ]);
  const INERT_CASES: { type: ChartType; config: ChartConfig; result?: QueryResult }[] = [
    { type: 'LINE', config: XY },
    { type: 'AREA', config: XY },
    { type: 'DONUT', config: XY },
    { type: 'SCATTER', config: { xAxis: 'amount', yAxis: ['amount'] } },
    { type: 'RADAR', config: XY },
    { type: 'HISTOGRAM', config: { xAxis: 'amount', yAxis: ['amount'] } },
    { type: 'WATERFALL', config: XY },
    { type: 'FUNNEL', config: XY },
    { type: 'TREEMAP', config: XY },
    { type: 'GAUGE', config: XY },
    { type: 'HEATMAP', config: { xAxis: 'region', yAxis: ['cat'], valueColumn: 'amount' } },
    { type: 'BOXPLOT', config: { xAxis: 'region', yAxis: [] }, result: BOX },
    { type: 'CANDLESTICK', config: { xAxis: 'day', yAxis: [], open: 'o', high: 'h', low: 'l', close: 'c' }, result: OHLC },
  ];
  it.each(INERT_CASES)('$type — 그림을 숨긴 영역 안에 Tab 정지점이 없고 이름 있는 figure 다', async (c) => {
    renderWidget({ chartType: c.type, config: c.config, result: c.result ?? MULTI, name: '차트 1' });
    const figure = await findDrawnFigure();
    // 그림 영역이 실제로 그려졌고(숨김 대상이 있음) 그 안에 Tab 으로 닿는 요소가 없다
    await waitFor(() => expect(figure.querySelector('[aria-hidden="true"] svg')).not.toBeNull(), { timeout: 5000 });
    expect(figure.querySelectorAll('[aria-hidden="true"] [tabindex]:not([tabindex="-1"]), [aria-hidden="true"] button, [aria-hidden="true"] a[href], [aria-hidden="true"] input, [aria-hidden="true"] select, [aria-hidden="true"] textarea')).toHaveLength(0);
    // 그림이 있으니 이름 있는 figure 이고, recharts svg 에는 role=application 이 없다
    expect(figure.getAttribute('aria-label') ?? '').not.toBe('');
    expect(figure.querySelectorAll('svg[role="application"]')).toHaveLength(0);
  });

  it('뷰가 그림 대신 안내만 그리면 차트 이름·값 표를 내지 않고 안내문만 읽힌다', async () => {
    // 게이지 값 컬럼이 문자면 게이지 대신 「숫자 값 컬럼을 선택하세요.」만 보인다 — 스크린리더도 같은 정보만 받아야 한다
    renderWidget({ chartType: 'GAUGE', config: { xAxis: 'region', yAxis: ['region'] }, result: REGION_RESULT, name: '지역 게이지' });
    const notice = await screen.findByTestId('chart-non-numeric-value', {}, { timeout: 5000 });
    const container = figureEl();
    expect(container.contains(notice)).toBe(true);
    expect(container).not.toHaveAttribute('aria-label');
    expect(screen.queryByRole('figure', { name: /지역 게이지/ })).not.toBeInTheDocument();
    expect(container.querySelectorAll('table')).toHaveLength(0);
  });

  it('히스토그램 값 표는 원본 값이 아니라 차트가 그리는 구간별 빈도를 준다', async () => {
    renderWidget({ chartType: 'HISTOGRAM', config: { xAxis: 'amount', yAxis: ['amount'], bins: 2 }, result: REGION_RESULT, name: '금액 분포' });
    const figure = await findDrawnFigure('「금액 분포」 히스토그램');
    // 값 10·20 을 2구간으로 나누면 10.0(1개)·15.0(1개) — 표 머리글은 구간·빈도
    const table = within(figure).getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((e) => e.textContent)).toEqual(['구간', '빈도']);
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(within(rows[1]).getAllByRole('cell').map((e) => e.textContent)).toEqual(['10.0', '1']);
    expect(within(rows[2]).getAllByRole('cell').map((e) => e.textContent)).toEqual(['15.0', '1']);
  });
});

describe('차트 값 표가 그림과 같은 값을 준다 (WD-831)', () => {
  it('파이 값 표는 그리지 않은 음수 행을 빼고, 숫자 문자열(DB NUMERIC)도 값으로 세어 비율을 준다', async () => {
    renderWidget({
      chartType: 'PIE',
      config: { xAxis: 'region', yAxis: ['amount'] },
      // 서울은 서버가 DECIMAL 을 문자열로 보낸 경우 — 그림과 표 모두 30 으로 세야 한다
      result: result(['region', 'amount'], [
        { region: '서울', amount: '30' },
        { region: '부산', amount: 10 },
        { region: '인천', amount: -5 },
      ]),
      name: '지역 비중',
    });
    const figure = await findDrawnFigure('「지역 비중」 파이 차트');
    const table = within(figure).getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((e) => e.textContent)).toEqual(['region', 'amount', '비율']);
    // 음수 행(인천)은 그림에 없으므로 표에도 없다 — 머리글 + 2행
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(within(rows[1]).getAllByRole('cell').map((e) => e.textContent)).toEqual(['서울', '30', '75.0%']);
    expect(within(rows[2]).getAllByRole('cell').map((e) => e.textContent)).toEqual(['부산', '10', '25.0%']);
    expect(within(table).queryByRole('cell', { name: '인천' })).not.toBeInTheDocument();
  });

  it('산점도 값 표는 숫자로 읽히지 않아 그리지 않은 점을 뺀다', async () => {
    renderWidget({
      chartType: 'SCATTER',
      config: { xAxis: 'h', yAxis: ['w'] },
      result: result(['h', 'w'], [
        { h: 170, w: 65 },
        { h: '측정 안 함', w: 70 },
        { h: 180, w: 0.5 },
      ]),
      name: '키와 몸무게',
    });
    const figure = await findDrawnFigure('「키와 몸무게」 산점도');
    const table = within(figure).getByRole('table');
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(within(rows[1]).getAllByRole('cell').map((e) => e.textContent)).toEqual(['170', '65']);
    expect(within(rows[2]).getAllByRole('cell').map((e) => e.textContent)).toEqual(['180', '0.5']);
    expect(within(table).queryByRole('cell', { name: '측정 안 함' })).not.toBeInTheDocument();
  });
});

// ───────────────────────── 「표로 보기」 토글 (chart-table-toggle) ─────────────────────────

describe('차트 「표로 보기」 토글 (WD-832)', () => {
  /** 그림 영역(숨김 대상) — 표 모드에서는 hidden(display:none) 클래스가 붙는다 */
  const drawing = () => document.querySelector('[data-chart-drawing]');

  it('표로 보기를 켜면 그림 자리에 값 표가, 끄면 그림이 돌아온다 (클릭 — 키보드 조작은 E2E @input)', async () => {
    const { user } = renderWidget({
      chartType: 'BAR',
      config: { xAxis: 'region', yAxis: ['amount'] },
      result: REGION_RESULT,
      name: '월별 매출',
    });
    const figure = await findDrawnFigure('「월별 매출」 막대 차트');
    const toggle = screen.getByRole('button', { name: '표로 보기' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(drawing()).not.toHaveClass('hidden');

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    const table = within(figure).getByRole('table');
    expect(within(figure).getAllByRole('table')).toHaveLength(1);
    // 표 모드의 표는 sr-only 가 아니라 화면에 보이는 표다
    expect(table).not.toHaveClass('sr-only');
    for (const name of ['서울', '10', '부산', '20']) expect(within(table).getByRole('cell', { name })).toBeInTheDocument();
    expect(drawing()).toHaveClass('hidden');

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(drawing()).not.toHaveClass('hidden');
    // sr-only 표가 돌아오고, 시각 차트는 aria-hidden 조상 아래에 있다
    expect(within(figure).getByRole('table')).toHaveClass('sr-only');
    expect(figure.querySelector(CHART_SURFACE)!.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it('안내만 그리는 차트는 표 모드에서도 안내만 보인다', async () => {
    const { user } = renderWidget({ chartType: 'GAUGE', config: { xAxis: 'region', yAxis: ['region'] }, result: REGION_RESULT, name: '게이지' });
    await user.click(await screen.findByRole('button', { name: '표로 보기' }));
    expect(await screen.findByTestId('chart-non-numeric-value')).toBeInTheDocument();
    expect(figureEl().querySelectorAll('table')).toHaveLength(0);
  });

  it('파이 음수 제외 안내는 표 모드에서도 보인다', async () => {
    // WD-832: 표 모드가 그림만 숨기고 뷰의 안내문은 숨기지 않는다 — 접근 이름 시험의 파이 음수 시험과 같은 데이터
    const { user } = renderWidget({
      chartType: 'PIE',
      config: { xAxis: 'region', yAxis: ['amount'] },
      result: result(['region', 'amount'], [
        { region: '서울', amount: 10 },
        { region: '부산', amount: 20 },
        { region: '인천', amount: -5 },
      ]),
      name: '지역 비중',
    });
    const figure = await findDrawnFigure('「지역 비중」 파이 차트');
    expect(drawing()).not.toHaveClass('hidden');
    await user.click(screen.getByRole('button', { name: '표로 보기' }));
    expect(screen.getByTestId('pie-negative-notice')).toBeInTheDocument();
    expect(within(figure).getAllByRole('table')).toHaveLength(1);
    expect(within(figure).getByRole('table')).not.toHaveClass('sr-only');
    expect(drawing()).toHaveClass('hidden');
  });

  it('막대 위젯의 값 표는 깎이는 칸을 원문으로 보인다 (WD-1972)', async () => {
    const { user } = renderWidget({
      chartType: 'BAR',
      config: { xAxis: 'region', yAxis: ['amount'] },
      result: result(['region', 'amount'], [{ region: '서울', amount: 9007199254740992 }], {
        exactValues: { '0': { amount: '9007199254740993' } },
      }),
      name: '큰 수 막대',
    });
    const figure = await findDrawnFigure('「큰 수 막대」 막대 차트');
    await user.click(screen.getByRole('button', { name: '표로 보기' }));
    expect(within(figure).getByRole('cell', { name: '9007199254740993' })).toBeInTheDocument();
  });

  it('표 위젯에는 표로 보기 버튼이 없다', async () => {
    renderWidget({ chartType: 'TABLE', config: { xAxis: 'region', yAxis: ['amount'] }, result: REGION_RESULT, name: '표' });
    await screen.findByTestId('dashboard-widget-chart-area', {}, { timeout: 5000 });
    expect(screen.queryByRole('button', { name: '표로 보기' })).not.toBeInTheDocument();
  });
});

// ───────────────────────── 컬럼 누락·잘못된 설정·잘림 안내 (missing-columns·malformed-config·truncated-notice) ─────────────────────────

const NOTICE_TITLE = '차트에 쓰는 컬럼이 쿼리 결과에 없습니다';
const NOTICE_HINT = '원본 쿼리의 컬럼 이름이 바뀌었을 수 있습니다. 차트 편집에서 축을 다시 고르세요.';

/** 위젯 카드 여러 개(차트 id = 위젯 id)를 한 화면에 그린다 — 정상 위젯과 안내 위젯을 한 데이터로 견주는 시험용 */
function renderWidgets(items: { id: number; name: string; chartType: ChartType; config: unknown; result: QueryResult }[]) {
  const charts = items.map((i) => createChart({ id: i.id, name: i.name, chartType: i.chartType, config: i.config as ChartConfig }));
  return renderAnalytics(
    <div>
      {items.map((i) => (
        <section key={i.id} data-testid={'widget-' + i.id}>
          <DashboardWidgetCard
            widget={createWidget({ id: i.id, chartId: i.id, chartName: i.name, chartType: i.chartType, width: 6, height: 4 })}
            isEditing={false}
          />
        </section>
      ))}
    </div>,
    {
      path: '/analytics/dashboards/1',
      handlers: items.flatMap((i, idx) => [
        http.get('/api/v1/analytics/charts/' + i.id + '/data', () => HttpResponse.json({ chart: charts[idx], queryResult: i.result })),
        http.get('/api/v1/analytics/charts/' + i.id, () => HttpResponse.json(charts[idx])),
      ]),
    },
  );
}

describe('대시보드 위젯 — 차트 컬럼 누락 안내 (WD-88)', () => {
  /** 컬럼 이름이 바뀐 뒤의 쿼리 결과 — region → area, total → sum */
  const RENAMED = result(['area', 'sum'], [
    { area: '서울', sum: 120 },
    { area: '부산', sum: 80 },
  ]);

  it('이름이 바뀐 컬럼을 쓰는 위젯은 안내를, 정상 위젯은 차트를 보여 준다', async () => {
    renderWidgets([
      { id: 1, name: '합계 막대', chartType: 'BAR', config: { xAxis: 'region', yAxis: ['total'] }, result: RENAMED },
      { id: 2, name: '정상 막대', chartType: 'BAR', config: { xAxis: 'area', yAxis: ['sum'] }, result: RENAMED },
    ]);
    const stale = within(screen.getByTestId('widget-1'));
    const ok = within(screen.getByTestId('widget-2'));
    // 누락 위젯: 안내 제목·없는 컬럼 이름(설정 순서)·해결 방법이 보이고 차트(svg)는 그리지 않는다
    const notice = await stale.findByTestId('chart-missing-columns', {}, { timeout: 5000 });
    expect(notice.textContent).toContain(NOTICE_TITLE);
    expect(notice.textContent).toContain(NOTICE_HINT);
    expect(Array.from(notice.querySelectorAll('code')).map((e) => e.textContent)).toEqual(['region', 'total']);
    // 정상 위젯: 안내 없이 차트가 그려진다
    await waitFor(() => expect(screen.getByTestId('widget-2').querySelector('.recharts-surface')).not.toBeNull(), { timeout: 5000 });
    expect(screen.getByTestId('widget-1').querySelector('.recharts-surface')).toBeNull();
    expect(ok.queryByTestId('chart-missing-columns')).not.toBeInTheDocument();
  });

  it('0행 결과여도 컬럼 이름이 틀렸으면 「데이터가 없습니다」 대신 컬럼 안내를 보여 준다', async () => {
    renderWidget({
      chartType: 'BAR',
      config: { xAxis: 'region', yAxis: ['sum'] },
      result: result(['area', 'sum'], []),
      name: '빈 결과 막대',
    });
    const notice = await screen.findByTestId('chart-missing-columns', {}, { timeout: 5000 });
    expect(Array.from(notice.querySelectorAll('code')).map((e) => e.textContent)).toEqual(['region']);
    expect(screen.queryByText('데이터가 없습니다.')).not.toBeInTheDocument();
  });
});

describe('잘못 저장된 차트 config — 대시보드 위젯 (WD-413)', () => {
  it('xAxis 가 숫자·yAxis 가 객체 섞인 배열이어도 위젯이 깨지지 않고 결과 컬럼으로 차트를 그린다', async () => {
    renderWidget({
      chartType: 'BAR',
      config: { xAxis: 123, yAxis: [1, { a: 2 }] },
      result: result(['region', 'amount', 'total'], [
        { region: '서울', amount: 120, total: 300 },
        { region: '부산', amount: 80, total: 200 },
      ]),
      name: '깨진 설정',
    });
    await waitDrawn();
    expect(screen.queryByText('페이지를 불러오는 중 문제가 발생했습니다')).not.toBeInTheDocument();
    expect(screen.queryByText('위젯 오류')).not.toBeInTheDocument();
  });
});

describe('차트 데이터 잘림 안내 — 대시보드 위젯 (WD-320)', () => {
  const ROWS: Row[] = [
    { label: '항목 1', v: 7 },
    { label: '항목 2', v: 1 },
    { label: '항목 3', v: 8 },
  ];
  it('차트 데이터가 잘린 위젯에만 「상위 N행만 표시」를 보인다', async () => {
    // 표(TableView)는 가상화라 스크롤 상자 높이가 0 이면 행을 그리지 않는다 — 크기를 고정하고 시험이 끝나면 되돌린다
    restoreSize?.(); // 표에는 차트 크기 고정(모든 요소 800×400 알림)이 필요 없고, 가상화 표와 함께 쓰면 측정이 되먹임돼 무한 반복한다
    restoreSize = undefined;
    const restoreOffset = mockOffsetSize(800, 400);
    try {
      await truncatedNoticeCase();
    } finally {
      restoreOffset();
    }
  });

  async function truncatedNoticeCase() {
    const config = { xAxis: 'label', yAxis: ['v'] };
    renderWidgets([
      { id: 1, name: '잘린 표', chartType: 'TABLE', config, result: result(['label', 'v'], ROWS, { truncated: true }) },
      { id: 2, name: '전부인 표', chartType: 'TABLE', config, result: result(['label', 'v'], ROWS, { truncated: false }) },
    ]);
    const trunc = within(screen.getByTestId('widget-1'));
    const full = within(screen.getByTestId('widget-2'));
    // 두 위젯 모두 받은 행을 그린다
    expect(await trunc.findByRole('cell', { name: '항목 3' }, { timeout: 5000 })).toBeInTheDocument();
    expect(await full.findByRole('cell', { name: '항목 3' }, { timeout: 5000 })).toBeInTheDocument();
    // 잘린 위젯에만 안내가 붙는다
    expect(trunc.getByText('상위 3행까지만 표시 — 결과가 더 있을 수 있습니다')).toBeInTheDocument();
    expect(full.queryByText(/상위 \d+행까지만 표시/)).not.toBeInTheDocument();
  }
});

// ───────────────────────── 막대·워터폴·퍼널 행 상한 자르기 (chart-bar-truncation·chart-waterfall-funnel-truncation) ─────────────────────────

/** 행 i: { name: 'n'+i, value: i+1 } */
const makeRows = (count: number): Row[] => Array.from({ length: count }, (_, i) => ({ name: 'n' + i, value: i + 1 }));
const NV_CONFIG: ChartConfig = { xAxis: 'name', yAxis: ['value'] };

describe('대시보드 위젯 — 많은 행 자르기 안내 (WD-1285·WD-1328)', () => {
  it('1,000행 막대 위젯은 막대 100개만 그리고 안내를 보인다', async () => {
    renderWidget({ chartType: 'BAR', config: NV_CONFIG, result: result(['name', 'value'], makeRows(1000)), name: '많은 막대' });
    const notice = await screen.findByTestId('bar-truncation-notice', {}, { timeout: 10000 });
    expect(notice.textContent).toBe('막대 1,000개 중 앞 100개만 표시');
    expect(screen.queryByText('위젯 오류')).not.toBeInTheDocument();
    expect(document.querySelectorAll('.recharts-bar-rectangle')).toHaveLength(100);
  });

  it('1,000행 워터폴 위젯은 안내를 보이고 위젯 오류가 없다', async () => {
    renderWidget({ chartType: 'WATERFALL', config: NV_CONFIG, result: result(['name', 'value'], makeRows(1000)), name: '많은 단계' });
    const notice = await screen.findByTestId('waterfall-truncation-notice', {}, { timeout: 10000 });
    expect(notice.textContent).toBe('단계 1,000개 중 앞 100개만 표시');
    expect(screen.queryByText('위젯 오류')).not.toBeInTheDocument();
  });

  it('1,000행 퍼널 위젯은 단계 20개만 그리고 안내를 보인다', async () => {
    renderWidget({ chartType: 'FUNNEL', config: NV_CONFIG, result: result(['name', 'value'], makeRows(1000)), name: '많은 단계' });
    const notice = await screen.findByTestId('funnel-truncation-notice', {}, { timeout: 10000 });
    expect(notice.textContent).toBe('단계 1,000개 중 앞 20개만 표시');
    expect(screen.queryByText('위젯 오류')).not.toBeInTheDocument();
    expect(document.querySelectorAll('.recharts-funnel-trapezoid')).toHaveLength(20);
  });

  it('숫자 아닌 값이 있는 1,000행 퍼널은 그 안내만 보인다', async () => {
    // 마지막 행(잘려 나갈 자리)에만 문자 값 — 전체 data 로 판정하므로 안내가 떠야 한다
    const rows = makeRows(1000);
    rows[999] = { name: 'n999', value: 'x' };
    renderWidget({ chartType: 'FUNNEL', config: NV_CONFIG, result: result(['name', 'value'], rows), name: '많은 단계' });
    await screen.findByTestId('chart-non-numeric-value', {}, { timeout: 10000 });
    expect(screen.queryByTestId('funnel-truncation-notice')).not.toBeInTheDocument();
  });
});

// ───────────────────────── 표 위젯의 큰 숫자 원문 (WD-1943) ─────────────────────────

describe('대시보드 표 위젯 — 정밀도를 잃는 칸의 원문 (WD-1943)', () => {
  /** 가상화 표는 스크롤 상자 높이가 0 이면 행을 그리지 않는다 — 차트 크기 고정(측정 되먹임) 대신 offset 크기만 고정하고 되돌린다 */
  async function withTableSize(run: () => Promise<void>) {
    restoreSize?.();
    restoreSize = undefined;
    const restoreOffset = mockOffsetSize(800, 400);
    try {
      await run();
    } finally {
      restoreOffset();
    }
  }
  const tableWidget = (queryResult: QueryResult) =>
    renderWidget({ chartType: 'TABLE', config: { xAxis: '', yAxis: [] }, result: queryResult, name: '큰 수 표' });

  it('표 위젯은 정밀도를 잃는 칸을 원문으로 보인다 (WD-1943)', async () => {
    await withTableSize(async () => {
      // 원문이 있는 칸은 하나뿐 — 나머지는 rows 값, null 은 「-」 그대로
      const rows: Row[] = [
        { id: 1, big: 7 },
        { id: 2, big: 9007199254740992 },
        { id: 3, big: null },
      ];
      tableWidget(result(['id', 'big'], rows, { exactValues: { '1': { big: '9007199254740993' } } }));
      expect(await screen.findByRole('cell', { name: '9007199254740993' }, { timeout: 5000 })).toBeInTheDocument();
      expect(screen.getByRole('cell', { name: '7' })).toBeInTheDocument();
      expect(screen.getByRole('cell', { name: '-' })).toBeInTheDocument();
      expect(screen.queryByRole('cell', { name: '9007199254740992' })).not.toBeInTheDocument();
    });
  });

  it('열 폭은 깎인 숫자가 아니라 원문 길이로 잡는다 (WD-1943)', () => {
    // happy-dom 은 max(min(calc())) 폭을 버리므로 React 가 만든 마크업에서 폭 문자열을 본다. 숫자는 글자마다 1칸 — 원문 20자리면 20ch
    const html = renderToStaticMarkup(
      <TableView columns={['big']} data={[{ big: 5 }]} exactValues={{ '0': { big: '12345678901234567890' } }} />,
    );
    expect(html).toContain('calc(20ch + ');
  });

  it('컬럼 이름이 객체 기본 속성과 같아도 표가 깨지지 않고 rows 값을 보인다 (WD-1943)', async () => {
    await withTableSize(async () => {
      const rows: Row[] = [{ constructor: '가', big: 9007199254740992 }];
      tableWidget(result(['constructor', 'big'], rows, { exactValues: { '0': { big: '9007199254740993' } } }));
      expect(await screen.findByRole('cell', { name: '9007199254740993' }, { timeout: 5000 })).toBeInTheDocument();
      expect(screen.getByRole('cell', { name: '가' })).toBeInTheDocument();
    });
  });

  it('스크롤해 보이는 뒤쪽 행의 원문은 화면 순번이 아니라 데이터 행 인덱스로 찾는다 (WD-1943)', async () => {
    await withTableSize(async () => {
      const rows: Row[] = Array.from({ length: 60 }, (_, i) => ({ id: i + 1, big: i === 59 ? 9007199254740992 : 1000 + i }));
      tableWidget(result(['id', 'big'], rows, { exactValues: { '59': { big: '9007199254740993' } } }));
      // 처음에는 앞 행만 그린다 — 마지막 행의 원문은 아직 DOM 에 없다
      const first = await screen.findByRole('cell', { name: '1' }, { timeout: 5000 });
      expect(screen.queryByRole('cell', { name: '9007199254740993' })).not.toBeInTheDocument();

      const scroller = first.closest('table')!.parentElement!;
      scroller.scrollTop = 1_000_000;
      fireEvent.scroll(scroller);

      expect(await screen.findByRole('cell', { name: '9007199254740993' }, { timeout: 5000 })).toBeInTheDocument();
      expect(screen.queryByRole('cell', { name: '9007199254740992' })).not.toBeInTheDocument();
    });
  });
});
