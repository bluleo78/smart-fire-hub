/**
 * 대시보드 위젯 표시 vitest (WD-1437) — E2E dashboard-widget-denied·inaccessible·query-error·refresh·render-queue·table-widget-virtual·pie-widget 에서
 * happy-dom 으로 옮길 수 있는 시험을 옮겼다. 대시보드 편집 화면을 그대로 올리고 위젯 카드의 단건 데이터(/charts/{id}/data)를 MSW 로 준다.
 * 같은 응답 순서·같은 문구를 쓴다(예: 첫 응답 오류 → 새로고침 뒤 정상).
 *
 * 옮기지 않은 것(E2E 에 판정 태그로 남음): 위젯 칸 위치·누르는 영역 크기·잘림(boundingBox·getComputedStyle, @layout), 키보드 배치·끌기(@input),
 * recharts 애니메이션 꺼짐(프레임마다 path 를 새로 꽂는지를 실제 브라우저 프레임으로 관찰, @layout), 가상화 표의 보이는 행 수·열 폭(@layout),
 * 429 를 자동 재시도하지 않는 전역 규칙(lib/query-client.ts 의 기본값 — 시험 렌더러가 재시도를 꺼 두어 E2E 에 @platform 으로 남겼다).
 * 위젯 카드 한 장의 단위 동작은 components/analytics/DashboardWidgetCard.test.tsx·ChartWidgetDisplay.test.tsx 가 맡고, 여기는 화면(여러 위젯·툴바·편집 모드)을 올려야 보이는 것만 둔다.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { __widgetRenderQueueTestApi } from '@/lib/widget-render-queue';
import { testAuthValue } from '@/test/testAuthValue';
import type { Chart, ChartType, Dashboard, DashboardWidget } from '@/types/analytics';

import { createChart, createDashboard, createQueryResult, createWidget } from '../../../e2e/factories/analytics.factory';
import {
  API,
  captureRequests,
  createGate,
  dashboardEditorHandlers,
  dashboardEditorRoutes,
  enterDashboardEditMode,
  expectNoRequest,
  expectNoToast,
  expectQueriesSettled,
  findToast,
  mockChartSize,
  mockOffsetSize,
  renderAnalytics,
  sleep,
} from './analyticsTest.test-helpers';
import DashboardEditorPage from './DashboardEditorPage';

const DETAIL = '/analytics/dashboards/1';
/** 편집 권한이 있는 작성자 — 남의 대시보드는 「편집」 버튼이 없다 */
const OWNER = testAuthValue.user!.id;

const DIV_ZERO = 'ERROR: division by zero\nSQLState: 22012';
const LIMIT_MESSAGE = '동시에 실행 중인 쿼리가 많습니다 — 실행 중인 쿼리가 끝난 뒤 다시 시도하세요.';

type Row = Record<string, unknown>;
/** 응답 한 건 — wait 를 주면 그 약속이 풀릴 때까지 응답을 붙잡는다(createGate) */
interface Reply {
  status?: number;
  body: unknown;
  wait?: Promise<void>;
}

/** 위젯 단건 데이터 응답 — 호출 순서별로 다른 응답을 주고(마지막 응답을 되풀이), 호출을 기록한다 */
function routeChartData(chartId: number, replies: Reply[]) {
  const route = captureRequests('GET', '/analytics/charts/' + chartId + '/data', async () => {
    const reply = replies[Math.min(route.calls.length - 1, replies.length - 1)];
    if (reply.wait) await reply.wait;
    return HttpResponse.json(reply.body as never, { status: reply.status ?? 200 });
  });
  return route;
}

const chartErrorData = (chart: Chart) => ({
  chart,
  queryResult: createQueryResult({ columns: [], rows: [], totalRows: 0, error: DIV_ZERO }),
});
/** TABLE 차트라 셀 값이 화면에 그대로 보인다 */
const rowsBody = (chart: Chart, cat: string) => ({
  chart,
  queryResult: createQueryResult({ columns: ['cat', 'v'], rows: [{ cat, v: 1 }], totalRows: 1 }),
});
/** 동시 실행 상한 응답(HTTP 429) — api GlobalExceptionHandler 의 CodedApiException 응답 형태 */
const limited: Reply = { status: 429, body: { status: 429, code: 'QUERY_CONCURRENCY_LIMIT', message: LIMIT_MESSAGE } };

const chartA = createChart({ id: 1, name: '위젯 A', chartType: 'TABLE', config: { xAxis: '', yAxis: [] } });
const chartB = createChart({ id: 2, name: '위젯 B', chartType: 'TABLE', config: { xAxis: '', yAxis: [] } });

/**
 * 위젯들을 가진 대시보드 화면을 올린다. 차트 메타(/charts/{id})는 charts 에서, 단건 데이터는 시험이 handlers 로 준다.
 * 시험 핸들러가 기본(dashboardEditorHandlers)보다 먼저 매칭되게 앞에 둔다.
 */
function renderWidgets(opts: {
  widgets: DashboardWidget[];
  charts: Chart[];
  dashboard?: Partial<Dashboard>;
  handlers?: RequestHandler[];
  dashboardReads?: { count: number };
}) {
  const { widgets, charts, dashboard = {}, handlers = [], dashboardReads } = opts;
  const meta = http.get(API + '/analytics/charts/:id', ({ params }) => {
    const chart = charts.find((c) => c.id === Number(params.id));
    return chart ? HttpResponse.json(chart) : undefined;
  });
  return renderAnalytics(dashboardEditorRoutes(DashboardEditorPage), {
    path: DETAIL,
    handlers: [
      ...handlers,
      meta,
      ...dashboardEditorHandlers({
        dashboard: () => {
          if (dashboardReads) dashboardReads.count += 1;
          return createDashboard({ id: 1, createdBy: OWNER, widgets, ...dashboard });
        },
      }),
    ],
  });
}

/** 위젯 A·B(TABLE) 두 개 — 새로고침·조회 실패 시험의 공통 화면 */
const widgetA = (extra: Partial<DashboardWidget> = {}) =>
  createWidget({ id: 11, chartId: 1, chartName: '위젯 A', chartType: 'TABLE', width: 6, height: 4, ...extra });
const widgetB = (extra: Partial<DashboardWidget> = {}) =>
  createWidget({ id: 12, chartId: 2, chartName: '위젯 B', chartType: 'TABLE', positionX: 6, width: 6, height: 4, ...extra });
