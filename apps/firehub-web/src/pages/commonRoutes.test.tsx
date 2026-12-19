/**
 * 상세·라우트 오류·목록 상태 화면 시험 (WD-1440 Task 7) — 여러 화면이 같이 쓰는 공통 동작을 한 파일에서 본다.
 *
 * 옮긴 E2E(e2e/pages):
 *  - invalid-route-id.spec.ts (WD-434·WD-628·WD-652): 숫자가 아닌 주소 id 는 조회 없이 「찾을 수 없음」으로 간다.
 *  - detail-load-error.spec.ts (WD-1228·WD-1233): 상세 진입 조회 실패 — 404 만 「찾을 수 없음」, 그 밖은 사유와 다시 시도.
 *  - detail-entry-fetch.spec.ts (WD-646): 상세 진입 조회의 경합·출처 처리와 404 뒤 목록 캐시.
 *  - resource-not-found.spec.ts (WD-1221): 상세 404 안내 문구(기하·글자 크기는 E2E @layout 에 남는다).
 *  - not-found.spec.ts (#81)는 이 파일이 아니라 NotFoundPage.test.tsx 로 옮겼다(없는 주소의 404 화면).
 *  - list-loading-status.spec.ts (WD-518): 목록 로딩 중 표의 aria-busy·스켈레톤 행 숨김.
 * 남긴 것: 초점 이동(@input)·글자 크기·넘침(@layout)·오프라인 전환(@platform, list-offline-paused.spec.ts 전체).
 *
 * 왜 화면 경유인가: 같은 공용 컴포넌트(ResourceEntryFailure·ResourceNotFound·표 스켈레톤)를 화면마다 올바르게 쓰는지가
 * 지킬 대상이라, 공용 컴포넌트만 따로 보면 화면이 쓰지 않아도 통과한다. 화면은 실제 라우트 모양으로 올린다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { act } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { Profiler, type ReactElement, useEffect, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { MEMBER_GONE_MESSAGE, USER_NOT_IN_WORKSPACE_CODE } from '@/lib/api-error';

import { createPermissions, createRoleDetail } from '../../e2e/factories/admin.factory';
import { createJob, createJobExecution, createJobs, createTemplate } from '../../e2e/factories/ai-insight.factory';
import { createChartListItem, createDashboardListItem } from '../../e2e/factories/analytics.factory';
import {
  createChart,
  createDashboard,
  createQueryResult,
  createSavedQuery,
  createSavedQueryList,
  createSchemaInfo,
} from '../../e2e/factories/analytics.factory';
import { createRole, createUser, createUserDetail } from '../../e2e/factories/auth.factory';
import { createCategories, createDatasets } from '../../e2e/factories/dataset.factory';
import { createExecution, createPipelineDetail, createPipelines, createTrigger } from '../../e2e/factories/pipeline.factory';
import { createLevels } from '../../e2e/factories/security-level.factory';
import { createPageResponse } from '../../e2e/fixtures/api-mock';
import ApiConnectionDetailPage from './admin/ApiConnectionDetailPage';
import RoleDetailPage from './admin/RoleDetailPage';
import UserDetailPage from './admin/UserDetailPage';
import UserListPage from './admin/UserListPage';
import ExecutionDetailPage from './ai-insights/ExecutionDetailPage';
import ProactiveJobListPage from './ai-insights/ProactiveJobListPage';
import ReportsPage from './ai-insights/ReportsPage';
import ReportTemplateDetailPage from './ai-insights/ReportTemplateDetailPage';
import ReportViewerPage from './ai-insights/ReportViewerPage';
import ChartBuilderPage from './analytics/ChartBuilderPage';
import ChartListPage from './analytics/ChartListPage';
import DashboardEditorPage from './analytics/DashboardEditorPage';
import DashboardListPage from './analytics/DashboardListPage';
import QueryEditorPage from './analytics/QueryEditorPage';
import {
  API,
  captureRequests,
  createGate,
  errorResponse,
  expectNoRequest,
  expectNoToast,
  fill,
  findToast,
  renderCommon,
  sleep,
} from './commonTest.test-helpers';
import DatasetListPage from './data/DatasetListPage';
import PipelineEditorPage from './pipeline/PipelineEditorPage';
import PipelineListPage from './pipeline/PipelineListPage';

/**
 * 화면을 첫 커밋 뒤에 올린다 — 마운트 즉시 토스트를 띄우는 화면(잘못된 id 안내)을 위해서다.
 * renderScreen 은 Toaster 를 화면 뒤 형제로 두어, 화면의 마운트 효과가 Toaster 구독보다 먼저 돌면 그 토스트가 사라진다.
 * 앱은 Toaster 가 루트에 먼저 있으므로 같은 조건을 만든다.
 */
function AfterToaster({ children }: { children: ReactElement }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    // 같은 커밋의 효과(Toaster 구독)가 끝난 뒤에 올린다
    const timer = setTimeout(() => setReady(true), 0);
    return () => clearTimeout(timer);
  }, []);
  return ready ? children : null;
}

/** 목록 자리표시 — 「목록으로」 이동 도착지를 주소로 확인한다 */
const listPlaceholder = (text: string) => <p>{text}</p>;

// ───────────────────────────── 상세 조회 실패 (detail-load-error.spec.ts) ─────────────────────────────

interface Target {
  /** 화면 대상 이름 — 제목 문구에 들어간다 */
  noun: string;
  /** 「<noun>를 찾을 수 없습니다.」 — 받침 없는 조사 그대로(기존 문구) */
  notFound: string;
  detailPath: string;
  pagePath: string;
  listPath: string;
  /** 상세 화면 요소와 라우트 패턴 */
  route: string;
  element: () => ReactElement;
  /** 권한 */
  permissions: string[];
  /** 상세 외의 조회 */
  handlers: () => RequestHandler[];
  /** 복구된 상세 */
  recovered: () => object;
  /** 복구된 상세 제목(h1) */
  recoveredHeading: string;
  /** 정상 상세 — 저장 뒤 재조회 실패 시험의 처음 진입에 쓴다(없으면 이 시험 대상이 아님) */
  loaded?: () => object;
  /** 편집기 h1 이름(정상 진입 시) */
  loadedHeading?: string;
  /** 저장 요청 경로(PUT)와 이름을 바꿔 저장 버튼까지 누르는 동작 */
  editAndSave?: (user: ReturnType<typeof renderCommon>['user'], newName: string) => Promise<void>;
}

/** 대시보드 편집 화면이 상세와 함께 읽는 위젯 차트 메타·데이터·차트 목록(E2E setupDashboardEditorMocks 와 같다) */
function dashboardReadHandlers(): RequestHandler[] {
  const chart = createChart({ id: 1, name: '테스트 차트' });
  return [
    http.get(`${API}/analytics/charts/1/data`, () =>
      HttpResponse.json({
        chart,
        queryResult: createQueryResult({ columns: ['name', 'value'], rows: [{ name: '항목 A', value: 100 }], totalRows: 1 }),
        exportAllowed: true,
      }),
    ),
    http.get(`${API}/analytics/charts/1`, () => HttpResponse.json(chart)),
    http.get(`${API}/analytics/charts`, () => HttpResponse.json(createPageResponse([]))),
  ];
}

/** 파이프라인 편집기가 상세와 함께 읽는 실행·트리거·이벤트·데이터셋 조회 */
function pipelineReadHandlers(): RequestHandler[] {
  return [
    http.get(`${API}/pipelines/1/executions`, () => HttpResponse.json(createPageResponse([createExecution({ id: 1, pipelineId: 1 })]))),
    http.get(`${API}/pipelines/1/triggers`, () => HttpResponse.json([createTrigger({ pipelineId: 1 })])),
    http.get(`${API}/pipelines/1/trigger-events`, () => HttpResponse.json([])),
    http.get(`${API}/datasets`, () => HttpResponse.json(createPageResponse([], { size: 1000 }))),
  ];
}

