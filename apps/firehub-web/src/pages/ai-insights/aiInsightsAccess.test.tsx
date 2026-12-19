/**
 * 스마트 작업 화면의 권한 시험 — E2E proactive-forbidden(조회 권한 없음, WD-137)·proactive-readonly(쓰기 권한 없음, WD-133)를 옮겼다(WD-1438).
 * 화면마다 권한 안내가 오해를 부르는 문구·생성 버튼·쓰기 안내를 대신하는지, 서버 오류(500)는 그와 구분되는지를 실제 요청(MSW)으로 본다.
 * 남은 E2E 는 없다 — 라우트 가드·버튼 숨김은 모두 화면 렌더로 판정되고 실제 브라우저 기하·포커스에 기대는 단언이 없다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';

import { server } from '@/test/msw/server';
import { captureRequests, expectNoRequest, expectNoToast, expectQueriesSettled } from '@/test/screenAssertions';

import { createJob, createTemplate, createTemplates } from '../../../e2e/factories/ai-insight.factory';
import AiInsightJobsPage from './AiInsightJobsPage';
import { jobDetailHandlers, jobsList, PROACTIVE, PROACTIVE_READ_ONLY, PROACTIVE_WRITE, renderAiInsight, stubBrowserApis } from './aiInsightsTest.test-helpers';
import ExecutionDetailPage from './ExecutionDetailPage';
import ProactiveJobDetailPage from './ProactiveJobDetailPage';
import ReportsPage from './ReportsPage';
import ReportTemplateDetailPage from './ReportTemplateDetailPage';
import ReportViewerPage from './ReportViewerPage';

stubBrowserApis();

const FORBIDDEN_BODY = {
  status: 403,
  error: 'Forbidden',
  message: '이 작업을 할 권한이 없습니다. 관리자에게 권한을 요청하세요. (필요 권한: proactive:read)',
};
const SERVER_ERROR_BODY = { status: 500, error: 'Internal Server Error', message: '서버 오류' };

/** 화면 주어별 기대 안내 문구 — ProactiveReadForbiddenNotice 의 문장과 같아야 한다 */
const notice = (subjectWithParticle: string) =>
  `${subjectWithParticle} 보려면 스마트 작업 조회 권한이 필요합니다. 관리자에게 권한을 요청하세요.`;

/** 쓰기 안내(WD-133) testId — 조회가 막힌 화면에서 권한 안내와 함께 뜨면 무엇이 막혔는지 헷갈린다 */
const WRITE_NOTICE_IDS = ['jobs-readonly-notice', 'job-readonly-notice', 'templates-readonly-notice', 'template-readonly-notice'];

/** 조회 API 를 403 으로 막는다 — 실제 서버처럼 리포트·양식·작업 조회가 모두 같은 권한으로 막힌 상태 */
const forbid = (path: string): RequestHandler => http.get(PROACTIVE + path, () => HttpResponse.json(FORBIDDEN_BODY, { status: 403 }));
const serverError = (path: string): RequestHandler => http.get(PROACTIVE + path, () => HttpResponse.json(SERVER_ERROR_BODY, { status: 500 }));

function expectNoWriteNotice() {
  for (const id of WRITE_NOTICE_IDS) expect(screen.queryByTestId(id)).not.toBeInTheDocument();
}

/** 조회 권한이 하나도 없는 사용자로 화면을 연다 — 기본 인증 fixture 와 같다(권한 []) */
function renderForbidden(ui: React.ReactElement, path: string, handlers: RequestHandler[], route?: string) {
  return renderAiInsight(ui, { path, route, handlers, permissions: [] });
}