function renderAB(
  a: Reply[],
  b: Reply[],
  extra: { dashboard?: Partial<Dashboard>; dashboardReads?: { count: number }; handlers?: RequestHandler[] } = {},
) {
  const routeA = routeChartData(1, a);
  const routeB = routeChartData(2, b);
  const view = renderWidgets({
    widgets: [widgetA(), widgetB()],
    charts: [chartA, chartB],
    handlers: [routeA.handler, routeB.handler, ...(extra.handlers ?? [])],
    dashboard: extra.dashboard,
    dashboardReads: extra.dashboardReads,
  });
  return { ...view, a: routeA.calls, b: routeB.calls };
}

/** 위젯 카드(제목으로 식별) */
const card = (name: string): HTMLElement => {
  const title = screen.getByText(name, { exact: true });
  const found = title.closest<HTMLElement>('[data-slot="card"]');
  expect(found, '「' + name + '」 위젯 카드가 없다').not.toBeNull();
  return found as HTMLElement;
};
const alertOf = (name: string) => within(card(name)).queryByRole('alert');

let restore: (() => void) | undefined;
/**
 * 크기 대역을 건다 — 차트(recharts)는 모든 요소 크기 고정(mockChartSize)이, 가상화 표는 offsetHeight 고정(mockOffsetSize)이 필요하다.
 * 둘을 함께 쓰면 표의 측정이 되먹임돼 무한 반복하므로 시험마다 하나만 건다(ChartWidgetDisplay.test 와 같은 이유).
 */
function useSize(kind: 'chart' | 'table') {
  restore?.();
  restore = kind === 'chart' ? mockChartSize(800, 400) : mockOffsetSize(800, 400);
}
beforeEach(() => {
  // 그리기 차례 큐는 모듈 상태라 시험 사이에 비운다(WD-1072)
  __widgetRenderQueueTestApi!.reset();
  restore = undefined;
});
afterEach(() => {
  restore?.();
  restore = undefined;
});

// ───────────────────────── 열람 권한 없음 (dashboard-widget-denied) ─────────────────────────

describe('대시보드 위젯 — 열람 권한 없음', () => {
  it('denied 위젯은 잠금 상태, 이웃 위젯은 정상', async () => {
    useSize('chart');
    const deniedChart = createChart({ id: 1, name: '월별 인건비 추이', config: { xAxis: 'm', yAxis: ['v'] } });
    const okChart = createChart({ id: 2, name: '출동 건수', config: { xAxis: 'm', yAxis: ['v'] } });
    // 서버는 denied 페이로드의 chart 에서 config(원본 컬럼명)를 비우고 savedQueryName 을 null 로 준다 — config 없이도 잠금 상태를 그려야 한다
    const deniedRoute = routeChartData(1, [
      {
        body: {
          chart: { ...deniedChart, config: {}, savedQueryName: null },
          queryResult: createQueryResult({ columns: [], rows: [], totalRows: 0, error: null }),
          denied: true,
        },
      },
    ]);
    const okRoute = routeChartData(2, [
      {
        body: {
          chart: okChart,
          queryResult: createQueryResult({ columns: ['m', 'v'], rows: [{ m: '1월', v: 3 }], totalRows: 1 }),
        },
      },
    ]);
    renderWidgets({
      widgets: [
        createWidget({ id: 1, chartId: 1, chartName: '월별 인건비 추이', width: 6, height: 4 }),
        createWidget({ id: 2, chartId: 2, chartName: '출동 건수', positionX: 6, width: 6, height: 4 }),
      ],
      charts: [deniedChart, okChart],
      handlers: [deniedRoute.handler, okRoute.handler],
    });

    const state = await screen.findByTestId('widget-denied');
    const deniedCard = card('월별 인건비 추이');
    expect(deniedCard).toContainElement(state);
    // denied 는 권한 부족과 원본 삭제를 구분하지 않으므로(존재 은닉) 두 원인을 함께 알린다 — "권한 없음"으로 단정하지 않는다
    expect(state).toHaveTextContent('원본 데이터를 볼 수 없음');
    expect(state).toHaveTextContent('열람 권한이 없거나 원본 데이터셋이 삭제되었을 수 있습니다.');
    expect(state).not.toHaveTextContent('권한이 없습니다.');
    // 오류·재시도·토스트·신선도 바 없음
    expect(within(deniedCard).queryByRole('alert')).toBeNull();
    expect(within(deniedCard).queryByRole('button', { name: /새로고침|다시 시도/ })).toBeNull();
    expect(within(deniedCard).queryByText('데이터를 불러올 수 없습니다.')).toBeNull();
    // 이웃 위젯은 정상 렌더 — 위 「새로고침 버튼 없음」 단언이 공허하지 않도록 정상 위젯에는 신선도 바의 새로고침 버튼이 있다
    const okCard = card('출동 건수');
    await waitFor(() => expect(within(okCard).getAllByRole('button', { name: /새로고침/ })).toHaveLength(1));
    expect(within(okCard).queryByTestId('widget-denied')).toBeNull();
    await expectNoToast();
  });
});

// ───────────────────────── 볼 수 없는 차트 (dashboard-widget-inaccessible, WD-195) ─────────────────────────