const TARGETS: Target[] = [
  {
    noun: '쿼리',
    notFound: '쿼리를 찾을 수 없습니다.',
    detailPath: '/analytics/queries/1',
    pagePath: '/analytics/queries/1',
    listPath: '/analytics/queries',
    route: '/analytics/queries/:id',
    element: () => <QueryEditorPage />,
    permissions: ['analytics:read', 'analytics:write'],
    handlers: () => [
      http.get(`${API}/analytics/queries/schema`, () => HttpResponse.json(createSchemaInfo())),
      http.get(`${API}/analytics/queries/folders`, () => HttpResponse.json([])),
      http.get(`${API}/analytics/queries`, () => HttpResponse.json(createPageResponse(createSavedQueryList(3)))),
    ],
    loaded: () => createSavedQuery({ id: 1 }),
    loadedHeading: '테스트 쿼리',
    editAndSave: async (user, newName) => {
      await user.click(screen.getByRole('button', { name: '저장' }));
      const dialog = await screen.findByRole('dialog');
      await fill(user, within(dialog).getByRole('textbox', { name: '이름' }), newName);
      await user.click(within(dialog).getByRole('button', { name: '저장' }));
    },
    recovered: () => createSavedQuery({ id: 1, name: '복구된 쿼리' }),
    recoveredHeading: '복구된 쿼리',
  },
  {
    noun: '차트',
    notFound: '차트를 찾을 수 없습니다.',
    detailPath: '/analytics/charts/1',
    pagePath: '/analytics/charts/1',
    listPath: '/analytics/charts',
    route: '/analytics/charts/:id',
    element: () => <ChartBuilderPage />,
    permissions: ['analytics:read', 'analytics:write'],
    handlers: () => [
      http.get(`${API}/analytics/queries`, () => HttpResponse.json(createPageResponse(createSavedQueryList(3)))),
      http.get(`${API}/analytics/queries/folders`, () => HttpResponse.json([])),
      // 저장 뒤 열리는 「대시보드에 추가」 등이 읽는 대시보드 목록
      http.get(`${API}/analytics/dashboards`, () => HttpResponse.json(createPageResponse([]))),
    ],
    loaded: () => createChart({ id: 1 }),
    loadedHeading: '테스트 차트',
    editAndSave: async (user, newName) => {
      await user.click(screen.getByRole('button', { name: '저장' }));
      const dialog = await screen.findByRole('dialog');
      await fill(user, within(dialog).getByLabelText(/^이름/), newName);
      await user.click(within(dialog).getByRole('button', { name: '저장' }));
    },
    recovered: () => createChart({ id: 1, name: '복구된 차트' }),
    recoveredHeading: '복구된 차트',
  },
  {
    noun: '파이프라인',
    notFound: '파이프라인을 찾을 수 없습니다.',
    detailPath: '/pipelines/1',
    pagePath: '/pipelines/1',
    listPath: '/pipelines',
    route: '/pipelines/:id',
    element: () => <PipelineEditorPage />,
    permissions: ['pipeline:read', 'pipeline:write', 'pipeline:execute', 'pipeline:delete'],
    handlers: pipelineReadHandlers,
    loaded: () => createPipelineDetail({ id: 1 }),
    loadedHeading: createPipelineDetail({ id: 1 }).name,
    editAndSave: async (user, newName) => {
      // 읽기 모드에서 「수정」을 눌러야 이름 칸이 열린다
      await user.click(screen.getByRole('button', { name: '수정' }));
      await fill(user, screen.getByRole('textbox', { name: '파이프라인 이름' }), newName);
      await user.click(screen.getByRole('button', { name: '저장' }));
    },
    recovered: () => createPipelineDetail({ id: 1, name: '복구된 파이프라인' }),
    recoveredHeading: '복구된 파이프라인',
  },
  {
    noun: '대시보드',
    notFound: '대시보드를 찾을 수 없습니다.',
    detailPath: '/analytics/dashboards/1',
    pagePath: '/analytics/dashboards/1',
    listPath: '/analytics/dashboards',
    route: '/analytics/dashboards/:id',
    element: () => <DashboardEditorPage />,
    permissions: ['analytics:read', 'analytics:write'],
    handlers: dashboardReadHandlers,
    recovered: () => createDashboard({ id: 1, name: '복구된 대시보드' }),
    recoveredHeading: '복구된 대시보드',
  },
];

/** 상세 화면 + 「목록으로」 도착지 자리표시를 앱 라우트 모양으로 올린다 */
function renderTarget(t: Target, detail: RequestHandler, extra: RequestHandler[] = []) {
  return renderCommon(
    <Routes>
      <Route path={t.route} element={t.element()} />
      <Route path={t.listPath} element={listPlaceholder(`${t.noun} 목록 자리`)} />
    </Routes>,
    { path: t.pagePath, permissions: t.permissions, handlers: [detail, ...extra, ...t.handlers()] },
  );
}

const detailGet = (t: Target, respond: () => Response | Promise<Response>) => http.get(`${API}${t.detailPath}`, () => respond());

describe('상세 조회 실패 — 404 만 「찾을 수 없음」 (WD-1228)', () => {
  for (const t of TARGETS) {
    describe(`${t.noun} 상세`, () => {
      it(`500 이면 「${t.noun} 정보를 불러오지 못했습니다」와 사유·다시 시도가 보이고 토스트·「찾을 수 없음」은 없다`, async () => {
        renderTarget(t, detailGet(t, () => errorResponse(500, '서버 오류')));

        const heading = await screen.findByRole('heading', { name: `${t.noun} 정보를 불러오지 못했습니다.` });
        // 사유는 제목이 있는 본문 블록 안에서 확인한다 — 토스트의 같은 문구와 섞이지 않게
        expect(within(heading.parentElement as HTMLElement).getByText('서버 오류')).toBeInTheDocument();
        // 모든 화면이 사유를 본문에 보이므로 첫 조회 실패 토스트는 띄우지 않는다(WD-1233 — 데이터가 있는 재조회 실패만 토스트).
        // 토스트는 effect 뒤 한 박자 늦게 그려지므로 잠시 기다린 뒤 센다
        await expectNoToast(500);
        expect(screen.queryByRole('heading', { name: t.notFound })).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '목록으로' })).toBeInTheDocument();
      });

      it('다시 시도가 성공하면 편집 화면으로 돌아온다', async () => {
        // 처음 조회는 500, 「다시 시도」를 누른 뒤부터 200
        let recovered = false;
        const { user } = renderTarget(t, detailGet(t, () => (recovered ? HttpResponse.json(t.recovered()) : errorResponse(500, '서버 오류'))));

        await screen.findByRole('heading', { name: `${t.noun} 정보를 불러오지 못했습니다.` });
        recovered = true;
        await user.click(screen.getByRole('button', { name: '다시 시도' }));

        await waitFor(() => expect(screen.queryByRole('heading', { name: `${t.noun} 정보를 불러오지 못했습니다.` })).not.toBeInTheDocument());
        expect(await screen.findByRole('heading', { name: t.recoveredHeading })).toBeInTheDocument();
      });

      it('403 이면 열람 권한 안내만 있고 다시 시도는 없으며 「목록으로」가 목록으로 보낸다', async () => {
        const { user, location } = renderTarget(t, detailGet(t, () => errorResponse(403, '권한 없음')));

        expect(await screen.findByRole('heading', { name: `${t.noun} 열람 권한이 없습니다.` })).toBeInTheDocument();
        expect(screen.getByText('관리자에게 권한을 요청하세요.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: '목록으로' }));
        await waitFor(() => expect(location()).toBe(t.listPath));
      });

      it('404 는 그대로 「찾을 수 없음」이고 다시 시도가 없다', async () => {
        renderTarget(t, detailGet(t, () => errorResponse(404, 'Not found')));

        expect(await screen.findByRole('heading', { name: t.notFound })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
      });
    });
  }

  it('쿼리 — 네트워크가 끊겨도 불러오지 못함 화면이다', async () => {
    const query = TARGETS[0];
    renderTarget(query, detailGet(query, () => HttpResponse.error()));

    expect(await screen.findByRole('heading', { name: `${query.noun} 정보를 불러오지 못했습니다.` })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
  });

  // 이미 불러온 상세의 재조회가 실패한 경우(WD-1233) — 저장 뒤 상세 재조회가 실패해도 편집기 전체를 실패 화면으로 바꾸지 않는다.
  // 바꾸면 저장 안 한 편집을 잃고 방금 저장한 사실도 사라진다. 화면은 그대로 두고 토스트로만 알린다.
  for (const t of TARGETS.filter((x) => x.editAndSave)) {
    it(`${t.noun} — 저장 뒤 재조회가 실패해도 편집기가 남고 토스트로 알린다`, async () => {
      let failDetail = false;
      const puts: unknown[] = [];
      const detail = http.all(`${API}${t.detailPath}`, async ({ request }) => {
        if (request.method === 'PUT') {
          puts.push(await request.json());
          // 저장 응답은 고친 이름을 담는다 — 재조회가 실패해도 화면이 저장 응답(새 이름)을 따르는지 본다
          return HttpResponse.json({ ...t.loaded!(), name: '고친 이름' });
        }
        // 본문에 message 가 없어야 토스트가 화면 고정 문구(「<대상> 정보를 불러오지 못했습니다.」)를 쓴다 — 있으면 서버 문구가 우선한다
        return failDetail ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json(t.loaded!());
      });
      const { user } = renderTarget(t, detail);
      expect(await screen.findByRole('heading', { level: 1, name: t.loadedHeading })).toBeInTheDocument();

      // 저장하면 상세 캐시를 무효화해 다시 불러온다 — 그 재조회가 실패하도록 바꾼다
      failDetail = true;
      await t.editAndSave!(user, '고친 이름');

      // 입력 → API: 고친 이름이 저장 요청에 실렸다
      await waitFor(() => expect(puts).toHaveLength(1));
      expect(puts[0]).toMatchObject({ name: '고친 이름' });
      // 재조회 실패는 토스트로만 — 실패 제목은 없고 편집기(h1·저장/수정 버튼)가 그대로다
      expect(await findToast(`${t.noun} 정보를 불러오지 못했습니다.`)).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: `${t.noun} 정보를 불러오지 못했습니다.` })).not.toBeInTheDocument();
      // 편집기는 옛 캐시가 아니라 방금 저장한 이름을 보인다 — 옛 이름으로 다시 저장해 되돌리지 않게(쿼리·차트는 저장 응답을 캐시에 넣는다)
      expect(await screen.findByRole('heading', { level: 1, name: '고친 이름' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^(저장|수정)$/ })).toBeInTheDocument();
    });
  }
});

