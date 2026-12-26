/**
 * 작업 상세 화면(ProactiveJobDetailPage) 시험 — E2E job-detail·job-detail-invalid-id·job-run-already-running·
 * job-cron-display·job-anomaly-idle·job-next-execute·job-timestamp-timezone·detail-section-heading 중 상세 화면 부분에서
 * happy-dom 으로 판정되는 검증을 옮겼다(WD-1438). 포커스 이동·기하(뷰포트 폭)·실제 새 탭/뒤로 가기 기록 같은 검증은 E2E 에 판정 태그로 남아 있다.
 * 실제 API 모듈·MSW 를 쓰므로 요청 본문·횟수를 그대로 본다.
 * 시험 환경의 시간대는 Asia/Seoul(vitest.config.ts) 이다 — 작업 시간대가 브라우저와 다른 값(뉴욕·시드니)인 작업으로 「브라우저 시간으로 찍는」 결함을 잡는다.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { Link, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { useGuardedNavigate } from '@/hooks/useGuardedNavigate';
import { installPopstateGuardInterceptor, resetGuardRegistryForTest } from '@/lib/unsaved-changes-guard-registry';
import { captureRequests, expectNoRequest, findGuardDialog, findToast, sleep } from '@/test/screenAssertions';
import { pressTab, tapKey } from '@/test/tabPress';

import {
  createAnomalyEvent,
  createJob,
  createJobExecution,
  createTemplate,
  createTemplates,
  createTemplateSection,
} from '../../../e2e/factories/ai-insight.factory';
import { createCronPreview } from '../../../e2e/factories/cron-preview.factory';
import { createDataset } from '../../../e2e/factories/dataset.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { createGate } from '../admin/adminShared.test-helpers';
import {
  API,
  createButton,
  expectTabSelected,
  generateFailsHandler,
  goBack,
  holdRequest,
  jobDetailHandlers,
  modeRadio,
  moveTo,
  nameBox,
  newJobHandlers,
  pressTabInOneRender,
  PROACTIVE,
  promptBox,
  renderAiInsight,
  renderNewJob,
  stubBrowserApis,
} from './aiInsightsTest.test-helpers';
import ProactiveJobDetailPage from './ProactiveJobDetailPage';

const ROUTE = '/ai-insights/jobs/:id';

/** 작업 이름 중복 409 응답 */
const duplicate = () => HttpResponse.json({ code: 'DUPLICATE_NAME', message: '이미 사용 중인 이름입니다.' }, { status: 409 });

/** 이상 탐지 이력 2건 — E2E setupJobDetailMocks 와 같다 */
const ANOMALY_EVENTS = [
  createAnomalyEvent(),
  createAnomalyEvent({
    id: 2,
    metricName: '데이터셋 수',
    currentValue: 150,
    mean: 100,
    deviation: 3.2,
    detectedAt: '2026-04-06T09:15:00',
  }),
];

/**
 * 작업 상세를 연다 — 작업 1 의 조회·이상 탐지 이력·양식·데이터셋·cron 미리보기를 기본으로 깔고, 시험 핸들러가 앞선다.
 * @param opts.job 작업 본문(기본 createJob({ id: 1 }))
 * @param opts.executions 실행 이력(기본 빈 목록)
 */
function renderDetail(opts: { job?: ReturnType<typeof createJob>; executions?: unknown[]; path?: string; handlers?: RequestHandler[] } = {}) {
  const { job = createJob({ id: 1 }), executions = [], path = '/ai-insights/jobs/1', handlers = [] } = opts;
  return renderAiInsight(<ProactiveJobDetailPage />, {
    path,
    route: ROUTE,
    handlers: [
      ...handlers,
      http.get(PROACTIVE + '/jobs/' + job.id + '/anomaly-events', () => HttpResponse.json(ANOMALY_EVENTS)),
      http.get(PROACTIVE + '/jobs/cron-preview', () => HttpResponse.json(createCronPreview())),
      http.get(API + '/users', () => HttpResponse.json(createPageResponse([]))),
      ...jobDetailHandlers(job.id, { job, executions }),
    ],
  });
}

/** 이상 탐지가 켜진 작업 config */
const anomalyConfig = (metrics: unknown[]) => ({
  anomaly: { enabled: true, metrics, sensitivity: 'medium', cooldownMinutes: 30 },
  channels: [{ type: 'CHAT', recipientEmails: [], recipientUserIds: [] }],
});
const SYSTEM_METRIC = { id: 'm1', name: '데이터셋 수', source: 'system', metricKey: 'dataset_count', pollingInterval: 300 };

stubBrowserApis();

/** 브라우저 앞으로 — popstate 로 라우터가 이동한다(뒤로는 공용 goBack) */
const goForward = () => act(async () => { window.history.forward(); });

/** 이메일 채널의 외부 이메일 입력 칸 */
const emailBox = () => screen.findByPlaceholderText('이메일 입력 후 Enter');

/** 머리(header) 안의 뱃지 글자들 */
const headerBadges = () => Array.from(document.querySelector('header')!.querySelectorAll('[data-slot="badge"]')).map((b) => b.textContent);

describe('작업 상세 — 비숫자·공백·0 ID (#545·WD-568)', () => {
  it.each(['abc', '%20', '0'])('jobId "%s" 는 「작업을 찾을 수 없습니다」 화면이고 어떤 작업 API 도 부르지 않으며 「목록으로 돌아가기」가 목록으로 보낸다', async (rawId) => {
    const jobApi = captureRequests('get', '/proactive/jobs/*');
    const { user, location } = renderAiInsight(<ProactiveJobDetailPage />, {
      path: '/ai-insights/jobs/' + rawId,
      route: ROUTE,
      handlers: [
        jobApi.handler,
        // 화면이 id 와 무관하게 부르는 조회(양식 목록·데이터셋 목록)
        http.get(PROACTIVE + '/templates', () => HttpResponse.json(createTemplates())),
        http.get(API + '/datasets', () => HttpResponse.json(createPageResponse([]))),
      ],
    });

    expect(await screen.findByRole('heading', { name: '작업을 찾을 수 없습니다' })).toBeInTheDocument();
    expect(screen.getByText('요청하신 작업이 존재하지 않거나 삭제되었습니다.')).toBeInTheDocument();
    // 유령 상세 화면의 위험 버튼이 없다
    expect(screen.queryByRole('button', { name: '삭제' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '지금 실행' })).not.toBeInTheDocument();
    await expectNoRequest(jobApi.calls);

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    expect(location()).toBe('/ai-insights/jobs');
  });
});

describe('작업 상세 — 읽기 화면', () => {
  it('작업명·활성 뱃지·탭·실행 주기·양식 이름을 보인다', async () => {
    renderDetail();

    expect(await screen.findByRole('heading', { name: '매일 현황 리포트' })).toBeInTheDocument();
    expect(headerBadges()).toContain('활성');
    expect(screen.getByRole('tab', { name: '개요' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '실행 이력' })).toBeInTheDocument();
    expect(screen.getByText('매일 오전 9시')).toBeInTheDocument();
    expect(screen.getByText('기본 리포트 템플릿')).toBeInTheDocument();
  });

  it('비활성 작업은 머리에 「비활성」 뱃지가 보인다', async () => {
    renderDetail({ job: createJob({ id: 1, enabled: false, name: '비활성 작업' }) });

    await screen.findByRole('heading', { name: '비활성 작업' });
    expect(headerBadges()).toContain('비활성');
    expect(headerBadges()).not.toContain('활성');
  });

  it('「목록으로」는 변경이 없으면 확인 없이 작업 목록으로 간다(#59)', async () => {
    const { user, location } = renderDetail();
    await screen.findByRole('heading', { name: '매일 현황 리포트' });
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '목록으로' }));

    expect(location()).toBe('/ai-insights/jobs');
    // location() 은 렌더 전에 바뀐다(WD-1659) — 이 시험은 상세 경로만 올려 목록 주소엔 그릴 화면이 없다.
    // 새 화면 요소 대신 옛 화면의 제목이 사라질 때까지(= 이동 뒤 렌더가 끝날 때까지) 기다린 뒤 부재를 본다 (WD-1663)
    await waitFor(() => expect(screen.queryByRole('heading', { name: '매일 현황 리포트' })).not.toBeInTheDocument());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('트리거가 이상 탐지인 작업은 개요에 「이상 탐지」 뱃지가 보인다', async () => {
    renderDetail({ job: createJob({ id: 1, triggerType: 'ANOMALY', name: '이상 탐지 작업' }) });

    await screen.findByRole('heading', { name: '이상 탐지 작업' });
    const badges = Array.from(document.querySelectorAll('[data-slot="badge"]')).map((b) => b.textContent);
    expect(badges).toContain('이상 탐지');
  });

  // ?tab= 보정 (WD-871)
  it.each(['?tab=zzz', '?tab='])('기존 작업에서 %s 이면 「개요」가 선택되고 실행 이력 표는 없다', async (query) => {
    renderDetail({ path: '/ai-insights/jobs/1' + query });

    expect(await screen.findByRole('tab', { name: '개요' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('heading', { name: '분석 프롬프트' })).toBeInTheDocument();
    expect(screen.getByText('오늘의 데이터 현황을 분석하고 인사이트를 제공해주세요.')).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: '실행 시간' })).not.toBeInTheDocument();
  });
});

describe('작업 상세 — 개요 탭 마지막 실행·섹션 제목', () => {
  // 폴링 시험이 켠 가짜 타이머를 되돌린다
  afterEach(() => vi.useRealTimers());

  const lastStatus = () => screen.getByText('마지막 실행 상태').parentElement as HTMLElement;

  it('마지막 실행이 실패면 「실패」 뱃지와 오류 문구가 보인다', async () => {
    renderDetail({
      job: createJob({ id: 1, lastExecution: createJobExecution({ id: 10, jobId: 1, status: 'FAILED', errorMessage: '파이프라인 연결 오류' }) }),
    });

    expect(await screen.findByText('마지막 실행 상태')).toBeInTheDocument();
    expect(within(lastStatus()).getByText('실패')).toBeInTheDocument();
    // 같은 오류 문구가 헤더 아래 실행 상태 줄(job-execution-reason)에도 나오므로 카드 영역으로 범위를 좁힌다(WD-1550) —
    // 이 시험은 카드(마지막 실행 상태)가 「실패」 뱃지와 사유를 보여 주는지 검증하는 자리다.
    expect(within(lastStatus()).getByText('파이프라인 연결 오류')).toBeInTheDocument();
  });

  it('의도된 건너뜀은 빨간 「실패」가 아닌 중립 「건너뜀」과 중립 사유로 보인다 (WD-191)', async () => {
    const reason = '작업 주인에게 스마트 작업 권한이 없어 실행하지 않았습니다';
    renderDetail({
      job: createJob({ id: 1, lastExecution: createJobExecution({ id: 10, jobId: 1, status: 'FAILED', errorMessage: reason }) }),
    });

    await screen.findByText('마지막 실행 상태');
    expect(lastStatus().querySelector('[data-slot="badge"]')).toHaveTextContent(/^건너뜀$/);
    const reasonText = within(lastStatus()).getByTestId('last-execution-reason');
    expect(reasonText).toHaveTextContent(reason);
    expect(reasonText.className).not.toMatch(/text-destructive/);
  });

  it('실행 중이던 최근 실행은 5초 간격으로 다시 읽어 끝난 결과(실패)로 바뀐다 (WD-134)', async () => {
    const running = createJob({ id: 1, lastExecution: createJobExecution({ id: 10, jobId: 1, status: 'RUNNING', completedAt: null }) });
    const failed = createJob({ id: 1, lastExecution: createJobExecution({ id: 10, jobId: 1, status: 'FAILED', errorMessage: 'AI 설정 없음' }) });
    let jobCalls = 0;
    // 재조회는 setInterval 이라 그것만 가짜로 돌려 5초를 즉시 흘린다(실시간 대기 대신) — 렌더 전에 켜야 폴링 타이머가 가짜로 잡힌다
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    renderDetail({
      job: running,
      handlers: [
        http.get(PROACTIVE + '/jobs/1', () => {
          jobCalls += 1;
          return HttpResponse.json(jobCalls === 1 ? running : failed);
        }),
      ],
    });

    await screen.findByText('마지막 실행 상태');
    expect(lastStatus().querySelector('[data-slot="badge"]')).toHaveTextContent('실행중');

    // 5초 간격 재조회 — 끝난 결과(실패와 오류 문구)로 바뀐다
    await act(async () => {
      vi.advanceTimersByTime(5_500);
    });
    await waitFor(() => expect(lastStatus().querySelector('[data-slot="badge"]')).toHaveTextContent(/^실패$/));
    expect(within(lastStatus()).getByText('AI 설정 없음')).toBeInTheDocument();
    expect(jobCalls).toBeGreaterThanOrEqual(2);
  });
});

describe('작업 상세 — 실행 이력 탭', () => {
  /** 실행 이력 패널의 행 — 모니터링 탭 패널은 forceMount 라 다른 표의 행도 DOM 에 있어 패널 안으로 좁힌다 */
  const execRows = () => within(screen.getByRole('tabpanel', { name: /실행 이력/ })).queryAllByRole('row');

  const executions = Array.from({ length: 3 }, (_, i) =>
    createJobExecution({ id: i + 1, jobId: 1, status: i === 0 ? 'FAILED' : 'COMPLETED' }),
  );

  it('실행 목록의 열 머리글·행 수·상태 뱃지(첫 행 실패, 나머지 완료)를 보인다', async () => {
    renderDetail({ path: '/ai-insights/jobs/1?tab=executions', executions });

    expect(await screen.findByRole('tab', { name: '실행 이력' })).toHaveAttribute('data-state', 'active');
    expect(await screen.findByRole('columnheader', { name: '실행 시간' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: '상태' })).toBeInTheDocument();
    // 머리글 1 + 데이터 3
    await waitFor(() => expect(execRows()).toHaveLength(4));
    expect(within(execRows()[1]).getByText('실패')).toBeInTheDocument();
    const completed = Array.from(document.querySelectorAll('[data-slot="badge"]')).filter((b) => b.textContent === '완료');
    expect(completed).toHaveLength(2);
  });

  it('의도된 건너뜀 행은 「실패」가 아닌 「건너뜀」 뱃지로 보이고 진짜 실패는 그대로다 (WD-191)', async () => {
    renderDetail({
      path: '/ai-insights/jobs/1?tab=executions',
      executions: [
        createJobExecution({ id: 21, jobId: 1, status: 'FAILED', errorMessage: '워크스페이스가 정지되어 실행하지 않았습니다' }),
        createJobExecution({
          id: 22,
          jobId: 1,
          status: 'FAILED',
          errorMessage: 'AI API 키 또는 OAuth 토큰이 설정되지 않았습니다. 관리자 설정에서 등록하세요.',
          startedAt: '2024-01-01T08:00:00Z',
        }),
      ],
    });

    await waitFor(() => expect(execRows()).toHaveLength(3));
    const data = execRows();
    expect(data[1]).toHaveTextContent('건너뜀');
    expect(data[1]).not.toHaveTextContent('실패');
    expect(data[2]).toHaveTextContent('실패');
  });

  it('행을 누르면 실행 상세로 이동하고 시작 시각 링크는 실행 상세 주소를 href 로 가진다', async () => {
    const { user, location } = renderDetail({
      path: '/ai-insights/jobs/1?tab=executions',
      executions: [createJobExecution({ id: 5, jobId: 1, status: 'COMPLETED' })],
    });

    await waitFor(() => expect(execRows()).toHaveLength(2));
    const dataRow = execRows()[1];
    expect(within(dataRow).getByRole('link')).toHaveAttribute('href', '/ai-insights/jobs/1/executions/5');

    await user.click(dataRow);

    expect(location()).toBe('/ai-insights/jobs/1/executions/5');
  });
});

describe('작업 상세 — 모니터링 탭', () => {
  it('이상 탐지 이력의 머리글·메트릭·현재 값·평균·편차·민감도를 셀 단위로 보인다', async () => {
    const { user } = renderDetail();
    await user.click(await screen.findByRole('tab', { name: /모니터링/ }));
    const panel = within(await screen.findByRole('tabpanel', { name: /모니터링/ }));

    expect(await panel.findByText('최근 이상 탐지')).toBeInTheDocument();
    for (const name of ['메트릭', '현재 값', '평균', '편차(σ)', '민감도']) {
      expect(panel.getByRole('columnheader', { name })).toBeInTheDocument();
    }
    expect(panel.getByRole('cell', { name: '파이프라인 실패율' })).toBeInTheDocument();
    expect(panel.getByRole('cell', { name: '45.50' })).toBeInTheDocument();
    expect(panel.getByRole('cell', { name: '12.30' })).toBeInTheDocument();
    expect(panel.getByText('+6.38σ')).toBeInTheDocument();
    expect(panel.getByText('+3.20σ')).toBeInTheDocument();
    // sensitivity 'medium' → 「보통」 (두 행 모두)
    expect(panel.getAllByRole('cell', { name: '보통' })).toHaveLength(2);
    expect(panel.getByRole('cell', { name: '데이터셋 수' })).toBeInTheDocument();
    expect(panel.getByRole('cell', { name: '150.00' })).toBeInTheDocument();
    expect(panel.getByRole('cell', { name: '100.00' })).toBeInTheDocument();
  });

  it('메트릭이 0개인 이상 탐지 작업은 「활성」 대신 「미동작」과 원인 안내를 보인다 (#362)', async () => {
    renderDetail({
      job: createJob({ id: 1, name: 'ZZ-이상탐지-작업', triggerType: 'ANOMALY', config: anomalyConfig([]) }),
      path: '/ai-insights/jobs/1?tab=monitoring',
    });

    expect(await screen.findByTestId('anomaly-idle-badge')).toHaveTextContent('미동작');
    expect(screen.getByTestId('anomaly-idle-hint')).toHaveTextContent('실행되지 않습니다');
    const panel = screen.getByRole('tabpanel', { name: /모니터링/ });
    const badges = Array.from(panel.querySelectorAll('[data-slot="badge"]')).map((b) => b.textContent);
    expect(badges).not.toContain('활성');
  });

  it('메트릭이 하나라도 있으면 경고 없이 「활성」과 메트릭 이름을 보인다 (#362)', async () => {
    renderDetail({
      job: createJob({ id: 1, name: 'ZZ-이상탐지-작업', triggerType: 'ANOMALY', config: anomalyConfig([SYSTEM_METRIC]) }),
      path: '/ai-insights/jobs/1?tab=monitoring',
    });

    const panel = within(await screen.findByRole('tabpanel', { name: /모니터링/ }));
    expect(await panel.findByText('데이터셋 수', { selector: 'p, span, div' })).toBeInTheDocument();
    expect(screen.queryByTestId('anomaly-idle-badge')).not.toBeInTheDocument();
    expect(screen.queryByTestId('anomaly-idle-hint')).not.toBeInTheDocument();
    const badges = Array.from(screen.getByRole('tabpanel', { name: /모니터링/ }).querySelectorAll('[data-slot="badge"]')).map((b) => b.textContent);
    expect(badges).toContain('활성');
  });

  it('이상 탐지가 꺼져 있으면 메트릭이 없어도 경고하지 않고 「비활성」이다 (#362)', async () => {
    renderDetail({
      job: createJob({
        id: 1,
        name: 'ZZ-이상탐지-작업',
        triggerType: 'ANOMALY',
        config: { anomaly: { enabled: false, metrics: [], sensitivity: 'medium', cooldownMinutes: 30 } },
      }),
      path: '/ai-insights/jobs/1?tab=monitoring',
    });

    const panel = await screen.findByRole('tabpanel', { name: /모니터링/ });
    await waitFor(() => {
      const badges = Array.from(panel.querySelectorAll('[data-slot="badge"]')).map((b) => b.textContent);
      expect(badges).toContain('비활성');
    });
    expect(screen.queryByTestId('anomaly-idle-badge')).not.toBeInTheDocument();
  });
});