describe('대시보드 위젯 — 볼 수 없는 차트 (WD-195)', () => {
  const HIDDEN_CHART_ID = 7;
  const okChart = createChart({ id: 2, name: '출동 건수', config: { xAxis: 'm', yAxis: ['v'] } });

  /** 볼 수 없는 위젯(차트 7) + 정상 위젯(차트 2)이 나란히 있는 공유 대시보드 — 볼 수 없는 차트의 메타·데이터 요청은 기록만 한다(나가면 404) */
  function renderHidden(extra: RequestHandler[] = []) {
    const hiddenMeta = captureRequests('GET', '/analytics/charts/' + HIDDEN_CHART_ID, () =>
      HttpResponse.json({ message: 'not found' }, { status: 404 }),
    );
    const hiddenData = captureRequests('GET', '/analytics/charts/' + HIDDEN_CHART_ID + '/data', () =>
      HttpResponse.json({ message: 'not found' }, { status: 404 }),
    );
    const okRoute = routeChartData(2, [
      {
        body: {
          chart: okChart,
          queryResult: createQueryResult({ columns: ['m', 'v'], rows: [{ m: '1월', v: 3 }], totalRows: 1 }),
          exportAllowed: true,
        },
      },
    ]);
    const view = renderWidgets({
      widgets: [
        createWidget({ id: 2, chartId: 2, chartName: '출동 건수', positionX: 0, width: 6, height: 4 }),
        createWidget({
          id: 3,
          chartId: HIDDEN_CHART_ID,
          chartName: null,
          chartType: null,
          accessible: false,
          positionX: 6,
          width: 6,
          height: 4,
        }),
      ],
      charts: [okChart],
      dashboard: { isShared: true },
      handlers: [hiddenMeta.handler, hiddenData.handler, okRoute.handler, ...extra],
    });
    return { ...view, hiddenRequests: () => [...hiddenMeta.calls, ...hiddenData.calls], okCalls: okRoute.calls };
  }
  const hiddenCard = () => screen.getByTestId('widget-inaccessible').closest<HTMLElement>('[data-slot="card"]') as HTMLElement;

  it('조회자 화면 — 안내 상태로 보이고 차트 조회·새로고침 실패가 없다', async () => {
    useSize('chart');
    const { user, hiddenRequests, okCalls } = renderHidden();

    const notice = await screen.findByTestId('widget-inaccessible');
    const hidden = hiddenCard();
    // 제목은 이름 대신 「볼 수 없는 차트」, 본문은 원인 안내
    expect(hidden.querySelector('[data-slot="card-title"]')?.textContent).toBe('볼 수 없는 차트');
    expect(notice).toHaveTextContent('볼 수 없는 차트입니다');
    expect(notice).toHaveTextContent('차트 주인이 공유하지 않았습니다.');
    // 오류·재시도·신선도 바 없음
    expect(within(hidden).queryByText('데이터를 불러올 수 없습니다.')).toBeNull();
    expect(within(hidden).queryByText('새로고침 실패')).toBeNull();
    expect(within(hidden).queryByRole('button', { name: /새로고침|다시 시도/ })).toBeNull();
    // 이웃 위젯은 정상 — 위 「새로고침 버튼 없음」 단언이 공허하지 않게 정상 위젯에는 버튼이 있음을 함께 본다
    await waitFor(() => expect(within(card('출동 건수')).getAllByRole('button', { name: /새로고침/ })).toHaveLength(1));

    // 헤더 새로고침도 볼 수 없는 차트를 다시 조회하지 않고, 실패 토스트를 띄우지 않는다
    // (정상 위젯 데이터를 실제로 다시 조회하는지 함께 봐서 클릭이 공허하지 않게 한다)
    const before = okCalls.length;
    await user.click(within(screen.getByTestId('dashboard-toolbar')).getByRole('button', { name: '새로고침' }));
    await waitFor(() => expect(okCalls.length).toBeGreaterThan(before));
    expect(screen.queryByText('위젯 데이터를 불러오지 못했습니다.')).toBeNull();
    // 볼 수 있는 위젯만 있으면 PDF 내보내기는 그대로 노출 — 볼 수 없는 위젯은 내보낼 데이터가 없다
    expect(await screen.findByRole('button', { name: 'PDF로 내보내기' })).toBeVisible();

    await expectNoRequest(hiddenRequests);
    expect(hiddenRequests()).toEqual([]);
  });

  it('대시보드 주인 — 편집 모드에서 볼 수 없게 된 위젯을 삭제할 수 있다', async () => {
    useSize('chart');
    const del = captureRequests('DELETE', '/analytics/dashboards/1/widgets/3');
    const { user, hiddenRequests } = renderHidden([del.handler]);
    await screen.findByTestId('widget-inaccessible');
    await enterDashboardEditMode(user);

    await user.click(within(hiddenCard()).getByTitle('「볼 수 없는 차트」 위젯 제거'));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveAccessibleDescription(/^「볼 수 없는 차트」 위젯을/);
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));

    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(del.calls[0].url.pathname).toBe(API + '/analytics/dashboards/1/widgets/3');
    expect(await findToast('위젯이 제거되었습니다.')).toBeVisible();
    expect(hiddenRequests()).toEqual([]);
  });
});

// ───────────────────────── 저장 쿼리 실패 사유 (dashboard-widget-query-error, #764) ─────────────────────────

describe('대시보드 위젯 — 쿼리 실패 사유 표시 (#764)', () => {
  it('저장 쿼리가 실패한 위젯은 사유를 보여주고, 정상 0행 위젯은 "데이터가 없습니다."를 보여준다', async () => {
    useSize('chart');
    const errChart = createChart({ id: 1, name: '실패 쿼리 차트', config: { xAxis: 'cat', yAxis: ['v'] } });
    const emptyChart = createChart({ id: 2, name: '빈 결과 차트', config: { xAxis: 'cat', yAxis: ['v'] } });
    const errRoute = routeChartData(1, [{ body: chartErrorData(errChart) }]);
    const emptyRoute = routeChartData(2, [
      {
        body: {
          chart: emptyChart,
          queryResult: createQueryResult({ columns: ['cat', 'v'], rows: [], totalRows: 0 }),
        },
      },
    ]);
    renderWidgets({
      widgets: [
        createWidget({ id: 1, chartId: 1, chartName: '실패 쿼리 차트', width: 6, height: 4 }),
        createWidget({ id: 2, chartId: 2, chartName: '빈 결과 차트', positionX: 6, width: 6, height: 4 }),
      ],
      charts: [errChart, emptyChart],
      handlers: [errRoute.handler, emptyRoute.handler],
    });

    // 실패 위젯: 오류 상태 + 서버가 준 사유 원문이 보여야 한다
    const errCard = await screen.findByText('실패 쿼리 차트').then(() => card('실패 쿼리 차트'));
    const errState = await within(errCard).findByRole('alert');
    expect(errState).toHaveTextContent('쿼리 오류');
    expect(errState).toHaveTextContent('ERROR: division by zero');
    expect(errState).toHaveTextContent('SQLState: 22012');
    // 실패를 빈 결과로 오인시키는 문구는 없어야 한다
    expect(within(errCard).queryByText('데이터가 없습니다.')).toBeNull();

    // 정상 0행 위젯: 기존 빈 결과 안내 유지, 오류 표시 없음
    const emptyCard = card('빈 결과 차트');
    expect(await within(emptyCard).findByText('데이터가 없습니다.')).toBeVisible();
    expect(within(emptyCard).queryByRole('alert')).toBeNull();
    expect(within(emptyCard).queryByText('쿼리 오류')).toBeNull();
  });
});

// ───────────────────────── 데이터 조회·새로고침 (dashboard-widget-refresh, #778) ─────────────────────────

