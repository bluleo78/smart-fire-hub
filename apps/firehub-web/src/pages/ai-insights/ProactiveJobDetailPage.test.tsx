/**
 * ProactiveJobDetailPage — 트리거를 이상 탐지로 바꿨다가 스케줄로 되돌려 저장하는 흐름 (WD-1470)
 *
 * 편집 폼은 트리거를 ANOMALY/BOTH 로 고르면 config.anomaly.enabled 를 켠다(#655). 그런데 SCHEDULE 로 되돌려도
 * enabled 가 true 로 남아, 저장 payload 가 「스케줄 작업인데 이상 탐지 켜짐」 모순이 됐다.
 * 이 시험은 그 되돌림의 저장 payload 를 실제 요청(MSW)으로 잡아 enabled=false·메트릭 유지를 고정한다.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse, type RequestHandler } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UNSUPPORTED_CHANNEL_SAVE_MESSAGE } from '@/lib/validations/proactive-job';
import { authHandlers } from '@/test/msw/baseHandlers';
import { renderScreen } from '@/test/renderScreen';
import { findToast } from '@/test/screenAssertions';

import { createJob, createJobExecution, createTemplates } from '../../../e2e/factories/ai-insight.factory';
import { createCronPreview } from '../../../e2e/factories/cron-preview.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import ProactiveJobDetailPage from './ProactiveJobDetailPage';

const API = '/api/v1';

/** 저장된 작업 — SCHEDULE 이고 이상 탐지는 꺼져 있되 시스템 메트릭 1개가 설정돼 있다 */
const savedJob = createJob({
  id: 1,
  triggerType: 'SCHEDULE',
  cronExpression: '0 9 * * *',
  config: {
    channels: [{ type: 'CHAT', recipientUserIds: [], recipientEmails: [] }],
    anomaly: {
      enabled: false,
      metrics: [
        { id: 'm-1', name: '데이터셋 수', source: 'system', metricKey: 'dataset_count', pollingInterval: 300 },
      ],
      sensitivity: 'medium',
      cooldownMinutes: 30,
    },
  },
});

/** 상세 화면을 주어진 작업으로 띄운다 — 이 파일의 두 묶음이 같은 MSW 구성을 쓴다.
 *  extraHandlers 는 시험마다 다른 응답(지금 실행 성공·409 등)을 받아 기본 응답보다 먼저 적용한다(WD-1550). */
function renderDetail(
  job: ReturnType<typeof createJob>,
  onPut?: (body: Record<string, unknown>) => void,
  extraHandlers: RequestHandler[] = [],
) {
  return renderScreen(<ProactiveJobDetailPage />, {
    path: '/ai-insights/jobs/1',
    route: '/ai-insights/jobs/:id',
    handlers: [
      // 시험 전용 핸들러를 맨 앞에 둔다 — 앞의 것이 이겨, 아래 기본 응답을 덮을 수 있다(WD-2009)
      ...extraHandlers,
      // 쓰기 권한 — 편집 버튼이 보이려면 proactive:write 가 있어야 한다
      ...authHandlers({ permissions: ['proactive:read', 'proactive:write'] }),
      http.get(`${API}/proactive/jobs/1`, () => HttpResponse.json(job)),
      http.get(`${API}/proactive/jobs/1/executions`, () => HttpResponse.json([])),
      http.get(`${API}/proactive/jobs/1/anomaly-events`, () => HttpResponse.json([])),
      http.get(`${API}/proactive/templates`, () => HttpResponse.json(createTemplates())),
      http.get(`${API}/proactive/jobs`, () => HttpResponse.json([job])),
      // 개요 탭의 다음 실행 미리보기와 모니터링 탭의 커스텀 메트릭용 데이터셋 목록
      http.get(`${API}/proactive/jobs/cron-preview`, () => HttpResponse.json(createCronPreview())),
      http.get(`${API}/datasets`, () => HttpResponse.json(createPageResponse([]))),
      http.put(`${API}/proactive/jobs/1`, async ({ request }) => {
        onPut?.((await request.json()) as Record<string, unknown>);
        return HttpResponse.json({ updatedAt: '2026-12-12T00:00:00' });
      }),
    ],
  });
}