describe('작업 상세 — 실행 주기·다음 실행 표기', () => {
  const section = () => screen.getByRole('heading', { name: '실행 주기' }).parentElement as HTMLElement;

  it('이상 탐지로 보존된 cron 은 스케줄처럼 보이지 않고 「주기 없음」이며 남은 다음 실행도 숨긴다 (WD-993)', async () => {
    renderDetail({
      job: createJob({ id: 1, triggerType: 'ANOMALY', cronExpression: '0 9 * * *', nextExecuteAt: '2099-01-01T09:00:00' }),
    });

    await screen.findByRole('heading', { name: '실행 주기' });
    expect(section()).toHaveTextContent('주기 없음');
    expect(section()).not.toHaveTextContent('매일 오전 9시');
    expect(section()).not.toHaveTextContent('2099');
    expect(screen.queryByTestId('schedule-unregistered')).not.toBeInTheDocument();
  });

  it('정기 실행 작업은 스케줄 라벨과 다음 실행 시각이 그대로 보인다 (WD-993 대조)', async () => {
    renderDetail({
      job: createJob({ id: 1, triggerType: 'SCHEDULE', cronExpression: '0 9 * * *', nextExecuteAt: '2099-01-01T09:00:00' }),
    });

    await screen.findByRole('heading', { name: '실행 주기' });
    expect(section()).toHaveTextContent('매일 오전 9시');
    expect(section()).toHaveTextContent('2099');
    expect(screen.queryByTestId('schedule-unregistered')).not.toBeInTheDocument();
  });

  it('활성 + cron 이 있는데 다음 실행이 없으면 상세에서도 「미등록」으로 경고한다 (#354)', async () => {
    renderDetail({ job: createJob({ id: 1, enabled: true, triggerType: 'SCHEDULE', cronExpression: '0 9 * * *', nextExecuteAt: null }) });

    expect(await screen.findByTestId('schedule-unregistered')).toHaveTextContent('미등록');
  });

  it('nextExecuteAt 이 비어 있는 이상 탐지 작업은 미등록 경고를 띄우지 않는다 (#354·WD-993)', async () => {
    renderDetail({ job: createJob({ id: 1, enabled: true, triggerType: 'ANOMALY', cronExpression: '0 9 * * *', nextExecuteAt: null }) });

    await screen.findByRole('heading', { name: '실행 주기' });
    expect(screen.queryByTestId('schedule-unregistered')).not.toBeInTheDocument();
    expect(section()).toHaveTextContent('주기 없음');
    expect(section()).not.toHaveTextContent('2099');
  });

  // 꺼진 작업·주기 빈 작업은 남은 nextExecuteAt 이 있어도 발화하지 않는다 — 목록과 같이 상세도 '-' (WD-1320)
  it.each([
    ['비활성 작업', { enabled: false, cronExpression: '19 2 * * *' }],
    ['주기가 빈 켜진 작업', { enabled: true, cronExpression: '' }],
  ])('%s 은 상세 「다음 실행」도 "-" 이고 미등록 경고가 없다 (WD-1320)', async (_name, overrides) => {
    renderDetail({
      job: createJob({ id: 1, triggerType: 'SCHEDULE', timezone: 'Asia/Seoul', nextExecuteAt: '2026-12-09T02:19:00', ...overrides }),
    });

    await screen.findByRole('heading', { name: '실행 주기' });
    expect((screen.getByText('다음 실행', { exact: true }).parentElement as HTMLElement).textContent).toMatch(/다음 실행\s*-$/);
    expect(screen.queryByTestId('schedule-unregistered')).not.toBeInTheDocument();
  });

  // 서버 시각은 타임존 표기 없는 UTC 벽시계다 — 작업 시간대(브라우저 KST 와 다른 뉴욕)의 시각과 약어로 보여야 한다 (WD-1077)
  it('뉴욕 작업(겨울)의 다음 실행은 「09:00 EST」로 보이고 브라우저 시각(KST)이 아니다 (WD-1077)', async () => {
    renderDetail({
      job: createJob({
        id: 1,
        triggerType: 'SCHEDULE',
        cronExpression: '0 9 * * *',
        timezone: 'America/New_York',
        nextExecuteAt: '2099-01-15T14:00:00',
      }),
    });

    await screen.findByRole('heading', { name: '실행 주기' });
    const card = screen.getByText('다음 실행', { exact: true }).parentElement as HTMLElement;
    expect(card).toHaveTextContent('09:00 EST');
    expect(card).not.toHaveTextContent('23:00');
  });

  it('서울 작업의 다음 실행은 「09:00 KST」로 보인다 (WD-1077)', async () => {
    renderDetail({
      job: createJob({ id: 1, triggerType: 'SCHEDULE', timezone: 'Asia/Seoul', nextExecuteAt: '2099-01-15T00:00:00' }),
    });

    await screen.findByRole('heading', { name: '실행 주기' });
    expect(screen.getByText('다음 실행', { exact: true }).parentElement).toHaveTextContent('09:00 KST');
  });
});

describe('작업 상세 — 시각의 시간대 (#349·WD-1097·WD-1101)', () => {
  const lastRunValue = () => screen.getByText('마지막 실행', { exact: true }).nextElementSibling as HTMLElement;
  // 서버 시각 16:39:05 UTC = 뉴욕 11:39 EST = 서울 다음 날 01:39
  const AT = '2026-11-24T16:39:05';

  it('마지막 실행은 작업 시간대(뉴욕) 날짜·시각·약어로 보이고 브라우저 시간(KST)이 아니다', async () => {
    renderDetail({
      job: createJob({ id: 1, lastExecutedAt: AT, nextExecuteAt: '2026-11-25T14:00:00', timezone: 'America/New_York', cronExpression: '0 9 * * *' }),
    });

    await screen.findByText('마지막 실행', { exact: true });
    expect(lastRunValue()).toHaveTextContent(/2026-11-24.*11:39 EST$/);
    expect(lastRunValue()).not.toHaveTextContent('01:39');
  });

  it('작업 시간대가 UTC+9 처럼 Intl 이 거부하는 값이어도 상세가 깨지지 않고 브라우저 시간대로 대신 보인다', async () => {
    renderDetail({ job: createJob({ id: 1, lastExecutedAt: AT, timezone: 'UTC+9', cronExpression: '0 9 * * *' }) });

    await screen.findByText('마지막 실행', { exact: true });
    // 시험 환경의 브라우저 시간대는 Asia/Seoul 이다
    expect(lastRunValue()).toHaveTextContent(/2026-11-25.*01:39 KST$/);
  });

  it('생성일과 실행 이력 시작 시각은 작업 시간대+약어로 보인다 (뉴욕)', async () => {
    const { user } = renderDetail({
      job: createJob({ id: 1, createdAt: AT, timezone: 'America/New_York' }),
      executions: [createJobExecution({ id: 5, jobId: 1, startedAt: AT, completedAt: '2026-11-24T16:40:05' })],
    });

    await screen.findByText('생성일', { exact: true });
    expect(screen.getByText('생성일', { exact: true }).nextElementSibling).toHaveTextContent('2026-11-24 (화) 11:39 EST');

    await user.click(screen.getByRole('tab', { name: '실행 이력' }));
    const rows = () => within(screen.getByRole('tabpanel', { name: /실행 이력/ })).queryAllByRole('row');
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows()[1]).toHaveTextContent('2026-11-24 (화) 11:39 EST');
    expect(rows()[1]).toHaveTextContent(/11:39 EST\s*\(/);
  });

  it('서울 작업의 생성일은 「2026-11-25 (수) 01:39 KST」 형식이다 (WD-1523)', async () => {
    renderDetail({ job: createJob({ id: 1, createdAt: AT, timezone: 'Asia/Seoul' }) });

    await screen.findByText('생성일', { exact: true });
    expect(screen.getByText('생성일', { exact: true }).nextElementSibling).toHaveTextContent('2026-11-25 (수) 01:39 KST');
  });
});

/** 편집 모드로 들어간다 */
async function enterEdit(user: ReturnType<typeof renderDetail>['user']) {
  await user.click(await screen.findByRole('button', { name: '편집' }));
  return screen.findByRole('textbox', { name: '작업 이름' });
}

describe('작업 상세 — 삭제·지금 실행·복제 요청', () => {
  it('삭제 확인 대화에서 「삭제」를 누르면 DELETE 가 한 번 나가고 작업 목록으로 간다', async () => {
    const del = captureRequests('delete', '/proactive/jobs/1');
    const { user, location } = renderDetail({ handlers: [del.handler] });

    await user.click(await screen.findByRole('button', { name: '삭제' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));

    await waitFor(() => expect(del.calls).toHaveLength(1));
    await waitFor(() => expect(location()).toBe('/ai-insights/jobs'));
  });

  it('실행 요청 중에는 aria-disabled 로만 잠기고 다시 눌러도 요청은 한 번이다 (WD-1979)', async () => {
    // 응답을 붙잡아 진행 중 상태를 본다 — disabled 로 잠그면 누른 버튼의 초점이 body 로 떨어진다
    const gate = createGate();
    const run = captureRequests('post', '/proactive/jobs/1/execute', async () => {
      await gate.promise;
      return new HttpResponse(null, { status: 202 });
    });
    const { user } = renderDetail({ handlers: [run.handler] });

    const button = await screen.findByRole('button', { name: '지금 실행' });
    await user.click(button);
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));
    expect(button).not.toHaveAttribute('disabled');
    // POST 앞에 기준 실행을 읽는 GET 이 먼저 나가므로 POST 가 닿은 뒤에 다시 누른다(WD-2009)
    await waitFor(() => expect(run.calls).toHaveLength(1));

    fireEvent.click(button);
    await sleep(100);
    expect(run.calls).toHaveLength(1);

    gate.release();
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'));
  });

  it('「지금 실행」은 실행 POST 를 한 번 보낸다', async () => {
    const run = captureRequests('post', '/proactive/jobs/1/execute', () => new HttpResponse(null, { status: 202 }));
    const { user } = renderDetail({ handlers: [run.handler] });

    await user.click(await screen.findByRole('button', { name: '지금 실행' }));

    await waitFor(() => expect(run.calls).toHaveLength(1));
  });

  it('이미 실행 중이면 서버 안내를 토스트로 보이고 「실행 이력」 바로가기가 실행 이력 탭으로 보낸다 (WD-368)', async () => {
    const message = '이미 실행 중인 작업입니다. 끝나면 실행 이력에서 결과를 확인하세요';
    const run = captureRequests('post', '/proactive/jobs/1/execute', () =>
      HttpResponse.json({ status: 409, error: 'Conflict', code: 'PROACTIVE_JOB_ALREADY_RUNNING', message }, { status: 409 }),
    );
    const { user, location } = renderDetail({ handlers: [run.handler] });

    await user.click(await screen.findByRole('button', { name: '지금 실행' }));
    await findToast(message);
    expect(screen.queryByText(/Job이 이미 실행 중/)).not.toBeInTheDocument();

    await user.click(within(await findToast(/.+/)).getByRole('button', { name: '실행 이력' }));
    expect(location()).toBe('/ai-insights/jobs/1?tab=executions');
  });

  it('복제는 이름에 「(복사본)」을 붙인 꺼진 작업을 POST 하고 안내 토스트와 함께 복사본 상세(편집 모드)로 간다', async () => {
    const copy = createJob({ id: 99, name: '매일 현황 리포트 (복사본)', enabled: false });
    const clone = captureRequests('post', '/proactive/jobs', () => HttpResponse.json(copy));
    const { user, location } = renderDetail({ handlers: [clone.handler, ...jobDetailHandlers(99, { job: copy })] });

    await user.click(await screen.findByRole('button', { name: '복제' }));

    await waitFor(() => expect(clone.calls).toHaveLength(1));
    // 복사본은 늘 비활성으로 만든다(WD-300) — 기본값(활성)이면 원본과 같은 수신자에게 두 번 예약된다
    expect(clone.calls[0].body).toMatchObject({ name: '매일 현황 리포트 (복사본)', enabled: false });
    await findToast('"매일 현황 리포트 (복사본)" 작업을 꺼진 상태로 복제했습니다. 확인한 뒤 작업 목록에서 켜세요.');
    await waitFor(() => expect(location()).toMatch(/^\/ai-insights\/jobs\/99/));
    // 서버가 돌려준 꺼진 복사본이 머리에 「비활성」으로 보인다
    await waitFor(() => expect(headerBadges()).toContain('비활성'));
  });

  // WD-430: 200자 이름은 「 (복사본)」을 붙이면 한도를 넘어 「작업 이름은 200자 이내」로 실패했다
  it('이름이 200자인 작업을 복제하면 원래 이름을 잘라 200자 안의 「(복사본)」 이름으로 보낸다', async () => {
    const longName = '나'.repeat(200);
    const clonedName = '나'.repeat(194) + ' (복사본)';
    const copy = createJob({ id: 98, name: clonedName, enabled: false });
    const clone = captureRequests('post', '/proactive/jobs', () => HttpResponse.json(copy));
    const { user } = renderDetail({
      job: createJob({ id: 1, name: longName }),
      handlers: [clone.handler, ...jobDetailHandlers(98, { job: copy })],
    });

    await user.click(await screen.findByRole('button', { name: '복제' }));

    await waitFor(() => expect(clone.calls).toHaveLength(1));
    const body = clone.calls[0].body as { name: string };
    expect(body).toMatchObject({ name: clonedName, enabled: false });
    expect(Array.from(body.name)).toHaveLength(200);
  });
});

// 주기 없는 작업 복제 안내 (WD-1026) — cron 없이 POST 하면 서버가 400 으로 거절하므로 요청 전에 막고 편집으로 안내한다
describe('작업 상세 — 주기 없는 작업 복제 안내 (WD-1026)', () => {
  const BLOCKED_MESSAGE = '실행 주기가 없어 복제할 수 없습니다. 편집에서 실행 주기를 정해 저장한 뒤 복제하세요.';

  function renderSource(overrides: Parameters<typeof createJob>[0], path = '/ai-insights/jobs/1') {
    const clone = captureRequests('post', '/proactive/jobs', () => HttpResponse.json(createJob({ id: 99, name: '복사본', enabled: false })));
    const view = renderDetail({
      job: createJob({ id: 1, ...overrides }),
      path,
      handlers: [clone.handler, ...jobDetailHandlers(99)],
    });
    return { ...view, clone };
  }

  it('주기 없는 BOTH 작업을 복제하면 요청 없이 이유를 알리고 토스트 「편집」으로 편집 모드가 된다', async () => {
    const { user, clone } = renderSource({ cronExpression: null, triggerType: 'BOTH' });

    await user.click(await screen.findByRole('button', { name: '복제' }));

    await findToast(BLOCKED_MESSAGE);
    // 아직 편집 모드가 아니다
    expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument();
    await user.click(within(await findToast(/.+/)).getByRole('button', { name: '편집' }));
    expect(await screen.findByRole('button', { name: '저장' })).toBeInTheDocument();
    await expectNoRequest(clone.calls);
  });

  it.each([
    ['cron 이 공백뿐인 BOTH 작업', { cronExpression: '   ', triggerType: 'BOTH' as const }],
    ['triggerType 없는 작업(서버 기본 SCHEDULE)', { cronExpression: null, triggerType: undefined }],
  ])('%s 도 복제를 막고 요청을 보내지 않는다', async (_name, overrides) => {
    const { user, clone } = renderSource(overrides);

    await user.click(await screen.findByRole('button', { name: '복제' }));

    await findToast(BLOCKED_MESSAGE);
    await expectNoRequest(clone.calls);
  });

  it('복제를 두 번 눌러도 막힘 토스트는 하나만 보인다', async () => {
    const { user } = renderSource({ cronExpression: null, triggerType: 'BOTH' });

    const button = await screen.findByRole('button', { name: '복제' });
    await user.click(button);
    await user.click(button);

    await findToast(BLOCKED_MESSAGE);
    expect(screen.getAllByText(BLOCKED_MESSAGE)).toHaveLength(1);
  });

  it('실행 이력 탭에서 토스트 「편집」을 누르면 개요 탭으로 옮겨 편집 모드가 된다', async () => {
    const { user, location } = renderSource({ cronExpression: null, triggerType: 'BOTH' }, '/ai-insights/jobs/1?tab=executions');

    await user.click(await screen.findByRole('button', { name: '복제' }));
    await findToast(BLOCKED_MESSAGE);
    await user.click(within(await findToast(/.+/)).getByRole('button', { name: '편집' }));

    await waitFor(() => expect(location()).toMatch(/tab=overview/));
    expect(await screen.findByRole('button', { name: '저장' })).toBeInTheDocument();
  });

  // 화면을 떠나면 주소에 tab 이 없어, 지금 주소와 견주는 탭 처리기를 거치면 「이미 개요」로 보고 아무 일도 하지 않는다 (WD-1768)
  it('실행 이력 탭에서 토스트를 띄우고 화면을 떠난 뒤 「편집」을 누르면 원본 작업의 개요로 돌아간다', async () => {
    const { user, location } = renderSource({ cronExpression: null, triggerType: 'BOTH' }, '/ai-insights/jobs/1?tab=executions');
    await user.click(await screen.findByRole('button', { name: '복제' }));
    await findToast(BLOCKED_MESSAGE);

    // 상세 경로 밖(목록)으로 이동 — 페이지는 내려가고 토스트는 남는다
    await act(async () => {
      window.history.pushState({}, '', '/ai-insights/jobs');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(screen.queryByRole('heading', { name: '매일 현황 리포트' })).not.toBeInTheDocument());

    await user.click(within(await findToast(/.+/)).getByRole('button', { name: '편집' }));

    await waitFor(() => expect(location()).toBe('/ai-insights/jobs/1?tab=overview'));
  });

  it('토스트가 떠 있는 동안 다른 작업으로 옮긴 뒤 「편집」을 누르면 원본 작업이 편집 모드로 열린다', async () => {
    const other = createJob({ id: 2, name: '다른 작업', cronExpression: '0 9 * * *' });
    const clone = captureRequests('post', '/proactive/jobs');
    const { user, location } = renderDetail({
      job: createJob({ id: 1, cronExpression: null, triggerType: 'BOTH' }),
      handlers: [clone.handler, ...jobDetailHandlers(2, { job: other })],
    });
    await user.click(await screen.findByRole('button', { name: '복제' }));
    await findToast(BLOCKED_MESSAGE);

    // 앱 안에서 다른 작업으로 이동(히스토리 push) — 토스트는 남아 있다
    await act(async () => {
      window.history.pushState({}, '', '/ai-insights/jobs/2');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await waitFor(() => expect(location()).toBe('/ai-insights/jobs/2'));
    await screen.findByRole('heading', { name: '다른 작업' });
    expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument();

    await user.click(within(await findToast(/.+/)).getByRole('button', { name: '편집' }));
    await waitFor(() => expect(location()).toMatch(/\/jobs\/1\?tab=overview/));
    expect(await screen.findByRole('button', { name: '저장' })).toBeInTheDocument();
  });

  it('주기 없는 이상 탐지 작업은 막힘 없이 그대로 복제한다', async () => {
    const { user, clone } = renderSource({ cronExpression: null, triggerType: 'ANOMALY' });

    await user.click(await screen.findByRole('button', { name: '복제' }));

    await waitFor(() => expect(clone.calls).toHaveLength(1));
    expect(clone.calls[0].body).toMatchObject({ triggerType: 'ANOMALY' });
    expect(screen.queryByText(BLOCKED_MESSAGE)).not.toBeInTheDocument();
  });
});

describe('작업 상세 — 편집 저장 payload', () => {
  it('리포트 양식을 「기본 (선택 안 함)」으로 되돌리면 templateId null 과 clearTemplate 을 함께 보내고 저장 토스트를 보인다 (WD-136)', async () => {
    const put = captureRequests('put', '/proactive/jobs/1', () => HttpResponse.json({ updatedAt: '2026-12-12T00:00:00' }));
    const { user } = renderDetail({ job: createJob({ id: 1, templateId: 2, templateName: '주간 통계 리포트' }), handlers: [put.handler] });

    await enterEdit(user);
    await user.click(document.getElementById('job-template') as HTMLElement);
    await user.click(await screen.findByRole('option', { name: '기본 (선택 안 함)' }));
    await user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ templateId: null, clearTemplate: true });
    await findToast('작업이 저장되었습니다.');
  });

  it('양식을 고른 채 이름만 바꿔 저장하면 해제 요청을 보내지 않는다 (WD-136)', async () => {
    const put = captureRequests('put', '/proactive/jobs/1', () => HttpResponse.json({ updatedAt: '2026-12-12T00:00:00' }));
    const { user } = renderDetail({ job: createJob({ id: 1, templateId: 2, templateName: '주간 통계 리포트' }), handlers: [put.handler] });

    const name = await enterEdit(user);
    await user.clear(name);
    await user.type(name, '이름만 변경');
    await user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ templateId: 2, clearTemplate: false });
  });

  it('트리거 유형을 이상 탐지로 고르면 설명 문구가 바뀐다', async () => {
    const { user } = renderDetail();
    await enterEdit(user);

    await user.click(document.getElementById('job-trigger-type') as HTMLElement);
    await user.click(await screen.findByRole('option', { name: '이상 탐지 (이벤트 기반)' }));

    expect(await screen.findByText(/이상 탐지 시에만 실행됩니다/)).toBeInTheDocument();
  });

  const emailJob = () => createJob({ id: 1, config: { channels: [{ type: 'EMAIL', recipientUserIds: [], recipientEmails: [] }] } });

  it('외부 이메일 칸에 잘못된 형식을 넣고 Enter 하면 오류 문구가 보이고 태그가 생기지 않는다', async () => {
    const { user } = renderDetail({ job: emailJob() });
    await enterEdit(user);

    const input = await screen.findByPlaceholderText('이메일 입력 후 Enter');
    await user.type(input, 'not-an-email{Enter}');

    expect(await screen.findByText('올바른 이메일 형식이 아닙니다')).toBeInTheDocument();
    expect(Array.from(document.querySelectorAll('[data-slot="badge"]')).some((b) => b.textContent === 'not-an-email')).toBe(false);
  });

  it('올바른 이메일은 Enter 로 태그가 되고 오류 문구는 없다', async () => {
    const { user } = renderDetail({ job: emailJob() });
    await enterEdit(user);

    const input = await screen.findByPlaceholderText('이메일 입력 후 Enter');
    await user.type(input, 'test@example.com{Enter}');

    await waitFor(() =>
      expect(Array.from(document.querySelectorAll('[data-slot="badge"]')).some((b) => b.textContent === 'test@example.com')).toBe(true),
    );
    expect(screen.queryByText('올바른 이메일 형식이 아닙니다')).not.toBeInTheDocument();
  });
});