// ───────────────────────────── 숫자가 아닌 주소 id (invalid-route-id.spec.ts) ─────────────────────────────

/** 잘못 읽힌 id 의 원문 — WD-628 의 시험 입력과 같다 */
const BAD_RAW_IDS = ['1e1', '1.5', 'abc', '15abc', '%207'];
/**
 * 잘못 읽힌 id 가 주소에 들어간 형태 — Number/parseInt 결과(10·1.5·1·15·7·NaN)와 원문 그대로.
 * `0` 은 잘못된 id 를 0 으로 바꿔 넘기던 코드(WD-652)가 조회 조건을 놓치면 나갈 요청이다.
 */
const BAD_SEGMENT = '(?:0|10|1\\.5|1|15|7|NaN|1e1|abc|15abc|%207)';

/** 상세 API 경로(와 그 아래 하위 자원 `/<bad>/...`)가 잘못된 id 로 불렸는지 기록한다 — 불리면 404 로 답한다 */
function trackBadIdRequest(prefix: string) {
  const urls: string[] = [];
  const re = new RegExp(`/api/v1${prefix}/${BAD_SEGMENT}(?:/.*)?$`);
  const handler = http.all(re, ({ request }) => {
    urls.push(request.url);
    return errorResponse(404, 'Not found');
  });
  return { handler, urls };
}

const PROACTIVE_WRITE = ['proactive:read', 'proactive:write'];

describe('숫자가 아닌 주소 id — 조회 없이 「찾을 수 없음」 (WD-434·WD-628·WD-652)', () => {
  it('파이프라인 실행 상세 /pipelines/1/executions/abc — 오류 화면 없이 안내 토스트 후 파이프라인으로 돌아가고 실행 조회는 없다', async () => {
    const exec = captureRequests('GET', '/pipelines/1/executions/abc', () => ({}));
    const { location } = renderCommon(
      <AfterToaster>
        <Routes>
          <Route path="/pipelines/:id/executions/:execId" element={<PipelineEditorPage />} />
          <Route path="/pipelines/:id" element={<PipelineEditorPage />} />
        </Routes>
      </AfterToaster>,
      {
        path: '/pipelines/1/executions/abc',
        permissions: ['pipeline:read', 'pipeline:write', 'pipeline:execute'],
        handlers: [exec.handler, http.get(`${API}/pipelines/1`, () => HttpResponse.json(createPipelineDetail({ id: 1 }))), ...pipelineReadHandlers()],
      },
    );

    expect(await findToast('실행 정보를 불러오는 데 실패했습니다.')).toBeInTheDocument();
    await waitFor(() => expect(location()).toBe('/pipelines/1'));
    // 앱 전체 오류 화면(Too many re-renders 등)이 아니다
    // location() 은 렌더 전에 바뀐다(WD-1659). 옛 주소와 새 주소가 같은 PipelineEditorPage 라 제목으로는 새 화면을 가를 수 없다 —
    // 실행 조회가 없음을 보는 대기(expectNoRequest) 뒤에 오류 화면 부재와 제목이 남아 있음을 본다.
    // 새 주소에서 다시 그리다 오류 화면으로 무너지면 그 대기 동안 제목이 사라지고 오류 문구가 떠 잡힌다 (WD-1663)
    await screen.findByRole('heading', { name: '테스트 파이프라인' });
    await expectNoRequest(exec.calls);
    expect(screen.queryByText('페이지를 불러오는 중 문제가 발생했습니다')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '테스트 파이프라인' })).toBeInTheDocument();
  });

  for (const raw of BAD_RAW_IDS) {
    it(`API 연결 상세 /admin/api-connections/${raw} — 조회 없이 안내 토스트 후 목록으로 간다`, async () => {
      const hit = trackBadIdRequest('/api-connections');
      const { location } = renderCommon(
        <AfterToaster>
          <Routes>
            <Route path="/admin/api-connections/:id" element={<ApiConnectionDetailPage />} />
            <Route path="/admin/api-connections" element={listPlaceholder('API 연결 목록 자리')} />
          </Routes>
        </AfterToaster>,
        { path: `/admin/api-connections/${raw}`, permissions: ['apiconnection:read', 'apiconnection:write'], handlers: [hit.handler] },
      );

      expect(await findToast('연결 정보를 불러오는 데 실패했습니다.')).toBeInTheDocument();
      await waitFor(() => expect(location()).toBe('/admin/api-connections'));
      await expectNoRequest(hit.urls);
    });
  }

  for (const raw of ['abc', '15abc']) {
    it(`차트 /analytics/charts/${raw} — 새 차트·「NaN」·다른 차트 대신 「차트를 찾을 수 없습니다」`, async () => {
      // 15abc 를 15 로 읽으면 이 차트가 열린다 — 열리지 않아야 한다
      const chart15 = captureRequests('GET', '/analytics/charts/15', () => createChart({ id: 15 }));
      const bad = captureRequests('GET', `/analytics/charts/${raw}`, () => createChart({ id: 15 }));
      renderCommon(
        <Routes>
          <Route path="/analytics/charts/:id" element={<ChartBuilderPage />} />
        </Routes>,
        {
          path: `/analytics/charts/${raw}`,
          permissions: ['analytics:read', 'analytics:write'],
          handlers: [chart15.handler, bad.handler, http.get(`${API}/analytics/queries`, () => HttpResponse.json(createPageResponse([])))],
        },
      );

      expect(await screen.findByText('차트를 찾을 수 없습니다.')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '목록으로' })).toBeInTheDocument();
      expect(screen.queryByText('새 차트')).not.toBeInTheDocument();
      expect(screen.queryByText('NaN')).not.toBeInTheDocument();
      await expectNoRequest(() => [...chart15.calls, ...bad.calls]);
    });
  }

  for (const raw of ['abc', '15abc']) {
    it(`저장 쿼리 /analytics/queries/${raw} — 새 쿼리 편집기 대신 「쿼리를 찾을 수 없습니다」`, async () => {
      const query15 = captureRequests('GET', '/analytics/queries/15', () => createSavedQuery({ id: 15 }));
      const bad = captureRequests('GET', `/analytics/queries/${raw}`, () => createSavedQuery({ id: 15 }));
      renderCommon(
        <Routes>
          <Route path="/analytics/queries/:id" element={<QueryEditorPage />} />
        </Routes>,
        {
          path: `/analytics/queries/${raw}`,
          permissions: ['analytics:read', 'analytics:write'],
          handlers: [
            query15.handler,
            bad.handler,
            http.get(`${API}/analytics/queries/schema`, () => HttpResponse.json({ tables: [] })),
            http.get(`${API}/analytics/queries/folders`, () => HttpResponse.json([])),
          ],
        },
      );

      expect(await screen.findByText('쿼리를 찾을 수 없습니다.')).toBeInTheDocument();
      expect(screen.queryByText('새 쿼리')).not.toBeInTheDocument();
      await expectNoRequest(() => [...query15.calls, ...bad.calls]);
    });
  }
});