describe('대시보드 위젯 — 데이터 조회·새로고침 (#778)', () => {
  it('페이지 로드 시 일괄 엔드포인트를 부르지 않고 위젯별 저장 쿼리를 1회씩만 실행한다', async () => {
    useSize('table');
    // 과거 코드가 부르던 일괄 엔드포인트 — 호출되면 안 된다
    const batch = captureRequests('GET', '/analytics/dashboards/1/data');
    const { a, b } = renderAB([{ body: rowsBody(chartA, 'a-1') }], [{ body: rowsBody(chartB, 'b-1') }], { handlers: [batch.handler] });

    expect(await within(await findCard('위젯 A')).findByText('a-1')).toBeVisible();
    expect(await within(card('위젯 B')).findByText('b-1')).toBeVisible();
    // 늦게 도착하는 중복 요청까지 잡기 위해 잠시 더 지켜본다
    await expectNoRequest(() => [...a, ...b, ...batch.calls]);

    expect(batch.calls).toHaveLength(0);
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
  });

  it('위젯 새로고침은 그 위젯의 데이터를 실제로 다시 조회해 화면을 바꾼다', async () => {
    useSize('table');
    // 1회차: 쿼리 오류 → 2회차: 사용자가 쿼리를 고친 뒤 정상 결과
    const { user, a, b } = renderAB(
      [{ body: chartErrorData(chartA) }, { body: rowsBody(chartA, 'fixed-a') }],
      [{ body: rowsBody(chartB, 'b-1') }],
    );
    const cardA = await findCard('위젯 A');
    expect(await within(cardA).findByRole('alert')).toHaveTextContent('division by zero');

    await user.click(within(cardA).getByTitle('새로고침'));

    // 표시 데이터가 실제로 새 결과로 바뀌고 오류 박스가 사라진다
    expect(await within(cardA).findByText('fixed-a')).toBeVisible();
    expect(within(cardA).queryByRole('alert')).toBeNull();
    expect(within(cardA).getByText('방금')).toBeVisible();
    expect(a).toHaveLength(2);
    // 다른 위젯은 다시 조회하지 않는다
    await expectNoRequest(() => b);
    expect(b).toHaveLength(1);
  });

  it('헤더 새로고침은 모든 위젯의 데이터를 다시 조회한다', async () => {
    useSize('table');
    const reads = { count: 0 };
    const { user, a, b } = renderAB(
      [{ body: chartErrorData(chartA) }, { body: rowsBody(chartA, 'fixed-a') }],
      [{ body: rowsBody(chartB, 'b-1') }, { body: rowsBody(chartB, 'b-2') }],
      { dashboardReads: reads },
    );
    expect(await within(await findCard('위젯 A')).findByRole('alert')).toHaveTextContent('division by zero');
    expect(await within(card('위젯 B')).findByText('b-1')).toBeVisible();
    const metaBefore = reads.count;

    await user.click(within(screen.getByTestId('dashboard-toolbar')).getByRole('button', { name: '새로고침' }));

    expect(await within(card('위젯 A')).findByText('fixed-a')).toBeVisible();
    expect(await within(card('위젯 B')).findByText('b-2')).toBeVisible();
    expect(a).toHaveLength(2);
    expect(b).toHaveLength(2);
    // 대시보드 메타도 함께 갱신한다
    expect(reads.count).toBeGreaterThan(metaBefore);
  });

  it('한 위젯의 데이터 요청이 500 이어도 실패 표시는 그 위젯에만 붙는다', async () => {
    useSize('table');
    renderAB([{ body: rowsBody(chartA, 'a-1') }], [{ status: 500, body: { message: 'widget b failure' } }]);

    const cardA = await findCard('위젯 A');
    expect(await within(cardA).findByText('a-1')).toBeVisible();
    expect(await within(card('위젯 B')).findByText('새로고침 실패')).toBeVisible();
    // 정상 위젯 A 에는 실패 배지가 없다
    expect(within(cardA).queryByText('새로고침 실패')).toBeNull();
    expect(screen.getAllByText('새로고침 실패')).toHaveLength(1);
  });

  it('자동 새로고침 주기마다 위젯 데이터를 다시 조회한다(실패 → 정상 전환)', async () => {
    useSize('table');
    // API 최소 주기(5초). refetchInterval 지터(±10%)를 감안해 10초 안에 전환을 기대한다
    const { a } = renderAB(
      [{ body: chartErrorData(chartA) }, { body: rowsBody(chartA, 'auto-a') }],
      [{ body: rowsBody(chartB, 'b-1') }],
      { dashboard: { autoRefreshSeconds: 5 } },
    );
    const cardA = await findCard('위젯 A');
    expect(await within(cardA).findByRole('alert')).toHaveTextContent('division by zero');

    // 아무것도 누르지 않아도 다음 주기에 정상 결과로 바뀐다
    expect(await within(cardA).findByText('auto-a', {}, { timeout: 10_000 })).toBeVisible();
    expect(a.length).toBeGreaterThanOrEqual(2);
  }, 20_000);

  it('상한 전에 저장된 아주 긴 주기(2500000초)여도 위젯 데이터를 쉬지 않고 다시 요청하지 않는다 (WD-327)', async () => {
    useSize('table');
    // 2500000초 × 1000 × 지터는 타이머 한도(2^31 ms)를 넘어 0 으로 감겨, 5초에 수백 번 재조회했다. 이제 24시간으로 줄여 쓰므로 첫 조회 1회 뒤로는 요청이 없어야 한다.
    const { a, b } = renderAB([{ body: rowsBody(chartA, 'long-a') }], [{ body: rowsBody(chartB, 'long-b') }], {
      dashboard: { autoRefreshSeconds: 2_500_000 },
    });
    expect(await within(await findCard('위젯 A')).findByText('long-a')).toBeVisible();
    expect(await within(card('위젯 B')).findByText('long-b')).toBeVisible();

    // 넘친 타이머는 지연 0 으로 응답이 오자마자 다시 요청하므로 1초면 수십 번 쌓인다 — 그 구간을 지켜본다
    await expectNoRequest(() => [...a, ...b], 1000);
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
  });
});

/** 위젯 카드가 그려질 때까지 기다려 돌려준다 */
async function findCard(name: string): Promise<HTMLElement> {
  await screen.findByText(name, { exact: true });
  return card(name);
}

describe('대시보드 위젯 — 새로고침 버튼 이름과 제목 (WD-423)', () => {
  it('위젯 새로고침 버튼은 위젯 이름을 담고, 누르면 그 위젯만 다시 조회한다', async () => {
    useSize('table');
    const { user, a, b } = renderAB(
      [{ body: rowsBody(chartA, 'a-1') }, { body: rowsBody(chartA, 'a-2') }],
      [{ body: rowsBody(chartB, 'b-1') }],
    );
    expect(await within(await findCard('위젯 A')).findByText('a-1')).toBeVisible();

    // 위젯마다 이름이 다른 버튼이 하나씩 있다
    const refreshA = screen.getByRole('button', { name: '위젯 A 새로고침' });
    expect(screen.getAllByRole('button', { name: '위젯 B 새로고침' })).toHaveLength(1);

    // 이름으로 찾은 버튼이 실제로 그 위젯만 다시 조회한다
    await user.click(refreshA);
    expect(await within(card('위젯 A')).findByText('a-2')).toBeVisible();
    expect(a).toHaveLength(2);
    await expectNoRequest(() => b);
    expect(b).toHaveLength(1);
  });

  it('위젯 제목은 대시보드 이름(H1) 아래 단계의 제목(heading level 2)이다', async () => {
    useSize('table');
    renderAB([{ body: rowsBody(chartA, 'a-1') }], [{ body: rowsBody(chartB, 'b-1') }]);

    expect(await screen.findByRole('heading', { level: 2, name: '위젯 A' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 2, name: '위젯 B' })).toBeVisible();
  });
});