describe('작업 상세 — 미저장 변경 이탈 가드 (#59·#640)', () => {
  const LEAVE = '저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?';

  it('이름을 바꾸면 「미저장 변경사항」 표시가 뜨고 「목록으로」는 이탈 확인 대화를 연 채 주소를 유지한다', async () => {
    const { user, location } = renderDetail();
    const name = await enterEdit(user);
    await user.clear(name);
    await user.type(name, '수정된 작업명');
    expect(await screen.findByText('미저장 변경사항')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '목록으로' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('heading', { name: '저장하지 않은 변경사항' })).toBeInTheDocument();
    expect(within(dialog).getByText(LEAVE)).toBeInTheDocument();
    expect(location()).toBe('/ai-insights/jobs/1');
  });

  it('대화에서 「취소」를 누르면 머무르고 입력값과 미저장 표시가 남는다', async () => {
    const { user, location } = renderDetail();
    const name = await enterEdit(user);
    await user.clear(name);
    await user.type(name, '수정된 작업명');
    await user.click(screen.getByRole('button', { name: '목록으로' }));

    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(location()).toBe('/ai-insights/jobs/1');
    await waitFor(() => expect(screen.getByRole('textbox', { name: '작업 이름' })).toHaveValue('수정된 작업명'));
    expect(await screen.findByText('미저장 변경사항')).toBeInTheDocument();
  });

  it('대화에서 「이탈」을 누르면 변경을 버리고 목록으로 간다', async () => {
    const { user, location } = renderDetail();
    const name = await enterEdit(user);
    await user.clear(name);
    await user.type(name, '수정된 작업명');
    await user.click(screen.getByRole('button', { name: '목록으로' }));

    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));

    await waitFor(() => expect(location()).toBe('/ai-insights/jobs'));
  });

  it('편집 중 변경 뒤 「취소」 버튼도 이탈 확인 대화를 열고 주소는 그대로다', async () => {
    const { user, location } = renderDetail();
    const name = await enterEdit(user);
    await user.clear(name);
    await user.type(name, '수정된 작업명');

    await user.click(screen.getByRole('button', { name: '취소' }));

    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('heading', { name: '저장하지 않은 변경사항' })).toBeInTheDocument();
    expect(location()).toBe('/ai-insights/jobs/1');
  });

  it('저장에 성공하면 미저장 표시가 사라져 「목록으로」가 확인 없이 이동한다', async () => {
    const put = captureRequests('put', '/proactive/jobs/1', () => HttpResponse.json({ updatedAt: '2026-12-12T00:00:00' }));
    const { user, location } = renderDetail({ handlers: [put.handler] });
    const name = await enterEdit(user);
    await user.clear(name);
    await user.type(name, '수정된 매일 현황 리포트');
    expect(await screen.findByText('미저장 변경사항')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: '목록으로' }));
    await waitFor(() => expect(location()).toBe('/ai-insights/jobs'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 목록 주소엔 그릴 화면이 없어 옛 화면의 「목록으로」 버튼이 사라질 때까지 기다린 뒤 부재를 본다 (WD-1663)
    await waitFor(() => expect(screen.queryByRole('button', { name: '목록으로' })).not.toBeInTheDocument());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  // 사이드바 같은 화면 밖 링크 클릭도 가로채는지(#640) — 가드는 document 클릭 캡처라 링크가 어디 있든 같다.
  // 주의: 실제 앱 셸 사이드바가 아니라 화면 옆 일반 링크로 대체한 가드 로직 확인이다. 사이드바 배선은 E2E job-detail.spec.ts 「이슈 #640」(@flow)이 지킨다.
  function renderWithOutsideLink() {
    return renderAiInsight(
      <>
        <nav>
          <Link to="/analytics/queries">쿼리</Link>
        </nav>
        <Routes>
          <Route path={ROUTE} element={<ProactiveJobDetailPage />} />
        </Routes>
      </>,
      {
        path: '/ai-insights/jobs/1',
        handlers: [
          http.get(PROACTIVE + '/jobs/cron-preview', () => HttpResponse.json(createCronPreview())),
          ...jobDetailHandlers(1),
        ],
      },
    );
  }

  it('화면 밖 링크를 누르면 이탈 확인 대화가 뜨고 「취소」면 이동하지 않고 입력이 남는다 (#640)', async () => {
    const { user, location } = renderWithOutsideLink();
    const name = await enterEdit(user);
    await user.clear(name);
    await user.type(name, 'exp-job-43-unsaved-test');

    await user.click(screen.getByRole('link', { name: '쿼리' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(LEAVE)).toBeInTheDocument();
    expect(location()).toBe('/ai-insights/jobs/1');

    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(location()).toBe('/ai-insights/jobs/1');
    await waitFor(() => expect(screen.getByRole('textbox', { name: '작업 이름' })).toHaveValue('exp-job-43-unsaved-test'));
  });

  it('이탈을 확정하면 링크가 가리키는 주소로 이동한다 (#640)', async () => {
    const { user, location } = renderWithOutsideLink();
    const name = await enterEdit(user);
    await user.clear(name);
    await user.type(name, 'exp-job-43-unsaved-test');
    await user.click(screen.getByRole('link', { name: '쿼리' }));

    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));

    await waitFor(() => expect(location()).toBe('/analytics/queries'));
  });

  it('변경이 없으면 화면 밖 링크가 확인 없이 바로 이동한다 (#640 대조)', async () => {
    const { user, location } = renderWithOutsideLink();
    await enterEdit(user);
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();

    await user.click(screen.getByRole('link', { name: '쿼리' }));

    await waitFor(() => expect(location()).toBe('/analytics/queries'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 이동한 주소엔 그릴 화면이 없어 옛 화면의 「목록으로」 버튼이 사라질 때까지 기다린 뒤 부재를 본다 (WD-1663)
    await waitFor(() => expect(screen.queryByRole('button', { name: '목록으로' })).not.toBeInTheDocument());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

describe('작업 상세 — 편집 모니터링 탭 메트릭', () => {
  const withDatasets: RequestHandler = http.get(API + '/datasets', () =>
    HttpResponse.json(createPageResponse([createDataset({ id: 1, name: '소방 데이터셋', tableName: 'fire_dataset' }), createDataset({ id: 2, name: '통계 데이터셋', tableName: 'stats_dataset' })])),
  );
  const anomalyJob = (metrics: unknown[] = []) => createJob({ id: 1, config: anomalyConfig(metrics) });

  it('커스텀 메트릭 모달에 이름·데이터셋·쿼리를 넣고 추가하면 모달이 닫히고 「데이터셋」 뱃지 행이 생긴다', async () => {
    const { user } = renderDetail({ job: anomalyJob(), handlers: [withDatasets] });
    await enterEdit(user);
    await user.click(screen.getByRole('tab', { name: /모니터링/ }));
    await user.click(await screen.findByRole('button', { name: /커스텀 메트릭/ }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('커스텀 메트릭 추가')).toBeInTheDocument();
    for (const label of ['메트릭 이름', '데이터셋', '집계 쿼리', '폴링 주기 (초)']) {
      expect(within(dialog).getByLabelText(label)).toBeInTheDocument();
    }
    await user.type(within(dialog).getByLabelText('메트릭 이름'), '신규 주문 건수');
    await user.click(within(dialog).getByLabelText('데이터셋'));
    await user.click(await screen.findByRole('option', { name: '소방 데이터셋' }));
    await user.type(within(dialog).getByLabelText('집계 쿼리'), 'SELECT COUNT(*) FROM fire_orders');
    await user.click(within(dialog).getByRole('button', { name: '추가' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByText('신규 주문 건수')).toBeInTheDocument();
    expect(Array.from(document.querySelectorAll('[data-slot="badge"]')).some((b) => b.textContent === '데이터셋')).toBe(true);
  });

  it('시스템 메트릭을 추가하면 「시스템」 뱃지 행이 생기고 같은 메트릭은 목록에서 사라진다', async () => {
    const { user } = renderDetail({ job: anomalyJob() });
    await enterEdit(user);
    await user.click(screen.getByRole('tab', { name: /모니터링/ }));

    await user.click(await screen.findByText('시스템 메트릭 추가'));
    expect(await screen.findByRole('option', { name: '파이프라인 실행 건수' })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: '파이프라인 실패율' }));

    await waitFor(() => expect(Array.from(document.querySelectorAll('[data-slot="badge"]')).some((b) => b.textContent === '시스템')).toBe(true));
    // 중복 방지 — 다시 열면 추가한 메트릭이 목록에 없다
    await user.click(screen.getByText('시스템 메트릭 추가'));
    await screen.findByRole('option', { name: '파이프라인 실행 건수' });
    expect(screen.queryByRole('option', { name: '파이프라인 실패율' })).not.toBeInTheDocument();
  });

  // 회귀(WD-906): type="number" 칸은 1e 같은 덜 된 숫자를 ""로 보고해 기본값으로 바뀌었다 — 공용 정수 칸은 원문을 두고 오류를 보인다
  it('쿨다운·폴링 주기에 덜 된 숫자를 치면 기본값으로 바뀌지 않고 칸 오류가 보이며 고칠 때까지 저장이 막힌다 (WD-906)', async () => {
    const put = captureRequests('put', '/proactive/jobs/1', () => HttpResponse.json({ updatedAt: '2026-12-12T00:00:00' }));
    const job = createJob({
      id: 1,
      config: {
        channels: [{ type: 'CHAT', recipientUserIds: [], recipientEmails: [] }],
        anomaly: {
          enabled: true,
          metrics: [{ id: 'm-1', name: '활성 사용자 수', source: 'system', metricKey: 'active_user_count', pollingInterval: 120 }],
          sensitivity: 'medium',
          cooldownMinutes: 45,
        },
      },
    });
    const { user } = renderDetail({ job, handlers: [put.handler, withDatasets] });
    await enterEdit(user);
    await user.click(screen.getByRole('tab', { name: /모니터링/ }));

    const cooldown = (await waitFor(() => document.getElementById('cooldown'))) as HTMLInputElement;
    expect(cooldown).toHaveValue('45');
    // 쿨다운 — 1e 는 30 으로 튀지 않고 원문이 남으며 칸 오류가 보인다
    await user.clear(cooldown);
    await user.type(cooldown, '1e');
    expect(cooldown).toHaveValue('1e');
    expect(cooldown).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getAllByText('정수를 입력하세요')).toHaveLength(1);

    // 지표 행 폴링 주기 — - 도 300 으로 튀지 않는다
    const metricInterval = screen.getByLabelText('폴링 주기', { exact: true });
    await user.clear(metricInterval);
    await user.type(metricInterval, '-');
    expect(metricInterval).toHaveValue('-');
    expect(metricInterval).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getAllByText('정수를 입력하세요')).toHaveLength(2);

    // 개요 탭으로 갔다 와도 오류는 풀리지 않고(모니터링 패널은 언마운트하지 않는다) 개요에서 저장이 막혀 이유가 보인다
    await user.click(screen.getByRole('tab', { name: '개요' }));
    // (모니터링 패널이 화면·접근성 트리에서 숨는지는 CSS 라 happy-dom 이 못 본다 — E2E job-detail 의 @layout 시험이 지킨다)
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
    expect(screen.getByText('모니터링 탭의 숫자 칸 오류를 고치세요')).toBeInTheDocument();
    await expectNoRequest(put.calls);
    await user.click(screen.getByRole('tab', { name: /모니터링/ }));
    expect(document.getElementById('cooldown')).toHaveValue('1e');

    // 쿨다운만 고쳐도 지표 행이 아직 오류면 막혀 있다
    await user.clear(document.getElementById('cooldown') as HTMLInputElement);
    await user.type(document.getElementById('cooldown') as HTMLInputElement, '45');
    expect(screen.getByRole('button', { name: '저장' })).toBeDisabled();
    // 지표 행도 고치면 풀리고, 고친 값이 실린다
    const interval2 = screen.getByLabelText('폴링 주기', { exact: true });
    await user.clear(interval2);
    await user.type(interval2, '120');
    await waitFor(() => expect(screen.queryByText('정수를 입력하세요')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: '저장' })).toBeEnabled();
    await user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ config: { anomaly: { cooldownMinutes: 45, metrics: [{ id: 'm-1', pollingInterval: 120 }] } } });
  });

  it('커스텀 지표 모달의 폴링 주기에 - 를 치면 600 으로 튀지 않고 오류가 보이며 고치면 사라진다 (WD-906)', async () => {
    const { user } = renderDetail({ job: anomalyJob(), handlers: [withDatasets] });
    await enterEdit(user);
    await user.click(screen.getByRole('tab', { name: /모니터링/ }));
    await user.click(await screen.findByRole('button', { name: /커스텀 메트릭/ }));
    const dialog = within(await screen.findByRole('dialog'));

    const interval = document.getElementById('custom-interval') as HTMLInputElement;
    await user.clear(interval);
    await user.type(interval, '-');
    expect(interval).toHaveValue('-');
    expect(interval).toHaveAttribute('aria-invalid', 'true');
    expect(dialog.getAllByText('정수를 입력하세요')).toHaveLength(1);
    // 60초 미만도 칸에 오류와 이유가 이어진다(WD-2097)
    await user.clear(interval);
    await user.type(interval, '30');
    expect(interval).toHaveAttribute('aria-invalid', 'true');
    expect(interval).toHaveAccessibleDescription('최소 60초 이상이어야 합니다');
    // 칸을 비우면 표기 오류만 남는다(WD-2097 리뷰 후속)
    await user.clear(interval);
    expect(interval).toHaveAccessibleDescription('정수를 입력하세요');
    expect(dialog.queryByText('최소 60초 이상이어야 합니다')).not.toBeInTheDocument();
    await user.type(interval, '90');
    expect(dialog.queryByText('정수를 입력하세요')).not.toBeInTheDocument();
    expect(interval).not.toHaveAttribute('aria-invalid', 'true');
  });

  // 범위(하한) 오류 — 스키마가 저장을 막으므로 화면이 그 이유를 보여야 한다(WD-2097)
  const RANGE_MESSAGE = '최소 60초 이상이어야 합니다';
  const FIX_HINT = '모니터링 탭의 숫자 칸 오류를 고치세요';
  const putOk = () => captureRequests('put', '/proactive/jobs/1', () => HttpResponse.json({ updatedAt: '2026-12-12T00:00:00' }));

  /** 메트릭 둘(활성 사용자 수·데이터셋 수), 쿨다운 45 인 이상 탐지 작업 — 첫 메트릭의 폴링 주기만 바꿔 쓴다 */
  const rangeJob = (firstInterval = 300) =>
    createJob({
      id: 1,
      triggerType: 'ANOMALY',
      config: {
        channels: [{ type: 'CHAT', recipientUserIds: [], recipientEmails: [] }],
        anomaly: {
          enabled: true,
          metrics: [
            { id: 'm-1', name: '활성 사용자 수', source: 'system', metricKey: 'active_user_count', pollingInterval: firstInterval },
            { id: 'm-2', name: '데이터셋 수', source: 'system', metricKey: 'dataset_count', pollingInterval: 300 },
          ],
          sensitivity: 'medium',
          cooldownMinutes: 45,
        },
      },
    });

  /** 작업을 열어 편집을 시작하고 모니터링 탭으로 간다 */
  async function openMonitoringEdit(job: ReturnType<typeof createJob>, put: ReturnType<typeof putOk>) {
    const view = renderDetail({ job, handlers: [put.handler] });
    await enterEdit(view.user);
    await view.user.click(screen.getByRole('tab', { name: /모니터링/ }));
    await waitFor(() => expect(document.getElementById('cooldown')).not.toBeNull());
    return view;
  }

  const intervals = () => screen.getAllByLabelText('폴링 주기', { exact: true });
  const save = () => screen.getByRole('button', { name: '저장' });

  it('폴링 주기가 60초 미만이면 그 행에만 문구가 보이고 저장이 막히며, 60 으로 고치면 저장된다 (WD-2097)', async () => {
    const put = putOk();
    const { user } = await openMonitoringEdit(rangeJob(), put);

    await user.clear(intervals()[0]);
    await user.type(intervals()[0], '30');
    expect(screen.getAllByText(RANGE_MESSAGE)).toHaveLength(1);
    expect(intervals()[0]).toHaveAttribute('aria-invalid', 'true');
    expect(intervals()[0]).toHaveAccessibleDescription(RANGE_MESSAGE);
    expect(intervals()[1]).not.toHaveAttribute('aria-invalid');
    expect(save()).toBeDisabled();
    expect(save()).toHaveAccessibleDescription(FIX_HINT);

    // 칸이 보이지 않는 개요 탭에서도 저장이 막힌 이유가 남는다
    await user.click(screen.getByRole('tab', { name: '개요' }));
    expect(save()).toBeDisabled();
    expect(save()).toHaveAccessibleDescription(FIX_HINT);
    await expectNoRequest(put.calls);
    await user.click(screen.getByRole('tab', { name: /모니터링/ }));

    // 하한 값 60 은 오류가 아니다
    await user.clear(intervals()[0]);
    await user.type(intervals()[0], '60');
    await waitFor(() => expect(save()).toBeEnabled());
    expect(screen.queryByText(RANGE_MESSAGE)).not.toBeInTheDocument();
    expect(screen.queryByText(FIX_HINT)).not.toBeInTheDocument();
    await user.click(save());

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ config: { anomaly: { metrics: [{ id: 'm-1', pollingInterval: 60 }, { id: 'm-2', pollingInterval: 300 }] } } });
  });

  it('하한보다 작은 값을 넣고 칸을 비우면 표기 오류만 보이고 범위 문구는 감춘다 (WD-2097 리뷰 후속)', async () => {
    const put = putOk();
    const { user } = await openMonitoringEdit(rangeJob(), put);
    const cooldown = document.getElementById('cooldown') as HTMLInputElement;

    await user.clear(intervals()[0]);
    await user.type(intervals()[0], '30');
    await user.clear(intervals()[0]);
    expect(screen.queryByText(RANGE_MESSAGE)).not.toBeInTheDocument();
    expect(intervals()[0]).toHaveAccessibleDescription('정수를 입력하세요');

    await user.clear(cooldown);
    await user.type(cooldown, '0');
    await user.clear(cooldown);
    expect(screen.queryByText('최소 1분 이상이어야 합니다')).not.toBeInTheDocument();
    expect(cooldown).toHaveAccessibleDescription('정수를 입력하세요');
    expect(save()).toBeDisabled();

    // 다시 하한보다 작은 숫자를 치면 범위 문구로 돌아온다
    await user.type(intervals()[0], '30');
    expect(intervals()[0]).toHaveAccessibleDescription(RANGE_MESSAGE);
  });

  it('메트릭 삭제 버튼은 어느 메트릭인지 이름으로 알리고 그 행만 지운다 (WD-2097 리뷰 후속)', async () => {
    const put = putOk();
    const { user } = await openMonitoringEdit(rangeJob(), put);

    await user.click(screen.getByRole('button', { name: '활성 사용자 수 메트릭 삭제' }));
    expect(screen.queryByRole('button', { name: '활성 사용자 수 메트릭 삭제' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '데이터셋 수 메트릭 삭제' })).toBeInTheDocument();
  });

  it('폴링 주기가 없는 메트릭이 저장돼 있고 이상 탐지가 꺼져 있어도 이름만 바꿔 저장된다 (WD-2097 리뷰 후속)', async () => {
    const put = putOk();
    const job = createJob({
      id: 1,
      config: {
        channels: [{ type: 'CHAT', recipientUserIds: [], recipientEmails: [] }],
        anomaly: {
          enabled: false,
          metrics: [{ id: 'm-1', name: '활성 사용자 수', source: 'system', metricKey: 'active_user_count' }],
          sensitivity: 'medium',
          cooldownMinutes: 45,
        },
      },
    });
    const { user } = renderDetail({ job, handlers: [put.handler] });
    const name = await enterEdit(user);
    await user.clear(name);
    await user.type(name, '새 이름');
    await waitFor(() => expect(save()).toBeEnabled());
    await user.click(save());

    await waitFor(() => expect(put.calls).toHaveLength(1));
    // 서버가 키 없음을 300초로 폴링하므로 같은 값으로 채워 보낸다
    expect(put.calls[0].body).toMatchObject({ name: '새 이름', config: { anomaly: { enabled: false, metrics: [{ id: 'm-1', pollingInterval: 300 }] } } });
  });

  it('저장돼 있던 60초 미만 폴링 주기는 편집을 열면 바로 문구가 보인다 (WD-2097)', async () => {
    const put = putOk();
    const { user } = await openMonitoringEdit(rangeJob(30), put);

    expect(screen.getAllByText(RANGE_MESSAGE)).toHaveLength(1);
    expect(intervals()[0]).toHaveAttribute('aria-invalid', 'true');
    expect(save()).toBeDisabled();
    expect(save()).toHaveAccessibleDescription(FIX_HINT);

    // 고치면 저장 버튼이 다시 켜지고 고친 값이 실린다
    await user.clear(intervals()[0]);
    await user.type(intervals()[0], '90');
    await waitFor(() => expect(save()).toBeEnabled());
    await user.click(save());
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ config: { anomaly: { metrics: [{ id: 'm-1', pollingInterval: 90 }, { id: 'm-2' }] } } });
  });

  it('폴링 주기 오류가 있는 채 이상 탐지를 끄면 켜서 고치라고 알린다 (WD-2097)', async () => {
    const put = putOk();
    const { user } = await openMonitoringEdit(rangeJob(), put);
    await user.clear(intervals()[0]);
    await user.type(intervals()[0], '30');

    await user.click(screen.getByRole('switch', { name: '이상 탐지' }));

    // 칸이 사라졌으므로 안내가 켜는 것부터 알려야 한다
    expect(screen.queryByLabelText('폴링 주기', { exact: true })).not.toBeInTheDocument();
    expect(save()).toBeDisabled();
    expect(save()).toHaveAccessibleDescription('모니터링 탭에서 이상 탐지를 켜고 숫자 칸 오류를 고치세요');
    await expectNoRequest(put.calls);
  });

  it('쿨다운이 1분 미만이면 저장이 막히고 이유가 보이며, 1 로 고치면 저장된다 (WD-2097)', async () => {
    const put = putOk();
    const { user } = await openMonitoringEdit(rangeJob(), put);
    const cooldown = () => document.getElementById('cooldown') as HTMLInputElement;

    await user.clear(cooldown());
    await user.type(cooldown(), '0');
    // 칸 자체에도 오류와 이유가 이어져야 화면 낭독기가 읽는다
    expect(cooldown()).toHaveAttribute('aria-invalid', 'true');
    expect(cooldown()).toHaveAccessibleDescription('최소 1분 이상이어야 합니다');
    expect(save()).toBeDisabled();
    expect(save()).toHaveAccessibleDescription(FIX_HINT);

    await user.clear(cooldown());
    await user.type(cooldown(), '1');
    await waitFor(() => expect(save()).toBeEnabled());
    expect(cooldown()).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByText(FIX_HINT)).not.toBeInTheDocument();
    await user.click(save());

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toMatchObject({ config: { anomaly: { cooldownMinutes: 1 } } });
  });
});