describe('숫자만이 아닌 주소 id — 남은 상세 화면 (WD-628·WD-652)', () => {
  /** 실행 상세·리포트 보기 라우트 — 돌아가기 도착지(작업 목록·리포트 목록)를 주소로 확인한다 */
  const AI_ROUTES = (
    <Routes>
      <Route path="/ai-insights/jobs/:jobId/executions/:executionId" element={<ExecutionDetailPage />} />
      <Route path="/ai-insights/jobs/:jobId/executions/:executionId/report" element={<ReportViewerPage />} />
      <Route path="/ai-insights/jobs" element={listPlaceholder('작업 목록 자리')} />
      <Route path="/ai-insights/reports" element={listPlaceholder('리포트 목록 자리')} />
    </Routes>
  );

  for (const raw of BAD_RAW_IDS) {
    it(`AI 실행 상세 /ai-insights/jobs/1/executions/${raw} — 조회 없이 「실행 정보를 찾을 수 없습니다」`, async () => {
      const hit = trackBadIdRequest('/proactive/jobs/1/executions');
      renderCommon(AI_ROUTES, { path: `/ai-insights/jobs/1/executions/${raw}`, permissions: PROACTIVE_WRITE, handlers: [hit.handler] });

      expect(await screen.findByTestId('execution-not-found')).toHaveTextContent('실행 정보를 찾을 수 없습니다.');
      expect(screen.getByRole('button', { name: '돌아가기' })).toBeInTheDocument();
      await expectNoToast();
      await expectNoRequest(hit.urls);
    });

    // 작업 id 도 같은 규칙이다(WD-652) — 실행 id 가 정상이어도 작업 id 가 잘못되면 /jobs/0·/jobs/10 등으로 조회하지 않는다
    it(`AI 실행 상세 /ai-insights/jobs/${raw}/executions/5 — 작업 id 가 잘못돼도 조회 없이 같은 안내, 돌아가기는 작업 목록`, async () => {
      const hit = trackBadIdRequest('/proactive/jobs');
      const { user, location } = renderCommon(AI_ROUTES, { path: `/ai-insights/jobs/${raw}/executions/5`, permissions: PROACTIVE_WRITE, handlers: [hit.handler] });

      expect(await screen.findByTestId('execution-not-found')).toHaveTextContent('실행 정보를 찾을 수 없습니다.');
      await expectNoToast();
      expect(hit.urls).toEqual([]);

      // 주소로 바로 들어와 돌아갈 기록이 없다 — 돌아가기는 앱 밖이 아니라 작업 목록으로 보낸다(WD-652)
      await user.click(screen.getByRole('button', { name: '돌아가기' }));
      await waitFor(() => expect(location()).toBe('/ai-insights/jobs'));
      expect(hit.urls).toEqual([]);
    });

    // 리포트 보기도 작업 id 가 잘못되면 /jobs/0·/jobs/10 등으로 조회하지 않는다(WD-652)
    it(`리포트 보기 /ai-insights/jobs/${raw}/executions/5/report — 작업 id 가 잘못돼도 조회 없이 「잘못된 요청입니다」`, async () => {
      const hit = trackBadIdRequest('/proactive/jobs');
      renderCommon(AI_ROUTES, { path: `/ai-insights/jobs/${raw}/executions/5/report`, permissions: PROACTIVE_WRITE, handlers: [hit.handler] });

      expect(await screen.findByText('잘못된 요청입니다.')).toBeInTheDocument();
      await expectNoRequest(hit.urls);
    });

    it(`리포트 보기 /ai-insights/jobs/1/executions/${raw}/report — 조회 없이 「잘못된 요청입니다」`, async () => {
      const hit = trackBadIdRequest('/proactive/jobs/1/executions');
      renderCommon(AI_ROUTES, { path: `/ai-insights/jobs/1/executions/${raw}/report`, permissions: PROACTIVE_WRITE, handlers: [hit.handler] });

      expect(await screen.findByText('잘못된 요청입니다.')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: '리포트' })).toBeInTheDocument();
      await expectNoRequest(hit.urls);
    });

    it(`리포트 양식 상세 /ai-insights/templates/${raw} — 조회 없이 「리포트 양식을 찾을 수 없습니다」 후 양식 목록 탭`, async () => {
      // 이동해 가는 리포트 양식 목록 화면이 부르는 API 까지 모두 응답한다 — 다른 오류 토스트가 끼면 아래 「토스트 하나」 검사가 흔들린다.
      // 목록에는 잘못 읽힌 id(1·7·10)의 양식을 두어, 그 id 로 상세를 열면 바로 드러나게 한다.
      const hit = trackBadIdRequest('/proactive/templates');
      const { location } = renderCommon(
        <AfterToaster>
          <Routes>
            <Route path="/ai-insights/templates/:id" element={<ReportTemplateDetailPage />} />
            <Route path="/ai-insights/templates" element={<Navigate to="/ai-insights/reports?tab=templates" replace />} />
            <Route path="/ai-insights/reports" element={<ReportsPage />} />
          </Routes>
        </AfterToaster>,
        {
          path: `/ai-insights/templates/${raw}`,
          permissions: PROACTIVE_WRITE,
          handlers: [
            hit.handler,
            http.get(`${API}/proactive/templates`, () =>
              HttpResponse.json([createTemplate({ id: 1, name: '양식 1' }), createTemplate({ id: 7, name: '양식 7' }), createTemplate({ id: 10, name: '양식 10' })]),
            ),
            http.get(`${API}/proactive/jobs`, () => HttpResponse.json([])),
          ],
        },
      );

      await waitFor(() => expect(location()).toBe('/ai-insights/reports?tab=templates'));
      expect(await screen.findByRole('tab', { name: '리포트 양식' })).toHaveAttribute('data-state', 'active');
      expect(await screen.findByText('양식 7')).toBeInTheDocument();
      // 안내 토스트는 정확히 하나 — 실패 토스트가 따로 뜨지 않는다
      await findToast('리포트 양식을 찾을 수 없습니다.');
      const toasts = document.querySelectorAll('[data-sonner-toast]');
      expect(toasts).toHaveLength(1);
      expect(toasts[0]).toHaveTextContent('리포트 양식을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.');
      expect(hit.urls).toEqual([]);
    });
  }

  // 새 양식 화면은 단건 조회를 하지 않는다(WD-652) — 0 같은 대체 id 로 /templates/0 을 부르지 않는다
  it('리포트 양식 새로 만들기 /ai-insights/templates/new — /templates/0 등 단건 조회 없음', async () => {
    const hit = trackBadIdRequest('/proactive/templates');
    renderCommon(
      <Routes>
        <Route path="/ai-insights/templates/new" element={<ReportTemplateDetailPage />} />
      </Routes>,
      {
        path: '/ai-insights/templates/new',
        permissions: PROACTIVE_WRITE,
        handlers: [
          hit.handler,
          http.get(`${API}/proactive/templates`, () => HttpResponse.json([])),
          http.get(`${API}/proactive/jobs`, () => HttpResponse.json([])),
        ],
      },
    );

    expect(await screen.findByRole('heading', { level: 1, name: '새 리포트 양식' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '만들기' })).toBeInTheDocument();
    await expectNoRequest(hit.urls);
  });

  // 정상 id 는 그대로 연다(WD-652) — 잘못된 id 분기가 정상 경로를 막지 않는다
  it('AI 실행 상세 /ai-insights/jobs/1/executions/5 — 정상 id 는 그 실행을 조회해 보인다', async () => {
    const detail = captureRequests('GET', '/proactive/jobs/1/executions/5', () => createJobExecution({ id: 5, jobId: 1, status: 'FAILED' }));
    renderCommon(AI_ROUTES, {
      path: '/ai-insights/jobs/1/executions/5',
      permissions: PROACTIVE_WRITE,
      handlers: [detail.handler, http.get(`${API}/proactive/jobs/1`, () => HttpResponse.json(createJob({ id: 1 })))],
    });

    expect(await screen.findByText('실행 #5')).toBeInTheDocument();
    expect(detail.calls).toHaveLength(1);
    expect(screen.queryByTestId('execution-not-found')).not.toBeInTheDocument();
  });

  it('리포트 양식 상세 /ai-insights/templates/7 — 정상 id 는 그 양식을 조회해 보인다', async () => {
    const detail = captureRequests('GET', '/proactive/templates/7', () => createTemplate({ id: 7 }));
    const { location } = renderCommon(
      <Routes>
        <Route path="/ai-insights/templates/:id" element={<ReportTemplateDetailPage />} />
      </Routes>,
      {
        path: '/ai-insights/templates/7',
        permissions: PROACTIVE_WRITE,
        handlers: [
          detail.handler,
          http.get(`${API}/proactive/templates`, () => HttpResponse.json([createTemplate({ id: 7 })])),
          http.get(`${API}/proactive/jobs`, () => HttpResponse.json([])),
        ],
      },
    );

    expect(await screen.findByRole('heading', { level: 1, name: createTemplate({ id: 7 }).name })).toBeInTheDocument();
    expect(location()).toBe('/ai-insights/templates/7');
    await expectNoToast();
  });
});