describe('대시보드 위젯 — 조회 실패 안내 (WD-686)', () => {
  it('상한 오류(queryResult.error)인 위젯은 문구를 보이고, 그 위젯 새로고침이 그 위젯만 다시 조회한다', async () => {
    useSize('table');
    const { user, a, b } = renderAB(
      [{ body: rowsBody(chartA, 'a-1') }],
      [
        {
          body: {
            chart: chartB,
            queryResult: createQueryResult({ columns: [], rows: [], totalRows: 0, error: LIMIT_MESSAGE }),
          },
        },
        { body: rowsBody(chartB, 'b-after-limit') },
      ],
    );
    expect(await within(await findCard('위젯 A')).findByText('a-1')).toBeVisible();
    expect(await within(card('위젯 B')).findByRole('alert')).toHaveTextContent(LIMIT_MESSAGE);
    expect(alertOf('위젯 A')).toBeNull();

    await user.click(screen.getByRole('button', { name: '위젯 B 새로고침' }));

    expect(await within(card('위젯 B')).findByText('b-after-limit')).toBeVisible();
    expect(alertOf('위젯 B')).toBeNull();
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(2);
  });

  it('위젯 단건 조회가 429 면 그 위젯 안에 상한 문구와 「다시 시도」가 보이고, 누르면 그 위젯만 다시 조회한다', async () => {
    useSize('table');
    const { user, a, b } = renderAB([{ body: rowsBody(chartA, 'a-1') }], [limited, { body: rowsBody(chartB, 'b-after-limit') }]);
    expect(await within(await findCard('위젯 A')).findByText('a-1')).toBeVisible();
    const cardB = card('위젯 B');
    expect(await within(cardB).findByRole('alert')).toHaveTextContent(LIMIT_MESSAGE);
    expect(alertOf('위젯 A')).toBeNull();

    await user.click(within(cardB).getByRole('button', { name: '다시 시도' }));

    expect(await within(cardB).findByText('b-after-limit')).toBeVisible();
    expect(within(cardB).queryByRole('alert')).toBeNull();
    expect(b).toHaveLength(2);
    expect(a).toHaveLength(1);
    // 429 를 자동 재시도하지 않는 전역 규칙은 lib/query-client.ts 의 기본값 몫이고 E2E(@platform)가 본다 — 시험 렌더러는 재시도를 꺼 둔다
  });

  it('429 가 아닌 조회 실패(500)도 서버 문구와 「다시 시도」를 보이고, 문구가 없으면 일반 문구를 보인다', async () => {
    useSize('table');
    renderAB([{ status: 500, body: { message: '위젯 A 원본 조회 실패' } }], [{ status: 504, body: {} }]);

    expect(await within(await findCard('위젯 A')).findByRole('alert')).toHaveTextContent('위젯 A 원본 조회 실패');
    expect(await within(card('위젯 B')).findByRole('alert')).toHaveTextContent('데이터를 불러올 수 없습니다.');
    expect(within(card('위젯 A')).getByRole('button', { name: '다시 시도' })).toBeVisible();
    expect(within(card('위젯 B')).getByRole('button', { name: '다시 시도' })).toBeVisible();
  });

  it('「다시 시도」는 응답을 기다리는 동안 aria-disabled 로 잠겨, 거듭 눌러도 요청이 하나만 나간다', async () => {
    useSize('table');
    const gate = createGate();
    const { user, b } = renderAB([{ body: rowsBody(chartA, 'a-1') }], [limited, { body: rowsBody(chartB, 'b-after-hold'), wait: gate.promise }]);
    const cardB = await findCard('위젯 B');
    expect(await within(cardB).findByRole('alert')).toHaveTextContent(LIMIT_MESSAGE);
    const retry = within(cardB).getByRole('button', { name: '다시 시도' });

    await user.click(retry);
    await waitFor(() => expect(retry).toHaveAttribute('aria-disabled', 'true'));
    await waitFor(() => expect(b).toHaveLength(2));
    // 잠긴 동안 다시 누른다 — 포커스가 남은 버튼의 Enter 와 직접 보낸 click 모두 무시돼야 한다
    retry.focus();
    await user.keyboard('{Enter}');
    fireEvent.click(retry);
    await expectNoRequest(() => b);
    expect(b).toHaveLength(2);

    gate.release();
    expect(await within(card('위젯 B')).findByText('b-after-hold')).toBeVisible();
    expect(b).toHaveLength(2);
  });

  it('「다시 시도」가 다시 429 를 받으면 토스트 없이 위젯 안 안내만 남는다', async () => {
    useSize('table');
    const { user, b, queryClient } = renderAB([{ body: rowsBody(chartA, 'a-1') }], [limited]);
    const cardB = await findCard('위젯 B');
    expect(await within(cardB).findByRole('alert')).toHaveTextContent(LIMIT_MESSAGE);
    const retry = within(cardB).getByRole('button', { name: '다시 시도' });

    await user.click(retry);

    // 다시 시도 요청이 나가고, 조회가 끝나 잠금이 풀린 뒤에도 안내만 남고 토스트는 뜨지 않는다
    await waitFor(() => expect(b).toHaveLength(2));
    await expectQueriesSettled(queryClient);
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-disabled', 'true'));
    expect(within(card('위젯 B')).getByRole('alert')).toHaveTextContent(LIMIT_MESSAGE);
    await expectNoToast();
  });

  it('데이터를 받은 뒤 새로고침이 429 면 화면이 깨지지 않고 받은 데이터가 그대로 보인다', async () => {
    useSize('table');
    const { user } = renderAB([{ body: rowsBody(chartA, 'a-1') }], [{ body: rowsBody(chartB, 'b-loaded') }, limited]);
    expect(await within(await findCard('위젯 B')).findByText('b-loaded')).toBeVisible();

    await user.click(screen.getByRole('button', { name: '위젯 B 새로고침' }));

    // 이전 결과는 그대로, 실패는 신선도 바 배지로만 — 위젯 오류 상자로 바뀌지 않는다(예전에는 렌더가 끝없이 돌아 화면 전체가 오류 경계로 넘어갔다)
    const cardB = card('위젯 B');
    expect(await within(cardB).findByText('새로고침 실패')).toBeVisible();
    expect(within(cardB).getByText('b-loaded')).toBeVisible();
    expect(within(cardB).queryByRole('alert')).toBeNull();
    expect(within(card('위젯 A')).getByText('a-1')).toBeVisible();
  });
});