/** 새 작업 화면 — 목표 기반 양식 자동 생성(WD-455)은 기본으로 502 로 실패시켜 고정 4개 구성이 되게 한다 */
const renderNew = (opts: { handlers?: RequestHandler[]; path?: string } = {}) => renderNewJob(<ProactiveJobDetailPage />, opts);

const questionBox = () => screen.getByLabelText('비즈니스 질문');

/** 목표 기반 모드로 바꿔 질문을 쓰고 「리포트 양식 자동 생성」을 누른다 */
async function generateByGoal(user: ReturnType<typeof renderNew>['user'], question: string) {
  await user.click(modeRadio('goal'));
  await user.type(await screen.findByLabelText('비즈니스 질문'), question);
  await user.click(screen.getByRole('button', { name: '리포트 양식 자동 생성' }));
}

describe('새 작업 폼 — 표시·필수·입력 상한', () => {
  it('머리·만들기 버튼·작업 이름 칸이 보이고 직접 설정으로 바꾸면 프롬프트 칸이 보인다', async () => {
    const { user } = renderNew();

    expect(await screen.findByRole('heading', { name: '새 스마트 작업' })).toBeInTheDocument();
    expect(createButton()).toBeInTheDocument();
    expect(nameBox()).toBeInTheDocument();
    await user.click(modeRadio('manual'));
    expect(promptBox()).toBeInTheDocument();
  });

  it('작업 이름·프롬프트가 비어 있으면 만들기가 비활성이고 둘 다 채우면 활성이다 (#52)', async () => {
    const { user } = renderNew();
    await screen.findByRole('heading', { name: '새 스마트 작업' });
    expect(createButton()).toBeDisabled();

    await user.type(nameBox(), '테스트 작업');
    await user.click(modeRadio('manual'));
    expect(createButton()).toBeDisabled();

    await user.type(promptBox(), '일별 데이터 분석 프롬프트');
    expect(createButton()).toBeEnabled();
  });

  it('분석 프롬프트·비즈니스 질문 입력란은 서버 상한 10,000자까지만 받는다 (WD-425)', async () => {
    const { user } = renderNew();
    await screen.findByRole('heading', { name: '새 스마트 작업' });
    await user.click(modeRadio('manual'));
    expect(promptBox()).toHaveAttribute('maxlength', '10000');

    await user.click(modeRadio('goal'));
    expect(document.getElementById('business-question')).toHaveAttribute('maxlength', '10000');
  });

  it('새 작업에 없는 탭 ?tab=executions 로 열면 「개요」가 선택되고 작업 이름 칸이 보인다 (WD-871)', async () => {
    renderNew({ path: '/ai-insights/jobs/new?tab=executions' });

    expect(await screen.findByRole('tab', { name: '개요' })).toHaveAttribute('aria-selected', 'true');
    expect(nameBox()).toBeInTheDocument();
  });

  it('변경이 없으면 미저장 표시도 이탈 확인도 없다 — 이름을 쓰면 「미저장 변경사항」이 뜬다 (#640 대조)', async () => {
    const { user } = renderNew();
    await screen.findByRole('heading', { name: '새 스마트 작업' });
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();

    await user.type(nameBox(), 'exp-job-43-unsaved-test');

    expect(await screen.findByText('미저장 변경사항')).toBeInTheDocument();
  });
});

describe('새 작업 폼 — 만들기 payload', () => {
  const created = (id: number, name: string) => HttpResponse.json(createJob({ id, name }));

  it('트리거를 「이상 탐지」로 고르면 모니터링 탭을 안 열어도 config.anomaly.enabled=true 로 저장된다 (#655)', async () => {
    const create = captureRequests('post', '/proactive/jobs', () => created(99, '이상 탐지 신규 작업'));
    const { user } = renderNew({ handlers: [create.handler] });
    await screen.findByRole('heading', { name: '새 스마트 작업' });
    await user.type(nameBox(), '이상 탐지 신규 작업');
    await user.click(modeRadio('manual'));
    await user.type(promptBox(), '이상 탐지 시 분석할 프롬프트');
    await user.click(document.getElementById('job-trigger-type') as HTMLElement);
    await user.click(await screen.findByRole('option', { name: '이상 탐지 (이벤트 기반)' }));

    await user.click(createButton());

    await waitFor(() => expect(create.calls).toHaveLength(1));
    const payload = create.calls[0].body as { triggerType: string; config: { anomaly?: { enabled: boolean } } };
    expect(payload.triggerType).toBe('ANOMALY');
    expect(payload.config.anomaly?.enabled).toBe(true);
  });

  it('트리거를 스케줄로 두면 cronExpression 이 실리고 anomaly 를 켜지 않는다 (#655 회귀 방지)', async () => {
    const create = captureRequests('post', '/proactive/jobs', () => created(100, '스케줄 신규 작업'));
    const { user } = renderNew({ handlers: [create.handler] });
    await screen.findByRole('heading', { name: '새 스마트 작업' });
    await user.type(nameBox(), '스케줄 신규 작업');
    await user.click(modeRadio('manual'));
    await user.type(promptBox(), '정기 실행 분석 프롬프트');

    await user.click(createButton());

    await waitFor(() => expect(create.calls).toHaveLength(1));
    const payload = create.calls[0].body as { triggerType: string; cronExpression: string; config: { anomaly?: { enabled: boolean } } };
    expect(payload.triggerType).toBe('SCHEDULE');
    expect(payload.cronExpression).toBeTruthy();
    expect(payload.config.anomaly?.enabled).not.toBe(true);
  });
});

describe('새 작업 폼 — 목표 기반 양식 자동 생성 (WD-297·WD-455·#523)', () => {
  const templateOk = () => captureRequests('post', '/proactive/templates', () => HttpResponse.json(createTemplate({ id: 77 })));
  const FOUR = ['요약', '상세 분석', '주요 지표', '권고사항'];

  it('직접 설정의 프롬프트는 목표 기반으로 바꾸면 초기화돼 생성이 막히고, 질문으로 만들면 질문이 prompt 로 간다 (#523)', async () => {
    const create = captureRequests('post', '/proactive/jobs', () => HttpResponse.json(createJob({ id: 99 })));
    const tpl = templateOk();
    const { user } = renderNew({ handlers: [create.handler, tpl.handler] });
    await screen.findByRole('heading', { name: '새 스마트 작업' });
    await user.type(nameBox(), '테스트 작업');
    await user.click(modeRadio('manual'));
    await user.type(promptBox(), '테스트 프롬프트 내용 재현용입니다');
    expect(createButton()).toBeEnabled();

    await user.click(modeRadio('goal'));
    expect(await screen.findByLabelText('비즈니스 질문')).toBeInTheDocument();
    expect(document.getElementById('job-prompt')).toBeNull();
    // 남은 옛 prompt 로 생성이 열리면 안 된다 — 이 이슈의 근본 원인
    expect(createButton()).toBeDisabled();

    await user.type(questionBox(), '이번 달 매출 하락 원인 분석');
    await user.click(screen.getByRole('button', { name: '리포트 양식 자동 생성' }));
    await waitFor(() => expect(createButton()).toBeEnabled());
    await user.click(createButton());

    await waitFor(() => expect(create.calls).toHaveLength(1));
    const payload = create.calls[0].body as { prompt: string };
    expect(payload.prompt).toBe('이번 달 매출 하락 원인 분석');
    expect(payload.prompt).not.toContain('테스트 프롬프트 내용 재현용입니다');
  });

  it('이름을 비운 채 자동 생성하면 질문이 이름이 되고 미리보기 구성이 「<이름> 양식」으로 저장되어 작업에 연결된다', async () => {
    const tpl = templateOk();
    const create = captureRequests('post', '/proactive/jobs', () => HttpResponse.json(createJob({ id: 98 })));
    const { user, location } = renderNew({ handlers: [tpl.handler, create.handler, ...jobDetailHandlers(98)] });
    await screen.findByRole('heading', { name: '새 스마트 작업' });

    await generateByGoal(user, '지난주 대비 화재 건수 변화는?');

    await waitFor(() => expect(nameBox()).toHaveValue('지난주 대비 화재 건수 변화는?'));
    expect(
      screen.getByText('작업을 생성하면 이 구성이 리포트 양식 「지난주 대비 화재 건수 변화는? 양식」(으)로 저장되어 연결됩니다.'),
    ).toBeInTheDocument();
    expect(createButton()).toBeEnabled();
    await user.click(createButton());

    await waitFor(() => expect(tpl.calls).toHaveLength(1));
    const tplPayload = tpl.calls[0].body as { name: string; sections: { label: string }[] };
    expect(tplPayload.name).toBe('지난주 대비 화재 건수 변화는? 양식');
    expect(tplPayload.sections.map((s) => s.label)).toEqual(FOUR);
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({
      name: '지난주 대비 화재 건수 변화는?',
      prompt: '지난주 대비 화재 건수 변화는?',
      templateId: 77,
    });
    await waitFor(() => expect(location()).toBe('/ai-insights/jobs/98'));
  });

  it('양식 저장이 실패하면 작업을 만들지 않고 서버 사유를 알리며 주소를 유지한다', async () => {
    const tpl = captureRequests('post', '/proactive/templates', () => HttpResponse.json({ status: 500, message: '양식 저장 중 오류' }, { status: 500 }));
    const create = captureRequests('post', '/proactive/jobs');
    const { user, location } = renderNew({ handlers: [tpl.handler, create.handler] });
    await screen.findByRole('heading', { name: '새 스마트 작업' });
    await generateByGoal(user, '주간 화재 추이');

    await user.click(await waitFor(() => { expect(createButton()).toBeEnabled(); return createButton(); }));

    await findToast('양식 저장 중 오류');
    await expectNoRequest(create.calls);
    expect(location()).toBe('/ai-insights/jobs/new');
    // 저장 중 잠금이 풀려 이어서 고칠 수 있다 (WD-1936)
    expect(nameBox().closest('[inert]')).toBeNull();
    expect(createButton()).not.toHaveAttribute('aria-disabled');
  });

  it('작업 생성이 400 으로 실패하면 방금 저장한 양식을 지운다', async () => {
    const tpl = templateOk();
    const create = captureRequests('post', '/proactive/jobs', () => HttpResponse.json({ status: 400, message: '작업 생성 거부' }, { status: 400 }));
    const del = captureRequests('delete', '/proactive/templates/77');
    const { user } = renderNew({ handlers: [tpl.handler, create.handler, del.handler] });
    await screen.findByRole('heading', { name: '새 스마트 작업' });
    await generateByGoal(user, '주간 화재 추이');
    await waitFor(() => expect(createButton()).toBeEnabled());

    await user.click(createButton());

    await findToast('작업 생성 거부');
    await waitFor(() => expect(del.calls).toHaveLength(1));
  });

  it('작업 생성 요청이 응답 없이 끊기면 서버가 이미 만들었을 수 있어 양식을 지우지 않는다', async () => {
    const tpl = templateOk();
    const create = http.post(PROACTIVE + '/jobs', () => HttpResponse.error());
    const del = captureRequests('delete', '/proactive/templates/77');
    const { user } = renderNew({ handlers: [tpl.handler, create, del.handler] });
    await screen.findByRole('heading', { name: '새 스마트 작업' });
    await generateByGoal(user, '주간 화재 추이');
    await waitFor(() => expect(createButton()).toBeEnabled());

    await user.click(createButton());

    await findToast('작업 생성에 실패했습니다.');
    await expectNoRequest(del.calls);
  });

  it('목표 기반 구성을 만든 뒤 「직접 설정」으로 돌아가 만들면 양식을 저장하지 않고 직접 쓴 프롬프트로 만든다', async () => {
    const tpl = templateOk();
    const create = captureRequests('post', '/proactive/jobs', () => HttpResponse.json(createJob({ id: 98 })));
    const { user } = renderNew({ handlers: [tpl.handler, create.handler] });
    await screen.findByRole('heading', { name: '새 스마트 작업' });
    await generateByGoal(user, '주간 화재 추이');
    expect(await screen.findByText('자동 생성된 리포트 양식 (4개 섹션)')).toBeInTheDocument();

    await user.click(modeRadio('manual'));
    await user.type(promptBox(), '직접 쓴 프롬프트');
    await user.click(createButton());

    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ prompt: '직접 쓴 프롬프트', templateId: null });
    await expectNoRequest(tpl.calls);
  });

  it('구성을 만든 뒤 모드를 오가거나 질문을 고치면 이전 구성은 버려지고 다시 만들어야 생성할 수 있다', async () => {
    const { user } = renderNew();
    await screen.findByRole('heading', { name: '새 스마트 작업' });
    await generateByGoal(user, '주간 화재 추이');
    expect(await screen.findByText('자동 생성된 리포트 양식 (4개 섹션)')).toBeInTheDocument();

    // 직접 설정으로 갔다 돌아오면 미리보기도 비워진다
    await user.click(modeRadio('manual'));
    await user.click(modeRadio('goal'));
    await waitFor(() => expect(screen.queryByText('자동 생성된 리포트 양식 (4개 섹션)')).not.toBeInTheDocument());
    expect(createButton()).toBeDisabled();

    // 다시 만든 뒤 질문을 고치면 미리보기가 사라지고 생성이 막힌다
    await user.click(screen.getByRole('button', { name: '리포트 양식 자동 생성' }));
    expect(await screen.findByText('자동 생성된 리포트 양식 (4개 섹션)')).toBeInTheDocument();
    expect(createButton()).toBeEnabled();
    await user.clear(questionBox());
    await user.type(questionBox(), '월간 화재 추이');
    await waitFor(() => expect(screen.queryByText('자동 생성된 리포트 양식 (4개 섹션)')).not.toBeInTheDocument());
    expect(createButton()).toBeDisabled();
  });

  it('AI 가 만든 섹션 구성(5개)을 미리보기로 보이고 그 구성이 양식으로 저장되며 생성 요청 질문이 그대로 간다 (WD-455)', async () => {
    const aiSections = [
      { key: 'summary', type: 'text', label: '핵심 요약', instruction: '화재 건수 변화를 요약하세요.', required: true },
      { key: 'weekly_compare', type: 'comparison', label: '전주 대비 변화', instruction: '지난주와 비교하세요.' },
      { key: 'top_regions', type: 'table', label: '지역별 순위', instruction: '증가 지역을 표로 보여 주세요.' },
      { key: 'actions', type: 'recommendation', label: '대응 권고', instruction: '조치를 제안하세요.' },
      { key: 'risk_alert', type: 'alert', label: '위험 경보', instruction: '급증 지역을 경고하세요.' },
    ];
    const generate = captureRequests('post', '/proactive/templates/generate', () => HttpResponse.json({ sections: aiSections }));
    const tpl = templateOk();
    const create = captureRequests('post', '/proactive/jobs', () => HttpResponse.json(createJob({ id: 98 })));
    // 기본 실패(502) 핸들러보다 앞에 둔다 — handlers 가 앞선다
    const { user } = renderNew({ handlers: [generate.handler, tpl.handler, create.handler] });
    await screen.findByRole('heading', { name: '새 스마트 작업' });

    await generateByGoal(user, '지난주 대비 화재 건수 변화는?');

    await waitFor(() => expect(generate.calls).toHaveLength(1));
    expect(generate.calls[0].body).toEqual({ question: '지난주 대비 화재 건수 변화는?' });
    expect(await screen.findByText('자동 생성된 리포트 양식 (5개 섹션)')).toBeInTheDocument();
    expect(screen.getByText('전주 대비 변화')).toBeInTheDocument();
    expect(screen.getByText('위험 경보')).toBeInTheDocument();
    expect(screen.queryByText('AI 생성에 실패해 기본 구성(4개 섹션)으로 만들었습니다.')).not.toBeInTheDocument();

    await user.click(createButton());
    await waitFor(() => expect(tpl.calls).toHaveLength(1));
    expect((tpl.calls[0].body as { sections: { key: string }[] }).sections.map((s) => s.key)).toEqual(['summary', 'weekly_compare', 'top_regions', 'actions', 'risk_alert']);
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(create.calls[0].body).toMatchObject({ prompt: '지난주 대비 화재 건수 변화는?', templateId: 77 });
  });

  it('AI 생성이 실패하면 고정 4개 구성으로 대신하고 그 사실을 알리며 그 구성으로도 만들 수 있다 (WD-455)', async () => {
    const tpl = templateOk();
    const create = captureRequests('post', '/proactive/jobs', () => HttpResponse.json(createJob({ id: 98 })));
    const { user } = renderNew({ handlers: [tpl.handler, create.handler] });
    await screen.findByRole('heading', { name: '새 스마트 작업' });

    await generateByGoal(user, '주간 화재 추이');

    expect(await screen.findByText('자동 생성된 리포트 양식 (4개 섹션)')).toBeInTheDocument();
    expect(screen.getByText('AI 생성에 실패해 기본 구성(4개 섹션)으로 만들었습니다.')).toBeInTheDocument();
    expect(createButton()).toBeEnabled();
    await user.click(createButton());
    await waitFor(() => expect(tpl.calls).toHaveLength(1));
    expect((tpl.calls[0].body as { sections: { label: string }[] }).sections.map((s) => s.label)).toEqual(FOUR);
    expect(createTemplateSection).toBeDefined();
  });
});