// ───────────────────────────── 상세 진입 조회의 경합·출처 (detail-entry-fetch.spec.ts) ─────────────────────────────

const ROLE_GONE_MESSAGE = '역할을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.';
const USER_NOT_FOUND_MESSAGE = '사용자를 찾을 수 없습니다.';

/**
 * 응답을 붙잡아 두는 핸들러 — release() 를 부를 때까지 응답하지 않아 「늦게 온 응답」을 결정적으로 만든다.
 * received 는 요청이 서버에 닿은 때, done 은 붙잡은 응답을 내보낸 때다. 화면이 그 응답을 처리할 시간은 호출한 쪽이 따로 준다(settleAfter).
 */
function holdRoute(method: 'get' | 'put', path: string, respond: () => Response) {
  const gate = createGate();
  let markReceived!: () => void;
  const received = new Promise<void>((resolve) => (markReceived = resolve));
  let markDone!: () => void;
  const done = new Promise<void>((resolve) => (markDone = resolve));
  const handler = http[method](`${API}${path}`, async () => {
    markReceived();
    await gate.promise;
    const response = respond();
    markDone();
    return response;
  });
  return { handler, release: gate.release, received, done };
}

/** 붙잡은 응답을 풀고, 화면이 그 응답을 처리할(떠난 화면의 늦은 반영이 일어날) 시간을 준다 */
async function releaseAndSettle(held: { release: () => void; done: Promise<void> }) {
  held.release();
  await held.done;
  await sleep(100);
}