/** 옛 행 모양 — enabled=true 가 남은 작업(기본은 메트릭 1개, withMetrics=false 면 0개). 트리거만 바꿔 쓴다 */
function legacyAnomalyJob(triggerType: 'SCHEDULE' | 'ANOMALY' | 'BOTH', withMetrics = true) {
  return createJob({
    id: 1,
    triggerType,
    cronExpression: '0 9 * * *',
    config: {
      channels: [{ type: 'CHAT', recipientUserIds: [], recipientEmails: [] }],
      anomaly: {
        enabled: true,
        metrics: withMetrics
          ? [{ id: 'm-1', name: '데이터셋 수', source: 'system', metricKey: 'dataset_count', pollingInterval: 300 }]
          : [],
        sensitivity: 'high',
        cooldownMinutes: 45,
      },
    },
  });
}

/** 모니터링 탭 패널 — 이 탭은 forceMount 라 다른 탭에서도 DOM 에 있으므로 패널 안으로 범위를 좁힌다 */
async function openMonitoringPanel(user: ReturnType<typeof renderScreen>['user']) {
  await user.click(await screen.findByRole('tab', { name: /모니터링/ }));
  return within(await screen.findByRole('tabpanel', { name: /모니터링/ }));
}

describe('ProactiveJobDetailPage 트리거 되돌림 (WD-1470)', () => {
  beforeEach(() => {
    // jsdom 계열에 없는 브라우저 API — Radix Select·표 넘침 감지가 쓴다
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
    window.HTMLElement.prototype.releasePointerCapture = vi.fn();
  });

  it('트리거를 이상 탐지로 바꿨다가 스케줄로 되돌려 저장하면 payload 의 config.anomaly.enabled 는 false 이고 메트릭은 남는다', async () => {
    let captured: Record<string, unknown> | undefined;
    const { user } = renderDetail(savedJob, (body) => {
      captured = body;
    });

    await user.click(await screen.findByRole('button', { name: '편집' }));

    // 트리거 유형을 이상 탐지로 바꿨다가 스케줄로 되돌린다
    const trigger = await screen.findByRole('combobox', { name: '트리거 유형' });
    await user.click(trigger);
    await user.click(await screen.findByRole('option', { name: '이상 탐지 (이벤트 기반)' }));
    await user.click(screen.getByRole('combobox', { name: '트리거 유형' }));
    await user.click(await screen.findByRole('option', { name: '스케줄 (정기 실행)' }));
    expect(screen.getByText('설정된 스케줄에 따라 정기적으로 실행됩니다.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(captured).toBeDefined());
    const body = captured as {
      triggerType: string;
      config: { anomaly: { enabled: boolean; metrics: unknown[]; sensitivity: string; cooldownMinutes: number } };
    };
    expect(body.triggerType).toBe('SCHEDULE');
    expect(body.config.anomaly.enabled).toBe(false);
    expect(body.config.anomaly.metrics).toHaveLength(1);
    // 끄기만 하고 민감도·쿨다운 설정은 잃지 않는다 — 다시 이상 탐지로 바꿀 때 값이 남아 있어야 한다
    expect(body.config.anomaly.sensitivity).toBe('medium');
    expect(body.config.anomaly.cooldownMinutes).toBe(30);
  });

  // 서버 폴러는 trigger_type 이 ANOMALY/BOTH 인 작업만 폴링한다 — SCHEDULE 에 enabled=true 가 남은 옛 행은 「활성」이 아니다
  it('읽기 모니터링 탭: SCHEDULE 작업은 enabled=true·메트릭이 있어도 「비활성」이고 민감도·쿨다운을 보이지 않는다', async () => {
    const { user } = renderDetail(legacyAnomalyJob('SCHEDULE'));
    const panel = await openMonitoringPanel(user);

    expect(panel.getByText('비활성')).toBeInTheDocument();
    expect(panel.queryByText('활성')).not.toBeInTheDocument();
    expect(panel.queryByText('민감도')).not.toBeInTheDocument();
    expect(panel.queryByText('쿨다운')).not.toBeInTheDocument();
  });

  it('읽기 모니터링 탭: BOTH 작업은 같은 config 에서 「활성」이고 세부를 보인다', async () => {
    const { user } = renderDetail(legacyAnomalyJob('BOTH'));
    const panel = await openMonitoringPanel(user);

    expect(panel.getByText('활성')).toBeInTheDocument();
    expect(panel.queryByText('비활성')).not.toBeInTheDocument();
    expect(panel.getByText('쿨다운')).toBeInTheDocument();
    expect(panel.getByText('45분')).toBeInTheDocument();
  });

  it('편집 모니터링 탭: SCHEDULE 에서 이상 탐지 토글이 켜져 있으면 저장 시 꺼진다는 안내가 보인다', async () => {
    const { user } = renderDetail(legacyAnomalyJob('SCHEDULE'));
    await user.click(await screen.findByRole('button', { name: '편집' }));
    const panel = await openMonitoringPanel(user);

    expect(panel.getByTestId('anomaly-schedule-hint')).toHaveTextContent(
      '트리거 유형이 스케줄이라 저장하면 이상 탐지는 꺼집니다 — 개요 탭에서 트리거 유형을 이상 탐지로 바꾸세요',
    );
  });

  it('편집 모니터링 탭: ANOMALY 작업은 토글이 켜져 있어도 그 안내가 없다', async () => {
    const { user } = renderDetail(legacyAnomalyJob('ANOMALY'));
    await user.click(await screen.findByRole('button', { name: '편집' }));
    const panel = await openMonitoringPanel(user);

    expect(panel.getByRole('switch')).toBeChecked();
    expect(panel.queryByTestId('anomaly-schedule-hint')).not.toBeInTheDocument();
  });

  // 리뷰 후속(WD-1470): 스케줄 트리거는 저장 때 이상 탐지가 꺼지므로 「메트릭이 없으면 실행되지 않는다」는 빨간 경고를 함께 띄우면
  // 노란 「저장하면 꺼집니다」 안내와 어긋난다 — 빨간 경고는 폴러 대상인 트리거(ANOMALY·BOTH)에서만 보인다
  it('편집 모니터링 탭: SCHEDULE 에서 메트릭이 0개여도 「꺼집니다」 안내만 보이고 빨간 메트릭 없음 경고는 없다', async () => {
    const { user } = renderDetail(legacyAnomalyJob('SCHEDULE', false));
    await user.click(await screen.findByRole('button', { name: '편집' }));
    const panel = await openMonitoringPanel(user);

    expect(panel.getByTestId('anomaly-schedule-hint')).toBeInTheDocument();
    expect(panel.queryByTestId('anomaly-idle-form-hint')).not.toBeInTheDocument();
    expect(panel.getByText('모니터링할 메트릭을 추가하세요')).toBeInTheDocument();
  });

  it('편집 모니터링 탭: ANOMALY 에서 메트릭이 0개면 빨간 메트릭 없음 경고가 보이고 「꺼집니다」 안내는 없다', async () => {
    const { user } = renderDetail(legacyAnomalyJob('ANOMALY', false));
    await user.click(await screen.findByRole('button', { name: '편집' }));
    const panel = await openMonitoringPanel(user);

    expect(panel.getByTestId('anomaly-idle-form-hint')).toHaveTextContent(
      '메트릭이 없으면 이상 탐지가 실행되지 않습니다',
    );
    expect(panel.queryByTestId('anomaly-schedule-hint')).not.toBeInTheDocument();
  });
});

describe('ProactiveJobDetailPage 개요 탭 기본 전달 채널 (WD-1485)', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  it('채널이 없는 작업의 읽기 보기는 기본값인 채팅 배지와 본인 전달·기본값 안내를 보인다', async () => {
    renderDetail(createJob({ id: 1, triggerType: 'SCHEDULE', cronExpression: '0 9 * * *', config: {} }));
    expect(await screen.findByText('채널 미설정 — 기본값')).toBeInTheDocument();
    expect(screen.getByText('채팅')).toBeInTheDocument();
    expect(screen.getByText('본인에게만 전달')).toBeInTheDocument();
    expect(screen.queryByText('설정된 채널이 없습니다.')).not.toBeInTheDocument();
  });

  it('channels 가 문자열이면 기본값으로 보지 않고 「설정된 채널이 없습니다.」', async () => {
    renderDetail(createJob({ id: 1, triggerType: 'SCHEDULE', cronExpression: '0 9 * * *', config: { channels: 'CHAT' } }));
    expect(await screen.findByText('설정된 채널이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('채널 미설정 — 기본값')).not.toBeInTheDocument();
  });
  it('channels 에 null 항목만 있어도 개요는 「설정된 채널이 없습니다.」이고 편집을 열어도 화면이 유지되며 체크된 채널이 없다 (WD-1487)', async () => {
    const { user } = renderDetail(createJob({ id: 1, name: 'null 채널 작업', triggerType: 'SCHEDULE', cronExpression: '0 9 * * *', config: { channels: [null] } }));
    expect(await screen.findByRole('heading', { name: 'null 채널 작업' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '전달 채널' })).toBeInTheDocument();
    expect(screen.getByText('설정된 채널이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('채널 미설정 — 기본값')).not.toBeInTheDocument();

    // 편집 모드 — 폼 기본값 계산이 던지지 않아 화면이 유지되고, 선택된(체크된) 채널은 없다
    await user.click(screen.getByRole('button', { name: '편집' }));
    const editor = (await screen.findByText('전달 채널 및 수신자')).parentElement as HTMLElement;
    const boxes = within(editor).getAllByRole('checkbox');
    expect(boxes.length).toBeGreaterThan(0);
    // 채팅은 항상 켜져 있는(비활성·고정) 칸이라 선택 여부와 무관하다 — 그 밖의 채널은 하나도 체크되지 않아야 한다
    const selectable = boxes.filter((box) => !box.getAttribute('aria-label')?.includes('항상 활성화'));
    expect(selectable.length).toBeGreaterThan(0);
    selectable.forEach((box) => expect(box).not.toBeChecked());
  });
});

describe('ProactiveJobDetailPage 전달 안 되는 채널 (WD-1492)', () => {
  const BANNER = '저장된 전달 채널 없음 — 저장하면 채팅으로 전달';
  const HINT = 'Slack·카카오는 해제해야 저장됩니다.';
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });
  const slackJob = (channels: unknown) =>
    createJob({ id: 1, name: '채널 작업', triggerType: 'SCHEDULE', cronExpression: '0 9 * * *', config: channels === undefined ? {} : { channels } });

  it('Slack 만 있는 작업의 개요는 「Slack」 배지와 「전달 안 됨」을 보인다', async () => {
    renderDetail(slackJob(['SLACK']));
    expect(await screen.findByText('Slack')).toBeInTheDocument();
    expect(screen.getByText('전달 안 됨')).toBeInTheDocument();
    expect(screen.queryByText('본인에게만 전달')).not.toBeInTheDocument();
  });

  it('카카오 객체 형식도 개요에 「전달 안 됨」을 보인다', async () => {
    renderDetail(slackJob([{ type: 'KAKAO' }]));
    expect(await screen.findByText('카카오 알림톡')).toBeInTheDocument();
    expect(screen.getByText('전달 안 됨')).toBeInTheDocument();
  });

  it.each([
    ['모르는 type', ['SMS']],
    ['빈 객체', [{}]],
    ['웹훅 객체', [{ type: 'WEBHOOK' }]],
  ])('%s 만 저장된 작업은 편집을 열면 기본 경고 배너만 보이고 저장 버튼은 막히지 않는다', async (_n, channels) => {
    const { user } = renderDetail(slackJob(channels));
    await user.click(await screen.findByRole('button', { name: '편집' }));
    expect(await screen.findByText(BANNER)).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(HINT))).not.toBeInTheDocument();
    expect(screen.getByText('전달 채널 및 수신자')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '저장' })).toBeEnabled();
  });

  // Slack·카카오는 기존 저장 막기(WD-805)가 해제할 때까지 저장을 거절하므로 배너가 그 사실을 덧붙인다
  it.each([
    ['Slack 문자열', ['SLACK']],
    ['카카오 객체', [{ type: 'KAKAO' }]],
  ])('%s 만 저장된 작업은 배너에 「해제해야 저장됩니다」가 덧붙고 저장 버튼이 막힌다', async (_n, channels) => {
    const { user } = renderDetail(slackJob(channels));
    await user.click(await screen.findByRole('button', { name: '편집' }));
    expect(await screen.findByText(new RegExp(HINT))).toBeInTheDocument();
    expect(screen.getByText(new RegExp(BANNER))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '저장' }));
    expect(screen.getByText(UNSUPPORTED_CHANNEL_SAVE_MESSAGE)).toBeInTheDocument();
  });

  it.each([
    ['channels 없음', undefined],
    ['빈 목록', []],
    ['채팅', ['CHAT']],
    ['이메일 객체', [{ type: 'EMAIL' }]],
    ['채팅 + Slack', ['CHAT', 'SLACK']],
  ])('%s 작업은 편집을 열어도 배너가 없다', async (_n, channels) => {
    const { user } = renderDetail(slackJob(channels));
    await user.click(await screen.findByRole('button', { name: '편집' }));
    await screen.findByText('전달 채널 및 수신자');
    expect(screen.queryByText(BANNER)).not.toBeInTheDocument();
  });
});