// 상세 ↔ 새 작업 — 앱처럼 두 라우트가 같은 화면 컴포넌트를 쓴다(WD-996). 브라우저 뒤로·앞으로(history)로 오가도 읽기/편집 모드가 경로에 맞아야 한다
describe('작업 상세 ↔ 새 작업 화면 재사용 (WD-996·WD-1042)', () => {
  // 앱은 main.tsx 에서 라우터보다 먼저 이 가로채기를 설치한다 — 뒤로·앞으로의 이탈 확인 창이 이 설치에 달려 있어 시험도 같게 맞춘다(문서당 한 번)
  beforeAll(() => installPopstateGuardInterceptor());
  afterEach(() => resetGuardRegistryForTest());

  /** 앱 라우트 구조 그대로 — 새 작업과 상세가 같은 컴포넌트를 쓰는 두 라우트 */
  function renderReuse(opts: { path: string; handlers?: RequestHandler[] }) {
    return renderAiInsight(
      <Routes>
        <Route path="/ai-insights/jobs/new" element={<ProactiveJobDetailPage />} />
        <Route path="/ai-insights/jobs/:id" element={<ProactiveJobDetailPage />} />
      </Routes>,
      {
        path: opts.path,
        handlers: [
          ...(opts.handlers ?? []),
          generateFailsHandler('AI 실패'),
          ...newJobHandlers(),
        ],
      },
    );
  }

  /** 새 작업 폼에서 필수 칸을 채워 「만들기」 → 상세(id=1) 읽기 모드까지 간다 */
  async function createAndLandOnDetail(extra: RequestHandler[] = []) {
    const view = renderReuse({
      path: '/ai-insights/jobs/new',
      handlers: [http.post(PROACTIVE + '/jobs', () => HttpResponse.json(createJob({ id: 1 }))), ...extra, ...jobDetailHandlers(1)],
    });
    await screen.findByRole('heading', { name: '새 스마트 작업' });
    await view.user.type(nameBox(), '새 작업');
    await view.user.click(modeRadio('manual'));
    await view.user.type(promptBox(), '프롬프트');
    await view.user.click(createButton());
    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1'));
    expect(await screen.findByRole('button', { name: '편집' })).toBeInTheDocument();
    return view;
  }

  it('상세에서 뒤로 가 같은 화면 안 /jobs/new 로 오면 만들기 버튼과 빈 편집 칸이 보인다', async () => {
    const { location } = await createAndLandOnDetail();

    await goBack();

    await waitFor(() => expect(location()).toBe('/ai-insights/jobs/new'));
    expect(await screen.findByRole('button', { name: '만들기' })).toBeInTheDocument();
    expect(nameBox()).toBeEnabled();
    expect(nameBox()).toHaveValue('');
  });

  it('새 작업 폼에서 앞으로 가 상세로 오면 읽기 모드다', async () => {
    const { user, location } = await createAndLandOnDetail();
    await goBack();
    await screen.findByRole('button', { name: '만들기' });
    await user.type(nameBox(), '쓰다 만 이름');
    expect(await screen.findByText('미저장 변경사항')).toBeInTheDocument();

    await goForward();
    // 입력한 게 있어 가드의 이탈 확인 창이 뜬다 — 「이탈」로 확정해 상세로 이동한다
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));

    await waitFor(() => expect(location()).toBe('/ai-insights/jobs/1'));
    expect(await screen.findByRole('button', { name: '편집' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '만들기' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument();
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();
  });

  const cloneHandlers = () => {
    const copy = createJob({ id: 2, name: '매일 현황 리포트 (복사본)', enabled: false });
    return [http.post(PROACTIVE + '/jobs', () => HttpResponse.json(copy)), ...jobDetailHandlers(2, { job: copy }), ...jobDetailHandlers(1)];
  };

  it('복제 뒤 새 작업 상세는 편집 모드이고, 뒤로 가면 원본 작업은 읽기 모드다', async () => {
    const { user, location } = renderReuse({ path: '/ai-insights/jobs/1', handlers: cloneHandlers() });

    await user.click(await screen.findByRole('button', { name: '복제' }));

    await waitFor(() => expect(location()).toBe('/ai-insights/jobs/2?tab=overview'));
    expect(await screen.findByRole('button', { name: '저장' })).toBeInTheDocument();

    await goBack();

    await waitFor(() => expect(location()).toBe('/ai-insights/jobs/1'));
    expect(await screen.findByRole('button', { name: '편집' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument();
  });

  it('복제 뒤 취소로 읽기 모드가 된 다음 뒤로·앞으로 가도 복사본은 읽기 모드다', async () => {
    const { user, location } = renderReuse({ path: '/ai-insights/jobs/1', handlers: cloneHandlers() });
    await user.click(await screen.findByRole('button', { name: '복제' }));
    await screen.findByRole('button', { name: '저장' });
    await user.click(screen.getByRole('button', { name: '취소' }));
    await screen.findByRole('button', { name: '편집' });

    await goBack();
    await waitFor(() => expect(location()).toBe('/ai-insights/jobs/1'));
    await goForward();

    await waitFor(() => expect(location()).toMatch(/^\/ai-insights\/jobs\/2/));
    expect(await screen.findByRole('button', { name: '편집' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument();
  });

  it('목표 기반 모드로 바꿔 만든 뒤 뒤로 가 새 작업으로 오면 기본 모드(직접 설정)로 돌아온다', async () => {
    const view = renderReuse({
      path: '/ai-insights/jobs/new',
      handlers: [
        http.post(PROACTIVE + '/jobs', () => HttpResponse.json(createJob({ id: 1 }))),
        http.post(PROACTIVE + '/templates', () => HttpResponse.json(createTemplate({ id: 77 }))),
        http.post(PROACTIVE + '/templates/generate', () => HttpResponse.json({ sections: [createTemplateSection()] })),
        ...jobDetailHandlers(1),
      ],
    });
    await screen.findByRole('heading', { name: '새 스마트 작업' });
    await view.user.type(nameBox(), '새 작업');
    await view.user.click(modeRadio('goal'));
    expect(modeRadio('goal')).toBeChecked();
    await view.user.type(await screen.findByLabelText('비즈니스 질문'), '이번 주 화재 현황은 어떤가요');
    await view.user.click(screen.getByRole('button', { name: '리포트 양식 자동 생성' }));
    await waitFor(() => expect(createButton()).toBeEnabled());
    await view.user.click(createButton());
    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1'));
    // 상세가 실제로 그려진 뒤에 뒤로 간다 — 곧바로 돌아가면 화면은 상세를 거치지 않아 재사용 상황이 아니다
    await screen.findByRole('button', { name: '편집' });

    await goBack();

    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/new'));
    await waitFor(() => expect(modeRadio('manual')).toBeChecked());
  });

  /** 앱 안에는 /jobs/1 → /jobs/new 방향의 직접 링크가 없어 history 에 항목을 더하고 popstate 로 라우터를 깨운다(react-router 의 state 모양 idx 포함) */
  const pushHistoryEntry = (to: string) =>
    act(async () => {
      const idx = ((window.history.state as { idx?: number } | null)?.idx ?? 0) + 1;
      const state = { usr: null, key: 'wd1042-' + idx, idx };
      window.history.pushState(state, '', to);
      window.dispatchEvent(new PopStateEvent('popstate', { state }));
    });

  /** 상세(id=1)에서 이름을 바꿔 저장 요청을 보내고(응답은 gate 가 풀 때까지 붙잡힘) 뒤로 가 /jobs/new 로 이탈한다 */
  async function saveThenLeaveToNew(view: Awaited<ReturnType<typeof createAndLandOnDetail>>) {
    await view.user.click(screen.getByRole('button', { name: '편집' }));
    const name = await screen.findByRole('textbox', { name: '작업 이름' });
    await view.user.clear(name);
    await view.user.type(name, '바꾼 이름');
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    await goBack();
    // 폼이 바뀌어 이탈 확인 창이 반드시 뜬다
    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/new'));
    await screen.findByRole('heading', { name: '새 스마트 작업' });
  }

  it('저장 요청 중 뒤로 가 /jobs/new 로 오면 늦게 온 저장 응답이 새 작업 폼을 읽기 모드로 바꾸지 않는다', async () => {
    const gate = createGate();
    const view = await createAndLandOnDetail([
      http.put(PROACTIVE + '/jobs/1', async () => {
        await gate.promise;
        return HttpResponse.json(createJob({ id: 1, name: '바꾼 이름' }));
      }),
    ]);
    await saveThenLeaveToNew(view);

    gate.release();
    await findToast('작업이 저장되었습니다.');

    expect(await screen.findByRole('button', { name: '만들기' })).toBeInTheDocument();
    expect(nameBox()).toBeEnabled();
  });

  it('다른 작업 저장 중에도 /jobs/new 의 만들기 버튼이 잠기지 않는다', async () => {
    const gate = createGate();
    const view = await createAndLandOnDetail([
      http.put(PROACTIVE + '/jobs/1', async () => {
        await gate.promise;
        return HttpResponse.json(createJob({ id: 1, name: '바꾼 이름' }));
      }),
    ]);
    await saveThenLeaveToNew(view);
    // 필수 칸을 채워 폼을 유효하게 만든다 — 빈 칸은 저장 중과 무관한 #52 규칙으로 버튼을 따로 잠그므로 잠금 판정은 유효한 폼에서만 의미가 있다
    await view.user.type(nameBox(), '새 작업');
    await view.user.click(modeRadio('manual'));
    await view.user.type(promptBox(), '프롬프트');

    const button = screen.getByRole('button', { name: /만들기|만드는 중/ });
    expect(button).toBeEnabled();
    expect(button).toHaveTextContent(/^만들기$/);

    gate.release();
    await findToast('작업이 저장되었습니다.');
    expect(screen.getByRole('button', { name: /만들기|만드는 중/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /만들기|만드는 중/ })).toHaveTextContent(/^만들기$/);
  });

  it('저장 중 다른 화면을 거쳐 같은 작업으로 돌아와 다시 편집한 내용이 늦은 응답으로 사라지지 않는다', async () => {
    const gate = createGate();
    // 서버는 버전을 가진다 — 저장할 때마다 오르고, 옛 버전을 든 저장은 실제 서버처럼 409 로 거부한다
    let serverName = createJob({ id: 1 }).name;
    let version = createJob({ id: 1 }).updatedAt;
    const beforeFirstSave = version;
    let seq = 1;
    const puts: { name?: string; expectedUpdatedAt?: string }[] = [];
    const view = await createAndLandOnDetail([
      http.put(PROACTIVE + '/jobs/1', async ({ request }) => {
        const body = (await request.json()) as { name?: string; expectedUpdatedAt?: string };
        puts.push(body);
        // 붙잡은 첫 저장도 서버 처리 시점 기준으로 본다 — 두 번째 저장은 이미 풀려 즉시 처리된다
        await gate.promise;
        if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== version) {
          return HttpResponse.json(
            { status: 409, code: 'EDIT_CONFLICT', message: '이 작업은 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.' },
            { status: 409 },
          );
        }
        seq += 1;
        version = '2026-10-30T10:00:0' + seq + '.111111';
        serverName = body.name ?? serverName;
        return HttpResponse.json(createJob({ id: 1, name: serverName, updatedAt: version }));
      }),
      // 저장을 반영한 조회 — 재조회가 실제로 새 이름을 줄 때도 다시 채운 내용이 유지되는지 본다
      http.get(PROACTIVE + '/jobs/1', () => HttpResponse.json(createJob({ id: 1, name: serverName, updatedAt: version }))),
    ]);
    await saveThenLeaveToNew(view);

    // /jobs/new 에서 다른 이름을 채워 편집 상태를 만든다 — 같은 작업으로 되돌아가는 경로(A → new → A)를 만들기 위함이다
    await view.user.type(nameBox(), '새로 채운 이름');
    expect(await screen.findByText('미저장 변경사항')).toBeInTheDocument();
    await goForward();
    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1'));
    // 돌아오면 읽기 모드로 잡힌다 — 편집을 다시 시작해 지금 내용을 다시 채운다
    await view.user.click(await screen.findByRole('button', { name: '편집' }));
    const name = await screen.findByRole('textbox', { name: '작업 이름' });
    await view.user.clear(name);
    await view.user.type(name, '되돌아와 쓴 이름');
    expect(await screen.findByText('미저장 변경사항')).toBeInTheDocument();
    // 첫 저장이 아직 진행 중이면 저장 버튼은 잠겨 있다 — 풀리면 두 번째 PUT 이 나가 내 저장끼리 충돌한다(WD-1042 반려 1)
    expect(screen.getByRole('button', { name: '저장 중...' })).toHaveAttribute('aria-disabled', 'true');
    // 왕복해 돌아온 폼은 잠그지 않는다 — 남의 요청이 아니라 다시 쓰는 사람의 폼이다 (WD-1936)
    expect(name.closest('[inert]')).toBeNull();

    gate.release();
    await findToast('작업이 저장되었습니다.');

    // 늦은 저장 응답이 돌아와도 편집 중인 내용·미저장 표시·편집 모드가 유지된다. 재조회 반영은 제목(h1 = 조회 job)으로 확인한다
    expect(await screen.findByRole('heading', { level: 1, name: '바꾼 이름' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '작업 이름' })).toHaveValue('되돌아와 쓴 이름');
    expect(screen.getByText('미저장 변경사항')).toBeInTheDocument();

    // 왕복 뒤 재저장은 첫 저장 이전 버전을 들어 서버(첫 저장 반영)와 달라 409 충돌 창으로 간다(WD-1042 반려 3)
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    const conflict = await screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts[1].expectedUpdatedAt).toBe(beforeFirstSave);

    await view.user.click(within(conflict).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    // 다시 불러온 내용은 첫 저장이 서버에 반영된 결과다 — 되돌아와 쓴 이름은 버려지고 편집 모드는 그대로다
    await waitFor(() => expect(screen.getByRole('textbox', { name: '작업 이름' })).toHaveValue('바꾼 이름'));
    expect(screen.getByRole('heading', { level: 1, name: '바꾼 이름' })).toBeInTheDocument();
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '저장' })).toBeInTheDocument();
  }, 20000);

  /** /jobs/1 → /jobs/new 로 가 만들기(POST, 응답 지연)를 누른 뒤 뒤로 가 작업 1 로 이탈한다 */
  async function createInFlightThenBackToDetail(respond: () => Promise<Response>) {
    const view = renderReuse({
      path: '/ai-insights/jobs/1',
      handlers: [http.post(PROACTIVE + '/jobs', respond), ...jobDetailHandlers(1)],
    });
    expect(await screen.findByRole('button', { name: '편집' })).toBeInTheDocument();
    await pushHistoryEntry('/ai-insights/jobs/new');
    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/new'));
    await view.user.type(await screen.findByRole('textbox', { name: '작업 이름' }), '새 작업');
    await view.user.click(modeRadio('manual'));
    await view.user.type(promptBox(), '프롬프트');
    await view.user.click(createButton());

    await goBack();
    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1'));
    return view;
  }

  it('만들기 요청 중 뒤로 가 작업 상세로 오면 늦은 성공 응답이 그 화면을 다른 상세로 끌지 않는다', async () => {
    const gate = createGate();
    const view = await createInFlightThenBackToDetail(async () => {
      await gate.promise;
      return HttpResponse.json(createJob({ id: 2 }), { status: 201 });
    });

    gate.release();
    await findToast('「매일 현황 리포트」 작업이 생성되었습니다.');

    // 늦은 성공 응답에도 작업 1 상세에 그대로 남는다 — id=2 상세로 끌려가지 않음
    expect(view.location()).toBe('/ai-insights/jobs/1');
    expect(await screen.findByRole('button', { name: '편집' })).toBeInTheDocument();
  });

  it('만들기 요청 중 뒤로 가 작업 상세로 오면 늦은 이름 중복 오류가 그 폼에 붙지 않고, 새 작업 폼에서 받으면 칸 오류가 붙는다', async () => {
    const gate = createGate();
    const view = await createInFlightThenBackToDetail(async () => {
      await gate.promise;
      return duplicate();
    });
    // 늦은 409 가 붙을 자리를 만들기 위해 상세의 편집 폼을 연다 — 주소가 먼저 바뀌므로 상세가 그려지기를 기다린다
    await view.user.click(await screen.findByRole('button', { name: '편집' }));
    // 만들기가 아직 진행 중이어도 상세의 저장 버튼은 잠기지 않는다(만들기 잠금은 새 작업일 때만 센다, WD-1042 반려 3)
    const saveButton = await screen.findByRole('button', { name: '저장' });
    expect(saveButton).toHaveTextContent(/^저장$/);
    expect(saveButton).toBeEnabled();
    // 전제 — 늦은 409 가 아직 도착하지 않았다
    expect(screen.queryByText(/작업을 만들지 못했습니다|이미 사용 중인 이름입니다/)).not.toBeInTheDocument();

    gate.release();
    // 응답 처리 완료 앵커 — 떠난 뒤 이름 중복은 서버 문구 대신 보낸 이름을 넣은 토스트로 알린다(WD-1153)
    await findToast('「새 작업」 작업을 만들지 못했습니다 — 같은 이름의 작업이 이미 있습니다.');
    // 서버 문구는 떠난 칸을 가리키는 말이라 다른 화면에 남지 않고, 작업 1 폼에는 이름 칸 오류가 붙지 않는다
    expect(screen.queryByText('이미 사용 중인 이름입니다.')).not.toBeInTheDocument();
    expect(document.getElementById('job-name-error')).toBeNull();
    expect(screen.getByRole('textbox', { name: '작업 이름' })).toHaveValue('매일 현황 리포트');

    // 긍정 대조: 같은 409 를 새 작업 폼에서 실제로 받으면 이름 칸 오류가 붙는다 — 위 없음 단언이 무의미하지 않다는 증거
    await goForward();
    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/new'));
    await view.user.type(await screen.findByRole('textbox', { name: '작업 이름' }), '새 작업');
    await view.user.click(modeRadio('manual'));
    await view.user.type(promptBox(), '프롬프트');
    await view.user.click(createButton());
    await waitFor(() => expect(document.getElementById('job-name-error')).toHaveTextContent('이미 사용 중인 이름입니다.'));
  }, 20000);

  /** 두 작업(1·2)의 상세 조회 */
  const tabHandlers = (job = createJob({ id: 1 })) => [...jobDetailHandlers(1, { job }), ...jobDetailHandlers(2)];

  const leaveDialog = () => screen.queryByRole('alertdialog');

  /** 편집을 시작해 이름을 바꾸고 「모니터링」 탭으로 옮긴다 — 탭 클릭이 기록 항목을 하나 더 쌓는다 */
  async function editThenOpenMonitoring({ user, location }: ReturnType<typeof renderReuse>) {
    await user.click(await screen.findByRole('button', { name: '편집' }));
    await user.clear(nameBox());
    await user.type(nameBox(), '고친 이름');
    await user.click(screen.getByRole('tab', { name: '모니터링' }));
    await waitFor(() => expect(location()).toBe('/ai-insights/jobs/1?tab=monitoring'));
  }

  it('편집 중 탭만 바뀌는 뒤로·앞으로 가기는 묻지 않고 편집이 남는다 (WD-1926)', async () => {
    // 모니터링 탭의 쿨다운 칸은 이상 탐지가 켜진 작업에만 있다
    const job = createJob({ id: 1, config: anomalyConfig([SYSTEM_METRIC]) });
    const view = renderReuse({ path: '/ai-insights/jobs/1', handlers: tabHandlers(job) });
    await editThenOpenMonitoring(view);
    const cooldown = () => document.getElementById('cooldown') as HTMLInputElement;
    await view.user.clear(cooldown());
    await view.user.type(cooldown(), '45');

    await goBack();

    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1'));
    await expectTabSelected('개요');
    expect(leaveDialog()).not.toBeInTheDocument();
    expect(nameBox()).toHaveValue('고친 이름');
    expect(screen.getByText('미저장 변경사항')).toBeInTheDocument();

    await goForward();

    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1?tab=monitoring'));
    await expectTabSelected('모니터링');
    expect(leaveDialog()).not.toBeInTheDocument();
    expect(cooldown()).toHaveValue('45');
    expect(screen.getByText('미저장 변경사항')).toBeInTheDocument();
  });

  it('입력 중이던 외부 이메일은 Enter 없이 뒤로·앞으로 가도 남는다 (WD-1926)', async () => {
    const job = createJob({ id: 1, config: { channels: [{ type: 'EMAIL', recipientUserIds: [], recipientEmails: [] }] } });
    const view = renderReuse({ path: '/ai-insights/jobs/1', handlers: tabHandlers(job) });
    await editThenOpenMonitoring(view);
    // 개요로 돌아온 기록 바로 뒤에 모니터링 항목이 있게 한다 — 뒤로 가면 개요 탭(이메일 칸)이 언마운트된다
    await view.user.click(screen.getByRole('tab', { name: '개요' }));
    await expectTabSelected('개요');
    await view.user.type(await screen.findByPlaceholderText('이메일 입력 후 Enter'), 'typing@example.com');

    await goBack();

    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1?tab=monitoring'));
    await expectTabSelected('모니터링');
    expect(leaveDialog()).not.toBeInTheDocument();

    await goForward();

    await expectTabSelected('개요');
    expect(await screen.findByRole('button', { name: 'typing@example.com 제거' })).toBeInTheDocument();
  });

  /** 이메일 채널이 켜진 두 작업(1·2)에서 1번 편집을 시작하고 탭을 왕복한다 — 뒤로 가면 개요 탭(이메일 칸)이 언마운트된다 */
  async function editEmailAfterTabRoundTrip(typed: string) {
    const config = { channels: [{ type: 'EMAIL', recipientUserIds: [], recipientEmails: ['dup@example.com'] }] };
    const view = renderReuse({
      path: '/ai-insights/jobs/2',
      handlers: [1, 2].flatMap((id) => jobDetailHandlers(id, { job: createJob({ id, config }) })),
    });
    await screen.findByRole('button', { name: '편집' });
    await pushHistoryEntry('/ai-insights/jobs/1');
    await view.user.click(await screen.findByRole('button', { name: '편집' }));
    await view.user.click(screen.getByRole('tab', { name: '모니터링' }));
    await expectTabSelected('모니터링');
    await view.user.click(screen.getByRole('tab', { name: '개요' }));
    await expectTabSelected('개요');
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();
    await view.user.type(await emailBox(), typed);
    return view;
  }

  it.each([
    ['형식이 틀린', 'typing@', '올바른 이메일 형식이 아닙니다'],
    ['이미 있는', 'dup@example.com', '이미 추가된 이메일입니다'],
  ])('%s 외부 이메일만 치던 중에도 미저장으로 잡히고, 탭이 바뀌어도 글자와 오류가 남는다 (WD-1926 리뷰 후속)', async (_, typed, error) => {
    const { user } = await editEmailAfterTabRoundTrip(typed);
    expect(screen.getByText('미저장 변경사항')).toBeInTheDocument();

    await goBack();
    await expectTabSelected('모니터링');
    expect(leaveDialog()).not.toBeInTheDocument();
    await goForward();
    await expectTabSelected('개요');

    expect(await emailBox()).toHaveValue(typed);
    expect(screen.getByText(error)).toBeInTheDocument();

    // 탭 클릭도 같다
    await user.click(screen.getByRole('tab', { name: '모니터링' }));
    await expectTabSelected('모니터링');
    await user.click(screen.getByRole('tab', { name: '개요' }));
    await expectTabSelected('개요');
    expect(await emailBox()).toHaveValue(typed);
  });

  it('치던 외부 이메일은 편집을 취소하면 비워진다 (WD-1926 리뷰 후속)', async () => {
    const { user } = await editEmailAfterTabRoundTrip('typing@');
    await user.click(screen.getByRole('button', { name: '취소' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));
    await user.click(await screen.findByRole('button', { name: '편집' }));
    expect(await emailBox()).toHaveValue('');
  });

  it('치던 외부 이메일은 다른 작업으로 옮기거나 이메일 채널을 끄면 비워진다 (WD-1926 리뷰 후속)', async () => {
    const { user, location } = await editEmailAfterTabRoundTrip('typing@');
    await user.click(screen.getByRole('checkbox', { name: '이메일' }));
    await user.click(screen.getByRole('checkbox', { name: '이메일' }));
    expect(await emailBox()).toHaveValue('');

    await user.type(await emailBox(), 'typing@');
    // 탭 기록 둘(모니터링·개요)을 지나 2번 작업으로 — 치던 글자가 있으니 떠날 때 묻는다
    await goBack();
    await expectTabSelected('모니터링');
    await goBack();
    await expectTabSelected('개요');
    await goBack();
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(location()).toBe('/ai-insights/jobs/2'));
    await user.click(await screen.findByRole('button', { name: '편집' }));
    expect(await emailBox()).toHaveValue('');
  });

  it('커스텀 메트릭 창이 열려 있으면 탭만 바뀌는 뒤로 가기도 묻는다 (WD-1926 리뷰 후속)', async () => {
    const job = createJob({ id: 1, config: anomalyConfig([SYSTEM_METRIC]) });
    const view = renderReuse({ path: '/ai-insights/jobs/1', handlers: tabHandlers(job) });
    await editThenOpenMonitoring(view);
    await view.user.click(screen.getByRole('button', { name: '커스텀 메트릭' }));
    await view.user.type(await screen.findByLabelText('메트릭 이름'), '주문 수');

    await goBack();

    await view.user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(leaveDialog()).not.toBeInTheDocument());
    expect(view.location()).toBe('/ai-insights/jobs/1?tab=monitoring');
    expect(screen.getByLabelText('메트릭 이름')).toHaveValue('주문 수');

    // 창을 닫으면 다시 묻지 않는다
    await view.user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '취소' }));
    await goBack();
    await expectTabSelected('개요');
    expect(leaveDialog()).not.toBeInTheDocument();
  });

  it('다른 변경 없이 커스텀 메트릭 창만 열었어도 묻고, 이탈하면 창을 닫고 탭을 옮긴다 (WD-1926 리뷰 후속)', async () => {
    const job = createJob({ id: 1, config: anomalyConfig([SYSTEM_METRIC]) });
    const { user } = renderReuse({ path: '/ai-insights/jobs/1', handlers: tabHandlers(job) });
    await user.click(await screen.findByRole('button', { name: '편집' }));
    await user.click(screen.getByRole('tab', { name: '모니터링' }));
    await expectTabSelected('모니터링');
    await user.click(screen.getByRole('button', { name: '커스텀 메트릭' }));
    await screen.findByLabelText('메트릭 이름');

    await goBack();
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '이탈' }));

    await expectTabSelected('개요');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(leaveDialog()).not.toBeInTheDocument();
  });

  /** /jobs/2 → /jobs/1 로 온 뒤 편집하고 탭을 옮겼다가 묻지 않고 되돌아온다 — 한 번 더 뒤로 가면 다른 작업이다 */
  async function backToOtherJobAfterTabMove() {
    const view = renderReuse({ path: '/ai-insights/jobs/2', handlers: tabHandlers() });
    await screen.findByRole('button', { name: '편집' });
    await pushHistoryEntry('/ai-insights/jobs/1');
    await editThenOpenMonitoring(view);
    await goBack();
    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1'));
    await expectTabSelected('개요');
    expect(leaveDialog()).not.toBeInTheDocument();

    await goBack();

    return { ...view, dialog: await screen.findByRole('alertdialog') };
  }

  it('탭을 옮겨 온 뒤 다른 작업으로 뒤로 가면 묻고, 취소하면 주소와 편집이 남는다 (WD-1926)', async () => {
    const { user, location, dialog } = await backToOtherJobAfterTabMove();

    await user.click(within(dialog).getByRole('button', { name: '취소' }));

    await waitFor(() => expect(leaveDialog()).not.toBeInTheDocument());
    await waitFor(() => expect(location()).toBe('/ai-insights/jobs/1'));
    expect(nameBox()).toHaveValue('고친 이름');
  });

  it('같은 상황에서 이탈을 고르면 다른 작업으로 가고 편집을 버린다 (WD-1926)', async () => {
    const { user, location, dialog } = await backToOtherJobAfterTabMove();

    await user.click(within(dialog).getByRole('button', { name: '이탈' }));

    await waitFor(() => expect(location()).toBe('/ai-insights/jobs/2'));
    expect(await screen.findByRole('button', { name: '편집' })).toBeInTheDocument();
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();
  });

  it('새 작업에서는 탭만 바뀌는 뒤로 가기도 지금처럼 묻는다 (WD-1926)', async () => {
    const { user } = renderReuse({ path: '/ai-insights/jobs/new' });
    await screen.findByRole('heading', { name: '새 스마트 작업' });
    await user.click(screen.getByRole('tab', { name: '모니터링' }));
    await expectTabSelected('모니터링');
    await user.click(screen.getByRole('tab', { name: '개요' }));
    await expectTabSelected('개요');
    await user.type(nameBox(), '쓰다 만 이름');

    await goBack();

    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(leaveDialog()).not.toBeInTheDocument());
    expect(nameBox()).toHaveValue('쓰다 만 이름');
  });
});