/** 새로고침 없이(같은 페이지 컴포넌트 그대로) 앱 안에서 다른 주소로 옮긴다 — E2E 의 history.pushState + popstate 와 같다 */
function navigateInApp(to: string) {
  act(() => {
    window.history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}

/**
 * React 가 화면을 반영(commit)할 때마다 그 직후의 DOM 에 주어진 제목(h1)이 있었는지 기록하는 Profiler 로 화면을 감싼다.
 * 「한 프레임 비치는」 이전 안내는 시간(프레임)으로는 잡히지 않는다: 새 주소의 첫 렌더가 이전 안내를 그대로 commit 했는지는
 * 매 commit 직후의 DOM 으로만 안다. Profiler 의 onRender 는 DOM 반영 뒤 불린다.
 */
function CommitProbe({ heading, log, children }: { heading: string; log: boolean[]; children: ReactElement }) {
  return (
    <Profiler
      id="commit-probe"
      onRender={() => {
        log.push([...document.querySelectorAll('h1')].some((h) => h.textContent?.trim() === heading));
      }}
    >
      {children}
    </Profiler>
  );
}

/** 역할 4(EDITOR) 상세와 그 화면이 함께 읽는 조회 — E2E setupRoleDetailMocks(4) + 전체 권한·열람 등급 */
function roleReadHandlers(): RequestHandler[] {
  return [
    http.get(`${API}/permissions`, () => HttpResponse.json(createPermissions())),
    http.get(`${API}/security-levels`, () => HttpResponse.json(createLevels())),
    http.get(`${API}/roles/4/clearance`, () => HttpResponse.json({ roleId: 4, securityLevelId: 1, userCount: 0, fixed: false })),
    http.get(`${API}/roles/3/clearance`, () => HttpResponse.json({ roleId: 3, securityLevelId: 1, userCount: 0, fixed: false })),
    http.get(`${API}/roles/4`, () => HttpResponse.json(createRoleDetail({ id: 4, name: 'EDITOR', description: '편집자 역할', isSystem: false }))),
  ];
}

const ADMIN_ONLY = { isAdmin: true };
const ADMIN_PERMISSIONS = ['role:read', 'role:write', 'role:delete', 'permission:read', 'user:read', 'user:write', 'role:assign', 'security:settings'];

function renderRoleDetail(path: string, handlers: RequestHandler[], extra: ReactElement | null = null) {
  return renderCommon(
    <Routes>
      <Route path="/admin/roles/:id" element={extra ?? <RoleDetailPage />} />
      <Route path="/admin/roles" element={listPlaceholder('역할 목록 자리')} />
    </Routes>,
    { path, permissions: ADMIN_PERMISSIONS, auth: ADMIN_ONLY, handlers },
  );
}

const roleNameInput = () => screen.getByRole('textbox', { name: /^역할 이름/ });

describe('역할 상세 — 진입 조회 경합·출처 (WD-646)', () => {
  it('이전 id 의 늦은 404 가 옮겨 간 역할 화면을 「찾을 수 없음」으로 덮지 않는다', async () => {
    const slow = holdRoute('get', '/roles/3', () => errorResponse(404, ROLE_GONE_MESSAGE));
    renderRoleDetail('/admin/roles/3', [slow.handler, ...roleReadHandlers()]);

    await slow.received;
    navigateInApp('/admin/roles/4');
    await waitFor(() => expect(roleNameInput()).toHaveValue('EDITOR'));

    // 이제서야 id 3 의 404 가 도착한다
    await releaseAndSettle(slow);

    expect(screen.queryByRole('heading', { name: ROLE_GONE_MESSAGE })).not.toBeInTheDocument();
    expect(roleNameInput()).toHaveValue('EDITOR');
    expect(window.location.pathname).toBe('/admin/roles/4');
  });

  it('이전 id 의 늦은 성공 응답이 옮겨 간 역할의 폼을 덮어쓰지 않는다', async () => {
    const slow = holdRoute('get', '/roles/3', () =>
      HttpResponse.json(createRoleDetail({ id: 3, name: 'OLD_ROLE', description: '이전 역할' })),
    );
    renderRoleDetail('/admin/roles/3', [slow.handler, ...roleReadHandlers()]);

    await slow.received;
    navigateInApp('/admin/roles/4');
    await waitFor(() => expect(roleNameInput()).toHaveValue('EDITOR'));

    await releaseAndSettle(slow);

    expect(roleNameInput()).toHaveValue('EDITOR');
    expect(screen.getByRole('textbox', { name: /^설명/ })).toHaveValue('편집자 역할');
  });

  it('역할 A 의 저장 응답이 B 로 옮긴 뒤 와도 B 가 스켈레톤에 갇히거나 A 로 덮이지 않는다', async () => {
    // 시스템 역할은 저장 버튼이 막히므로 사용자 정의 역할로 둔다(역할 4 는 사용자 정의 역할)
    // 역할 3 의 이름·설명 저장 응답을 붙잡아 둔다 — 저장 뒤 재조회(GET /roles/3)가 역할 3 을 다시 넣는 경로다
    const reloads = captureRequests('GET', '/roles/3', () =>
      createRoleDetail({ id: 3, name: 'OLD_ROLE', description: '이전 역할', isSystem: false }),
    );
    const save = holdRoute('put', '/roles/3', () => HttpResponse.json({}));
    const { user } = renderRoleDetail('/admin/roles/3', [save.handler, reloads.handler, ...roleReadHandlers()]);

    await waitFor(() => expect(roleNameInput()).toHaveValue('OLD_ROLE'));
    const loadsBeforeSave = reloads.calls.length;
    // 고친 것 없이 저장한다 — 폼이 dirty 가 아니라 이탈 확인 없이 옮길 수 있다
    await user.click(within(roleNameInput().closest('form')!).getByRole('button', { name: '저장' }));
    await save.received;

    navigateInApp('/admin/roles/4');
    await waitFor(() => expect(roleNameInput()).toHaveValue('EDITOR'));
    // 옮긴 뒤 역할 3 을 다시 읽는지 센다 — 떠난 화면의 저장 핸들러가 이어 돌면 재조회(GET /roles/3)가 나간다
    const callsAfterMove = reloads.calls.length;
    expect(callsAfterMove).toBe(loadsBeforeSave);

    // 이제서야 역할 3 의 저장이 끝난다 — 떠난 화면의 핸들러가 이어 돌 시간을 준다(이어 돌면 이 사이에 토스트·재조회가 일어난다)
    await releaseAndSettle(save);

    expect(roleNameInput()).toHaveValue('EDITOR');
    expect(screen.getByRole('textbox', { name: /^설명/ })).toHaveValue('편집자 역할');
    expect(screen.queryByText('역할 정보가 업데이트되었습니다.')).not.toBeInTheDocument();
    expect(reloads.calls).toHaveLength(callsAfterMove);
  });

  it('없는 역할에서 다른 역할로 옮기면 이전 「찾을 수 없음」 안내가 한 프레임도 비치지 않는다', async () => {
    // 새 역할 응답을 붙잡아 둬 「불러오는 중」 동안 이전 안내가 남는지 볼 수 있게 한다
    const next = holdRoute('get', '/roles/4', () =>
      HttpResponse.json(createRoleDetail({ id: 4, name: 'EDITOR', description: '편집자 역할', isSystem: false })),
    );
    const log: boolean[] = [];
    renderRoleDetail(
      '/admin/roles/3',
      [next.handler, http.get(`${API}/roles/3`, () => errorResponse(404, ROLE_GONE_MESSAGE)), ...roleReadHandlers()],
      <CommitProbe heading={ROLE_GONE_MESSAGE} log={log}>
        <RoleDetailPage />
      </CommitProbe>,
    );
    expect(await screen.findByRole('heading', { name: ROLE_GONE_MESSAGE })).toBeInTheDocument();

    log.length = 0;
    navigateInApp('/admin/roles/4');
    await waitFor(() => expect(screen.queryByRole('heading', { name: ROLE_GONE_MESSAGE })).not.toBeInTheDocument());
    // 새 주소를 그린 commit 부터 이전 안내가 없어야 한다 — effect 에서야 지우면 첫 commit 에 이전 안내가 남는다
    expect(log.length).toBeGreaterThan(0);
    expect(log).not.toContain(true);

    next.release();
    await waitFor(() => expect(roleNameInput()).toHaveValue('EDITOR'));
  });

  it('역할은 있고 전체 권한 목록만 404 면 「역할 없음」 안내가 아니라 일반 불러오기 실패로 다룬다', async () => {
    const { location } = renderRoleDetail('/admin/roles/4', [
      http.get(`${API}/permissions`, () => errorResponse(404, 'Not found')),
      ...roleReadHandlers().slice(1),
    ]);

    expect((await screen.findAllByText('역할 정보를 불러오는 데 실패했습니다.'))[0]).toBeInTheDocument();
    await waitFor(() => expect(location()).toBe('/admin/roles'));
    // 역할 목록 자리(새 화면)를 먼저 기다린 뒤 「역할 없음」 안내 부재를 본다 — location() 은 렌더 전에 바뀐다(WD-1659·WD-1663)
    await screen.findByText('역할 목록 자리');
    expect(screen.queryByRole('heading', { name: ROLE_GONE_MESSAGE })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: '역할을 찾을 수 없습니다.' })).not.toBeInTheDocument();
  });
});

const user4 = () => createUserDetail({ id: 4, username: 'user4', email: 'user4@example.com' });

function renderUserDetail(path: string, handlers: RequestHandler[], element: ReactElement = <UserDetailPage />) {
  return renderCommon(
    <Routes>
      <Route path="/admin/users/:id" element={element} />
      <Route path="/admin/users" element={listPlaceholder('사용자 목록 자리')} />
    </Routes>,
    { path, permissions: ADMIN_PERMISSIONS, auth: ADMIN_ONLY, handlers },
  );
}

const rolesHandler = () => http.get(`${API}/roles`, () => HttpResponse.json([createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true })]));