describe('스마트 작업 — 조회 권한 없는 사용자 (WD-137)', () => {
  it('생성된 리포트 탭은 빈 상태·만들기 CTA 대신 권한 안내를 보인다', async () => {
    const view = renderForbidden(<ReportsPage />, '/ai-insights/reports', [forbid('/reports'), forbid('/jobs')]);

    expect(await screen.findByTestId('reports-forbidden')).toHaveTextContent(notice('리포트를'));
    await expectQueriesSettled(view.queryClient);
    expect(screen.queryByText('스마트 작업을 만들면 생성된 리포트가 여기에 쌓입니다.')).not.toBeInTheDocument();
    expect(screen.queryByText('아직 생성된 리포트가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByText('생성된 리포트가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByText('리포트 목록을 불러오지 못했습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '스마트 작업 만들기' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '스마트 작업 보기' })).not.toBeInTheDocument();
    expectNoWriteNotice();
  });

  it('리포트 양식 탭은 「커스텀 리포트 양식 없음」 대신 권한 안내만 보인다', async () => {
    const view = renderForbidden(<ReportsPage />, '/ai-insights/reports?tab=templates', [forbid('/templates')]);

    expect(await screen.findByTestId('templates-forbidden')).toHaveTextContent(notice('리포트 양식을'));
    await expectQueriesSettled(view.queryClient);
    expect(screen.queryByText('커스텀 리포트 양식 없음')).not.toBeInTheDocument();
    expect(screen.queryByText('기본 리포트 양식', { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 리포트 양식' })).not.toBeInTheDocument();
    expectNoWriteNotice();
  });

  it('작업 목록은 「잠시 후 다시 시도」 대신 권한 안내를 보인다', async () => {
    const view = renderForbidden(<AiInsightJobsPage />, '/ai-insights/jobs', [forbid('/jobs')]);

    expect(await screen.findByTestId('jobs-forbidden')).toHaveTextContent(notice('스마트 작업을'));
    await expectQueriesSettled(view.queryClient);
    expect(screen.queryByText('작업 목록을 불러오지 못했습니다')).not.toBeInTheDocument();
    expect(screen.queryByText('잠시 후 다시 시도해 주세요.')).not.toBeInTheDocument();
    expect(screen.queryByText('스마트 작업 없음')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 스마트 작업' })).not.toBeInTheDocument();
    expectNoWriteNotice();
  });

  it('작업 상세는 「작업을 찾을 수 없습니다」 대신 권한 안내를 보이고 목록으로 돌아가는 길은 남는다', async () => {
    const view = renderForbidden(<ProactiveJobDetailPage />, '/ai-insights/jobs/1', [forbid('/jobs/1'), forbid('/templates')], '/ai-insights/jobs/:id');

    expect(await screen.findByTestId('job-forbidden')).toHaveTextContent(notice('스마트 작업을'));
    await expectQueriesSettled(view.queryClient);
    expect(screen.queryByText('작업을 찾을 수 없습니다')).not.toBeInTheDocument();
    expect(screen.queryByText('요청하신 작업이 존재하지 않거나 삭제되었습니다.')).not.toBeInTheDocument();
    for (const name of ['편집', '삭제', '복제', '지금 실행']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expectNoWriteNotice();

    // 목록으로 돌아가는 길은 남아 있다
    await view.user.click(screen.getByRole('button', { name: '목록으로' }));
    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs'));
  });

  it('작업 실행 이력 탭은 「실행 이력이 없습니다」 대신 권한 안내를 보인다', async () => {
    const view = renderForbidden(
      <ProactiveJobDetailPage />,
      '/ai-insights/jobs/1?tab=executions',
      [http.get(PROACTIVE + '/jobs/1', () => HttpResponse.json(createJob({ id: 1 }))), http.get(PROACTIVE + '/templates', () => HttpResponse.json([])), forbid('/jobs/1/executions'), ...jobDetailHandlers(1)],
      '/ai-insights/jobs/:id',
    );

    expect(await screen.findByTestId('executions-forbidden')).toHaveTextContent(notice('실행 이력을'));
    await expectQueriesSettled(view.queryClient);
    expect(screen.queryByText('실행 이력이 없습니다.')).not.toBeInTheDocument();
  });

  it('양식 상세는 실패 토스트·목록 이동 대신 이 화면에 권한 안내를 보인다', async () => {
    const view = renderForbidden(
      <ReportTemplateDetailPage />,
      '/ai-insights/templates/1',
      [forbid('/templates/1'), forbid('/templates'), forbid('/jobs')],
      '/ai-insights/templates/:id',
    );

    expect(await screen.findByTestId('template-forbidden')).toHaveTextContent(notice('리포트 양식을'));
    await expectQueriesSettled(view.queryClient);
    // 예전에는 토스트 후 목록으로 튕겼다 — 머물러 있어야 하고 실패 토스트도 없어야 한다
    await expectNoToast(300);
    expect(view.location()).toBe('/ai-insights/templates/1');
    // 주소가 그대로인 자리 — 이 화면에만 있는 권한 안내(template-forbidden)를 위에서 먼저 기다렸으므로 부재를 바로 본다 (WD-1663)
    expect(screen.queryByText('리포트 양식 정보를 불러오는 데 실패했습니다.')).not.toBeInTheDocument();
    expect(screen.queryByText('리포트 양식을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')).not.toBeInTheDocument();
    for (const name of ['편집', '삭제', '복제']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    expectNoWriteNotice();
  });

  it('실행 상세는 「실행 정보를 찾을 수 없습니다」 대신 권한 안내를 보인다', async () => {
    const view = renderForbidden(<ExecutionDetailPage />, '/ai-insights/jobs/1/executions/1', [forbid('/jobs/1/executions/1'), http.get(PROACTIVE + '/jobs/1', () => HttpResponse.json(createJob({ id: 1 })))], '/ai-insights/jobs/:jobId/executions/:executionId');

    expect(await screen.findByTestId('execution-forbidden')).toHaveTextContent(notice('실행 결과를'));
    await expectQueriesSettled(view.queryClient);
    expect(screen.queryByText('실행 정보를 찾을 수 없습니다.')).not.toBeInTheDocument();
  });

  it('리포트 뷰어는 「리포트를 불러올 수 없습니다」 대신 권한 안내를 보이고 인쇄는 잠긴다', async () => {
    const view = renderForbidden(
      <ReportViewerPage />,
      '/ai-insights/jobs/1/executions/1/report',
      [forbid('/jobs/1/executions/1/html')],
      '/ai-insights/jobs/:jobId/executions/:executionId/report',
    );

    expect(await screen.findByTestId('report-forbidden')).toHaveTextContent(notice('리포트를'));
    await expectQueriesSettled(view.queryClient);
    expect(screen.queryByText('리포트를 불러올 수 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByText('리포트가 없습니다.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '인쇄' })).toBeDisabled();
  });
});

describe('리포트·실행 이력 — 403 이 아닌 조회 실패 (WD-137)', () => {
  it('생성된 리포트 탭은 서버 오류를 빈 상태가 아닌 불러오기 실패로 보이고 작업 목록은 부르지 않는다', async () => {
    const jobs = captureRequests('get', '/proactive/jobs', () => HttpResponse.json([]));
    renderForbidden(<ReportsPage />, '/ai-insights/reports', [serverError('/reports'), jobs.handler]);

    // 조회 실패를 스크린리더에 알린다(role=alert, WD-938)
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('서버 오류');
    expect(within(alert).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(screen.queryByText('스마트 작업을 만들면 생성된 리포트가 여기에 쌓입니다.')).not.toBeInTheDocument();
    expect(screen.queryByText('아직 생성된 리포트가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByText('생성된 리포트가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByTestId('reports-forbidden')).not.toBeInTheDocument();
    // 실패 시 빈 상태 분기용 작업 조회를 내지 않는다 — 응답은 주되 호출되지 않아야 한다
    await expectNoRequest(jobs.calls);
  });

  it('리포트 양식 탭은 서버 오류를 「커스텀 리포트 양식 없음」이 아닌 불러오기 실패로 보인다', async () => {
    renderForbidden(<ReportsPage />, '/ai-insights/reports?tab=templates', [serverError('/templates')]);

    expect(await screen.findByTestId('templates-error')).toHaveTextContent('리포트 양식을 불러오지 못했습니다');
    expect(screen.queryByText('커스텀 리포트 양식 없음')).not.toBeInTheDocument();
    expect(screen.queryByTestId('templates-forbidden')).not.toBeInTheDocument();
  });

  it('작업 실행 이력 탭은 서버 오류를 「실행 이력이 없습니다」가 아닌 불러오기 실패로 보인다', async () => {
    renderForbidden(
      <ProactiveJobDetailPage />,
      '/ai-insights/jobs/1?tab=executions',
      [serverError('/jobs/1/executions'), ...jobDetailHandlers(1)],
      '/ai-insights/jobs/:id',
    );

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('실행 이력을 불러오지 못했습니다.');
    expect(screen.queryByText('실행 이력이 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByTestId('executions-forbidden')).not.toBeInTheDocument();
  });

  it('양식 상세의 정상 조회는 그대로 보인다 — 권한 분기가 정상 경로를 막지 않는다', async () => {
    const template = createTemplate({ id: 1, name: '주간 요약 양식' });
    renderForbidden(
      <ReportTemplateDetailPage />,
      '/ai-insights/templates/1',
      [
        http.get(PROACTIVE + '/templates/1', () => HttpResponse.json(template)),
        http.get(PROACTIVE + '/templates', () => HttpResponse.json([template])),
        http.get(PROACTIVE + '/jobs', () => HttpResponse.json([])),
      ],
      '/ai-insights/templates/:id',
    );

    expect(await screen.findByRole('heading', { name: '주간 요약 양식' })).toBeInTheDocument();
    expect(screen.queryByTestId('template-forbidden')).not.toBeInTheDocument();
  });
});

// ───────────────────────────── 쓰기 권한 없는 사용자 (WD-133) ─────────────────────────────

// 작업 화면은 「끄기·삭제는 지금 권한으로도 된다」를 덧붙인다 (WD-192) — 쓰기 권한 없는 작성자에게 버튼이 둘만 남는 이유
const JOBS_NOTICE =
  '스마트 작업을 만들거나 바꾸려면 스마트 작업 쓰기 권한이 필요합니다. 관리자에게 권한을 요청하세요. 내 작업을 끄거나 삭제하는 것은 지금 권한으로도 할 수 있습니다.';
const TEMPLATES_NOTICE = '리포트 양식을 만들거나 바꾸려면 스마트 작업 쓰기 권한이 필요합니다. 관리자에게 권한을 요청하세요.';

/**
 * /api/v1/proactive/* 로 나간 쓰기 요청(GET 이외)을 기록한다 — 조회 전용 화면에서 어떤 조작도 서버 쓰기로 이어지지 않음을 단언한다.
 * 기록만 하고 다음 핸들러로 넘기므로(undefined 반환) 다른 핸들러의 응답은 그대로 쓰인다. 다른 핸들러보다 앞에 둔다.
 */
function recordProactiveWrites() {
  const writes: string[] = [];
  const listener = ({ request }: { request: Request }) => {
    const url = new URL(request.url);
    if (url.pathname.startsWith(PROACTIVE + '/') && request.method !== 'GET') writes.push(request.method + ' ' + url.pathname);
  };
  server.events.on('request:start', listener);
  stopRecording.push(() => server.events.removeListener('request:start', listener));
  return { writes };
}

/** 쓰기 기록 리스너를 시험이 끝날 때 뗀다 */
const stopRecording: Array<() => void> = [];
afterEach(() => {
  while (stopRecording.length) stopRecording.pop()!();
});

const readOnly = (ui: React.ReactElement, path: string, handlers: RequestHandler[], route?: string) =>
  renderAiInsight(ui, { path, route, handlers, permissions: PROACTIVE_READ_ONLY });
const withWrite = (ui: React.ReactElement, path: string, handlers: RequestHandler[], route?: string) =>
  renderAiInsight(ui, { path, route, handlers, permissions: PROACTIVE_WRITE });

const NEW_JOB_HANDLERS = (): RequestHandler[] => [
  http.get(PROACTIVE + '/templates', () => HttpResponse.json(createTemplates())),
  http.get(PROACTIVE + '/jobs', () => HttpResponse.json([])),
];

describe('스마트 작업 — 쓰기 권한 없는 사용자 (WD-133)', () => {
  it('작업 목록에서 추가·복제·지금 실행이 숨고 활성 스위치는 끄기만 된다 (WD-192)', async () => {
    // 조회 전용 사용자에게 보이는 작업은 모두 자기 작업이다(서버가 작성자 한정) — 쓰기 권한을 잃은 작성자다.
    const disable = captureRequests('post', '/proactive/jobs/1/disable');
    const rec = recordProactiveWrites();
    const view = readOnly(<AiInsightJobsPage />, '/ai-insights/jobs', [
      disable.handler,
      jobsList([createJob({ id: 1, name: '잡 1', enabled: true }), createJob({ id: 2, name: '잡 2', enabled: false })]),
    ]);

    // 목록 자체는 보인다(조회는 가능)
    await screen.findByText('잡 1');
    const table = screen.getByRole('table', { name: '스마트 작업 목록' });
    expect(within(table).getByText('잡 1')).toBeInTheDocument();
    expect(within(table).getByText('잡 2')).toBeInTheDocument();
    expect(screen.getByTestId('jobs-readonly-notice')).toHaveTextContent(JOBS_NOTICE);

    // 쓰기 진입점이 없다
    expect(screen.queryByRole('button', { name: '새 스마트 작업' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: / 복제$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: / 지금 실행$/ })).not.toBeInTheDocument();

    // 꺼진 작업은 켤 수 없다 — 눌러도 상태가 바뀌지 않고, 클릭이 행으로 새어 상세로 이동하지도 않는다
    const offSwitch = screen.getByRole('switch', { name: '잡 2 활성화' });
    expect(offSwitch).toBeDisabled();
    await view.user.click(offSwitch);
    expect(offSwitch).not.toBeChecked();
    expect(view.location()).toBe('/ai-insights/jobs');
    await expectNoRequest(rec.writes);

    // 켜진 작업은 끌 수 있다 — 쓰기 권한이 필요한 PUT 이 아니라 끄기 전용 POST 로 간다
    const onSwitch = screen.getByRole('switch', { name: '잡 1 활성화' });
    expect(onSwitch).toBeEnabled();
    await view.user.click(onSwitch);
    await waitFor(() => expect(disable.calls).toHaveLength(1));
    expect(rec.writes).toEqual(['POST /api/v1/proactive/jobs/1/disable']);
  });

  it('작업이 없을 때 빈 상태에 「첫 작업 만들기」 대신 안내만 보인다', async () => {
    readOnly(<AiInsightJobsPage />, '/ai-insights/jobs', [jobsList([])]);

    expect(await screen.findByText('스마트 작업 없음')).toBeInTheDocument();
    expect(screen.getByTestId('jobs-readonly-notice')).toHaveTextContent(JOBS_NOTICE);
    expect(screen.queryByRole('button', { name: '첫 작업 만들기' })).not.toBeInTheDocument();
  });

  it('작업 상세에서 복제·지금 실행·편집이 숨고 끄기·삭제만 보인다 (WD-192)', async () => {
    const rec = recordProactiveWrites();
    const view = readOnly(
      <ProactiveJobDetailPage />,
      '/ai-insights/jobs/1',
      jobDetailHandlers(1),
      '/ai-insights/jobs/:id',
    );

    expect(await screen.findByRole('heading', { name: '매일 현황 리포트' })).toBeInTheDocument();
    expect(screen.getByTestId('job-readonly-notice')).toHaveTextContent(JOBS_NOTICE);
    for (const name of ['복제', '지금 실행', '편집']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    // 쓰기 권한을 잃은 작성자도 자기 작업은 정리할 수 있다
    expect(screen.getByRole('button', { name: '끄기' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '삭제' })).toBeInTheDocument();
    // 조회 탭은 그대로 쓸 수 있다
    await view.user.click(screen.getByRole('tab', { name: '실행 이력' }));
    await waitFor(() => expect(view.location()).toMatch(/tab=executions/));
    await expectNoRequest(rec.writes);
  });

  it('새 작업 주소로 직접 들어오면 폼 대신 안내가 보이고 목록으로 돌아갈 수 있다', async () => {
    const view = readOnly(<ProactiveJobDetailPage />, '/ai-insights/jobs/new', NEW_JOB_HANDLERS(), '/ai-insights/jobs/new');

    expect(await screen.findByTestId('job-readonly-notice')).toHaveTextContent(JOBS_NOTICE);
    // 채워도 저장할 수 없는 폼은 아예 그려지지 않는다 — 없음 확인은 id 로(이름 조회는 라벨이 바뀌면 폼이 있어도 0개다)
    expect(document.getElementById('job-name')).toBeNull();
    expect(screen.queryByRole('button', { name: '만들기' })).not.toBeInTheDocument();

    await view.user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs'));
  });

  it('리포트가 없고 작업도 없으면 「스마트 작업 만들기」 CTA 를 보이지 않는다', async () => {
    readOnly(<ReportsPage />, '/ai-insights/reports', [
      http.get(PROACTIVE + '/reports', () => HttpResponse.json([])),
      http.get(PROACTIVE + '/jobs', () => HttpResponse.json([])),
    ]);

    expect(await screen.findByText('생성된 리포트가 없습니다.')).toBeInTheDocument();
    expect(await screen.findByText('스마트 작업 만들기 권한이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('스마트 작업을 만들면 생성된 리포트가 여기에 쌓입니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '스마트 작업 만들기' })).not.toBeInTheDocument();
  });
});

describe('리포트 양식 — 쓰기 권한 없는 사용자 (WD-133)', () => {
  const listHandlers = (): RequestHandler[] => [
    http.get(PROACTIVE + '/templates', () => HttpResponse.json(createTemplates())),
    http.get(PROACTIVE + '/jobs', () => HttpResponse.json([])),
  ];

  it('양식 탭에서 「새 리포트 양식」이 숨고 안내가 보인다', async () => {
    readOnly(<ReportsPage />, '/ai-insights/reports?tab=templates', listHandlers());

    // 템플릿 목록은 보인다
    expect(await screen.findByText('일일 현황 리포트')).toBeInTheDocument();
    expect(screen.getByText('주간 통계 리포트')).toBeInTheDocument();
    expect(screen.getByTestId('templates-readonly-notice')).toHaveTextContent(TEMPLATES_NOTICE);
    expect(screen.queryByRole('button', { name: '새 리포트 양식' })).not.toBeInTheDocument();
  });

  it('커스텀 양식이 없을 때 빈 상태에도 「새 리포트 양식」을 보이지 않는다 (WD-1251)', async () => {
    readOnly(<ReportsPage />, '/ai-insights/reports?tab=templates', [
      http.get(PROACTIVE + '/templates', () => HttpResponse.json([createTemplate({ id: 1, builtin: true })])),
      http.get(PROACTIVE + '/jobs', () => HttpResponse.json([])),
    ]);

    expect(await screen.findByText('커스텀 리포트 양식 없음')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 리포트 양식' })).not.toBeInTheDocument();
  });

  it('커스텀 양식 상세에서 복제·편집·삭제가 숨고 안내가 보인다', async () => {
    const template = createTemplate({ id: 2, name: '주간 통계 리포트', builtin: false });
    const rec = recordProactiveWrites();
    readOnly(
      <ReportTemplateDetailPage />,
      '/ai-insights/templates/2',
      [
        http.get(PROACTIVE + '/templates/2', () => HttpResponse.json(template)),
        http.get(PROACTIVE + '/templates', () => HttpResponse.json([template])),
        http.get(PROACTIVE + '/jobs', () => HttpResponse.json([])),
      ],
      '/ai-insights/templates/:id',
    );

    expect(await screen.findByRole('heading', { name: '주간 통계 리포트' })).toBeInTheDocument();
    expect(screen.getByText('커스텀', { exact: true })).toBeInTheDocument();
    expect(screen.getByTestId('template-readonly-notice')).toHaveTextContent(TEMPLATES_NOTICE);
    for (const name of ['복제', '편집', '삭제']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument();
    }
    await expectNoRequest(rec.writes);
  });

  it('새 양식 주소로 직접 들어오면 빌더 대신 안내가 보이고 양식 목록으로 돌아갈 수 있다', async () => {
    const view = readOnly(<ReportTemplateDetailPage />, '/ai-insights/templates/new', listHandlers(), '/ai-insights/templates/new');

    expect(await screen.findByTestId('template-readonly-notice')).toHaveTextContent(TEMPLATES_NOTICE);
    expect(screen.queryByLabelText('이름')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '만들기' })).not.toBeInTheDocument();

    await view.user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await waitFor(() => expect(view.location()).toBe('/ai-insights/reports?tab=templates'));
  });
});

describe('쓰기 권한 있는 사용자 (WD-133 대조군)', () => {
  it('작업 목록에 쓰기 버튼이 보이고 조회 전용 안내는 없다', async () => {
    withWrite(<AiInsightJobsPage />, '/ai-insights/jobs', [jobsList([createJob({ id: 1, name: '잡 1', enabled: true })])]);

    expect(await screen.findByRole('button', { name: '새 스마트 작업' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '잡 1 복제' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '잡 1 지금 실행' })).toBeInTheDocument();
    expect(screen.getByRole('switch')).toBeEnabled();
    expect(screen.queryByTestId('jobs-readonly-notice')).not.toBeInTheDocument();
  });

  it('작업 상세에 쓰기 버튼이 보이고 끄기 버튼·조회 전용 안내는 없다', async () => {
    withWrite(
      <ProactiveJobDetailPage />,
      '/ai-insights/jobs/1',
      jobDetailHandlers(1),
      '/ai-insights/jobs/:id',
    );

    expect(await screen.findByRole('heading', { name: '매일 현황 리포트' })).toBeInTheDocument();
    for (const name of ['복제', '지금 실행', '편집', '삭제']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    // 쓰기 권한자는 헤더의 끄기 버튼 대신 편집·스위치로 다룬다(WD-192 끄기 버튼은 쓰기 권한 없는 작성자 전용)
    expect(screen.queryByRole('button', { name: '끄기' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('job-readonly-notice')).not.toBeInTheDocument();
  });

  it('양식 탭·상세에 쓰기 버튼이 보이고 조회 전용 안내는 없다', async () => {
    const template = createTemplate({ id: 2, name: '주간 통계 리포트', builtin: false });
    const handlers = [
      http.get(PROACTIVE + '/templates/2', () => HttpResponse.json(template)),
      http.get(PROACTIVE + '/templates', () => HttpResponse.json([template])),
      http.get(PROACTIVE + '/jobs', () => HttpResponse.json([])),
    ];
    const list = withWrite(<ReportsPage />, '/ai-insights/reports?tab=templates', handlers);
    expect(await screen.findByRole('button', { name: '새 리포트 양식' })).toBeInTheDocument();
    expect(screen.queryByTestId('templates-readonly-notice')).not.toBeInTheDocument();
    list.unmount();

    withWrite(<ReportTemplateDetailPage />, '/ai-insights/templates/2', handlers, '/ai-insights/templates/:id');
    expect(await screen.findByRole('heading', { name: '주간 통계 리포트' })).toBeInTheDocument();
    for (const name of ['복제', '편집', '삭제']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    expect(screen.queryByTestId('template-readonly-notice')).not.toBeInTheDocument();
  });
});