describe('대시보드 위젯 — 조회 성공·데이터 없음 (WD-693)', () => {
  it('성공 응답의 본문이 비어 있으면 스피너 대신 안내와 「다시 시도」를 보이고, 누르면 그 위젯만 다시 조회한다', async () => {
    useSize('table');
    const { user, a, b } = renderAB([{ body: rowsBody(chartA, 'a-1') }], [{ body: null }, { body: rowsBody(chartB, 'b-after-empty') }]);
    expect(await within(await findCard('위젯 A')).findByText('a-1')).toBeVisible();
    const cardB = card('위젯 B');
    expect(await within(cardB).findByRole('alert')).toHaveTextContent('데이터를 불러올 수 없습니다.');
    expect(cardB.querySelector('.animate-spin')).toBeNull();

    await user.click(within(cardB).getByRole('button', { name: '다시 시도' }));

    expect(await within(cardB).findByText('b-after-empty')).toBeVisible();
    expect(within(cardB).queryByRole('alert')).toBeNull();
    expect(b).toHaveLength(2);
    expect(a).toHaveLength(1);
  });
});

// ───────────────────────── 그리기 차례 큐 (dashboard-widget-render-queue, WD-1072·WD-1113) ─────────────────────────

/** 차트(recharts ResponsiveContainer)에만 크기를 알리는 ResizeObserver 대역 — 표 가상화에 알리면 측정이 되먹임돼 무한 반복한다 */
const ChartOnlyObserver = class {
  private readonly callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }
  observe(target: Element) {
    if (!target.classList.contains('recharts-responsive-container')) return;
    const entry = { target, contentRect: { width: 800, height: 400, top: 0, left: 0 } } as unknown as ResizeObserverEntry;
    this.callback([entry], this as unknown as ResizeObserver);
  }
  unobserve() {}
  disconnect() {}
};

const QUEUE_TYPES: ChartType[] = ['BAR', 'LINE', 'AREA', 'SCATTER', 'PIE', 'BAR'];
/** 종류마다 위젯 하나씩 — 6번째가 표(TABLE) 위젯이다 */
const ALL_TYPES: ChartType[] = ['BAR', 'LINE', 'AREA', 'SCATTER', 'PIE', 'TABLE'];
/** 120행 데이터 — cat(문자)은 막대·선·영역·파이, n(숫자)은 산점도 X 축이다 */
const QUEUE_ROWS: Row[] = Array.from({ length: 120 }, (_, i) => ({ cat: 'c' + i, n: i, v: (i * 7) % 100 }));
const DRAWN = '[data-testid="chart-figure"][data-has-drawing="true"]';
const drawnCount = (root: ParentNode = document) => root.querySelectorAll(DRAWN).length;

/** 위젯 6개 대시보드 — 차트별 단건 데이터는 replyOf 가 정한다(붙잡거나 행을 바꿀 때 쓴다) */
function renderQueue(types: ChartType[], replyOf?: (chartId: number, call: number) => Reply | undefined) {
  const charts = types.map((chartType, i) =>
    createChart({ id: i + 1, name: '위젯 ' + (i + 1), chartType, config: { xAxis: chartType === 'SCATTER' ? 'n' : 'cat', yAxis: ['v'] } }),
  );
  const routes = charts.map((c) => {
    const route = captureRequests('GET', '/analytics/charts/' + c.id + '/data', async () => {
      const custom = replyOf?.(c.id, route.calls.length - 1);
      if (custom?.wait) await custom.wait;
      return HttpResponse.json(
        (custom?.body ?? {
          chart: c,
          queryResult: createQueryResult({ columns: ['cat', 'n', 'v'], rows: QUEUE_ROWS as never, totalRows: QUEUE_ROWS.length }),
        }) as never,
      );
    });
    return route;
  });
  const view = renderWidgets({
    widgets: charts.map((c, i) =>
      createWidget({
        id: 100 + i,
        chartId: c.id,
        chartName: c.name,
        chartType: c.chartType,
        positionX: (i % 2) * 6,
        positionY: Math.floor(i / 2) * 4,
        width: 6,
        height: 4,
      }),
    ),
    charts,
    handlers: routes.map((r) => r.handler),
  });
  return { ...view, charts, calls: (chartId: number) => routes[chartId - 1].calls };
}
const emptyBody = (chart: Chart) => ({ chart, queryResult: createQueryResult({ columns: ['cat', 'n', 'v'], rows: [], totalRows: 0 }) });

