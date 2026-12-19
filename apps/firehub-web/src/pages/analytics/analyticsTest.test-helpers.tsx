/**
 * 분석(analytics) 화면 테스트 공용 도구(WD-1437) — 쿼리·차트·대시보드 목록·편집 화면 vitest 가 같이 쓴다.
 * 왜 한 파일에 두나: 화면이 늘 부르는 부가 조회(내 권한·폴더 목록·삭제 영향 범위)와 요청 캡처·기다리기 도구가 화면 테스트마다 복제되지 않게 한다.
 * 규칙: 페이지 모듈(QueryListPage 등)은 하나도 import 하지 않는다 — 시험 파일이 자기 화면만 import 해 모듈 로딩을 줄이고 순환을 막는다.
 * 데이터 영역(dataTest.test-helpers)과 같은 이름·같은 시그니처의 잎(captureRequests·expectNoRequest·expectQueriesSettled·findToast·expectNoToast)을
 * 이 브랜치에 그 파일이 없어 여기에 따로 둔다 — 둘 다 main 에 들어온 뒤 공용 잎 파일로 합치기 쉽게 하려는 것이다.
 */
import { EditorView } from '@codemirror/view';
import { act, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { http, HttpResponse, type RequestHandler } from 'msw';
import type { ComponentType, ReactElement } from 'react';
import { Link, Route, Routes } from 'react-router-dom';
import { expect, vi } from 'vitest';

import type { AuthContextValue } from '@/hooks/auth-context-value';
import { installPopstateGuardInterceptor } from '@/lib/unsaved-changes-guard-registry';
import { renderScreen, type ScreenResult } from '@/test/renderScreen';
import type {
  AnalyticsQueryResult,
  Chart,
  ChartListItem,
  Dashboard,
  DashboardListItem,
  DeleteImpact,
  SavedQuery,
  SavedQueryListItem,
  SchemaInfo,
} from '@/types/analytics';

import {
  createChart,
  createChartListItem,
  createDashboard,
  createDashboardListItem,
  createDeleteImpact,
  createQueryResult,
  createSavedQueryList,
  createSchemaInfo,
} from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { chooseOption, permissionsHandler, sleep } from '../admin/adminShared.test-helpers';

export { chooseOption, createGate, fill, permissionsHandler, sleep } from '../admin/adminShared.test-helpers';
export { createResizeObserverStub, mockElementSize } from '@/components/analytics/test-element-size';
import { mockElementSize } from '@/components/analytics/test-element-size';

/**
 * 앱(main.tsx)처럼 popstate 가드 인터셉터를 라우터보다 먼저 한 번 설치한다 — navigateInApp 의 이동이 미저장 이탈 확인을 거치려면 필요하다.
 * 이 파일은 시험 파일이 화면(BrowserRouter)을 그리기 전에 import 되므로 순서가 맞는다. 미저장 가드가 없으면 아무 일도 하지 않는다.
 */
installPopstateGuardInterceptor();

/** API 접두사 — 핸들러 경로를 짧게 쓰려고 */
export const API = '/api/v1';

/** E2E authenticated fixture 의 분석 사용자 권한 — 읽기·쓰기만(「워크스페이스 전체」 탭 없음) */
export const ANALYTICS_PERMISSIONS = ['analytics:read', 'analytics:write'];

/** fixture mockAnalyticsAdminPermissions 와 같은 값 — 조건부 「워크스페이스 전체」 탭이 보인다(WD-199) */
export const ANALYTICS_ADMIN_PERMISSIONS = [...ANALYTICS_PERMISSIONS, 'analytics:admin'];

/** 붙잡은 요청 한 건 — url 은 쿼리스트링 판정용, body 는 JSON 본문(없으면 undefined) */
export interface CapturedCall {
  url: URL;
  body: unknown;
}

/**
 * 요청을 기록하며 응답하는 핸들러 — E2E mockApi(capture: true) 와 같은 역할.
 * @param path API 접두사(/api/v1) 아래 경로(예: '/analytics/queries'). '/api' 로 시작하면 그대로 쓴다
 * @param respond 응답을 정한다(없으면 {} 200). Response 를 돌려주면 그대로, 그 밖의 값은 JSON 200 으로 보낸다.
 *   Promise 를 돌려주면(createGate 로 응답을 붙잡는 경우) 끝날 때까지 기다린 뒤 같은 규칙으로 보낸다 — 동기 respond 는 그대로다
 */
export function captureRequests(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  respond?: (call: CapturedCall) => unknown | Response | Promise<unknown | Response>,
): { handler: RequestHandler; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const full = path.startsWith('/api') ? path : `${API}${path}`;
  const handler = http.all(full, async ({ request }) => {
    if (request.method !== method) return undefined;
    let body: unknown;
    if (method !== 'GET' && method !== 'DELETE') {
      try {
        body = await request.clone().json();
      } catch {
        body = undefined;
      }
    }
    const call: CapturedCall = { url: new URL(request.url), body };
    calls.push(call);
    // async respond(게이트로 붙잡는 응답)는 끝날 때까지 기다린다 — 안 기다리면 Promise 객체가 JSON({})으로 바로 나간다
    const out = respond ? await respond(call) : {};
    return out instanceof Response ? out : HttpResponse.json(out as object);
  });
  return { handler, calls };
}

/**
 * 「요청이 나가지 않았다」를 단언한다 — 처음 길이를 잡고 ms 기다린 뒤 늘지 않았음을 본다.
 * 왜 기다리나: 동기로만 0건을 보면 「오류를 보이고도 API 를 부르는」 결함의 요청이 MSW 에 닿기 전이라 거짓 통과한다.
 * calls 에 함수를 주면 기다린 뒤 다시 읽는다(배열을 새로 만드는 쪽 대응).
 */
export async function expectNoRequest(calls: readonly unknown[] | (() => readonly unknown[]), ms = 300): Promise<void> {
  const read = () => (typeof calls === 'function' ? calls() : calls);
  const before = read().length;
  await sleep(ms);
  expect(read()).toHaveLength(before);
}

/** 진행 중인 조회가 없어질 때까지 기다린다 — 응답 반영 뒤 화면을 단언하기 전에 쓴다 */
export async function expectQueriesSettled(queryClient: { isFetching: () => number }): Promise<void> {
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
}

/**
 * 토스트(sonner) 문구가 뜰 때까지 기다려 그 요소를 돌려준다.
 * 같은 문구가 미리보기·본문에도 있을 수 있어 [data-sonner-toast] 안에서만 찾는다.
 */
export async function findToast(text: string | RegExp): Promise<HTMLElement> {
  return waitFor(() => {
    const toasts = Array.from(document.querySelectorAll<HTMLElement>('[data-sonner-toast]'));
    for (const toast of toasts) {
      const found = within(toast).queryAllByText(text);
      if (found.length > 0) return found[0];
    }
    throw new Error(`토스트에서 문구를 찾지 못했습니다: ${String(text)}`);
  });
}

/** 짧게 기다린 뒤 토스트가 하나도 없음을 단언한다 — 늦게 뜨는 토스트까지 본다 */
export async function expectNoToast(ms = 100): Promise<void> {
  await sleep(ms);
  expect(document.querySelector('[data-sonner-toast]')).toBeNull();
}

/**
 * 표 조회 실패 행(TableErrorRow)이 보조기술에 알려지는지 확인하는 단언 — E2E expectTableErrorAlert 와 같은 기준.
 * role 조회는 aria-hidden 노드를 거르므로 낭독 지연 전 숨은 상태에 멈추면 여기서 실패한다.
 * - tone 'muted'(권한 없음): 셀 안 status(polite)이고 assertive alert 이 함께 뜨지 않는다 / 그 밖: alert(assertive)
 * - action 을 주면 셀 안에 그 이름 버튼이 있고 alert 밖에 있다. 없으면 셀 글자가 message 와 같다
 */
export async function expectTableErrorAlert(
  message = '데이터를 불러오는 데 실패했습니다.',
  options: { action?: string; tone?: 'error' | 'muted' } = {},
): Promise<void> {
  const muted = options.tone === 'muted';
  const role = muted ? 'status' : 'alert';
  // 낭독 지연(DelayedStatus) 뒤에야 접근성 트리에 드러난다 — 기다린다. muted 는 표 안 status 로 한정한다(화면 밖 폴더 status 와 섞이지 않게)
  const scope = muted ? within(screen.getByRole('table')) : screen;
  const el = await scope.findByRole(role, undefined, { timeout: 5_000 });
  // 같은 역할이 둘 이상 뜨면(이중 낭독) 여기서 잡힌다
  expect(scope.getAllByRole(role)).toHaveLength(1);
  expect(el).toHaveAttribute('aria-live', muted ? 'polite' : 'assertive');
  expect(el).toHaveTextContent(message);
  if (muted) expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  const cell = el.closest('td');
  expect(cell, '오류 안내는 표 셀 안에 있어야 한다').not.toBeNull();
  if (options.action === undefined) {
    expect(cell).toHaveTextContent(message);
    expect(cell?.textContent?.trim()).toBe(message);
    return;
  }
  expect(within(cell as HTMLElement).getByRole('button', { name: options.action })).toBeInTheDocument();
  expect(within(el).queryByRole('button')).not.toBeInTheDocument();
}

/**
 * 분석 화면이 늘 부르는 부가 조회 — 내 권한(기본 읽기·쓰기)과 폴더 목록(빈 배열).
 * 이 둘이 없으면 미처리 요청으로 시험이 실패하므로, 모든 분석 화면 시험이 renderAnalytics 로 자동 깐다.
 */
export function analyticsBaseHandlers(opts: { permissions?: string[] } = {}): RequestHandler[] {
  return [
    permissionsHandler(opts.permissions ?? ANALYTICS_PERMISSIONS),
    http.get(`${API}/analytics/queries/folders`, () => HttpResponse.json([])),
  ];
}

/** 삭제 영향 범위(WD-86) 조회 — fixture mockDeleteImpact 와 같은 경로(쿼리·차트 공통). 기본은 「연결 없음」 */
export function deleteImpactHandler(impact: Partial<DeleteImpact> = {}): RequestHandler {
  return http.get(`${API}/analytics/:kind/:id/delete-impact`, () => HttpResponse.json(createDeleteImpact(impact)));
}

/** 쿼리 목록 화면 핸들러 — 기본 저장 쿼리 5건(`저장 쿼리 N`) 한 쪽 + 삭제 영향 범위 */
export function queryListHandlers(items: SavedQueryListItem[] = createSavedQueryList(5)): RequestHandler[] {
  return [
    http.get(`${API}/analytics/queries`, () => HttpResponse.json(createPageResponse(items))),
    deleteImpactHandler(),
  ];
}

/**
 * 쿼리 편집 화면 핸들러 — 스키마·폴더·(있으면) 쿼리 상세·ad-hoc 실행 결과.
 * query 가 없으면 새 쿼리 화면(스키마만 필요)이다. 경로가 구체적인 것(schema·folders)을 :id 보다 앞에 둔다.
 */
export function queryEditorHandlers(
  opts: { query?: SavedQuery; schema?: SchemaInfo; result?: AnalyticsQueryResult } = {},
): RequestHandler[] {
  const handlers: RequestHandler[] = [
    http.get(`${API}/analytics/queries/schema`, () => HttpResponse.json(opts.schema ?? createSchemaInfo())),
    http.get(`${API}/analytics/queries/folders`, () => HttpResponse.json([])),
    http.post(`${API}/analytics/queries/execute`, () => HttpResponse.json(opts.result ?? createQueryResult())),
  ];
  if (opts.query) {
    const query = opts.query;
    handlers.push(http.get(`${API}/analytics/queries/${query.id}`, () => HttpResponse.json(query)));
  }
  return handlers;
}

/** 차트 목록 화면 핸들러 — 목록 한 쪽 + 삭제 영향 범위 */
export function chartListHandlers(items: ChartListItem[] = [createChartListItem()]): RequestHandler[] {
  return [
    http.get(`${API}/analytics/charts`, () => HttpResponse.json(createPageResponse(items))),
    deleteImpactHandler(),
  ];
}

/**
 * 차트 빌더 화면 핸들러 — 저장 쿼리 목록·쿼리 실행·대시보드 목록(대시보드 추가 창용), chart 가 있으면 차트 상세.
 * 쿼리 실행은 저장 쿼리(:id/execute)와 ad-hoc(execute) 둘 다 같은 결과를 준다.
 */
export function chartBuilderHandlers(
  opts: { chart?: Chart; queries?: SavedQueryListItem[]; result?: AnalyticsQueryResult; dashboards?: DashboardListItem[] } = {},
): RequestHandler[] {
  const result = opts.result ?? createQueryResult();
  const handlers: RequestHandler[] = [
    http.get(`${API}/analytics/queries`, () => HttpResponse.json(createPageResponse(opts.queries ?? createSavedQueryList(3)))),
    http.post(`${API}/analytics/queries/execute`, () => HttpResponse.json(result)),
    http.post(`${API}/analytics/queries/:id/execute`, () => HttpResponse.json(result)),
    http.get(`${API}/analytics/dashboards`, () => HttpResponse.json(createPageResponse(opts.dashboards ?? []))),
  ];
  if (opts.chart) {
    const chart = opts.chart;
    handlers.push(http.get(`${API}/analytics/charts/${chart.id}`, () => HttpResponse.json(chart)));
  }
  return handlers;
}

/**
 * 목록 GET 을 기록하며 items 를 주는 핸들러 — 요청 쿼리스트링(search·folder·sharedOnly·mineOnly)을 본다.
 * @param path 목록 API 경로(예: '/analytics/charts')
 */
export function listCapture(path: string, items: unknown[] = []) {
  return captureRequests('GET', path, () => createPageResponse(items));
}

/** 목록 항목 n 개를 만든다 — 이름은 `<label> N`(N 은 1부터), id 는 N. factory 는 e2e 팩토리(createChartListItem 등) */
export function numberedItems<T>(factory: (overrides: { id: number; name: string }) => T, label: string, n: number): T[] {
  return Array.from({ length: n }, (_, i) => factory({ id: i + 1, name: `${label} ${i + 1}` }));
}

/**
 * 목록 GET 응답을 시험 중에 바꿀 수 있는 핸들러 — E2E fixtures/list-retry 의 enterWithListError 와 같은 역할.
 * 처음엔 500(오류 행), setOutcome 이후 성공 응답을 돌려 재조회 결과를 만든다. seen 은 들어온 목록 GET 주소 기록(초기화 뒤 재조회 파라미터 확인용).
 * @param path 목록 API 경로(예: '/analytics/charts')
 */
export function listOutcome(path: string) {
  let current: { status: number; body: unknown } = { status: 500, body: { message: '서버 오류' } };
  const seen: string[] = [];
  const handler = http.get(`${API}${path}`, ({ request }) => {
    seen.push(request.url);
    return HttpResponse.json(current.body as object, { status: current.status });
  });
  return {
    handler,
    seen,
    setOutcome: (next: { status: number; body: unknown }) => {
      current = next;
    },
  };
}

/** 대시보드 목록 화면 핸들러 — 목록 한 쪽 */
export function dashboardListHandlers(items: DashboardListItem[] = [createDashboardListItem()]): RequestHandler[] {
  return [http.get(`${API}/analytics/dashboards`, () => HttpResponse.json(createPageResponse(items)))];
}

/**
 * 대시보드 편집 화면 핸들러 — E2E setupDashboardEditorMocks 와 같은 응답: 대시보드 상세(id 1)·위젯 차트 메타·단건 데이터·차트 목록(추가 창용).
 * 위젯 차트는 차트 id 별로 메타·데이터를 만든다(이름은 위젯의 chartName). 목록은 서버 검색처럼 search 가 있으면 이름에 그 글자가 든 차트만 준다.
 * 대시보드·목록 응답은 호출 때마다 함수를 다시 읽어 시험이 「서버 상태가 바뀐」 상황(다른 탭의 추가·삭제)을 흉내 낼 수 있다.
 * 요청 캡처가 필요한 PUT·POST·DELETE 는 시험이 captureRequests 로 따로 깐다(여기서는 깔지 않는다 — 미처리 요청으로 실패한다).
 */
export function dashboardEditorHandlers(
  opts: {
    dashboard?: Dashboard | (() => Dashboard);
    charts?: ChartListItem[] | (() => ChartListItem[]);
  } = {},
): RequestHandler[] {
  const readDashboard = () =>
    typeof opts.dashboard === 'function' ? opts.dashboard() : (opts.dashboard ?? createDashboard({ id: 1 }));
  const readCharts = () => (typeof opts.charts === 'function' ? opts.charts() : (opts.charts ?? []));
  return [
    http.get(`${API}/analytics/dashboards/1`, () => HttpResponse.json(readDashboard())),
    http.get(`${API}/analytics/charts/:id/data`, ({ params }) => {
      const chart = chartOfWidget(readDashboard(), Number(params.id));
      return HttpResponse.json({
        chart,
        queryResult: createQueryResult({
          columns: ['name', 'value'],
          rows: [{ name: '항목 A', value: 100 }],
          totalRows: 1,
        }),
        exportAllowed: true,
      });
    }),
    http.get(`${API}/analytics/charts/:id`, ({ params }) =>
      HttpResponse.json(chartOfWidget(readDashboard(), Number(params.id))),
    ),
    http.get(`${API}/analytics/charts`, ({ request }) => {
      const search = new URL(request.url).searchParams.get('search');
      const items = readCharts().filter((c) => !search || c.name.includes(search));
      return HttpResponse.json(createPageResponse(items));
    }),
  ];
}

/** 위젯이 가리키는 차트의 메타 — 위젯에 적힌 이름을 쓰고, 위젯에 없는 차트 id 는 「차트 N」 */
function chartOfWidget(dashboard: Dashboard, chartId: number): Chart {
  const widget = dashboard.widgets.find((w) => w.chartId === chartId);
  return createChart({ id: chartId, name: widget?.chartName ?? `차트 ${chartId}` });
}

/**
 * 대시보드 편집 모드로 들어간다(E2E enterDashboardEditMode 와 같다) — 툴바 「편집」과 빈 상태 「편집」이 둘 다 보일 수 있어
 * 툴바 범위 안의 버튼을 누른다. 눌러 「완료」가 뜰 때까지 기다린다.
 */
export async function enterDashboardEditMode(user: UserEvent): Promise<void> {
  const toolbar = await screen.findByTestId('dashboard-toolbar');
  await user.click(within(toolbar).getByRole('button', { name: '편집' }));
  await screen.findByRole('button', { name: '완료' });
}

/**
 * 분석 화면 렌더 — 화면 요소는 인자로 받는다(이 파일은 페이지를 import 하지 않는다).
 * 시험 핸들러가 base(권한·폴더)보다 먼저 매칭되게 앞에 둔다 — MSW 는 앞선 핸들러가 이긴다.
 */
export function renderAnalytics(
  ui: ReactElement,
  opts: {
    path: string;
    route?: string;
    handlers?: RequestHandler[];
    permissions?: string[];
    auth?: Partial<AuthContextValue>;
  },
): ScreenResult {
  const { permissions, handlers = [], ...rest } = opts;
  return renderScreen(ui, { ...rest, handlers: [...handlers, ...analyticsBaseHandlers({ permissions })] });
}

/** 화면의 SQL 편집기(CodeMirror) 인스턴스 — 마운트될 때까지 기다린 뒤 돌려준다 */
export async function findEditorView(): Promise<EditorView> {
  return waitFor(() => {
    const dom = document.querySelector<HTMLElement>('.cm-editor');
    const view = dom ? EditorView.findFromDOM(dom) : null;
    expect(view, 'SQL 편집기(CodeMirror)가 아직 마운트되지 않았다').not.toBeNull();
    return view as EditorView;
  });
}

/** 편집기에 들어 있는 SQL 전체(줄바꿈은 LF) */
export async function readEditorSql(): Promise<string> {
  return (await findEditorView()).state.doc.toString();
}

/**
 * 편집기 SQL 을 고친다 — happy-dom 에서는 CodeMirror 의 실제 키 입력(선택·키맵)을 믿을 수 없어,
 * 사용자가 입력했을 때와 같은 변경(transaction)을 직접 보낸다. 화면의 onChange·미저장 판정은 같은 경로를 탄다.
 * 실제 키 입력·키맵은 E2E(@input)가 맡는다. append 가 없으면 text 로 문서 전체를 바꾼다.
 */
export async function editEditorSql(change: { append: string } | { replace: string }): Promise<void> {
  const view = await findEditorView();
  const length = view.state.doc.length;
  view.dispatch(
    'append' in change
      ? { changes: { from: length, insert: change.append } }
      : { changes: { from: 0, to: length, insert: change.replace } },
  );
}

/**
 * 모든 요소의 offsetWidth·offsetHeight 를 고정한다 — happy-dom 은 레이아웃이 없어 0 이고,
 * 가상화 표(@tanstack/react-virtual)는 스크롤 상자의 offsetHeight 로 창 크기를 정해 0 이면 행을 하나도 그리지 않는다.
 * 돌려주는 함수로 되돌린다(try/finally 나 afterEach 에서 부른다).
 */
export function mockOffsetSize(width: number, height: number): () => void {
  const proto = HTMLElement.prototype;
  const originalWidth = Object.getOwnPropertyDescriptor(proto, 'offsetWidth');
  const originalHeight = Object.getOwnPropertyDescriptor(proto, 'offsetHeight');
  Object.defineProperty(proto, 'offsetWidth', { configurable: true, get: () => width });
  Object.defineProperty(proto, 'offsetHeight', { configurable: true, get: () => height });
  return () => {
    if (originalWidth) Object.defineProperty(proto, 'offsetWidth', originalWidth);
    else Reflect.deleteProperty(proto, 'offsetWidth');
    if (originalHeight) Object.defineProperty(proto, 'offsetHeight', originalHeight);
    else Reflect.deleteProperty(proto, 'offsetHeight');
  };
}

/**
 * 차트(recharts)의 막대·선·조각까지 그려지게 크기를 고정한다 — mockElementSize 는 모든 요소를 같은 크기로 알려 범례 칸도 차트만큼 커 보여
 * 그림 영역 높이가 0 이 되고 모양(막대·선)이 하나도 그려지지 않는다. 범례 칸만 작게 알려 그림 영역을 남긴다.
 * 돌려주는 함수로 되돌린다(try/finally 나 afterEach 에서 부른다).
 */
export function mockChartSize(width: number, height: number): () => void {
  const restore = mockElementSize(width, height);
  const spy = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
  spy.mockImplementation(function (this: HTMLElement) {
    const small = this.classList.contains('recharts-legend-wrapper');
    const w = small ? 100 : width;
    const h = small ? 24 : height;
    return { width: w, height: h, top: 0, left: 0, right: w, bottom: h, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
  return restore;
}

/**
 * 차트 빌더 라우트 묶음 — 앱(App.tsx)과 같이 「새 차트」와 「차트 상세」를 서로 다른 Route 로 두고 목록 자리표시를 더한다.
 * 페이지를 이 파일이 import 하지 않도록 화면 컴포넌트는 인자로 받는다. 같은 컴포넌트가 두 Route 에 걸쳐 인스턴스를 재사용하는 앱의 모양 그대로다.
 */
export function chartBuilderRoutes(Builder: ComponentType): ReactElement {
  return (
    <Routes>
      <Route path="/analytics/charts" element={<div>차트 목록 화면</div>} />
      <Route path="/analytics/charts/new" element={<Builder />} />
      <Route path="/analytics/charts/:id" element={<Builder />} />
    </Routes>
  );
}

/**
 * 차트 빌더를 앱 라우트 모양으로 그린다 — 화면 컴포넌트는 인자로 받는다. 시험 핸들러가 기본 핸들러(chartBuilderHandlers)보다 앞이라 먼저 매칭된다.
 * @param Builder 차트 빌더 화면 컴포넌트
 * @param path 시작 주소(예: '/analytics/charts/new')
 * @param handlers 시험 전용 핸들러
 * @param base chartBuilderHandlers 에 넘길 기본 응답 설정
 */
export function renderChartBuilder(
  Builder: ComponentType,
  path: string,
  handlers: RequestHandler[] = [],
  base: Parameters<typeof chartBuilderHandlers>[0] = {},
) {
  return renderAnalytics(chartBuilderRoutes(Builder), { path, handlers: [...handlers, ...chartBuilderHandlers(base)] });
}

/** 차트 상세 조회 핸들러 — 저장 직후 이동하는 /:id 화면이나 다른 차트로 옮기는 시험용 */
export function chartDetail(chart: Chart): RequestHandler {
  return http.get(`${API}/analytics/charts/${chart.id}`, () => HttpResponse.json(chart));
}

/** 차트 빌더의 쿼리 선택 칸 */
export const queryCombobox = () => screen.getByRole('combobox', { name: '저장된 쿼리' });
/** 「쿼리 실행」 버튼 */
export const runButton = () => screen.getByRole('button', { name: '쿼리 실행' });
/** 차트 타입 묶음 */
export const typeGroup = () => screen.getByRole('group', { name: '차트 타입' });
/** 차트 타입 버튼 */
export const typeButton = (name: string) => within(typeGroup()).getByRole('button', { name });
/** 툴바 「저장」 버튼 — 대화상자가 열리면 뒤 화면은 접근성 트리에서 빠지므로 이름만으로 하나다 */
export const toolbarSave = () => screen.getByRole('button', { name: '저장' });

/** 쿼리를 고른다(목록이 뜰 때까지 기다린다) */
export async function pickQuery(user: UserEvent, name = '저장 쿼리 1'): Promise<void> {
  await chooseOption(user, await screen.findByRole('combobox', { name: '저장된 쿼리' }), name);
}

/**
 * 쿼리를 고르고 실행해 결과 안내(loaded)가 보일 때까지 기다린다.
 * @param opts.name 고를 쿼리 이름(기본 「저장 쿼리 1」)
 * @param opts.all true 면 같은 글자가 여럿(요약 줄·완료 토스트)이어도 되게 findAllByText 로 기다린다
 */
export async function pickAndRun(
  user: UserEvent,
  loaded: string | RegExp = '3개 컬럼, 2개 행 로드됨',
  opts: { name?: string; all?: boolean } = {},
): Promise<void> {
  await pickQuery(user, opts.name);
  await user.click(runButton());
  if (opts.all) await screen.findAllByText(loaded);
  else await screen.findByText(loaded);
}

/**
 * 쿼리 편집 화면 라우트 — 새 쿼리·저장 쿼리(/:id)를 앱처럼 나눠 올린다. 화면 컴포넌트는 인자로 받는다.
 * @param opts.list 저장 뒤 목록 이동을 받는 「쿼리 목록 화면」 자리표시를 둘지(기본 true)
 */
export function queryEditorRoutes(Editor: ComponentType, opts: { list?: boolean } = {}): ReactElement {
  return (
    <Routes>
      <Route path="/analytics/queries/new" element={<Editor />} />
      <Route path="/analytics/queries/:id" element={<Editor />} />
      {opts.list !== false && <Route path="/analytics/queries" element={<div>쿼리 목록 화면</div>} />}
    </Routes>
  );
}

/**
 * 대시보드 편집 화면 라우트 — 상세(/:id)를 올린다. 화면 컴포넌트는 인자로 받는다.
 * @param opts.shell true 면 앱처럼 목록·차트 목록 자리표시와 「사이드바 차트」 링크(앱 안 이동)를 함께 둔다 —
 *   실제 앱의 <a href> 이동과 같은 경로(문서 click 가로채기)를 타게 하려는 것이다
 */
export function dashboardEditorRoutes(Editor: ComponentType, opts: { shell?: boolean } = {}): ReactElement {
  if (!opts.shell) {
    return (
      <Routes>
        <Route path="/analytics/dashboards/:id" element={<Editor />} />
      </Routes>
    );
  }
  return (
    <>
      <Link to="/analytics/charts">사이드바 차트</Link>
      <Routes>
        <Route path="/analytics/dashboards" element={<div>대시보드 목록 화면</div>} />
        <Route path="/analytics/dashboards/:id" element={<Editor />} />
        <Route path="/analytics/charts" element={<div>차트 목록 화면</div>} />
      </Routes>
    </>
  );
}

/** API 오류 응답 본문(ErrorResponse 모양) — 시험이 4xx/5xx 안내 문구를 만들 때 쓴다 */
export function apiErrorBody(status: number, message: string) {
  return { status, error: 'Error', message, timestamp: '2026-10-31T00:00:00' };
}

/** 대시보드 목록 행의 「<이름> 설정」(WD-1647)으로 설정 창을 연다 — 행 이름(정규식)으로 행을 찾는다 */
export async function openSettings(user: UserEvent, rowName: RegExp): Promise<HTMLElement> {
  const row = await screen.findByRole('row', { name: rowName });
  await user.click(within(row).getByLabelText(/ 설정$/));
  return screen.findByRole('dialog', { name: '대시보드 설정' });
}

/**
 * 화면 새로고침 없는 앱 안 이동 — E2E 의 history.pushState + popstate 와 같다(라우터가 주소 변화를 읽는다).
 * 새로고침하면 새로 마운트돼 「같은 인스턴스를 재사용하는 전환」을 시험할 수 없어 이 방식을 쓴다.
 */
export function navigateInApp(to: string): void {
  act(() => {
    window.history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}

/** UserEvent 타입을 시험 파일이 이 파일에서 바로 쓰도록 다시 낸다 */
export type { UserEvent };