describe('새 작업 폼 — 다음 실행 서버 미리보기 (WD-391·WD-1363)', () => {
  const PREVIEW = '/proactive/jobs/cron-preview';
  const banner = () => screen.getByText(/다음 실행:/);

  it('기본 주기(매일 09:00, 서울)의 다음 실행을 서버가 준 시각으로 보이고 cron·시간대·개수를 쿼리로 보낸다', async () => {
    const preview = captureRequests('get', PREVIEW, () => HttpResponse.json(createCronPreview(['2026-01-02T00:00:00Z'])));
    renderNew({ handlers: [preview.handler] });

    // 서버가 준 UTC 00:00 = 서울 09:00
    await waitFor(() => expect(banner()).toHaveTextContent('09:00'));
    expect(banner()).toHaveTextContent('KST');
    const last = preview.calls.at(-1)!.url.searchParams;
    expect(last.get('cron')).toBe('0 9 * * *');
    expect(last.get('timezone')).toBe('Asia/Seoul');
    expect(last.get('count')).toBe('1');
  });

  it('서머타임 해제일 — 직접 입력한 cron 과 뉴욕 시간대를 보내고 서버가 준 1:30 EDT 를 보인다', async () => {
    // 뉴욕 해제일(2026-11-01) 매일 1:30 은 겹친 1시대 중 첫 번째(EDT, 05:30Z) 한 번만 돈다
    const preview = captureRequests('get', PREVIEW, () => HttpResponse.json(createCronPreview(['2026-11-01T05:30:00Z'])));
    const { user } = renderNew({ handlers: [preview.handler] });
    await screen.findByRole('heading', { name: '새 스마트 작업' });

    await user.click(document.getElementById('job-timezone') as HTMLElement);
    await user.click(await screen.findByRole('option', { name: /^America\/New_York/ }));
    await user.click(document.getElementById('job-cron-preset') as HTMLElement);
    await user.click(await screen.findByRole('option', { name: '직접 입력' }));
    await user.type(screen.getByPlaceholderText('0 9 * * *'), '30 1 * * *');

    await waitFor(() => expect(preview.calls.at(-1)!.url.searchParams.get('cron')).toBe('30 1 * * *'));
    expect(preview.calls.at(-1)!.url.searchParams.get('timezone')).toBe('America/New_York');
    // 고정 표의 약어(EST)가 아니라 그 날짜의 실제 약어(EDT)를 붙인다
    await waitFor(() => expect(banner()).toHaveTextContent('01:30'));
    expect(banner()).toHaveTextContent('EDT');
  });

  it('서버가 거부하면(400) 그 문구로 계산할 수 없다고 안내하고 「다음 실행:」은 없다', async () => {
    const preview = captureRequests('get', PREVIEW, () =>
      HttpResponse.json(
        { status: 400, error: 'Bad Request', message: '유효하지 않은 cron 표현식입니다: "61 9 * * *" — 「분」 칸의 값 "61" 이(가) 올바르지 않습니다 (허용 범위 0~59)' },
        { status: 400 },
      ),
    );
    renderNew({ handlers: [preview.handler] });

    expect(await screen.findByText(/다음 실행을 계산할 수 없습니다: 유효하지 않은 cron 표현식입니다/)).toBeInTheDocument();
    expect(screen.queryByText(/다음 실행:/)).not.toBeInTheDocument();
  });

  it('다음 실행 배너의 아이콘은 이모지가 아니라 일정 svg 아이콘 하나다 (WD-1363)', async () => {
    renderNew({ handlers: [captureRequests('get', PREVIEW, () => HttpResponse.json(createCronPreview(['2026-01-02T00:00:00Z']))).handler] });

    const status = (await screen.findByText(/다음 실행:/)).closest('[role="status"]') as HTMLElement;
    expect(status).not.toBeNull();
    const icons = status.querySelectorAll('svg');
    expect(icons).toHaveLength(1);
    expect(icons[0].getAttribute('class')).toMatch(/lucide-calendar-clock/);
    expect(status).not.toHaveTextContent('📅');
  });
});

// 약어·UTC 시차가 연중 고정 문자열이라 서머타임 기간에 틀렸다 — 시계를 고정해 그 날짜 기준 이름표가 나오는지 본다 (WD-417)
describe('새 작업 폼 — 타임존 이름표 날짜 기준 약어·시차 (WD-417)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** 시계(Date 만)를 고정하고 새 작업 화면에서 실행 주기를 직접 입력(30 1 * * *)으로 둔 뒤 시간대를 고른다 */
  async function pickTimezone(now: string, tz: string, nextFireTime: string) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(now));
    const preview = captureRequests('get', '/proactive/jobs/cron-preview', () => HttpResponse.json(createCronPreview([nextFireTime])));
    const view = renderNew({ handlers: [preview.handler] });
    await screen.findByRole('heading', { name: '새 스마트 작업' });
    await view.user.click(document.getElementById('job-cron-preset') as HTMLElement);
    await view.user.click(await screen.findByRole('option', { name: '직접 입력' }));
    await view.user.type(screen.getByPlaceholderText('0 9 * * *'), '30 1 * * *');
    await view.user.click(document.getElementById('job-timezone') as HTMLElement);
    await view.user.click(await screen.findByRole('option', { name: new RegExp('^' + tz + ' ') }));
    return view;
  }

  it('서머타임 기간(10월)에는 뉴욕을 EDT·UTC-4, 시드니를 AEDT·UTC+11 로 보이고 다음 실행에도 그 약어를 붙인다', async () => {
    // 2026-10-29 12:00 UTC — 뉴욕은 EDT, 시드니는 AEDT 기간. 10-30 01:30 EDT = 05:30Z
    const { user } = await pickTimezone('2026-10-29T12:00:00Z', 'America/New_York', '2026-10-30T05:30:00Z');

    await waitFor(() => expect(screen.getByText('다음 실행:')).toHaveTextContent(/01:30 EDT/));
    expect(document.getElementById('job-timezone')).toHaveTextContent('America/New_York (EDT, UTC-4)');

    // 목록의 다른 시간대도 같은 날짜 기준이다
    await user.click(document.getElementById('job-timezone') as HTMLElement);
    expect(await screen.findByRole('option', { name: 'Australia/Sydney (AEDT, UTC+11)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Europe/London (GMT, UTC+0)' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Asia/Seoul (KST, UTC+9)' })).toBeInTheDocument();
  });

  it('표준시 기간(11월 중순)에는 뉴욕을 EST·UTC-5 로 보인다', async () => {
    // 2026-11-10 — 뉴욕 서머타임(11-01 종료) 뒤. 11-11 01:30 EST = 06:30Z
    await pickTimezone('2026-11-10T12:00:00Z', 'America/New_York', '2026-11-11T06:30:00Z');

    await waitFor(() => expect(document.getElementById('job-timezone')).toHaveTextContent('America/New_York (EST, UTC-5)'));
    await waitFor(() => expect(screen.getByText('다음 실행:')).toHaveTextContent(/01:30 EST/));
  });
});

// 실행 이력 행 클릭 판정 (WD-1291) — 새 탭·같은 탭 이동은 window.open 인자와 주소로 본다. 글자 끌기·Shift 클릭은 E2E 에 @input 으로 남아 있다
describe('작업 상세 — 실행 이력 행 클릭 판정 (WD-1291)', () => {
  const executions = [1, 2, 3].map((id) => createJobExecution({ id, jobId: 1, status: 'COMPLETED' }));
  const OPEN_URL = '/ai-insights/jobs/1/executions/1';
  /** 「실행 시간」 칸 — 시작 시각 링크 바깥의 칸 자체를 눌러 행 판정을 시험한다 */
  const firstCell = async () => {
    await waitFor(() => expect(within(screen.getByRole('tabpanel', { name: /실행 이력/ })).queryAllByRole('row')).toHaveLength(4));
    return within(screen.getByRole('tabpanel', { name: /실행 이력/ })).getAllByRole('row')[1].querySelectorAll('td')[0] as HTMLElement;
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Ctrl 클릭은 새 탭 인자로 window.open 을 부르고 지금 화면은 실행 이력 탭에 남는다', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { user, location } = renderDetail({ path: '/ai-insights/jobs/1?tab=executions', executions });
    const cell = await firstCell();

    await user.keyboard('{Control>}');
    await user.click(cell);
    await user.keyboard('{/Control}');

    expect(open.mock.calls).toEqual([[OPEN_URL, '_blank', 'noopener']]);
    expect(location()).toBe('/ai-insights/jobs/1?tab=executions');
  });

  it('가운데 클릭은 새 탭 인자로 window.open 을 부르고 지금 화면은 남는다', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { user, location } = renderDetail({ path: '/ai-insights/jobs/1?tab=executions', executions });

    await user.pointer({ keys: '[MouseMiddle]', target: await firstCell() });

    expect(open.mock.calls).toEqual([[OPEN_URL, '_blank', 'noopener']]);
    expect(location()).toBe('/ai-insights/jobs/1?tab=executions');
  });

  it('글자를 고르지 않은 일반 클릭은 새 탭 없이 같은 화면에서 실행 상세로 이동한다', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { user, location } = renderDetail({ path: '/ai-insights/jobs/1?tab=executions', executions });

    await user.click(await firstCell());

    expect(location()).toBe(OPEN_URL);
    expect(open).not.toHaveBeenCalled();
  });
});

describe('새 작업 — 양식이 50건을 넘을 때 (WD-1321)', () => {
  it('「리포트 양식 (선택)」에서 51번째 이후 양식을 고를 수 있다', async () => {
    // 빌트인 3 + 커스텀 260 = 263건을 page·size 쿼리대로 잘라 주는 목록 — 서버 기본 50건에서 잘리면 뒤쪽 양식이 선택 상자에서 사라진다
    const all = [
      ...[1, 2, 3].map((id) => createTemplate({ id, name: '기본 양식 ' + id, builtin: true })),
      ...Array.from({ length: 260 }, (_, i) => createTemplate({ id: 100 + i, name: 'zzcap' + String(i).padStart(2, '0'), builtin: false })),
    ];
    const { user } = renderNew({
      handlers: [
        http.get(PROACTIVE + '/templates', ({ request }) => {
          const params = new URL(request.url).searchParams;
          const page = Number(params.get('page') ?? 0);
          const size = Math.min(Number(params.get('size') ?? 50));
          return HttpResponse.json(all.slice(page * size, (page + 1) * size));
        }),
      ],
    });

    // 전체 목록을 다 읽은 뒤에야 마지막 양식이 선택지에 있다 — 첫 페이지만 받은 상태에서 열면 비활성·미완성일 수 있다
    await waitFor(() => expect(document.getElementById('job-template')).toBeEnabled());
    await user.click(document.getElementById('job-template') as HTMLElement);
    await user.click(await screen.findByRole('option', { name: 'zzcap259' }));

    expect(document.getElementById('job-template')).toHaveTextContent('zzcap259');
  });
});

// ── 실행 이력 「더 보기」 — E2E load-more-error 중 작업을 바꿀 때의 목록 격리를 옮겼다(WD-1438). 포커스·키보드·오프라인·시계 의존 시험은 E2E 에 @input·@platform 으로 남아 있다. ──
const FAIL_MESSAGE = '다음 목록을 불러오지 못했습니다. 다시 시도하세요.';

const executionRows = (n: number, jobId = 1, firstId = 1) =>
  Array.from({ length: n }, (_, i) =>
    createJobExecution({ id: firstId + i, jobId, startedAt: `2024-01-01T09:${String(i % 60).padStart(2, '0')}:00Z` }),
  );

/** 앱 안에서 주소만 옮긴다(페이지 재로드 없이) — 작업 상세가 캐시돼 있으면 로딩 화면이 탭을 내리지 않아 key 가 없으면 상태가 남는다 */
async function gotoJob(id: number) {
  await act(async () => {
    window.history.pushState({}, '', `/ai-insights/jobs/${id}?tab=executions`);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}

const rowLinks = () => screen.queryAllByRole('link', { name: /\(.*\)$/ });

describe('실행 이력 「더 보기」 — 조회 실패 (WD-1878)', () => {
  /** limit=40 만 status 로 실패하는 작업 1 의 실행 이력을 열고 첫 20건을 기다린다 */
  async function renderExecutions(status: number) {
    const view = renderAiInsight(<ProactiveJobDetailPage />, {
      path: '/ai-insights/jobs/1?tab=executions',
      route: ROUTE,
      handlers: [
        http.get(`${PROACTIVE}/jobs/1/executions`, ({ request }) => {
          const limit = Number(new URL(request.url).searchParams.get('limit') ?? '20');
          return limit === 40 ? HttpResponse.json({ status }, { status }) : HttpResponse.json(executionRows(limit));
        }),
        ...jobDetailHandlers(1),
      ],
    });
    await waitFor(() => expect(rowLinks()).toHaveLength(20));
    return view;
  }

  it('403 이면 받은 행은 남고 권한 안내만 보이며 초점은 안내 상자가 받는다', async () => {
    const { user } = await renderExecutions(403);

    screen.getByRole('button', { name: '더 보기' }).focus();
    await user.keyboard('{Enter}');

    expect(await screen.findByText('실행 이력 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.')).toBeInTheDocument();
    expect(rowLinks()).toHaveLength(20);
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '더 보기' })).not.toBeInTheDocument();
    const box = document.querySelector('[data-load-failure]');
    await waitFor(() => expect(box).toHaveFocus());
    expect(box).toHaveAttribute('tabindex', '-1');
  });

  it('「다시 시도」도 실패하면 안내를 다시 낭독하고 초점은 「다시 시도」에 남는다', async () => {
    const { user } = await renderExecutions(500);
    await user.click(screen.getByRole('button', { name: '더 보기' }));
    await waitFor(() => expect(screen.getByText(FAIL_MESSAGE)).not.toHaveAttribute('aria-hidden'));
    const first = screen.getByText(FAIL_MESSAGE);

    screen.getByRole('button', { name: '다시 시도' }).focus();
    await user.keyboard('{Enter}');

    await waitFor(() => expect(screen.getByText(FAIL_MESSAGE)).not.toBe(first));
    expect(screen.getByRole('button', { name: '다시 시도' })).toHaveFocus();
  });
});