describe('대시보드 위젯 — 그리기 차례 큐 (WD-1072)', () => {
  it('위젯 6개(각 120행)가 모두 차례대로 그려진다', async () => {
    useSize('chart');
    renderQueue(QUEUE_TYPES);

    await waitFor(() => expect(drawnCount()).toBe(6), { timeout: 20_000 });
  }, 30_000);

  it('새로고침 응답이 늦어도 이미 그린 위젯의 차트가 스피너로 돌아가지 않는다', async () => {
    useSize('chart');
    const gate = createGate();
    const { user, calls } = renderQueue(QUEUE_TYPES, (chartId, call) => (chartId === 1 && call > 0 ? { body: undefined, wait: gate.promise } : undefined));
    await waitFor(() => expect(drawnCount()).toBe(6), { timeout: 20_000 });

    const target = card('위젯 1');
    await user.click(within(target).getByTitle('새로고침'));

    // 새로고침 요청이 실제로 나간 뒤(응답은 붙잡힌 상태)에도 그 위젯의 figure 는 그대로 그려져 있다
    await waitFor(() => expect(calls(1)).toHaveLength(2));
    expect(drawnCount(target)).toBe(1);
    expect(target.querySelector('[data-testid="widget-render-turn-spinner"]')).toBeNull();
    gate.release();
    await waitFor(() => expect(within(target).getByText('방금')).toBeVisible());
    expect(drawnCount(target)).toBe(1);
  }, 30_000);

  it('표로 보기를 켰다 끄면 이미 그린 차트가 스피너 없이 바로 다시 그려진다 (WD-1113)', async () => {
    useSize('chart');
    const { user } = renderQueue(QUEUE_TYPES);
    await waitFor(() => expect(drawnCount()).toBe(6), { timeout: 20_000 });

    const target = card('위젯 1');
    const toggle = within(target).getByRole('button', { name: '표로 보기' });
    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(within(target).getAllByRole('table').length).toBeGreaterThan(0);

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(drawnCount(target)).toBe(1));
    expect(target.querySelector('[data-testid="dashboard-widget-chart-area"] .animate-spin')).toBeNull();
  }, 30_000);

  it('0행으로 새로고침됐다가 다시 행을 받으면 스피너 없이 그린다 (WD-1113)', async () => {
    useSize('chart');
    // 위젯 1 의 두 번째 응답만 0행 — 세 번째부터 다시 120행
    const { user, charts } = renderQueue(QUEUE_TYPES, (chartId, call) => (chartId === 1 && call === 1 ? { body: emptyBody(chartOf(chartId)) } : undefined));
    function chartOf(id: number) {
      return charts[id - 1];
    }
    await waitFor(() => expect(drawnCount()).toBe(6), { timeout: 20_000 });
    const target = card('위젯 1');
    const area = () => target.querySelector('[data-testid="dashboard-widget-chart-area"]') as HTMLElement;

    // 다음 응답이 0행 — 새로고침하면 빈 안내가 보이고 스피너에 갇히지 않는다
    await user.click(within(target).getByTitle('새로고침'));
    expect(await within(target).findByText('데이터가 없습니다.')).toBeVisible();
    expect(area().querySelector('.animate-spin')).toBeNull();

    // 다시 행을 받으면 차트가 그려진다
    await user.click(within(target).getByTitle('새로고침'));
    await waitFor(() => expect(drawnCount(target)).toBe(1));
    expect(area().querySelector('.animate-spin')).toBeNull();
  }, 30_000);

  it('표(TABLE) 위젯은 다른 차트 응답을 기다리는 동안에도 스피너 없이 표를 보인다 (WD-1113)', async () => {
    // 표(offsetHeight)와 차트(ResizeObserver)를 함께 그려야 해 getBoundingClientRect 고정(mockChartSize)은 쓰지 않는다 — 표 측정이 되먹임돼 무한 반복한다
    const restoreOffset = mockOffsetSize(800, 400);
    const originalObserver = globalThis.ResizeObserver;
    Object.defineProperty(globalThis, 'ResizeObserver', { value: ChartOnlyObserver, configurable: true, writable: true });
    restore = () => {
      restoreOffset();
      Object.defineProperty(globalThis, 'ResizeObserver', { value: originalObserver, configurable: true, writable: true });
    };
    // 표 위젯(제목 「위젯 6」 카드) 안에 차례 대기 스피너가 한 번이라도 붙으면 기록한다 — 사라진 뒤 확인하는 방식은 순간 스피너를 놓친다
    const SPINNER = '[data-testid="widget-render-turn-spinner"]';
    let spinnerSeen = false;
    const observer = new MutationObserver(() => {
      const tableCard = Array.from(document.querySelectorAll('[data-slot="card"]')).find((c) =>
        Array.from(c.querySelectorAll('*')).some((n) => n.children.length === 0 && n.textContent === '위젯 6'),
      );
      if (tableCard?.querySelector(SPINNER)) spinnerSeen = true;
    });
    observer.observe(document.body, { attributes: true, subtree: true, childList: true });
    try {
      const gate = createGate();
      // TABLE(위젯 6) 외 차트 응답을 붙잡아 첫 차트도 그리기 전의 상태를 만든다
      renderQueue(ALL_TYPES, (chartId) => (chartId !== 6 ? { body: undefined, wait: gate.promise } : undefined));

      const table = await findCard('위젯 6');
      expect(await within(table).findByRole('cell', { name: 'c0' }, { timeout: 20_000 })).toBeVisible();
      expect(spinnerSeen).toBe(false);
      // 붙잡은 동안 다른 차트는 아직 하나도 그려지지 않았다
      expect(drawnCount()).toBe(0);

      gate.release();
      await waitFor(() => expect(drawnCount()).toBe(5), { timeout: 20_000 });
      expect(spinnerSeen).toBe(false);
    } finally {
      observer.disconnect();
    }
  }, 40_000);
});

// ───────────────────────── TABLE 위젯 행 가상화 (dashboard-table-widget-virtual, WD-1287) ─────────────────────────

/** 위젯 1개(6×4)짜리 TABLE 대시보드 */
function renderBigTable(rows: Row[], columns = ['n', 'v', 'label']) {
  const chart = createChart({ id: 1, name: '큰 표', chartType: 'TABLE', config: { xAxis: '', yAxis: [] } });
  const route = routeChartData(1, [
    { body: { chart, queryResult: createQueryResult({ columns, rows: rows as never, totalRows: rows.length }) } },
  ]);
  return renderWidgets({
    widgets: [createWidget({ id: 11, chartId: 1, chartName: '큰 표', chartType: 'TABLE', width: 6, height: 4 })],
    charts: [chart],
    handlers: [route.handler],
  });
}
const makeRows = (n: number): Row[] => Array.from({ length: n }, (_, i) => ({ n: i + 1, v: (i + 1) * 2, label: 'row-' + (i + 1) }));
const bigTable = () => card('큰 표').querySelector('table') as HTMLTableElement;

describe('대시보드 TABLE 위젯 — 행 가상화 (WD-1287)', () => {
  it('행이 적으면 모두 그리고 여백 행이 없다', async () => {
    useSize('table');
    renderBigTable([1, 2, 3].map((k) => ({ n: k, v: k * 2, label: 'row-' + k })));

    expect(await screen.findByRole('cell', { name: 'row-3' })).toBeVisible();
    const table = bigTable();
    expect(table.querySelectorAll('tbody tr:not([aria-hidden="true"])')).toHaveLength(3);
    expect(table.querySelectorAll('tr[aria-hidden="true"]')).toHaveLength(0);
  });

  it('스크린리더용 행 수·위치(aria-rowcount/rowindex)가 전체 행 기준이다', async () => {
    useSize('table');
    renderBigTable(makeRows(1000));

    expect(await screen.findByRole('cell', { name: 'row-1' })).toBeVisible();
    const table = bigTable();
    expect(table).toHaveAttribute('aria-rowcount', '1001');
    // 가상화라 첫 화면에는 일부 행만 있고, 그 행의 위치는 전체 기준 번호다(머리글이 1 이라 첫 데이터 행은 2)
    const first = table.querySelector('tbody tr[aria-rowindex]') as HTMLElement;
    expect(first).toHaveAttribute('aria-rowindex', '2');
    // 끝까지 스크롤한 뒤 마지막 행의 위치(1001)는 happy-dom 이 스크롤로 창을 옮기지 못해 E2E(@layout)가 본다
  });
});

// ───────────────────────── 파이/도넛 위젯 (dashboard-pie-widget, #642·WD-307·WD-852) ─────────────────────────