describe('사용자 상세 — 진입 조회 경합·출처 (WD-646)', () => {
  it('이전 id 의 늦은 404 가 옮겨 간 사용자 화면을 「찾을 수 없음」으로 덮지 않는다', async () => {
    const slow = holdRoute('get', '/users/3', () => errorResponse(404, 'Not found'));
    renderUserDetail('/admin/users/3', [slow.handler, http.get(`${API}/users/4`, () => HttpResponse.json(user4())), rolesHandler()]);

    await slow.received;
    navigateInApp('/admin/users/4');
    expect(await screen.findByText('user4@example.com')).toBeInTheDocument();

    await releaseAndSettle(slow);

    expect(screen.queryByRole('heading', { name: USER_NOT_FOUND_MESSAGE })).not.toBeInTheDocument();
    expect(screen.getByText('user4@example.com')).toBeInTheDocument();
  });

  it('이전 id 의 늦은 성공 응답이 옮겨 간 사용자 화면을 덮어쓰지 않는다', async () => {
    const slow = holdRoute('get', '/users/3', () =>
      HttpResponse.json(createUserDetail({ id: 3, username: 'user3', email: 'user3@example.com' })),
    );
    renderUserDetail('/admin/users/3', [slow.handler, http.get(`${API}/users/4`, () => HttpResponse.json(user4())), rolesHandler()]);

    await slow.received;
    navigateInApp('/admin/users/4');
    expect(await screen.findByText('user4@example.com')).toBeInTheDocument();

    await releaseAndSettle(slow);

    expect(screen.getByText('user4@example.com')).toBeInTheDocument();
    expect(screen.queryByText('user3@example.com')).not.toBeInTheDocument();
  });

  it('사용자 A 의 상태 변경 응답이 B 로 옮긴 뒤 와도 B 가 스켈레톤에 갇히거나 A 로 덮이지 않는다', async () => {
    // 정지된 멤버라 스위치를 누르면 확인 없이 바로 재활성 요청이 나간다
    const toggle = holdRoute('put', '/users/3/active', () => HttpResponse.json({}));
    const { user } = renderUserDetail('/admin/users/3', [
      toggle.handler,
      http.get(`${API}/users/3`, () => HttpResponse.json(createUserDetail({ id: 3, username: 'user3', email: 'user3@example.com', isActive: false }))),
      http.get(`${API}/users/4`, () => HttpResponse.json(user4())),
      rolesHandler(),
    ]);

    expect(await screen.findByText('user3@example.com')).toBeInTheDocument();
    await user.click(screen.getByRole('switch'));
    await toggle.received;

    navigateInApp('/admin/users/4');
    expect(await screen.findByText('user4@example.com')).toBeInTheDocument();

    // 이제서야 사용자 3 의 상태 변경이 끝난다 — 예전엔 setUser 로 사용자 3 이 들어가 「id 가 주소와 다름」 스켈레톤에 갇혔다
    await releaseAndSettle(toggle);

    expect(screen.getByText('user4@example.com')).toBeInTheDocument();
    expect(screen.getByRole('switch')).toBeInTheDocument();
    expect(screen.queryByText('user3@example.com')).not.toBeInTheDocument();
  });

  it('없는 사용자에서 다른 사용자로 옮기면 이전 「찾을 수 없음」 안내가 한 프레임도 비치지 않는다', async () => {
    const next = holdRoute('get', '/users/4', () => HttpResponse.json(user4()));
    const log: boolean[] = [];
    renderUserDetail(
      '/admin/users/3',
      [next.handler, http.get(`${API}/users/3`, () => errorResponse(404, 'Not found')), rolesHandler()],
      <CommitProbe heading={USER_NOT_FOUND_MESSAGE} log={log}>
        <UserDetailPage />
      </CommitProbe>,
    );
    expect(await screen.findByRole('heading', { name: USER_NOT_FOUND_MESSAGE })).toBeInTheDocument();

    log.length = 0;
    navigateInApp('/admin/users/4');
    await waitFor(() => expect(screen.queryByRole('heading', { name: USER_NOT_FOUND_MESSAGE })).not.toBeInTheDocument());
    // 새 주소를 그린 commit 부터 이전 안내가 없어야 한다 — effect 에서야 지우면 첫 commit 에 이전 안내가 남는다
    expect(log.length).toBeGreaterThan(0);
    expect(log).not.toContain(true);

    next.release();
    expect(await screen.findByText('user4@example.com')).toBeInTheDocument();
  });

  it('사용자는 있고 역할 목록만 404 면 「사용자 없음」 안내가 아니라 일반 불러오기 실패로 다룬다', async () => {
    const { location } = renderUserDetail('/admin/users/4', [
      http.get(`${API}/users/4`, () => HttpResponse.json(user4())),
      http.get(`${API}/roles`, () => errorResponse(404, 'Not found')),
    ]);

    expect((await screen.findAllByText('사용자 정보를 불러오는 데 실패했습니다.'))[0]).toBeInTheDocument();
    await waitFor(() => expect(location()).toBe('/admin/users'));
    // 사용자 목록 자리(새 화면)를 먼저 기다린 뒤 「사용자 없음」 안내 부재를 본다 — location() 은 렌더 전에 바뀐다(WD-1659·WD-1663)
    await screen.findByText('사용자 목록 자리');
    expect(screen.queryByRole('heading', { name: USER_NOT_FOUND_MESSAGE })).not.toBeInTheDocument();
  });
});

// ───────────────────────────── 상세 진입 404 뒤 목록 캐시 (detail-entry-fetch.spec.ts) ─────────────────────────────

/** 목록에서 연 상세가 첫 조회 404 일 때 「목록으로」에서 목록을 다시 받는지 — 리소스별 같은 흐름이라 표로 돈다 */
const LIST_REFETCH_CASES = [
  {
    label: '대시보드',
    listPath: '/analytics/dashboards',
    listElement: <DashboardListPage />,
    detailRoute: '/analytics/dashboards/:id',
    detailElement: <DashboardEditorPage />,
    notFoundMessage: '대시보드를 찾을 수 없습니다.',
    listItem: (id: number, name: string) => createDashboardListItem({ id, name }),
    extraHandlers: [] as RequestHandler[],
  },
  {
    label: '차트',
    listPath: '/analytics/charts',
    listElement: <ChartListPage />,
    detailRoute: '/analytics/charts/:id',
    detailElement: <ChartBuilderPage />,
    notFoundMessage: '차트를 찾을 수 없습니다.',
    listItem: (id: number, name: string) => createChartListItem({ id, name }),
    // 차트 빌더가 저장 쿼리 목록을 함께 읽는다
    extraHandlers: [
      http.get(`${API}/analytics/queries`, () => HttpResponse.json(createPageResponse(createSavedQueryList(2)))),
      http.get(`${API}/analytics/queries/folders`, () => HttpResponse.json([])),
    ],
  },
];

describe('상세 진입 404 뒤 목록 캐시 (WD-646)', () => {
  for (const c of LIST_REFETCH_CASES) {
    it(`목록에서 연 ${c.label}가 404 면 「목록으로」에서 목록을 다시 받아 지워진 항목이 남지 않는다`, async () => {
      // 첫 목록에는 항목 1 이 있고, 그 뒤(지워진 뒤) 목록에는 없다
      const listRequests: string[] = [];
      const kept = c.listItem(2, `남는 ${c.label}`);
      const list = http.get(`${API}${c.listPath}`, ({ request }) => {
        listRequests.push(request.url);
        const items = listRequests.length === 1 ? [c.listItem(1, `지워질 ${c.label}`), kept] : [kept];
        return HttpResponse.json(createPageResponse(items));
      });
      const { user, location } = renderCommon(
        <Routes>
          <Route path={c.listPath} element={c.listElement} />
          <Route path={c.detailRoute} element={c.detailElement} />
        </Routes>,
        {
          path: c.listPath,
          permissions: ['analytics:read', 'analytics:write'],
          handlers: [list, http.get(`${API}${c.listPath}/1`, () => errorResponse(404, c.notFoundMessage)), ...c.extraHandlers, http.get(`${API}/analytics/:kind/:id/delete-impact`, () => HttpResponse.json({}))],
        },
      );

      expect(await screen.findByText(`지워질 ${c.label}`)).toBeInTheDocument();
      expect(listRequests).toHaveLength(1);

      // 행을 눌러 상세로 간다(앱 안 이동이라 목록 캐시가 유지된다 — 무효화하지 않으면 staleTime 30초 동안 다시 받지 않는다)
      // 이름은 링크라(WD-933) 행 클릭 경로는 이름 밖 칸으로 누른다
      const row = screen.getByRole('row', { name: new RegExp(`지워질 ${c.label}`) });
      await user.click(within(row).getAllByRole('cell')[1]);
      expect(await screen.findByRole('heading', { name: c.notFoundMessage })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: '목록으로' }));

      await waitFor(() => expect(location()).toBe(c.listPath));
      await waitFor(() => expect(listRequests.length).toBeGreaterThan(1));
      expect(await screen.findByText(`남는 ${c.label}`)).toBeInTheDocument();
      expect(screen.queryByText(`지워질 ${c.label}`)).not.toBeInTheDocument();
    });
  }
});

// ───────────────────────────── 상세 404 안내 (resource-not-found.spec.ts) ─────────────────────────────

const NOT_FOUND_DESCRIPTION = '주소가 틀렸거나 이미 삭제되었을 수 있습니다. 목록에서 다시 찾아 주세요.';
const NEXT_ACTION_ONLY = '목록에서 다시 찾아 주세요.';