describe('실행 이력 「더 보기」 — 작업 바꾸기', () => {
  it('작업을 바꾸면 이전 작업의 실행 이력 실패 안내가 남지 않는다 (WD-956 리뷰 후속)', async () => {
    const calls: number[] = [];
    const { user } = renderAiInsight(<ProactiveJobDetailPage />, {
      path: '/ai-insights/jobs/2?tab=executions',
      route: ROUTE,
      handlers: [
        http.get(`${PROACTIVE}/jobs/2/executions`, () => HttpResponse.json([])),
        http.get(`${PROACTIVE}/jobs/1/executions`, ({ request }) => {
          const limit = Number(new URL(request.url).searchParams.get('limit') ?? '20');
          calls.push(limit);
          return limit === 40 ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json(executionRows(limit));
        }),
        ...jobDetailHandlers(1),
        ...jobDetailHandlers(2),
      ],
    });
    // B 작업(2)을 먼저 열어 캐시에 둔 뒤 A 작업(1)으로 옮긴다
    expect(await screen.findByRole('tab', { name: /실행 이력/ })).toBeInTheDocument();
    await gotoJob(1);
    await waitFor(() => expect(rowLinks()).toHaveLength(20));
    await user.click(screen.getByRole('button', { name: '더 보기' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(FAIL_MESSAGE));

    await gotoJob(2);

    await waitFor(() => expect(window.location.pathname).toBe('/ai-insights/jobs/2'));
    await waitFor(() => expect(rowLinks()).toHaveLength(0));
    expect(screen.queryAllByRole('alert').filter((a) => a.textContent?.includes(FAIL_MESSAGE))).toHaveLength(0);
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });

  it('작업을 바꾸면 새 작업의 응답 전에 이전 작업의 실행 행이 한 순간도 보이지 않는다 (WD-965)', async () => {
    // 이 시험이 지키는 것: 작업 전환 시 새 작업은 이전 작업의 행을 보이지 않는다.
    // 페이지의 key={jobId} 재마운트와 useJobExecutions 의 placeholderData jobId 가드 어느 쪽이든 이를 만족시킨다.
    // 작업 2 의 상세는 「개요」 탭으로 먼저 열어 캐시에 둔다 — 상세가 로딩이면 탭이 통째로 내려가 두 안전장치가 없어도 통과하기 때문이다(실행 이력은 아직 안 읽음).
    const gate = createGate();
    let job2Requests = 0;
    renderAiInsight(<ProactiveJobDetailPage />, {
      path: '/ai-insights/jobs/2?tab=overview',
      route: ROUTE,
      handlers: [
        http.get(`${PROACTIVE}/jobs/1/executions`, ({ request }) =>
          HttpResponse.json(executionRows(Number(new URL(request.url).searchParams.get('limit') ?? '20'))),
        ),
        // 2번 작업은 실행 id 를 101 부터 다르게 두고, 응답을 시험이 풀 때까지 붙잡는다
        http.get(`${PROACTIVE}/jobs/2/executions`, async () => {
          job2Requests += 1;
          await gate.promise;
          return HttpResponse.json(executionRows(3, 2, 101));
        }),
        ...jobDetailHandlers(1),
        ...jobDetailHandlers(2),
      ],
    });
    const linksOf = (jobId: number) => document.querySelectorAll(`a[href*="/jobs/${jobId}/executions/"]`);
    // 작업 2 상세를 캐시에 둔 뒤 작업 1 의 실행 이력으로 옮긴다
    expect(await screen.findByRole('tab', { name: '개요' })).toBeInTheDocument();
    await gotoJob(1);
    await waitFor(() => expect(linksOf(1)).toHaveLength(20));

    await gotoJob(2);
    await waitFor(() => expect(window.location.pathname).toBe('/ai-insights/jobs/2'));
    // 2번 탭이 마운트된 뒤에야 나가는 2번 실행 이력 요청을 기다린 다음에 즉시 확인한다
    await waitFor(() => expect(job2Requests).toBeGreaterThan(0));
    // 2번 작업 응답 대기 중: 1번 행도, 아직 오지 않은 2번 행도 없다
    expect(linksOf(1)).toHaveLength(0);
    expect(linksOf(2)).toHaveLength(0);

    gate.release();
    await waitFor(() => expect(linksOf(2)).toHaveLength(3));
    expect(linksOf(1)).toHaveLength(0);
  });
});

// 탭을 한 번 누르면 이력이 한 칸만 쌓여야 뒤로 가기 한 번에 앞 탭으로 돌아간다 (WD-1768)
describe('탭 이력 (WD-1768)', () => {
  const DETAIL_URL = '/ai-insights/jobs/1';
  const tab = (name: string) => screen.getByRole('tab', { name });

  /** 작업 1 상세를 열고 본문이 뜰 때까지 기다린다 */
  async function openDetail() {
    const view = renderDetail();
    await screen.findByRole('heading', { name: '매일 현황 리포트' });
    return view;
  }

  it('탭을 차례로 누르면 뒤로 한 번마다 한 탭씩 돌아간다', async () => {
    const { location } = await openDetail();

    pressTabInOneRender(tab('실행 이력'));
    await expectTabSelected('실행 이력');
    expect(location()).toBe(DETAIL_URL + '?tab=executions');
    pressTabInOneRender(tab('개요'));
    await expectTabSelected('개요');
    expect(location()).toBe(DETAIL_URL + '?tab=overview');

    await goBack();
    await waitFor(() => expect(location()).toBe(DETAIL_URL + '?tab=executions'));
    await expectTabSelected('실행 이력');

    await goBack();
    await waitFor(() => expect(location()).toBe(DETAIL_URL));
    await expectTabSelected('개요');
  });

  it('화살표 키로 옮긴 탭도 뒤로 한 번에 돌아간다', async () => {
    const { user, location } = await openDetail();

    act(() => tab('개요').focus());
    await user.keyboard('{ArrowRight}');
    await expectTabSelected('모니터링');
    expect(location()).toBe(DETAIL_URL + '?tab=monitoring');

    await goBack();
    await waitFor(() => expect(location()).toBe(DETAIL_URL));
    await expectTabSelected('개요');
  });
});

// 토스트는 탭·작업·화면이 바뀐 뒤에도 눌리므로, 버튼은 렌더 때 값이 아니라 누르는 순간의 주소를 봐야 한다 (WD-1779)
describe('작업 상세 — 토스트 버튼은 누르는 순간의 주소를 본다 (WD-1779)', () => {
  const DETAIL_URL = '/ai-insights/jobs/1';
  const EXECUTIONS_URL = DETAIL_URL + '?tab=executions';
  const CASES = [
    {
      button: '결과 보기',
      message: '"매일 현황 리포트" 실행이 시작되었습니다.',
      respond: () => new HttpResponse(null, { status: 202 }),
    },
    {
      button: '실행 이력',
      message: '이미 실행 중인 작업입니다.',
      respond: () =>
        HttpResponse.json(
          { status: 409, error: 'Conflict', code: 'PROACTIVE_JOB_ALREADY_RUNNING', message: '이미 실행 중인 작업입니다.' },
          { status: 409 },
        ),
    },
  ].map((c) => [c.button, c] as const);

  /** 작업 1 상세를 열고 본문이 뜰 때까지 기다린다 — 다른 작업(2)으로 옮기는 시험을 위해 작업 2 도 깔아 둔다 */
  async function openDetail(respond: () => Response) {
    const run = captureRequests('post', '/proactive/jobs/1/execute', respond);
    const view = renderDetail({
      handlers: [run.handler, ...jobDetailHandlers(2, { job: createJob({ id: 2, name: '다른 작업' }) })],
    });
    await screen.findByRole('heading', { name: '매일 현황 리포트' });
    return view;
  }

  /** 「지금 실행」을 눌러 토스트를 띄운다 */
  async function execute(view: Awaited<ReturnType<typeof openDetail>>, message: string) {
    await view.user.click(screen.getByRole('button', { name: '지금 실행' }));
    await findToast(message);
  }

  /** 토스트 버튼을 누른다 — 「실행 이력」은 탭 이름과 같아 토스트 안에서 찾는다 */
  async function pressToastButton(view: Awaited<ReturnType<typeof openDetail>>, name: string) {
    await view.user.click(within(await findToast(/.+/)).getByRole('button', { name }));
  }

  /** 누른 토스트가 사라지며 포커스를 되돌리는 것(effect 정리)까지 흘려 보낸다 */
  async function settleToast(message: string) {
    await waitFor(() => expect(screen.queryByText(message)).not.toBeInTheDocument());
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  }

  it.each(CASES)('「%s」를 실행 이력 탭에서 누르면 이력이 늘지 않고 뒤로 한 번에 앞 화면으로 간다', async (button, { message, respond }) => {
    const view = await openDetail(respond);
    pressTabInOneRender(screen.getByRole('tab', { name: '실행 이력' }));
    await expectTabSelected('실행 이력');
    await execute(view, message);
    const before = window.history.length;

    await pressToastButton(view, button);

    expect(window.history.length).toBe(before);
    expect(view.location()).toBe(EXECUTIONS_URL);
    await goBack();
    await waitFor(() => expect(view.location()).toBe(DETAIL_URL));
  });

  it.each(CASES)('「%s」를 화면을 떠난 뒤 눌러도 그 작업의 실행 이력 탭으로 간다', async (button, { message, respond }) => {
    const view = await openDetail(respond);
    await execute(view, message);
    await moveTo('/ai-insights/jobs');
    await waitFor(() => expect(screen.queryByRole('heading', { name: '매일 현황 리포트' })).not.toBeInTheDocument());

    await pressToastButton(view, button);

    await waitFor(() => expect(view.location()).toBe(EXECUTIONS_URL));
  });

  it.each(CASES)('「%s」를 다른 작업의 실행 이력 탭에서 눌러도 원본 작업으로 간다', async (button, { message, respond }) => {
    const view = await openDetail(respond);
    await execute(view, message);
    await moveTo('/ai-insights/jobs/2?tab=executions');
    await screen.findByRole('heading', { name: '다른 작업' });

    await pressToastButton(view, button);

    await waitFor(() => expect(view.location()).toBe(EXECUTIONS_URL));
  });

  // 토스트에서 포커스가 벗어나면 sonner 가 누르기 전 자리(방금 누른 탭)로 되돌리고 Radix 가 그 탭을 다시 고른다 (WD-1779)
  it.each(CASES)('「%s」를 모니터링 탭을 누른 뒤 눌러도 실행 이력 탭으로 간다', async (button, { message, respond }) => {
    const view = await openDetail(respond);
    await execute(view, message);
    const monitoring = screen.getByRole('tab', { name: '모니터링' });
    await view.user.click(monitoring);
    await expectTabSelected('모니터링');
    expect(monitoring).toHaveFocus();
    const before = window.history.length;

    await pressToastButton(view, button);
    await settleToast(message);

    expect(view.location()).toBe(EXECUTIONS_URL);
    await expectTabSelected('실행 이력');
    expect(window.history.length).toBe(before + 1);
    // 포커스가 고르지 않은 모니터링 탭에 남으면 화살표 키가 탭을 건너뛴다 — 고른 탭으로 옮긴다
    expect(screen.getByRole('tab', { name: '실행 이력' })).toHaveFocus();
    await view.user.keyboard('{ArrowLeft}');
    await expectTabSelected('모니터링');
  });

  it.each(CASES)('「%s」를 누른 뒤 다른 버튼으로 옮긴 포커스는 토스트가 사라져도 빼앗기지 않는다', async (button, { message, respond }) => {
    const view = await openDetail(respond);
    await execute(view, message);
    await view.user.click(screen.getByRole('tab', { name: '모니터링' }));
    await expectTabSelected('모니터링');

    await pressToastButton(view, button);
    const clone = screen.getByRole('button', { name: '복제' });
    act(() => clone.focus());
    await settleToast(message);

    expect(clone).toHaveFocus();
    expect(view.location()).toBe(EXECUTIONS_URL);
  });

  // 브라우저 뒤로 가기로 탭이 바뀌면 포커스도 지금 탭으로 따라가야 화살표 키와 토스트의 포커스 되돌리기가 옛 탭을 거치지 않는다 (WD-1779)
  it.each(CASES)('「%s」를 뒤로 가기로 돌아온 실행 이력 탭에서 눌러도 떠난 탭이 이력에 끼지 않는다', async (button, { message, respond }) => {
    const view = await openDetail(respond);
    pressTabInOneRender(screen.getByRole('tab', { name: '실행 이력' }));
    await expectTabSelected('실행 이력');
    await execute(view, message);
    const monitoring = screen.getByRole('tab', { name: '모니터링' });
    await view.user.click(monitoring);
    await expectTabSelected('모니터링');
    expect(monitoring).toHaveFocus();
    await goBack();
    await expectTabSelected('실행 이력');
    expect(screen.getByRole('tab', { name: '실행 이력' })).toHaveFocus();
    const pushState = vi.spyOn(window.history, 'pushState');

    await pressToastButton(view, button);
    await settleToast(message);

    expect(pushState).not.toHaveBeenCalled();
    pushState.mockRestore();
    expect(view.location()).toBe(EXECUTIONS_URL);
  });

  it.each(CASES)('「%s」에 포커스를 둔 채 뒤로 가기로 실행 이력에 돌아와 눌러도 포커스가 떠난 탭에 남지 않는다', async (button, { message, respond }) => {
    const view = await openDetail(respond);
    pressTabInOneRender(screen.getByRole('tab', { name: '실행 이력' }));
    await expectTabSelected('실행 이력');
    await execute(view, message);
    await view.user.click(screen.getByRole('tab', { name: '모니터링' }));
    await expectTabSelected('모니터링');
    const toastButton = within(await findToast(/.+/)).getByRole('button', { name: button });
    act(() => toastButton.focus());
    await goBack();
    await expectTabSelected('실행 이력');

    await view.user.keyboard('{Enter}');
    await settleToast(message);

    expect(view.location()).toBe(EXECUTIONS_URL);
    expect(screen.getByRole('tab', { name: '실행 이력' })).toHaveFocus();
  });

  // 스크린리더는 포커스를 토스트로 옮기지 않고 누르기도 한다
  it.each(CASES)('「%s」를 포커스를 옮기지 않고 눌러도 실행 이력 탭의 포커스가 사라지지 않는다', async (button, { message, respond }) => {
    const view = await openDetail(respond);
    await execute(view, message);
    const executions = screen.getByRole('tab', { name: '실행 이력' });
    await view.user.click(executions);
    await expectTabSelected('실행 이력');
    const toastButton = within(await findToast(/.+/)).getByRole('button', { name: button });

    act(() => toastButton.click());
    await settleToast(message);

    expect(executions).toHaveFocus();
  });

  it.each(CASES)('「%s」를 실행 이력 탭에 포커스를 둔 채 키보드로 누르면 포커스가 그 탭에 남는다', async (button, { message, respond }) => {
    const view = await openDetail(respond);
    await execute(view, message);
    const executions = screen.getByRole('tab', { name: '실행 이력' });
    await view.user.click(executions);
    await expectTabSelected('실행 이력');
    const toastButton = within(await findToast(/.+/)).getByRole('button', { name: button });
    act(() => toastButton.focus());

    await view.user.keyboard('{Enter}');
    await settleToast(message);

    expect(view.location()).toBe(EXECUTIONS_URL);
    expect(executions).toHaveFocus();
  });

  // 돌아온 포커스를 막는 처리가 마우스 클릭의 포커스까지 막으면 Radix 의 클릭 표시가 남아, 다음 Tab 진입이 탭 목록 상자에서 멈춘다 (WD-1779)
  it('탭을 마우스로 누른 뒤 다른 곳에 갔다가 Tab 으로 돌아와도 화살표 키로 탭을 옮긴다', async () => {
    const view = await openDetail(() => new HttpResponse(null, { status: 202 }));
    const monitoring = screen.getByRole('tab', { name: '모니터링' });
    await view.user.click(monitoring);
    await expectTabSelected('모니터링');
    // 탭 목록 바로 앞에서 들어온다
    await view.user.tab({ shift: true });
    expect(screen.getByRole('tablist')).not.toContainElement(document.activeElement as HTMLElement);

    await view.user.tab();
    expect(monitoring).toHaveFocus();
    await view.user.keyboard('{ArrowRight}');

    await expectTabSelected('실행 이력');
  });

  // 토스트는 사라지기까지 잠깐 더 눌린다 — 포커스가 옛 탭으로 되돌아가도 두 번째 누름에서 그 탭으로 튕기지 않아야 한다 (WD-1779)
  it.each(CASES)('「%s」를 모니터링 탭을 누른 뒤 두 번 눌러도 이력이 한 칸만 는다', async (button, { message, respond }) => {
    const view = await openDetail(respond);
    await execute(view, message);
    const monitoring = screen.getByRole('tab', { name: '모니터링' });
    await view.user.click(monitoring);
    await expectTabSelected('모니터링');
    const before = window.history.length;
    const toastButton = within(await findToast(/.+/)).getByRole('button', { name: button });

    await view.user.click(toastButton);
    await view.user.click(toastButton);
    await settleToast(message);

    expect(view.location()).toBe(EXECUTIONS_URL);
    expect(window.history.length).toBe(before + 1);
  });

  // 「편집」은 누른 화면·탭과 상관없이 원본 작업의 개요를 편집 상태로 열어야 한다 — 다시 마운트된 페이지에서는
  // 옛 화면의 setState 가 아무 일도 하지 않으므로 이동 state 로만 전달된다 (WD-1779)
  describe('복제 막힘 토스트의 「편집」', () => {
    const OVERVIEW_URL = DETAIL_URL + '?tab=overview';
    const BLOCKED_MESSAGE = '실행 주기가 없어 복제할 수 없습니다. 편집에서 실행 주기를 정해 저장한 뒤 복제하세요.';

    /** 주기 없는 작업 1 을 열고 「복제」를 눌러 막힘 토스트를 띄운다 */
    async function openBlockedToast(path: string) {
      const view = renderDetail({ job: createJob({ id: 1, cronExpression: null, triggerType: 'BOTH' }), path });
      await view.user.click(await screen.findByRole('button', { name: '복제' }));
      await findToast(BLOCKED_MESSAGE);
      return view;
    }

    /** 편집 상태의 개요 — 탭·저장 버튼·주기 칸을 함께 본다 */
    async function expectEditingOverview() {
      await waitFor(() => expect(document.getElementById('job-cron-preset')).toBeInTheDocument());
      expect(screen.getByRole('button', { name: '저장' })).toBeInTheDocument();
      await expectTabSelected('개요');
    }

    const moveToList = async () => {
      await moveTo('/ai-insights/jobs');
      await waitFor(() => expect(screen.queryByRole('heading', { name: '매일 현황 리포트' })).not.toBeInTheDocument());
    };

    it('개요에서 띄운 「편집」을 실행 이력 탭으로 옮긴 뒤 누르면 개요가 편집 상태로 열린다', async () => {
      const view = await openBlockedToast(OVERVIEW_URL);
      pressTabInOneRender(screen.getByRole('tab', { name: '실행 이력' }));
      await expectTabSelected('실행 이력');

      await pressToastButton(view, '편집');

      await expectEditingOverview();
      expect(view.location()).toBe(OVERVIEW_URL);
    });

    it('개요에서 띄운 「편집」을 목록으로 옮긴 뒤 누르면 원본 작업의 개요가 편집 상태로 열린다', async () => {
      const view = await openBlockedToast(OVERVIEW_URL);
      await moveToList();

      await pressToastButton(view, '편집');

      await expectEditingOverview();
      expect(view.location()).toBe(OVERVIEW_URL);
    });

    it('목록에 갔다가 같은 작업으로 돌아온 뒤 「편집」을 눌러도 편집 상태로 열린다', async () => {
      const view = await openBlockedToast(OVERVIEW_URL);
      await moveToList();
      await moveTo(DETAIL_URL);
      await screen.findByRole('heading', { name: '매일 현황 리포트' });
      expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument();

      await pressToastButton(view, '편집');

      await expectEditingOverview();
    });

    it('실행 이력 탭에서 띄운 「편집」을 개요로 옮긴 뒤 누르면 이력이 늘지 않고 뒤로 한 번에 실행 이력 탭으로 간다', async () => {
      const view = await openBlockedToast(EXECUTIONS_URL);
      pressTabInOneRender(screen.getByRole('tab', { name: '개요' }));
      await expectTabSelected('개요');
      const before = window.history.length;

      await pressToastButton(view, '편집');

      await expectEditingOverview();
      expect(window.history.length).toBe(before);
      await goBack();
      await waitFor(() => expect(view.location()).toBe(EXECUTIONS_URL));
    });

    it('tab 이 없는 개요에서 「편집」을 눌러도 이력이 늘지 않는다', async () => {
      const view = await openBlockedToast(DETAIL_URL);
      const before = window.history.length;

      await pressToastButton(view, '편집');

      await expectEditingOverview();
      expect(window.history.length).toBe(before);
    });

    it('이미 편집 중에 「편집」을 누르면 쓰던 값이 남고 첫 칸에 포커스가 간다', async () => {
      const view = await openBlockedToast(OVERVIEW_URL);
      await view.user.click(within(document.querySelector('header')!).getByRole('button', { name: '편집' }));
      await expectEditingOverview();
      await view.user.clear(nameBox());
      await view.user.type(nameBox(), '바꾼 이름');
      // 포커스를 첫 칸 밖에 두고 누른다 — 토스트가 직전 포커스를 되돌려도 첫 칸 이동과 구별되게
      await view.user.click(promptBox());

      await pressToastButton(view, '편집');

      await waitFor(() => expect(nameBox()).toHaveFocus());
      expect(nameBox()).toHaveValue('바꾼 이름');
    });

    // macOS WebKit 은 마우스로 누른 버튼에 포커스를 주지 않고 감싼 토스트(tabIndex=0)가 받는다 — 그 상태를 흉내 낸다
    it('버튼 대신 토스트가 포커스를 가진 채 「편집」을 눌러도 개요 편집 상태에 남는다', async () => {
      const view = await openBlockedToast(OVERVIEW_URL);
      await view.user.click(screen.getByRole('tab', { name: '실행 이력' }));
      await expectTabSelected('실행 이력');
      const toastItem = await findToast(BLOCKED_MESSAGE);
      act(() => toastItem.closest('li')!.focus());
      expect(toastItem.closest('li')).toHaveFocus();

      fireEvent.click(within(toastItem).getByRole('button', { name: '편집' }));
      await settleToast(BLOCKED_MESSAGE);

      await expectEditingOverview();
      expect(view.location()).toBe(OVERVIEW_URL);
      await waitFor(() => expect(nameBox()).toHaveFocus());
    });

    it('토스트 「편집」 뒤 취소하고 뒤로·앞으로 가도 읽기 모드다', async () => {
      const view = await openBlockedToast(EXECUTIONS_URL);
      await pressToastButton(view, '편집');
      await expectEditingOverview();
      await view.user.click(screen.getByRole('button', { name: '취소' }));
      await waitFor(() => expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument());

      await goBack();
      await waitFor(() => expect(view.location()).toBe(EXECUTIONS_URL));
      await goForward();
      await waitFor(() => expect(view.location()).toBe(OVERVIEW_URL));

      await expectTabSelected('개요');
      expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument();
    });
  });
});

// 주소는 바로 바뀌어도 화면의 탭 값은 늦게 바뀐다 — 그 사이에 원래 탭을 눌러도 마지막 누름이 이겨야 한다 (WD-1823)
describe('탭 잇달아 누르기 (WD-1823)', () => {
  const open = async () => {
    const view = renderDetail();
    await screen.findByRole('heading', { name: '매일 현황 리포트' });
    return view;
  };

  const tabOf = (name: string) => screen.getByRole('tab', { name });
  /** 주소와 선택된 탭이 함께 원래 탭인지 본다 */
  const expectOriginal = (location: () => string) => {
    expect(location()).toBe('/ai-insights/jobs/1?tab=overview');
    expect(tabOf('개요')).toHaveAttribute('aria-selected', 'true');
  };

  it('전환이 끝나기 전에 원래 탭을 다시 누르면 원래 탭에 남는다', async () => {
    const { location } = await open();
    act(() => {
      pressTab(tabOf('모니터링'));
      pressTab(tabOf('개요'));
    });
    expectOriginal(location);
  });

  it('전환이 끝나기 전에 화살표 키로 돌아와도 원래 탭에 남는다', async () => {
    const { location } = await open();
    const other = tabOf('모니터링');
    await act(async () => {
      pressTab(other);
      tapKey(other, 'ArrowLeft');
      await sleep(0);
    });
    expect(tabOf('개요')).toHaveFocus();
    expectOriginal(location);
  });

  it('한 번 누름에 이력은 한 칸만 쌓이고, 선택된 탭을 다시 눌러도 그대로다', async () => {
    const { location } = await open();
    const before = window.history.length;
    act(() => pressTab(tabOf('모니터링')));
    expect(location()).toBe('/ai-insights/jobs/1?tab=monitoring');
    expect(window.history.length).toBe(before + 1);
    act(() => pressTab(tabOf('모니터링')));
    expect(location()).toBe('/ai-insights/jobs/1?tab=monitoring');
    expect(window.history.length).toBe(before + 1);
  });

  it('다른 화면으로 떠나는 중에 기본 탭을 누르면 이 화면에 남는다', async () => {
    const { location } = await open();
    act(() => pressTab(tabOf('모니터링')));
    act(() => {
      // 지연 로딩 화면으로 가는 동안 — 주소는 이미 다음 화면이고 이 화면이 아직 보인다
      window.history.pushState(null, '', '/next-page');
      pressTab(tabOf('개요'));
    });
    expectOriginal(location);
  });

  it('다른 화면으로 떠나는 중에 밖에서 돌아온 초점은 떠나는 이동을 되돌리지 않는다', async () => {
    const { location } = await open();
    act(() => pressTab(tabOf('모니터링')));
    // 토스트로 옮겼던 초점이 옛 자리(개요 탭)로 돌아오는 것과 같게, 초점을 탭 목록 밖에 두고 시작한다
    act(() => tabOf('모니터링').blur());
    act(() => {
      window.history.pushState(null, '', '/next-page');
      tabOf('개요').focus();
    });
    expect(location()).toBe('/next-page');
  });
});

// ───────────────────────────── 받지 못한 외부 이메일이 남으면 저장 막기 (WD-1934) ─────────────────────────────
describe('외부 이메일 칸에 받지 못한 주소가 남음 (WD-1934)', () => {
  const HINT = '개요 탭의 외부 이메일 칸 오류를 고치세요';
  const EMAIL_CHANNEL = { type: 'EMAIL', recipientUserIds: [], recipientEmails: ['dup@example.com'] };
  const emailJob = () => createJob({ id: 1, config: { channels: [EMAIL_CHANNEL] } });
  const saveButton = () => screen.getByRole('button', { name: '저장' });
  const putCapture = () => captureRequests('put', '/proactive/jobs/1', () => HttpResponse.json({ updatedAt: '2026-12-25T00:00:00' }));

  /** 저장 요청에 실린 EMAIL 채널의 외부 주소 */
  const sentEmails = (body: unknown) =>
    (body as { config: { channels: { type: string; recipientEmails: string[] }[] } }).config.channels.find((c) => c.type === 'EMAIL')
      ?.recipientEmails;

  /**
   * 이메일 칸을 벗어나 모니터링 탭으로 간다. 먼저 포커스를 옮기는 이유: 시험 환경은 탭의 mousedown 에서 화면을 바로 바꿔
   * 칸이 blur 없이 사라진다(실제 브라우저는 포커스가 옮겨 가 blur 가 난 뒤에 탭이 바뀐다).
   */
  async function leaveToMonitoring(user: ReturnType<typeof renderDetail>['user']) {
    await user.tab();
    await user.click(screen.getByRole('tab', { name: /모니터링/ }));
  }

  /** 이메일 채널이 켜진 작업의 편집을 연다 */
  async function openEdit(job = emailJob(), handlers: RequestHandler[] = []) {
    const put = putCapture();
    const { user } = renderDetail({ job, handlers: [put.handler, ...handlers] });
    await enterEdit(user);
    return { user, put };
  }

  const HANA = { userId: 28, name: '김하나', email: 'hana@example.com' };
  const DURI = { userId: 29, name: '이두리', email: 'duri@example.com' };
  const REGISTERED_ERROR = '등록 사용자로 이미 선택된 주소입니다';

  /** 등록 사용자가 골라진 작업의 편집을 열고, 그중 김하나의 주소를 외부 이메일 칸에 쳐 중복 오류를 띄운다 */
  async function openWithHanaTyped(users: (typeof HANA)[], respond: Parameters<typeof http.get>[1]) {
    const channel = { type: 'EMAIL', recipientUserIds: users.map((u) => u.userId), recipientEmails: [] };
    const job = createJob({ id: 1, config: { channels: [channel] } });
    const view = await openEdit(job, [http.get(PROACTIVE + '/jobs/recipients', respond)]);
    await screen.findByText(users[users.length - 1].name);
    await view.user.type(await emailBox(), HANA.email);
    await view.user.tab();
    expect(await screen.findByText(REGISTERED_ERROR)).toBeInTheDocument();
    return view;
  }

  it.each([
    ['형식이 틀린', 'boss@example'],
    ['이미 있는', 'dup@example.com'],
  ])('%s 주소를 둔 채 모니터링 탭으로 가도 저장이 막히고 이유가 보이며, 지우면 저장된다', async (_, typed) => {
    const { user, put } = await openEdit();
    await user.type(await emailBox(), typed);
    await leaveToMonitoring(user);

    expect(saveButton()).toBeDisabled();
    expect(saveButton()).toHaveAccessibleDescription(HINT);
    await expectNoRequest(put.calls);

    await user.click(screen.getByRole('tab', { name: '개요' }));
    await user.clear(await emailBox());
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
    await user.click(saveButton());

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(sentEmails(put.calls[0].body)).toEqual(['dup@example.com']);
  });

  it('틀린 주소를 고치면 그 주소까지 저장된다', async () => {
    const { user, put } = await openEdit();
    await user.type(await emailBox(), 'boss@example');
    await leaveToMonitoring(user);
    await user.click(screen.getByRole('tab', { name: '개요' }));
    await user.type(await emailBox(), '.com{Enter}');
    await user.click(saveButton());

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(sentEmails(put.calls[0].body)).toEqual(['dup@example.com', 'boss@example.com']);
  });

  it('올바른 주소를 쓰고 바로 「저장」을 누르면 그 주소까지 저장된다', async () => {
    const { user, put } = await openEdit();
    await user.type(await emailBox(), 'boss@example.com');
    await user.click(saveButton());

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(sentEmails(put.calls[0].body)).toEqual(['dup@example.com', 'boss@example.com']);
  });

  it.each(['boss@example.com,', '<boss@example.com>'])(
    '저장이 받지 않는 %s 를 붙여 넣고 바로 「저장」을 누르면 태그가 되지 않고 칸에 오류가 보이며, 고치면 저장된다 (WD-1937)',
    async (pasted) => {
      const { user, put } = await openEdit();
      await user.click(await emailBox());
      await user.paste(pasted);
      await user.click(saveButton());

      expect(await screen.findByText('올바른 이메일 형식이 아닙니다')).toBeInTheDocument();
      expect(await emailBox()).toHaveValue(pasted);
      expect(screen.queryByRole('button', { name: `${pasted} 제거` })).not.toBeInTheDocument();
      await expectNoRequest(put.calls);

      await user.clear(await emailBox());
      await user.type(await emailBox(), 'boss@example.com{Enter}');
      await user.click(saveButton());
      await waitFor(() => expect(put.calls).toHaveLength(1));
      expect(sentEmails(put.calls[0].body)).toEqual(['dup@example.com', 'boss@example.com']);
    },
  );

  it('칸에 공백만 있으면 지금처럼 저장된다', async () => {
    const { user, put } = await openEdit();
    await user.type(await emailBox(), '  ');
    await user.click(saveButton());

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(sentEmails(put.calls[0].body)).toEqual(['dup@example.com']);
  });

  it('중복 오류 뒤 원래 태그를 빼고 Enter 를 치면 들어가고 저장이 풀린다', async () => {
    const { user } = await openEdit();
    await user.type(await emailBox(), 'dup@example.com');
    await user.tab();
    expect(saveButton()).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'dup@example.com 제거' }));
    await user.type(await emailBox(), '{Enter}');

    expect(screen.getByRole('button', { name: 'dup@example.com 제거' })).toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
  });

  it('중복 오류 뒤 원래 태그를 빼면 바로 오류가 풀리고, 칸의 주소까지 저장된다', async () => {
    const { user, put } = await openEdit();
    await user.type(await emailBox(), 'DUP@example.com');
    await user.tab();
    expect(screen.getByText('이미 추가된 이메일입니다')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'dup@example.com 제거' }));

    expect(screen.queryByText('이미 추가된 이메일입니다')).not.toBeInTheDocument();
    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
    // 뺀 주소가 저절로 태그로 되살아나지 않는다 — 칸에만 남는다
    expect(screen.queryByRole('button', { name: /example\.com 제거$/ })).not.toBeInTheDocument();
    await user.click(saveButton());

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(sentEmails(put.calls[0].body)).toEqual(['DUP@example.com']);
  });

  it('등록 사용자와 겹친 오류는 그 사용자를 빼면 풀리고, 남은 사용자를 조회하는 동안에는 풀리지 않는다', async () => {
    const gate = createGate();
    // 사용자를 한 명 빼면 남은 한 명을 다시 조회한다 — 그 응답만 붙잡아 둔다
    const { user, put } = await openWithHanaTyped([HANA, DURI], async ({ request }) => {
      const ids = new URL(request.url).search;
      const found = [HANA, DURI].filter((u) => ids.includes(String(u.userId)));
      if (found.length === 1) await gate.promise;
      return HttpResponse.json(found);
    });

    // 겹치지 않는 사용자를 뺀다 — 조회 중에도, 끝난 뒤에도 오류가 남는다
    await user.click(screen.getByRole('button', { name: '이두리 빼기' }));
    await sleep(50);
    expect(screen.getByText(REGISTERED_ERROR)).toBeInTheDocument();
    gate.release();
    await sleep(50);
    expect(screen.getByText(REGISTERED_ERROR)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();

    // 겹치는 사용자를 뺀다
    await user.click(screen.getByRole('button', { name: '김하나 빼기' }));
    await waitFor(() => expect(screen.queryByText(REGISTERED_ERROR)).not.toBeInTheDocument());
    await user.click(saveButton());

    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(sentEmails(put.calls[0].body)).toEqual(['hana@example.com']);
  });

  it('등록 사용자 조회가 실패하면 겹친 오류를 풀지 않는다', async () => {
    let failed = 0;
    const { user } = await openWithHanaTyped([HANA, DURI], ({ request }) => {
      if (new URL(request.url).search.includes('29')) return HttpResponse.json([HANA, DURI]);
      failed += 1;
      return HttpResponse.json({ status: 500, message: '조회 실패' }, { status: 500 });
    });

    await user.click(screen.getByRole('button', { name: '이두리 빼기' }));
    await waitFor(() => expect(failed).toBeGreaterThan(0));
    await sleep(50);
    // 칸에 들어갔다 나와도 들어가지 않는다
    await user.click(await emailBox());
    await user.tab();

    expect(screen.getByText(REGISTERED_ERROR)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it('겹친 등록 사용자를 뺐다가 다시 고르면 오류가 다시 보이고 저장이 막힌다', async () => {
    const { user } = await openWithHanaTyped([HANA], () => HttpResponse.json([HANA]));

    await user.click(screen.getByRole('button', { name: '김하나 빼기' }));
    await waitFor(() => expect(screen.queryByText(REGISTERED_ERROR)).not.toBeInTheDocument());
    await user.click(screen.getByRole('combobox', { name: '등록 사용자' }));
    await user.type(await screen.findByPlaceholderText('이름 또는 이메일로 검색...'), '김');
    await user.click(await screen.findByRole('option', { name: /김하나/ }));

    expect(await screen.findByText(REGISTERED_ERROR)).toBeInTheDocument();
  });

  it('형식 오류는 다른 태그를 빼도 남는다', async () => {
    const { user } = await openEdit();
    await user.type(await emailBox(), 'boss@example');
    await user.tab();
    await user.click(screen.getByRole('button', { name: 'dup@example.com 제거' }));

    expect(screen.getByText('올바른 이메일 형식이 아닙니다')).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
  });

  it('이메일 채널을 끄면 막힘이 풀린다', async () => {
    const { user } = await openEdit();
    await user.type(await emailBox(), 'boss@example');
    await user.tab();
    expect(screen.getByText(HINT)).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: '이메일' }));

    expect(screen.queryByText(HINT)).not.toBeInTheDocument();
    expect(saveButton()).toBeEnabled();
  });

  it('숫자 칸과 함께 틀리면 두 안내를 모두 잇는다', async () => {
    const config = { ...anomalyConfig([SYSTEM_METRIC]), channels: [EMAIL_CHANNEL] };
    const { user } = await openEdit(createJob({ id: 1, config }));
    await user.type(await emailBox(), 'boss@example');
    await leaveToMonitoring(user);
    const cooldown = document.getElementById('cooldown') as HTMLInputElement;
    await user.clear(cooldown);
    await user.type(cooldown, '1e');

    expect(saveButton()).toHaveAccessibleDescription(/숫자 칸 오류.*외부 이메일 칸 오류/);
  });

  it('새 작업도 받지 못한 주소가 남으면 「만들기」가 막힌다', async () => {
    const create = captureRequests('post', '/proactive/jobs');
    const { user } = renderNew({ handlers: [create.handler] });
    await screen.findByRole('heading', { name: '새 스마트 작업' });
    await user.type(nameBox(), '새 작업');
    await user.click(modeRadio('manual'));
    await user.type(promptBox(), '어제 결과를 요약하세요');
    await user.click(screen.getByRole('checkbox', { name: '이메일' }));
    await user.type(await emailBox(), 'boss@example');
    await leaveToMonitoring(user);

    expect(createButton()).toBeDisabled();
    expect(screen.getByText(HINT)).toBeInTheDocument();
    await expectNoRequest(create.calls);
  });
});