describe('ProactiveJobDetailPage 편집 저장 채팅 보정 (WD-1488)', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  // channels 키 없음·빈 목록 작업은 아무것도 바꾸지 않고 저장해도 채팅 하나가 요청 본문에 실려야 한다
  it.each([
    ['키 없음', {}],
    ['빈 목록', { channels: [] }],
  ])('channels %s 작업을 그대로 저장하면 config.channels 는 채팅 하나다', async (_name, config) => {
    let captured: Record<string, unknown> | undefined;
    const { user } = renderDetail(
      createJob({ id: 1, triggerType: 'SCHEDULE', cronExpression: '0 9 * * *', config }),
      (body) => {
        captured = body;
      },
    );
    await user.click(await screen.findByRole('button', { name: '편집' }));
    expect(await screen.findByText('수신자를 지정하지 않으면 본인에게만 전달됩니다')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(captured).toBeDefined());
    expect((captured as { config: { channels: unknown } }).config.channels).toEqual([
      { type: 'CHAT', recipientUserIds: [], recipientEmails: [] },
    ]);
  });
});

/**
 * 실행 상태 줄 연결 (WD-1550, WD-2009) — 「지금 실행」 직후에는 번호 없는 「새 실행」이 보이고 서버가 새 실행을
 * 돌려주면 번호·상태·링크로 바뀌는지, 실행 요청 실패(409) 때 줄이 이전 실행을 그대로 가리키는지,
 * 마지막 실행이 없는 작업에는 줄이 없는지를 본다. 실행 API 는 실제처럼 본문 없는 202 로 답한다.
 */