function renderPie(name: string, rows: Row[], columns: string[], height: number, config: Record<string, unknown>) {
  const chart = createChart({ id: 1, name, chartType: 'PIE', config: config as never });
  const route = routeChartData(1, [{ body: { chart, queryResult: createQueryResult({ columns, rows: rows as never, totalRows: rows.length }) } }]);
  return renderWidgets({
    widgets: [createWidget({ id: 1, chartId: 1, chartName: name, chartType: 'PIE', width: 6, height })],
    charts: [chart],
    handlers: [route.handler],
  });
}
const sectors = () => document.querySelectorAll<SVGPathElement>('path.recharts-sector');

describe('대시보드 파이 위젯 — 라벨/범례 (#642)', () => {
  const PIE_ROWS: Row[] = Array.from({ length: 12 }, (_, i) => ({ month: '2025-' + String(i + 1).padStart(2, '0'), amount: (i + 1) * 100 }));
  const PIE_CONFIG = { xAxis: 'month', yAxis: ['amount'], showLegend: true };

  it('카테고리 12개 파이 차트는 슬라이스 라벨을 생략하고 범례는 그린다', async () => {
    useSize('chart');
    renderPie('월별 매출 비중(파이)', PIE_ROWS, ['month', 'amount'], 4, PIE_CONFIG);

    await waitFor(() => expect(sectors()).toHaveLength(12));
    // 위젯 오류 경계(WidgetErrorBoundary) fallback 이 뜨지 않아야 한다 — 렌더 크래시 없음
    expect(screen.queryByText('위젯 오류')).toBeNull();
    // 카테고리 수(12) > 임계값(8)이므로 조각 위 퍼센트 라벨은 렌더되지 않아야 한다 (겹침 방지)
    // 라벨은 진입 애니메이션(1500ms)이 끝나야 그려지므로(아래 양성 대조) 그만큼 지난 뒤에 없음을 본다 — 일찍 보면 임계값을 넘겨도 거짓 통과한다
    await sleep(2000);
    expect(document.querySelectorAll('.recharts-pie-label-text')).toHaveLength(0);
    // 범례는 여전히 렌더된다
    const legend = document.querySelector('.recharts-legend-wrapper') as HTMLElement;
    expect(within(legend).getByText('2025-01')).toBeVisible();
  });

  it('양성 대조: 카테고리 4개 파이는 애니메이션이 끝나면 조각 라벨을 그린다', async () => {
    useSize('chart');
    renderPie('월별 매출 비중(파이)', PIE_ROWS.slice(0, 4), ['month', 'amount'], 4, PIE_CONFIG);

    await waitFor(() => expect(document.querySelectorAll('.recharts-pie-label-text').length).toBeGreaterThan(0), { timeout: 5000 });
  });

  it('위젯을 매우 작은 크기(1행)로 줄여도 크래시 없이 렌더된다', async () => {
    useSize('chart');
    renderPie('월별 매출 비중(파이)', PIE_ROWS, ['month', 'amount'], 1, PIE_CONFIG);

    expect(await screen.findByText('월별 매출 비중(파이)', { exact: true })).toBeVisible();
    await waitFor(() => expect(sectors().length).toBeGreaterThan(0));
    expect(screen.queryByText('위젯 오류')).toBeNull();
  });
});

describe('대시보드 파이 위젯 — 카테고리 1000개 (WD-307·WD-852)', () => {
  const ROWS: Row[] = Array.from({ length: 1000 }, (_, i) => ({ label: '항목 ' + (i + 1), v: (((i + 1) * 7) % 13) + 1 }));
  const CONFIG = { xAxis: 'label', yAxis: ['v'], showLegend: true };
  /** 앱과 같은 규칙으로 기대값을 계산한다 — 0.5° 이상(v*360 >= 0.5*합)인 큰 조각, 그보다 작은 조각 */
  const total = ROWS.reduce((sum, r) => sum + (r.v as number), 0);
  const big = ROWS.filter((r) => (r.v as number) * 360 >= 0.5 * total);
  const small = ROWS.filter((r) => (r.v as number) * 360 < 0.5 * total);

  it('많은 항목 안내가 뜨고, 범례는 큰 순 50개 + 「기타」로 줄며, 큰 조각은 이웃과 색이 다르다', async () => {
    useSize('chart');
    renderPie('많은 항목 파이', ROWS, ['label', 'v'], 4, CONFIG);

    expect(await screen.findByTestId('pie-many-categories-notice', {}, { timeout: 20_000 })).toHaveTextContent('항목이 1,000개라');
    expect(screen.queryByText('위젯 오류')).toBeNull();

    const legend = document.querySelector('.recharts-legend-wrapper') as HTMLElement;
    const items = legend.querySelectorAll('li');
    const shownBig = Math.min(big.length, 50);
    const smallCount = small.length;
    expect(items).toHaveLength(shownBig + (smallCount >= 2 ? 1 : 0) + (big.length > 50 ? 1 : 0));
    if (smallCount >= 2) {
      expect(items[shownBig].textContent).toBe('기타 (' + smallCount.toLocaleString('ko-KR') + '개)');
    }
    if (big.length > 50) {
      expect(items[items.length - 1].textContent).toBe('외 ' + (big.length - 50).toLocaleString('ko-KR') + '개');
    }

    // 0.5° 미만 작은 조각은 「기타」 한 조각으로 묶여 1000개보다 적게 그려진다
    await waitFor(() => expect(sectors().length).toBeGreaterThan(1));
    expect(sectors().length).toBeLessThan(1000);
    expect(document.querySelectorAll('[data-testid="pie-other-slice"]')).toHaveLength(1);

    // 그린 순서로 맞닿는 큰 조각(원을 돌아 마지막 → 첫 조각 포함)은 색이 달라야 한 조각처럼 보이지 않는다 — 회색 기타는 빼고 본다
    const bigFills = Array.from(document.querySelectorAll('path.recharts-sector:not([data-testid="pie-other-slice"])')).map((el) => el.getAttribute('fill'));
    expect(bigFills.length).toBeGreaterThan(1);
    bigFills.forEach((fill, i) => expect(fill).not.toBe(bigFills[(i + 1) % bigFills.length]));
    // 범례 스와치 색은 같은 이름 조각의 색과 같다 — 첫 범례 항목(가장 큰 조각)으로 확인
    const firstSwatch = items[0].querySelector('path')?.getAttribute('fill');
    expect(bigFills).toContain(firstSwatch);
  }, 40_000);

  // 기타 조각 hover 툴팁은 happy-dom 에서 recharts 가 툴팁을 그리지 않아(빈 문자열) 옮기지 못했다 — E2E 에 @input 으로 남는다
});