describe('상세 404 안내 문구 (WD-1221)', () => {
  // 제목 글자 크기(28px·600)·설명 글자 크기(14px)·390px 폭 넘침은 happy-dom 이 재지 못해 E2E(@layout)에 남았다 — 여기서는 문구와 구조만 본다
  const CASES: [string, string, ReactElement, string][] = [
    ['/analytics/dashboards/abc', '대시보드를 찾을 수 없습니다.', <DashboardEditorPage />, '/analytics/dashboards/:id'],
    ['/analytics/queries/abc', '쿼리를 찾을 수 없습니다.', <QueryEditorPage />, '/analytics/queries/:id'],
    ['/analytics/charts/abc', '차트를 찾을 수 없습니다.', <ChartBuilderPage />, '/analytics/charts/:id'],
  ];

  for (const [path, message, element, route] of CASES) {
    it(`상세 404 안내는 제목(h1)과 설명 한 줄이 있다 — ${path}`, async () => {
      renderCommon(
        <Routes>
          <Route path={route} element={element} />
        </Routes>,
        {
          path,
          permissions: ['analytics:read', 'analytics:write'],
          handlers: [
            http.get(`${API}/analytics/queries`, () => HttpResponse.json(createPageResponse([]))),
            http.get(`${API}/analytics/queries/schema`, () => HttpResponse.json({ tables: [] })),
            http.get(`${API}/analytics/queries/folders`, () => HttpResponse.json([])),
          ],
        },
      );

      expect(await screen.findByRole('heading', { level: 1, name: message })).toBeInTheDocument();
      expect(screen.getByText(NOT_FOUND_DESCRIPTION)).toBeInTheDocument();
    });
  }

  // 이유를 이미 담은 역할·사용자 404 문구는 다음 행동만 설명한다 — 이유가 두 번 나오지 않는다
  it('이유를 담은 역할 404 는 설명이 다음 행동 한 줄뿐이다', async () => {
    renderRoleDetail('/admin/roles/3', [
      http.get(`${API}/roles/3`, () => HttpResponse.json({ status: 404, error: 'Not Found', message: ROLE_GONE_MESSAGE }, { status: 404 })),
      ...roleReadHandlers(),
    ]);

    expect(await screen.findByRole('heading', { level: 1, name: ROLE_GONE_MESSAGE })).toBeInTheDocument();
    expect(screen.getByText(NEXT_ACTION_ONLY)).toBeInTheDocument();
    expect(screen.queryByText(NOT_FOUND_DESCRIPTION)).not.toBeInTheDocument();
    expect(screen.queryByText(/주소가 틀렸거나/)).not.toBeInTheDocument();
  });

  it('이유를 담은 제거된 사용자 404 는 설명이 다음 행동 한 줄뿐이다', async () => {
    renderUserDetail('/admin/users/1', [
      http.get(`${API}/users/1`, () =>
        HttpResponse.json({ status: 404, error: 'Not Found', message: MEMBER_GONE_MESSAGE, code: USER_NOT_IN_WORKSPACE_CODE }, { status: 404 }),
      ),
      rolesHandler(),
    ]);

    expect(await screen.findByRole('heading', { level: 1, name: MEMBER_GONE_MESSAGE })).toBeInTheDocument();
    expect(screen.getByText(NEXT_ACTION_ONLY)).toBeInTheDocument();
    expect(screen.queryByText(NOT_FOUND_DESCRIPTION)).not.toBeInTheDocument();
    expect(screen.queryByText(/주소가 틀렸거나/)).not.toBeInTheDocument();
  });
});

// ───────────────────────────── 목록 로딩 안내 (list-loading-status.spec.ts) ─────────────────────────────

interface LoadingCase {
  name: string;
  path: string;
  element: ReactElement;
  /** 붙잡을 목록 API 경로 */
  apiPath: string;
  items: unknown[];
  tableName: string;
  firstRowText: string;
  permissions: string[];
  /** 화면이 목록과 함께 읽는 나머지 조회 */
  handlers?: RequestHandler[];
  auth?: { isAdmin: boolean };
}

const LOADING_CASES: LoadingCase[] = [
  {
    name: '차트 목록',
    path: '/analytics/charts',
    element: <ChartListPage />,
    apiPath: '/analytics/charts',
    items: [1, 2].map((id) => createChartListItem({ id, name: `테스트 차트 ${id}` })),
    tableName: '차트 목록',
    firstRowText: '테스트 차트 1',
    permissions: ['analytics:read', 'analytics:write'],
  },
  {
    name: '대시보드 목록',
    path: '/analytics/dashboards',
    element: <DashboardListPage />,
    apiPath: '/analytics/dashboards',
    items: [1, 2].map((id) => createDashboardListItem({ id, name: `테스트 대시보드 ${id}` })),
    tableName: '대시보드 목록',
    firstRowText: '테스트 대시보드 1',
    permissions: ['analytics:read', 'analytics:write'],
  },
  {
    name: '데이터셋 목록',
    path: '/data/datasets',
    element: <DatasetListPage />,
    apiPath: '/datasets',
    items: createDatasets(2),
    tableName: '데이터셋 목록',
    firstRowText: '데이터셋 1',
    permissions: ['dataset:read', 'dataset:write', 'dataset:delete'],
    handlers: [
      http.get(`${API}/dataset-categories`, () => HttpResponse.json(createCategories())),
      http.get(`${API}/datasets/tags`, () => HttpResponse.json(['sample', 'test', 'production'])),
      http.get(`${API}/security-levels`, () => HttpResponse.json(createLevels())),
    ],
  },
  {
    name: '파이프라인 목록',
    path: '/pipelines',
    element: <PipelineListPage />,
    apiPath: '/pipelines',
    items: createPipelines(2),
    tableName: '파이프라인 목록',
    firstRowText: '파이프라인 1',
    permissions: ['pipeline:read', 'pipeline:write', 'pipeline:execute', 'pipeline:delete'],
  },
  {
    name: '스마트 작업 목록',
    path: '/ai-insights/jobs',
    element: <ProactiveJobListPage />,
    apiPath: '/proactive/jobs',
    items: createJobs(2),
    tableName: '스마트 작업 목록',
    firstRowText: '잡 1',
    permissions: PROACTIVE_WRITE,
  },
  {
    name: '사용자 목록',
    path: '/admin/users',
    element: <UserListPage />,
    apiPath: '/users',
    items: [1, 2].map((i) => createUser({ id: i, name: `사용자 ${i}`, username: `user${i}`, email: `user${i}@example.com` })),
    tableName: '사용자 목록',
    firstRowText: '사용자 1',
    permissions: ADMIN_PERMISSIONS,
    auth: ADMIN_ONLY,
  },
];

describe('목록 로딩 안내 (WD-518)', () => {
  for (const c of LOADING_CASES) {
    it(`${c.name} — 불러오는 동안 표가 aria-busy 이고 스켈레톤 행이 숨겨지며, 응답 뒤 풀리고 실제 행이 보인다`, async () => {
      // 목록 GET 을 붙잡아 두었다가 풀면 응답한다
      const gate = createGate();
      const list = http.get(`${API}${c.apiPath}`, async () => {
        await gate.promise;
        // 페이지 응답이 필요한 목록(PageResponse)과 배열 응답(스마트 작업)을 구분한다
        return HttpResponse.json(c.apiPath === '/proactive/jobs' ? c.items : createPageResponse(c.items));
      });
      renderCommon(c.element, { path: c.path, permissions: c.permissions, auth: c.auth, handlers: [list, ...(c.handlers ?? [])] });

      // 응답 전에는 표가 aria-busy="true" 이고 스켈레톤 행(빈 셀)이 보조기기에서 숨겨져 있다
      const table = await screen.findByRole('table', { name: c.tableName });
      expect(table).toHaveAttribute('aria-busy', 'true');
      const skeletonRows = table.querySelectorAll('tbody tr');
      expect(skeletonRows[0]).toHaveAttribute('aria-hidden', 'true');
      expect(skeletonRows[0].querySelector('[data-slot="skeleton"]')).not.toBeNull();

      gate.release();
      // 응답 뒤에는 aria-busy 가 빠지고 실제 행이 보인다
      expect((await within(table).findAllByText(c.firstRowText))[0]).toBeInTheDocument();
      expect(table).not.toHaveAttribute('aria-busy');
      expect(table.querySelectorAll('tbody tr[aria-hidden="true"]')).toHaveLength(0);
    });
  }
});