/** 이동마다 새 초안·이름 중복 안내·편집 초점(WD-1942 리뷰 후속) */
describe('새 작업 초안과 다시 들어오기 (WD-1942 리뷰 후속)', () => {
  const PREFILL = { name: '리포트 제목', prompt: '리포트 질문' };

  /** AI 챗 위젯처럼 화면 밖에서 새 작업으로 이동한다 — 가드가 있으면 확인을 거친다 */
  function AiNavigate() {
    const go = useGuardedNavigate();
    return (
      <>
        <button onClick={() => go('/ai-insights/jobs/new', { ...PREFILL })}>리포트 저장</button>
        <button onClick={() => go('/ai-insights/jobs/new')}>새 작업으로 이동</button>
      </>
    );
  }

  /** 프리필로 새 작업에 들어와 이름을 고친 상태까지 만든다 */
  async function openEditedPrefill() {
    const view = renderNewJob(<><AiNavigate /><ProactiveJobDetailPage /></>);
    await screen.findByRole('heading', { name: '새 스마트 작업' });
    await view.user.click(screen.getByRole('button', { name: '리포트 저장' }));
    await waitFor(() => expect(nameBox()).toHaveValue(PREFILL.name));
    await view.user.type(nameBox(), ' 고침');
    expect(screen.getByText('미저장 변경사항')).toBeInTheDocument();
    return view;
  }
  const answer = async (user: ReturnType<typeof renderNew>['user'], name: '이탈' | '취소') =>
    user.click(within(await findGuardDialog()).getByRole('button', { name }));

  it('같은 리포트를 다시 「저장」하고 「이탈」하면 고친 초안 대신 프리필로 새로 시작한다', async () => {
    const { user } = await openEditedPrefill();
    await user.click(screen.getByRole('button', { name: '리포트 저장' }));
    await answer(user, '이탈');

    await waitFor(() => expect(nameBox()).toHaveValue(PREFILL.name));
    expect(promptBox()).toHaveValue(PREFILL.prompt);
    await waitFor(() => expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument());
  });

  it('탭을 오간 뒤에는 고친 초안이 남고, 다시 「저장」하고 「이탈」하면 새로 시작한다', async () => {
    const { user } = await openEditedPrefill();
    await user.click(screen.getByRole('tab', { name: '모니터링' }));
    await expectTabSelected('모니터링');
    await user.click(screen.getByRole('tab', { name: '개요' }));
    await expectTabSelected('개요');
    expect(nameBox()).toHaveValue(PREFILL.name + ' 고침');
    expect(screen.getByText('미저장 변경사항')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '리포트 저장' }));
    await answer(user, '이탈');
    await waitFor(() => expect(nameBox()).toHaveValue(PREFILL.name));
  });

  it('프리필 없이 새 작업으로 다시 가면 먼저 묻고, 「취소」는 초안을 지키고 「이탈」은 빈 폼으로 시작한다', async () => {
    const { user } = await openEditedPrefill();
    await user.click(screen.getByRole('button', { name: '새 작업으로 이동' }));
    await answer(user, '취소');
    expect(nameBox()).toHaveValue(PREFILL.name + ' 고침');
    expect(screen.getByText('미저장 변경사항')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '새 작업으로 이동' }));
    await answer(user, '이탈');
    await waitFor(() => expect(nameBox()).toHaveValue(''));
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();
  });

  it('프리필 없이 쓰던 초안도 새 작업으로 다시 가면 묻고, 「이탈」하면 비운다', async () => {
    const { user } = renderNewJob(<><AiNavigate /><ProactiveJobDetailPage /></>);
    await user.type(await screen.findByRole('textbox', { name: '작업 이름' }), '쓰던 이름');
    await user.click(screen.getByRole('button', { name: '새 작업으로 이동' }));
    await answer(user, '이탈');
    await waitFor(() => expect(nameBox()).toHaveValue(''));
  });

  it('모니터링 탭에서 만들 때 이름이 겹치면 개요 탭의 이름 칸으로 옮겨 오류를 보인다', async () => {
    const { user } = renderNew({ handlers: [http.post(PROACTIVE + '/jobs', duplicate)] });
    await user.type(await screen.findByRole('textbox', { name: '작업 이름' }), '새 작업');
    await user.click(modeRadio('manual'));
    await user.type(promptBox(), '프롬프트');
    await user.click(screen.getByRole('tab', { name: '모니터링' }));
    await expectTabSelected('모니터링');
    await user.click(createButton());

    await expectTabSelected('개요');
    expect(await screen.findByText('이미 사용 중인 이름입니다.')).toBeInTheDocument();
    await waitFor(() => expect(nameBox()).toHaveFocus());
    expect(nameBox()).toHaveValue('새 작업');
    expect(promptBox()).toHaveValue('프롬프트');
  });

  it('이름 중복 응답을 기다리는 사이 폼 밖의 칸에 쓰기 시작했으면 초점을 빼앗지 않는다', async () => {
    const create = holdRequest('post', '/proactive/jobs', duplicate);
    const { user } = renderNewJob(<><input aria-label="AI 챗 입력" /><ProactiveJobDetailPage /></>, {
      handlers: [create.handler],
    });
    await user.type(await screen.findByRole('textbox', { name: '작업 이름' }), '새 작업');
    await user.click(modeRadio('manual'));
    await user.type(promptBox(), '프롬프트');
    await user.click(screen.getByRole('tab', { name: '모니터링' }));
    await expectTabSelected('모니터링');
    await user.click(createButton());
    const chat = screen.getByRole('textbox', { name: 'AI 챗 입력' });
    await user.type(chat, '안녕');
    create.release();

    expect(await screen.findByText('이미 사용 중인 이름입니다.')).toBeInTheDocument();
    await expectTabSelected('개요');
    // 초점 옮기기는 다음 프레임에 돈다 — 그 뒤에도 쓰던 칸에 남아 있어야 한다
    await act(async () => { await sleep(50); });
    expect(chat).toHaveFocus();
  });

  it('기존 작업도 모니터링 탭에서 저장할 때 이름이 겹치면 개요 탭의 이름 칸으로 옮긴다', async () => {
    const { user } = renderDetail({ handlers: [http.put(PROACTIVE + '/jobs/1', duplicate)] });
    await user.click(await screen.findByRole('button', { name: '편집' }));
    await user.type(nameBox(), ' 고침');
    await user.click(screen.getByRole('tab', { name: '모니터링' }));
    await expectTabSelected('모니터링');
    await user.click(screen.getByRole('button', { name: '저장' }));

    await expectTabSelected('개요');
    expect(await screen.findByText('이미 사용 중인 이름입니다.')).toBeInTheDocument();
    await waitFor(() => expect(nameBox()).toHaveFocus());
    expect(screen.getByText('미저장 변경사항')).toBeInTheDocument();
  });

  it('실행 이력 탭에서 「편집」을 누르면 초점이 「더 보기」가 아니라 선택된 탭으로 간다', async () => {
    const executions = Array.from({ length: 60 }, (_, i) => createJobExecution({ id: 60 - i, jobId: 1 }));
    const { user } = renderDetail({ path: '/ai-insights/jobs/1?tab=executions', executions });
    expect(await screen.findByRole('button', { name: /더 보기/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '편집' }));

    await screen.findByRole('button', { name: '저장' });
    await waitFor(() => expect(screen.getByRole('tab', { name: '실행 이력' })).toHaveFocus());
  });
});