describe('ProactiveJobDetailPage 실행 상태 줄 (WD-1550)', () => {
  beforeEach(() => {
    // jsdom 계열에 없는 브라우저 API — 페이지가 쓰는 Radix·표 넘침 감지가 호출한다
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });

  /** 마지막 실행(id 5, 완료)이 있는 작업 — 네 시험이 같은 출발점으로 쓴다 */
  const jobWithLastRun = () =>
    createJob({
      id: 1,
      triggerType: 'SCHEDULE',
      cronExpression: '0 9 * * *',
      lastExecution: createJobExecution({ id: 5, jobId: 1, status: 'COMPLETED' }),
    });

  /** 지금 실행 POST — 성공·실패 응답을 시험마다 바꿔 받는다 */
  const executeHandler = (respond: () => Response) => http.post(`${API}/proactive/jobs/1/execute`, respond);

  /** 실제 서버의 성공 응답 — 본문 없는 202 */
  const accepted = () => new HttpResponse(null, { status: 202 });

  const run = (id: number, status: 'PENDING' | 'RUNNING' | 'COMPLETED' = 'RUNNING') =>
    createJobExecution({ id, jobId: 1, status, completedAt: status === 'COMPLETED' ? '2024-01-01T09:01:00Z' : null });

  /** 5초 폴링을 즉시 흘린다 — setInterval 만 가짜다(렌더 전에 켜야 폴링 타이머가 가짜로 잡힌다) */
  const nextPoll = () =>
    act(async () => {
      vi.advanceTimersByTime(5_500);
    });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** 진행 중 조회가 끝날 때까지 — setInterval 이 가짜라 DOM 이 안 바뀌면 waitFor 가 다시 보지 않아 직접 돈다 */
  async function settle(queryClient: ReturnType<typeof renderScreen>['queryClient']) {
    while (queryClient.isFetching() > 0) await act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
  }

  /** 「지금 실행」을 누르고 실행 시작 토스트까지 기다린다 */
  async function pressExecute(user: ReturnType<typeof renderScreen>['user']) {
    await user.click(await screen.findByRole('button', { name: '지금 실행' }));
    await findToast('실행이 시작되었습니다.');
  }

  it.each([
    ['한 번도 실행하지 않은 작업', null, 1],
    ['마지막 실행이 #6 인 작업', 6, 7],
  ])('%s — 「새 실행」으로 보이다가 서버가 새 실행을 주면 번호와 링크가 생긴다', async (_name, lastId, newId) => {
    const job = createJob({
      id: 1,
      triggerType: 'SCHEDULE',
      cronExpression: '0 9 * * *',
      lastExecution: lastId === null ? null : run(lastId, 'COMPLETED'),
    });
    const { user, queryClient } = renderDetail(job, undefined, [executeHandler(accepted)]);

    await pressExecute(user);

    expect(await screen.findByText('새 실행')).toBeInTheDocument();
    expect(screen.getByText('실행중')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '실행 상세' })).not.toBeInTheDocument();
    expect(document.querySelector('a[href*="executions/undefined"]')).toBeNull();

    // 첫 폴링에도 실행 행이 없으면 계속 「새 실행」이다
    await settle(queryClient);
    await nextPoll();
    await settle(queryClient);
    expect(screen.getByText('새 실행')).toBeInTheDocument();

    job.lastExecution = run(newId);
    await nextPoll();

    expect(await screen.findByText(`실행 #${newId}`)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '실행 상세' })).toHaveAttribute(
      'href',
      `/ai-insights/jobs/1/executions/${newId}`,
    );
    expect(screen.queryByText('새 실행')).not.toBeInTheDocument();
  });

  it('화면이 낡아 서버 마지막이 #7(완료)이면 #7 을 새 실행으로 보지 않는다', async () => {
    const job = jobWithLastRun();
    const { user, queryClient } = renderDetail(job, undefined, [executeHandler(accepted)]);
    expect(await screen.findByText('실행 #5')).toBeInTheDocument();

    // 화면을 열어 둔 사이 예약 실행 #7 이 끝났다 — 요청 직전 읽기가 이를 기준으로 잡아야 한다
    job.lastExecution = run(7, 'COMPLETED');
    await pressExecute(user);

    expect(await screen.findByText('새 실행')).toBeInTheDocument();
    expect(screen.queryByText('실행 #7')).not.toBeInTheDocument();

    await settle(queryClient);
    job.lastExecution = run(8);
    await nextPoll();
    expect(await screen.findByText('실행 #8')).toBeInTheDocument();
  });

  it('새 실행이 PENDING 으로 와도 실행중으로 보이고 다시 읽어 끝남까지 따라간다', async () => {
    const job = jobWithLastRun();
    // 실행 요청과 함께 행이 만들어져, 바로 이어지는 재조회가 PENDING 을 받는다
    const execute = executeHandler(() => {
      job.lastExecution = run(8, 'PENDING');
      return accepted();
    });
    const { user, queryClient } = renderDetail(job, undefined, [execute]);
    expect(await screen.findByText('실행 #5')).toBeInTheDocument();

    await pressExecute(user);

    expect(await screen.findByText('실행 #8')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '실행 상세' })).toHaveAttribute('href', '/ai-insights/jobs/1/executions/8');
    // 카드(마지막 실행 상태)는 「대기」일 수 있어 줄의 글자만 본다
    const line = screen.getByText('실행 #8').parentElement as HTMLElement;
    expect(within(line).getByText('실행중')).toBeInTheDocument();

    await settle(queryClient);
    job.lastExecution = run(8, 'COMPLETED');
    await nextPoll();

    await waitFor(() => expect(within(line).getByRole('status')).toHaveTextContent('실행 #8 완료'));
  });

  it('기준 읽기가 500 이어도 실행 요청은 나간다', async () => {
    let failRead = false;
    let executed = 0;
    const job = jobWithLastRun();
    const read = http.get(`${API}/proactive/jobs/1`, () => {
      if (!failRead) return HttpResponse.json(job);
      // 누른 직후의 첫 읽기(기준 읽기)만 실패시킨다
      failRead = false;
      return HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 });
    });
    const execute = executeHandler(() => {
      executed += 1;
      return accepted();
    });
    const { user } = renderDetail(job, undefined, [read, execute]);
    expect(await screen.findByText('실행 #5')).toBeInTheDocument();

    failRead = true;
    await pressExecute(user);

    // 캐시의 #5 를 기준으로 삼는다
    expect(await screen.findByText('새 실행')).toBeInTheDocument();
    expect(failRead).toBe(false);
    expect(executed).toBe(1);
  });

  it('기준 읽기가 응답 없이 멈춰도 3초 뒤 실행 요청이 나간다', async () => {
    let hangRead = false;
    let executed = 0;
    const job = jobWithLastRun();
    const read = http.get(`${API}/proactive/jobs/1`, async () => {
      if (hangRead) {
        // 누른 직후의 첫 읽기(기준 읽기)만 응답하지 않는다
        hangRead = false;
        await delay('infinite');
      }
      return HttpResponse.json(job);
    });
    const execute = executeHandler(() => {
      executed += 1;
      return accepted();
    });
    const { user } = renderDetail(job, undefined, [read, execute]);
    expect(await screen.findByText('실행 #5')).toBeInTheDocument();

    hangRead = true;
    await user.click(await screen.findByRole('button', { name: '지금 실행' }));

    // setInterval 이 가짜라 waitFor 대신 직접 돈다 — 3초 제한 뒤 느린 환경까지 넉넉히 기다린다
    const deadline = Date.now() + 10_000;
    while (executed === 0 && Date.now() < deadline) {
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
    }
    expect(executed).toBe(1);
    // 캐시의 #5 를 기준으로 삼는다
    expect(await screen.findByText('새 실행')).toBeInTheDocument();
  }, 15_000);

  it('실행 이력 탭을 연 채 실행하면 나중에 만들어진 새 실행도 표에 나온다', async () => {
    const job = jobWithLastRun();
    const rows = [run(5, 'COMPLETED')];
    const list = http.get(`${API}/proactive/jobs/1/executions`, () => HttpResponse.json(rows));
    const { user, queryClient } = renderDetail(job, undefined, [list, executeHandler(accepted)]);
    await user.click(await screen.findByRole('tab', { name: '실행 이력' }));
    const panel = within(await screen.findByRole('tabpanel', { name: '실행 이력' }));
    const rowLink = (id: number) => panel.queryAllByRole('link').find((a) => a.getAttribute('href')?.endsWith(`/executions/${id}`));

    // 요청 직후의 재조회 때는 실행 행이 아직 없다
    await pressExecute(user);
    await settle(queryClient);
    expect(rowLink(5)).toBeDefined();
    expect(rowLink(6)).toBeUndefined();

    rows.unshift(run(6));
    job.lastExecution = run(6);
    await nextPoll();

    await waitFor(() => expect(rowLink(6)).toBeDefined());
  });

  it('새 실행이 끝내 생기지 않으면 10분 뒤 마지막 실행으로 돌아간다', async () => {
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    let giveUp: (() => void) | undefined;
    try {
      const { user } = renderDetail(jobWithLastRun(), undefined, [executeHandler(accepted)]);
      await pressExecute(user);
      expect(await screen.findByText('새 실행')).toBeInTheDocument();
      // 10분을 기다리는 대신 상한 타이머의 콜백을 직접 부른다
      giveUp = setTimeoutSpy.mock.calls.find(([, delay]) => delay === 600_000)?.[0] as () => void;
    } finally {
      setTimeoutSpy.mockRestore();
    }
    act(() => giveUp?.());

    // 이전 실행의 끝남을 방금 끝난 것처럼 안내하지 않는다
    const line = screen.getByText('실행 #5').parentElement as HTMLElement;
    expect(within(line).getByRole('status')).toBeEmptyDOMElement();
    expect(screen.queryByText('새 실행')).not.toBeInTheDocument();
  });

  it('서버가 더 새로운 실행을 만들면 서버 실행을 보여준다', async () => {
    // 요청 직전에는 #5, 요청과 함께 서버에 #7(수동·예약 어느 쪽이든)이 생긴다 — 재조회가 그 실행을 보여야 한다
    const job = jobWithLastRun();
    const execute = executeHandler(() => {
      job.lastExecution = run(7);
      return accepted();
    });
    const { user } = renderDetail(job, undefined, [execute]);

    expect(await screen.findByText('실행 #5')).toBeInTheDocument();

    await pressExecute(user);

    expect(await screen.findByText('실행 #7')).toBeInTheDocument();
    expect(screen.queryByText('새 실행')).not.toBeInTheDocument();
    expect(screen.queryByText('실행 #5')).not.toBeInTheDocument();
  });

  it('실행 요청이 실패하면 이전 실행 줄이 그대로다', async () => {
    const message = '이미 실행 중인 작업입니다. 끝나면 실행 이력에서 결과를 확인하세요';
    const execute = executeHandler(() =>
      HttpResponse.json(
        { status: 409, error: 'Conflict', code: 'PROACTIVE_JOB_ALREADY_RUNNING', message },
        { status: 409 },
      ),
    );
    const { user } = renderDetail(jobWithLastRun(), undefined, [execute]);

    expect(await screen.findByText('실행 #5')).toBeInTheDocument();

    await user.click(await screen.findByRole('button', { name: '지금 실행' }));

    // 기존 isJobAlreadyRunning 흐름 — 오류 토스트만 뜨고 줄의 실행 id 는 그대로다(WD-1550 리뷰 초점)
    await findToast(message);
    expect(screen.getByText('실행 #5')).toBeInTheDocument();
    expect(screen.queryByText('새 실행')).not.toBeInTheDocument();
  });

  it('마지막 실행이 없는 작업에는 줄이 없다', async () => {
    // createJob 기본이 lastExecution: null — 실행을 한 적 없는 작업
    renderDetail(createJob({ id: 1, triggerType: 'SCHEDULE', cronExpression: '0 9 * * *' }));

    // 상세가 다 그려진 뒤에도 줄(실행 #id · 실행 상세 링크)이 없다
    await screen.findByRole('button', { name: '지금 실행' });
    expect(screen.queryByText(/실행 #/)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '실행 상세' })).not.toBeInTheDocument();
  });
});
