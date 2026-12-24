/**
 * AINotificationPanel — 열 수 없는 리포트 알림 제목 회귀 테스트 (WD-1442)
 *
 * 리포트 등급이 내 보안 등급보다 높으면 서버가 AI 가 지은 제목 대신 작업 이름을 title 로 내려준다.
 * 화면이 제목을 가공하지 않고 그대로 그리는지(목록 항목 글자·접근성 이름) 실제 요청(MSW)으로 확인한다.
 */
import { onlineManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createGate } from '@/pages/admin/adminShared.test-helpers';
import { renderScreen } from '@/test/renderScreen';
import { captureRequests, expectNoRequest } from '@/test/screenAssertions';

import { createJobExecution, createMessage } from '../../../e2e/factories/ai-insight.factory';
import type { ProactiveMessage } from '../../api/proactive';
import { useOverlayEscape } from '../../hooks/useOverlayEscape';
import { REPORT_LEVEL_BLOCKED_MESSAGE } from '../../lib/api-error';
import { AINotificationPanel } from './AINotificationPanel';

// 리포트 창이 「실행 상세 보기」에서 AI 모드를 읽는다(WD-1841) — 이 시험은 AIProvider 없이 띄운다
vi.mock('./AIProvider', () => ({ useAI: () => ({ isOpen: true, mode: 'side', revealPage: vi.fn() }) }));

const OFFLINE_TEXT = '인터넷 연결이 없어 알림 목록을 불러오지 못하고 있습니다. 연결되면 자동으로 다시 불러옵니다.';

/** 알림 목록 자리의 불러오는 중 표시 — 없으면 null (WD-1877) */
const querySpinner = () => screen.getByRole('list', { name: 'AI 인사이트 알림 목록' }).querySelector('.animate-spin');

// 오프라인 시험이 바꾼 연결 상태를 되돌린다
afterEach(() => {
  onlineManager.setOnline(true);
});

/** 등급 때문에 막힌 메시지 — 서버가 내려주는 모양(title·content.title 이 작업 이름, summary 없음) */
const blockedMessage: ProactiveMessage = {
  id: 11,
  userId: 1,
  jobId: 7,
  executionId: 70,
  jobName: '주간 감사 리포트',
  title: '주간 감사 리포트',
  content: { title: '주간 감사 리포트' },
  messageType: 'REPORT',
  read: true,
  createdAt: '2026-11-09T00:00:00',
  canViewReport: false,
  reportLevelBlocked: true,
};

describe('AINotificationPanel 열 수 없는 리포트 제목 (WD-1442)', () => {
  it('막힌 알림은 목록에서 작업 이름 제목·등급 안내로 보이고 항목 이름도 그 제목이다', async () => {
    renderScreen(<AINotificationPanel onClose={() => {}} onAskAI={() => {}} />, {
      handlers: [
        http.get('/api/v1/proactive/messages', () => HttpResponse.json([blockedMessage])),
        // 헤더 배지용 안 읽음 집계 — 이 메시지는 읽음이라 0
        http.get('/api/v1/proactive/messages/unread-count', () => HttpResponse.json({ count: 0 })),
      ],
    });

    // 항목의 접근성 이름이 작업 이름 제목을 쓴다(읽음 상태라 「안 읽음」 접미사 없음)
    const item = await screen.findByRole('button', { name: 'AI 인사이트: 주간 감사 리포트' });
    expect(item).toHaveTextContent('주간 감사 리포트');
    // 미리보기 자리에는 요약 대신 등급 안내
    expect(item).toHaveTextContent(REPORT_LEVEL_BLOCKED_MESSAGE);
    // AI 가 지은 제목 문구는 어디에도 없다
    expect(screen.queryByText('AI가 지은 비밀 제목')).toBeNull();
    expect(screen.queryByRole('button', { name: /AI가 지은 비밀 제목/ })).toBeNull();
  });
});

// ── E2E report-recipient-view(받은 사람·작성자 패널)·report-modal-query-gating 을 옮겼다(WD-1438). 패널을 벨로 여는 배선은 E2E ai-notification-panel 이 지킨다. ──
const SUMMARY = '이번 주 화재 출동은 지난주보다 12% 늘었습니다.';
const reportMessage = (canViewReport: boolean): ProactiveMessage => ({
  id: 21,
  userId: 1,
  jobId: 7,
  executionId: 3,
  jobName: 'writer_주간현황',
  title: '주간 화재 현황',
  content: { summary: SUMMARY, jobId: '7', executionId: '3' },
  messageType: 'REPORT',
  read: false,
  createdAt: '2026-11-09T00:00:00',
  canViewReport,
});

/** 패널을 띄우고 메시지 상세로 들어간다 — 알림 목록 응답과 읽음 처리 요청을 받는다 */
async function openDetail(message: ProactiveMessage, handlers: RequestHandler[] = []) {
  const view = renderScreen(<AINotificationPanel onClose={() => {}} onAskAI={() => {}} />, {
    handlers: [
      ...handlers,
      http.get('/api/v1/proactive/messages', () => HttpResponse.json([message])),
      http.get('/api/v1/proactive/messages/unread-count', () => HttpResponse.json({ count: 1 })),
      http.put('/api/v1/proactive/messages/:id/read', () => HttpResponse.json({})),
    ],
  });
  await view.user.click(await screen.findByRole('button', { name: /주간 화재 현황/ }));
  return view;
}

describe('AINotificationPanel 리포트를 받은 사람의 화면 (WD-162)', () => {
  it('받은 사람(canViewReport=false)은 「리포트 보기」 대신 요약과 안내 문구를 보고 리포트 전문을 부르지 않는다', async () => {
    // 받은 사람 화면은 리포트 전문을 부르지 않아야 한다 — 부르면 서버가 404 를 준다
    const html = captureRequests('get', '/proactive/jobs/7/executions/3/html', () =>
      HttpResponse.json({ status: 404, error: 'Not Found', message: '없음' }, { status: 404 }),
    );
    await openDetail(reportMessage(false), [html.handler]);

    // 요약은 그대로 보이고, 전문을 열 수 없다는 사실을 알린다
    expect(await screen.findByText(SUMMARY)).toBeInTheDocument();
    expect(screen.getByTestId('report-owner-only-notice')).toHaveTextContent('이 리포트 전문은 작업을 만든 사람만 열 수 있습니다.');
    // 눌러도 「리포트가 없습니다」만 보이던 버튼은 없고, 후속 질문 경로는 남는다
    expect(screen.queryByRole('button', { name: '리포트 보기' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'AI에게 물어보기' })).toBeInTheDocument();
    expect(screen.queryByText('리포트가 없습니다.')).not.toBeInTheDocument();
    await expectNoRequest(html.calls);
  });

  it('작성자(canViewReport=true)는 안내 없이 「리포트 보기」로 리포트를 연다', async () => {
    const html = captureRequests('get', '/proactive/jobs/7/executions/3/html', () =>
      HttpResponse.text('<html><body><h1>주간 화재 현황 본문</h1></body></html>', { headers: { 'Content-Type': 'text/html' } }),
    );
    const view = await openDetail(reportMessage(true), [
      html.handler,
      http.get('/api/v1/proactive/jobs/7/executions/3', () => HttpResponse.json(createJobExecution({ id: 3, jobId: 7, status: 'COMPLETED' }))),
    ]);

    // 작성자에게는 안내를 보이지 않는다
    expect(await screen.findByRole('button', { name: '리포트 보기' })).toBeInTheDocument();
    expect(screen.queryByTestId('report-owner-only-notice')).not.toBeInTheDocument();

    await view.user.click(screen.getByRole('button', { name: '리포트 보기' }));

    // 모달이 이 메시지의 작업·실행 리포트를 불러와 본문을 그린다
    const modal = within(await screen.findByRole('dialog', { name: '리포트 #3' }));
    await waitFor(() => expect(modal.getByTitle('리포트').getAttribute('srcdoc')).toContain('주간 화재 현황 본문'));
    expect(modal.queryByText('리포트가 없습니다.')).not.toBeInTheDocument();
    expect(html.calls.length).toBeGreaterThan(0);
  });
});

// WD-667 — 리포트 모달은 「리포트 보기」 버튼 옆에 늘 마운트돼 있다. 예전엔 실행 조회가 닫혀 있어도 돌아, 실행 중(RUNNING)이면 5초마다 폴링했다
describe('AINotificationPanel 리포트 모달 조회 시점 (WD-667)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('메시지 상세를 열어도 모달을 열기 전에는 실행·HTML 을 조회하지 않고, 열면 조회한다', async () => {
    // 폴링은 setInterval 이라 그것만 가짜로 돌려 5초를 즉시 흘린다(실시간 5.5초 대기 대신) — 렌더 전에 켜야 폴링 타이머가 가짜로 잡힌다
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const execution = captureRequests('get', '/proactive/jobs/7/executions/3', () =>
      HttpResponse.json(createJobExecution({ id: 3, jobId: 7, status: 'RUNNING', result: { summary: '집계 중' } })),
    );
    const html = captureRequests('get', '/proactive/jobs/7/executions/3/html', () => HttpResponse.json(null));
    const view = await openDetail(reportMessage(true), [execution.handler, html.handler]);
    const openButton = await screen.findByRole('button', { name: '리포트 보기' });

    // 닫힌 모달 — 폴링 한 주기(5초)를 넘겨 기다려도 요청이 없어야 한다
    await act(async () => {
      vi.advanceTimersByTime(5_500);
    });
    await expectNoRequest(() => [...execution.calls, ...html.calls]);

    // 열면 이 메시지의 실행·HTML 을 부른다
    await view.user.click(openButton);
    expect(await screen.findByRole('dialog', { name: /리포트 #3/ })).toBeInTheDocument();
    await waitFor(() => expect(execution.calls.length).toBeGreaterThan(0));
    await waitFor(() => expect(html.calls.length).toBeGreaterThan(0));
  }, 15_000);
});

// ── E2E ai-notification-panel(WD-177·WD-198·WD-350)·notification-unread-consistency(#351)를 옮겼다(WD-1438).
// 남은 E2E: 벨로 패널 여는 배선(@wiring)·PDF 내려받기·새 탭·인쇄(@platform)·휴대폰 폭 창 머리(@layout)·벨 배지와 패널 배지 일치(@flow). ──

/** 패널을 열고 닫는 가장 작은 호스트 — 바깥 클릭으로 닫히는지 실제로 사라지는 것으로 본다 */
function PanelHost() {
  const [open, setOpen] = useState(true);
  return open ? <AINotificationPanel onClose={() => setOpen(false)} onAskAI={() => {}} /> : <p>패널 닫힘</p>;
}

/** 주어진 알림을 가진 패널 — 기본 조회 핸들러와 시험 핸들러를 함께 건다. 패널을 여는 방식이 다르면 host 를 바꾼다 */
function renderPanel(messages: ProactiveMessage[], handlers: RequestHandler[] = [], host = <PanelHost />) {
  return renderScreen(host, {
    handlers: [
      ...handlers,
      http.get('/api/v1/proactive/messages', () => HttpResponse.json(messages)),
      http.get('/api/v1/proactive/messages/unread-count', () => HttpResponse.json({ count: messages.filter((m) => !m.read).length })),
      http.put('/api/v1/proactive/messages/:id/read', () => HttpResponse.json({})),
    ],
  });
}

describe('AINotificationPanel 「리포트 보기」 노출 (Bug #177)', () => {
  it('jobId/executionId 가 있는 메시지를 고르면 「리포트 보기」가 보인다', async () => {
    const view = renderPanel([createMessage({ jobId: 1, executionId: 1, title: '현황 리포트 완료', read: false })]);

    expect(await screen.findByRole('dialog', { name: 'AI 인사이트 알림' })).toBeInTheDocument();
    await view.user.click(await screen.findByRole('button', { name: /현황 리포트 완료/ }));

    expect(await screen.findByRole('button', { name: '리포트 보기' })).toBeInTheDocument();
  });

  it('jobId/executionId 가 없는 메시지는 「리포트 보기」를 숨기고 「AI에게 물어보기」는 늘 보인다', async () => {
    const view = renderPanel([createMessage({ jobId: null, executionId: null, title: '채널 설정 안내', read: false })]);

    await view.user.click(await screen.findByRole('button', { name: /채널 설정 안내/ }));

    expect(await screen.findByRole('button', { name: 'AI에게 물어보기' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '리포트 보기' })).not.toBeInTheDocument();
  });
});

describe('AINotificationPanel 보안 등급 차단 (WD-198)', () => {
  it('리포트 등급 차단(403 + 코드)이면 리포트 창이 「리포트가 없습니다」 대신 등급 안내를 보인다', async () => {
    const blocked = {
      status: 403,
      error: 'Forbidden',
      code: 'REPORT_SECURITY_LEVEL_BLOCKED',
      message: '현재 보안 등급으로 열 수 없는 리포트입니다',
    };
    const view = renderPanel([createMessage({ jobId: 1, executionId: 9, title: '등급 리포트', read: false })], [
      http.get('/api/v1/proactive/jobs/1/executions/9', () => HttpResponse.json(blocked, { status: 403 })),
      http.get('/api/v1/proactive/jobs/1/executions/9/html', () => HttpResponse.json(blocked, { status: 403 })),
    ]);

    await view.user.click(await screen.findByRole('button', { name: /등급 리포트/ }));
    await view.user.click(await screen.findByRole('button', { name: '리포트 보기' }));

    expect(await screen.findByTestId('report-modal-level-blocked')).toHaveTextContent('현재 보안 등급으로 열 수 없는 리포트입니다');
    expect(screen.queryByText('리포트가 없습니다.')).not.toBeInTheDocument();
  });

  it('요약이 비워진 알림은 목록 미리보기·상세 모두 등급 안내를 보이고 리포트 보기·작성자 전용 안내는 없다', async () => {
    const view = renderPanel([
      createMessage({
        id: 7,
        jobId: 1,
        executionId: 9,
        title: '민감 리포트 알림',
        content: { title: '민감 리포트 알림', executionId: '9', jobId: '1' },
        canViewReport: false,
        reportLevelBlocked: true,
      }),
    ]);

    const item = await screen.findByRole('button', { name: /민감 리포트 알림/ });
    expect(item).toHaveTextContent(REPORT_LEVEL_BLOCKED_MESSAGE);
    await view.user.click(item);

    expect(await screen.findByTestId('message-level-blocked')).toHaveTextContent(REPORT_LEVEL_BLOCKED_MESSAGE);
    expect(screen.queryByText('내용이 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '리포트 보기' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('report-owner-only-notice')).not.toBeInTheDocument();
  });
});

// WD-350: 리포트 창은 포털로 패널 밖(body 아래)에 그려진다. 예전에는 창 안의 mousedown 을 패널 바깥 클릭으로 봐 패널과 창이 함께 닫혔다.
describe('AINotificationPanel 에서 연 리포트 창 — 마우스 조작 (WD-350)', () => {
  async function openReportModal() {
    const view = renderPanel([createMessage({ jobId: 1, executionId: 3, title: '마크다운 리포트', read: false })], [
      http.get('/api/v1/proactive/jobs/1/executions/3', () =>
        HttpResponse.json(createJobExecution({ id: 3, jobId: 1, status: 'COMPLETED', result: { summary: '이번 주 화재 출동 12건' } })),
      ),
      http.get('/api/v1/proactive/jobs/1/executions/3/html', () => HttpResponse.json(null)),
    ]);
    await view.user.click(await screen.findByRole('button', { name: /마크다운 리포트/ }));
    await view.user.click(await screen.findByRole('button', { name: '리포트 보기' }));
    const modal = await screen.findByRole('dialog', { name: /리포트 #3/ });
    expect(await within(modal).findByText('이번 주 화재 출동 12건')).toBeInTheDocument();
    return { view, modal };
  }

  it('창 안 여백을 눌러도 창과 알림 패널이 그대로 남는다', async () => {
    const { view, modal } = await openReportModal();

    await view.user.click(within(modal).getByText('이번 주 화재 출동 12건'));

    expect(screen.getByRole('dialog', { name: /리포트 #3/ })).toBeInTheDocument();
    // 리포트 창이 열린 동안 패널은 aria-hidden(모달 밖)이라 역할로 찾지 않고 화면에 남았는지만 본다
    expect(screen.queryByText('패널 닫힘')).not.toBeInTheDocument();
    expect(document.querySelector('[role="dialog"][aria-label="AI 인사이트 알림"]')).not.toBeNull();
  });

  it('창 밖(패널도 아닌 곳)을 누르면 알림 패널이 닫힌다 — 바깥 클릭 닫기는 그대로', async () => {
    const view = renderPanel([createMessage({ jobId: 1, executionId: 3, title: '마크다운 리포트', read: false })]);
    expect(await screen.findByRole('dialog', { name: 'AI 인사이트 알림' })).toBeInTheDocument();

    await view.user.click(document.body);

    expect(await screen.findByText('패널 닫힘')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'AI 인사이트 알림' })).not.toBeInTheDocument();
  });

  it('「실행 상세 보기」를 마우스로 누르면 실행 상세로 이동한다', async () => {
    const { view, modal } = await openReportModal();

    await view.user.click(within(modal).getByRole('button', { name: /실행 상세 보기/ }));

    await waitFor(() => expect(view.location()).toBe('/ai-insights/jobs/1/executions/3'));
    // 화면을 옮기므로 알림 패널도 함께 닫힌다
    expect(await screen.findByText('패널 닫힘')).toBeInTheDocument();
  });

  // WD-1736 리뷰: 창의 Escape 가 패널의 onClose 까지 불러 한 번에 두 겹이 닫혔다
  it('Escape 는 리포트 창만 닫고, 다음 Escape 부터 상세 → 목록 → 패널 닫힘 순서다', async () => {
    const { view } = await openReportModal();

    await view.user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog', { name: /리포트 #3/ })).not.toBeInTheDocument();
    expect(screen.queryByText('패널 닫힘')).not.toBeInTheDocument();
    // 초점은 창을 연 버튼으로 돌아온다
    await waitFor(() => expect(screen.getByRole('button', { name: '리포트 보기' })).toHaveFocus());

    await view.user.keyboard('{Escape}');
    expect(screen.queryByRole('button', { name: 'AI에게 물어보기' })).not.toBeInTheDocument();
    // 둘째 Escape 는 목록까지만 — 알림 항목이 다시 보이고 패널은 남아 있다(WD-1747)
    expect(screen.getByRole('button', { name: /마크다운 리포트/ })).toBeInTheDocument();
    expect(screen.queryByText('패널 닫힘')).not.toBeInTheDocument();
    await view.user.keyboard('{Escape}');
    expect(await screen.findByText('패널 닫힘')).toBeInTheDocument();
  });
});

// #351: 헤더 벨 배지는 서버 전체 집계(unread-count)를, 패널 배지는 받아온 50건 안에서만 센 값을 보여 한 화면에서 140 vs 50 으로 어긋났다.
// 또 limit 50 한 페이지만 가져오고 더 보기가 없어 나머지에 닿을 수 없었다.
describe('AINotificationPanel 미읽음 수 일관성·더 보기 (#351)', () => {
  const TOTAL_UNREAD = 140;
  const all = Array.from({ length: TOTAL_UNREAD }, (_, i) => createMessage({ id: i + 1, title: '알림 ' + (i + 1), read: false }));

  /** limit 쿼리를 실제로 존중하는 목록 — 고정 배열로는 「더 보기가 다음 페이지를 가져오는가」를 볼 수 없다 */
  function renderPaged() {
    const limits: number[] = [];
    const view = renderScreen(<PanelHost />, {
      handlers: [
        http.get('/api/v1/proactive/messages', ({ request }) => {
          const limit = Number(new URL(request.url).searchParams.get('limit') ?? TOTAL_UNREAD);
          limits.push(limit);
          return HttpResponse.json(all.slice(0, limit));
        }),
        http.get('/api/v1/proactive/messages/unread-count', () => HttpResponse.json({ count: TOTAL_UNREAD })),
      ],
    });
    return { view, limits };
  }

  it('패널 배지와 「전체 읽음」 문구가 받아온 50건이 아니라 서버 전체 미읽음 수를 보인다', async () => {
    renderPaged();

    expect(await screen.findByTestId('notification-panel-unread-badge')).toHaveTextContent('140');
    expect(await screen.findByRole('button', { name: '안 읽은 알림 140건 전체를 읽음 처리' })).toBeInTheDocument();
  });

  it('「더 보기」로 50건 너머의 알림을 열람하고 마지막 페이지에서는 사라진다', async () => {
    const { view } = renderPaged();
    const dialog = await screen.findByRole('dialog', { name: 'AI 인사이트 알림' });
    // 목록 항목 전용 이름 — 「전체 읽음」 버튼의 이름에도 숫자가 들어가 부분 일치는 충돌한다
    const item = (n: number) => within(dialog).queryByRole('button', { name: 'AI 인사이트: 알림 ' + n + ' (안 읽음)' });

    // 첫 페이지 경계: 50번은 있고 51번은 없다
    await waitFor(() => expect(item(50)).not.toBeNull());
    expect(item(51)).toBeNull();

    await view.user.click(within(dialog).getByRole('button', { name: '더 보기' }));
    await waitFor(() => expect(item(100)).not.toBeNull());
    expect(item(51)).not.toBeNull();

    // 마지막 페이지(140건 < 150)까지 가면 더 보기가 사라진다
    await view.user.click(within(dialog).getByRole('button', { name: '더 보기' }));
    await waitFor(() => expect(item(140)).not.toBeNull());
    expect(within(dialog).queryByRole('button', { name: '더 보기' })).not.toBeInTheDocument();
  });
});

// WD-1736: 위 겹(Radix 대화상자 등)이 document 캡처에서 preventDefault 로 쓴 Escape 는 패널이 다시 쓰지 않는다
describe('AINotificationPanel 위 겹이 쓴 Escape (WD-1736)', () => {
  /** Radix 처럼 document 캡처에서 Escape 를 먼저 쓰는 위 겹을 흉내 낸다. 반환값으로 해제 */
  function installUpperLayer() {
    const consume = (e: KeyboardEvent) => {
      if (e.key === 'Escape') e.preventDefault();
    };
    document.addEventListener('keydown', consume, true);
    return () => document.removeEventListener('keydown', consume, true);
  }

  it('목록에서는 패널이 남고, 상세에서는 목록으로 돌아가지 않는다 — 위 겹이 없으면 차례로 닫힌다', async () => {
    const view = renderPanel([createMessage({ jobId: null, executionId: null, title: '채널 설정 안내', read: false })]);
    const item = await screen.findByRole('button', { name: /채널 설정 안내/ });

    let remove = installUpperLayer();
    try {
      await view.user.keyboard('{Escape}');
      expect(screen.getByRole('dialog', { name: 'AI 인사이트 알림' })).toBeInTheDocument();
    } finally {
      remove();
    }

    await view.user.click(item);
    await screen.findByRole('button', { name: 'AI에게 물어보기' });
    remove = installUpperLayer();
    try {
      await view.user.keyboard('{Escape}');
      expect(screen.getByRole('button', { name: 'AI에게 물어보기' })).toBeInTheDocument();
    } finally {
      remove();
    }

    // 위 겹이 없으면 Escape 는 상세 → 목록 → 닫힘 순서로 그대로 동작한다
    await view.user.keyboard('{Escape}');
    expect(screen.queryByRole('button', { name: 'AI에게 물어보기' })).not.toBeInTheDocument();
    await view.user.keyboard('{Escape}');
    expect(await screen.findByText('패널 닫힘')).toBeInTheDocument();
  });

  it('서랍 등에 가려진(inert) 동안에는 Escape 를 소비하지 않는다', async () => {
    renderPanel([createMessage({ jobId: null, executionId: null, title: '채널 설정 안내', read: false })]);
    const dialog = await screen.findByRole('dialog', { name: 'AI 인사이트 알림' });
    document.body.setAttribute('inert', '');
    try {
      // true = preventDefault 되지 않음 → 위 겹이 그대로 받는다
      expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(true);
      expect(dialog).toBeInTheDocument();
    } finally {
      document.body.removeAttribute('inert');
    }
  });
});

// WD-1744: 한글 조합을 취소하는 Escape 는 입력기의 몫 — 패널은 닫지도, 목록으로 가지도, 소비하지도 않는다
describe('AINotificationPanel 한글 조합 중 Escape (WD-1744)', () => {
  it.each([
    ['isComposing', { isComposing: true }],
    // isComposing 이 없는 브라우저는 keyCode 229 로만 온다
    ['keyCode 229', { keyCode: 229 }],
  ])('조합 중(%s)이면 목록·상세가 그대로고 입력란에 초점이 남으며, 이후 보통 Escape 는 한 겹씩 닫는다', async (_, init) => {
    const view = renderPanel([createMessage({ jobId: null, executionId: null, title: '채널 설정 안내', read: false })]);
    const item = await screen.findByRole('button', { name: /채널 설정 안내/ });
    // 패널 밖 채팅 입력란 대역
    const textarea = document.body.appendChild(document.createElement('textarea'));
    try {
      textarea.focus();
      // true = preventDefault 되지 않음 → 입력기·입력란이 그대로 받는다
      expect(fireEvent.keyDown(textarea, { key: 'Escape', ...init })).toBe(true);
      expect(screen.getByRole('dialog', { name: 'AI 인사이트 알림' })).toBeInTheDocument();
      expect(textarea).toHaveFocus();

      await view.user.click(item);
      await screen.findByRole('button', { name: 'AI에게 물어보기' });
      textarea.focus();
      expect(fireEvent.keyDown(textarea, { key: 'Escape', ...init })).toBe(true);
      expect(screen.getByRole('button', { name: 'AI에게 물어보기' })).toBeInTheDocument();
      expect(textarea).toHaveFocus();

      // 조합 취소 뒤의 보통 Escape 는 상세 → 목록 → 닫힘 순서 그대로
      fireEvent.keyDown(textarea, { key: 'Escape' });
      expect(screen.queryByRole('button', { name: 'AI에게 물어보기' })).not.toBeInTheDocument();
      expect(screen.queryByText('패널 닫힘')).not.toBeInTheDocument();
      fireEvent.keyDown(textarea, { key: 'Escape' });
      expect(await screen.findByText('패널 닫힘')).toBeInTheDocument();
    } finally {
      textarea.remove();
    }
  });
});

/** 패널이 화면에 올라온 직후(passive effect 가 돌기 전)에 불린다 — 패널이 없으면 null 이라, 열리지 않아 통과하는 빈 시험을 가려낸다 */
type OnShown = (panel: Element | null, bell: HTMLButtonElement | null) => void;

/**
 * 벨로 패널을 여는 호스트(WD-1752·WD-1756) — 뜬 직후의 틈에서 onShown 을 부른다.
 * 일반 render 뒤의 fireEvent 는 act 가 passive effect 를 먼저 비워 틈이 재현되지 않으므로,
 * 부모의 useLayoutEffect(자식 layout effect 뒤, passive effect 앞)에서 부른다.
 */
function BellHost({ onShown }: { onShown: OnShown }) {
  const [open, setOpen] = useState(false);
  const bellRef = useRef<HTMLButtonElement>(null);
  // AIStatusChip.handleCloseNotificationPanel 과 같은 닫기 동작
  const close = useCallback((options?: { restoreFocus?: boolean }) => {
    setOpen(false);
    if (options?.restoreFocus) bellRef.current?.focus();
  }, []);
  useLayoutEffect(() => {
    if (open) onShown(document.querySelector('[role="dialog"]'), bellRef.current);
  }, [open, onShown]);
  return (
    <>
      <button ref={bellRef} type="button" onClick={() => setOpen(true)}>
        알림 벨
      </button>
      {open && <AINotificationPanel anchorRef={bellRef} onClose={close} onAskAI={() => {}} />}
    </>
  );
}

// WD-1752: 패널이 뜬 직후(화면에 그려졌지만 passive effect 가 돌기 전)의 Escape 도 전체 화면이 아니라 패널이 먼저 받는다
describe('AINotificationPanel 뜬 직후의 Escape (WD-1752)', () => {
  /** 전체 화면 AI(useOverlayEscape) 위에 벨과 패널을 둔다 */
  function OverlayHost({ onOverlayEscape, onShown }: { onOverlayEscape: () => void; onShown: OnShown }) {
    useOverlayEscape(true, onOverlayEscape);
    return <BellHost onShown={onShown} />;
  }

  it('패널이 닫히고 초점이 벨로 돌아가며 전체 화면은 다음 Escape 부터 받는다', async () => {
    const onOverlayEscape = vi.fn();
    const onShown = vi.fn<OnShown>(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    const view = renderPanel([], [], <OverlayHost onOverlayEscape={onOverlayEscape} onShown={onShown} />);
    const bell = screen.getByRole('button', { name: '알림 벨' });

    await view.user.click(bell);

    expect(onShown.mock.calls).toEqual([[expect.any(HTMLElement), bell]]);
    expect(onOverlayEscape).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'AI 인사이트 알림' })).not.toBeInTheDocument();
    expect(bell).toHaveFocus();

    await view.user.keyboard('{Escape}');
    expect(onOverlayEscape).toHaveBeenCalledTimes(1);
  });
});

// WD-1756: 알림을 열면 누른 항목이 사라지므로, 초점은 상세 화면이 받아야 한다(body 로 떨어지면 낭독기가 열린 줄 모른다)
describe('AINotificationPanel 알림을 열 때의 초점 (WD-1756)', () => {
  /** 읽지 않은 알림 한 건짜리 패널을 띄우고 그 목록 항목을 돌려준다 */
  async function renderOneItem() {
    const view = renderPanel([createMessage({ jobId: null, executionId: null, title: '채널 설정 안내', read: false })]);
    const item = await screen.findByRole('button', { name: /채널 설정 안내/ });
    return { view, item };
  }

  it('키보드로 열면 초점이 상세(알림 제목)에 있고, 다음 Tab 은 「목록으로 돌아가기」다', async () => {
    const { view, item } = await renderOneItem();

    item.focus();
    await view.user.keyboard('{Enter}');

    expect(screen.getByRole('group', { name: '채널 설정 안내' })).toHaveFocus();
    await view.user.tab();
    expect(screen.getByRole('button', { name: '목록으로 돌아가기' })).toHaveFocus();
  });

  it('연 직후 Escape 를 누르면 목록으로 돌아가고 초점은 연 알림에 있다', async () => {
    const { view, item } = await renderOneItem();

    item.focus();
    await view.user.keyboard('{Enter}');
    // 상세가 실제로 열렸는지 먼저 본다 — 없으면 아래 「상세가 사라졌다」 단언이 거저 통과한다
    expect(screen.getByRole('group', { name: '채널 설정 안내' })).toHaveFocus();
    await view.user.keyboard('{Escape}');

    expect(screen.queryByRole('group', { name: '채널 설정 안내' })).not.toBeInTheDocument();
    // 돌아온 목록에서는 연 알림이 초점을 받는다 (WD-1765)
    expect(screen.getByRole('button', { name: /채널 설정 안내/ })).toHaveFocus();
  });

  it('마우스로 열어도 초점이 상세에 있다', async () => {
    const { view, item } = await renderOneItem();

    await view.user.click(item);

    expect(screen.getByRole('group', { name: '채널 설정 안내' })).toHaveFocus();
  });
});

// WD-1756: 패널이 뜬 직후의 누름도 바깥 클릭 판정에 들어간다
describe('AINotificationPanel 뜬 직후의 바깥 클릭 (WD-1756)', () => {
  /** 벨을 눌러 패널을 열고, 뜬 직후 target 이 고른 자리에 mousedown 을 낸 상태까지 만든다 */
  async function openAndPress(target: (...shown: Parameters<OnShown>) => Element | null) {
    const onShown = vi.fn<OnShown>((panel, bell) => {
      target(panel, bell)?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    const view = renderPanel([], [], <BellHost onShown={onShown} />);
    const bell = screen.getByRole('button', { name: '알림 벨' });
    await view.user.click(bell);
    expect(onShown.mock.calls).toEqual([[expect.any(HTMLElement), bell]]);
    return view;
  }

  const queryPanel = () => screen.queryByRole('dialog', { name: 'AI 인사이트 알림' });

  it('뜬 직후 바깥을 누르면 패널이 닫힌다', async () => {
    await openAndPress(() => document.body);

    expect(queryPanel()).not.toBeInTheDocument();
  });

  it('뜬 직후 패널 안을 눌러도, 다음 바깥 클릭 한 번에 닫힌다', async () => {
    const view = await openAndPress((panel) => panel);
    expect(queryPanel()).toBeInTheDocument();

    await view.user.click(document.body);

    expect(queryPanel()).not.toBeInTheDocument();
  });

  it('뜬 직후 벨을 누른 mousedown 으로는 닫히지 않는다', async () => {
    await openAndPress((_, bell) => bell);

    // 벨 누름은 바깥 클릭이 아니다 — 닫기는 벨의 click 토글이 맡는다(WD-1308)
    expect(queryPanel()).toBeInTheDocument();
  });
});

// WD-1765: 상세를 열면 목록이 사라지므로, 돌아올 때 보던 자리(스크롤)와 연 알림(초점)으로 되돌린다
describe('AINotificationPanel 목록으로 돌아올 때의 자리 (WD-1765)', () => {
  const twoMessages = [
    createMessage({ id: 1, jobId: null, executionId: null, title: '채널 설정 안내', read: false }),
    createMessage({ id: 2, jobId: null, executionId: null, title: '주간 점검', read: false }),
  ];
  const queryItem = () => screen.queryByRole('button', { name: /주간 점검/ });
  const getList = () => screen.getByRole('list', { name: 'AI 인사이트 알림 목록' });
  const getPanel = () => screen.getByRole('dialog', { name: 'AI 인사이트 알림' });

  /** 두 번째 알림을 키보드로 열고 상세가 뜬 것까지 확인한다 */
  async function openSecond(user: ReturnType<typeof renderPanel>['user']) {
    (await screen.findByRole('button', { name: /주간 점검/ })).focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('group', { name: '주간 점검' })).toHaveFocus();
  }

  const backByButton = (user: ReturnType<typeof renderPanel>['user']) =>
    user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));

  it.each([
    ['「목록으로 돌아가기」', backByButton],
    ['Esc', (user: ReturnType<typeof renderPanel>['user']) => user.keyboard('{Escape}')],
  ])('%s 로 돌아오면 초점이 연 알림에 있다', async (_, back) => {
    const view = renderPanel(twoMessages);
    await openSecond(view.user);

    await back(view.user);

    expect(queryItem()).toHaveFocus();
  });

  it('돌아오면 목록의 스크롤 자리가 그대로다', async () => {
    const view = renderPanel(twoMessages);
    await screen.findByRole('button', { name: /주간 점검/ });
    getList().scrollTop = 120;
    await openSecond(view.user);

    await backByButton(view.user);

    expect(getList().scrollTop).toBe(120);
  });

  it('「안 읽음」에서 연 알림이 목록에서 빠졌으면 초점은 패널에 남는다', async () => {
    let read = false;
    const view = renderPanel(twoMessages, [
      http.get('/api/v1/proactive/messages', ({ request }) => {
        const unreadOnly = new URL(request.url).searchParams.get('unreadOnly') === 'true';
        return HttpResponse.json(unreadOnly && read ? [twoMessages[0]] : twoMessages);
      }),
      http.put('/api/v1/proactive/messages/:id/read', () => {
        read = true;
        return HttpResponse.json({});
      }),
    ]);
    await screen.findByRole('button', { name: /주간 점검/ });
    await view.user.click(screen.getByRole('tab', { name: /안 읽음/ }));
    await openSecond(view.user);
    // 상세를 보는 동안 읽음 처리 뒤의 재조회가 끝나게 한다
    await waitFor(() =>
      expect(view.queryClient.getQueryData(['proactive', 'messages', { limit: 50, unreadOnly: true }])).toHaveLength(1),
    );

    await backByButton(view.user);

    expect(queryItem()).not.toBeInTheDocument();
    expect(getPanel()).toHaveFocus();
  });

  /** 읽음 처리 뒤의 재조회를 붙잡았다가, release 로 연 알림이 빠진 목록을 돌려주는 패널 */
  function renderWithHeldRefetch() {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const view = renderPanel(twoMessages, [
      http.get('/api/v1/proactive/messages', async () => {
        calls += 1;
        if (calls === 1) return HttpResponse.json(twoMessages);
        await released;
        return HttpResponse.json([twoMessages[0]]);
      }),
    ]);
    return { view, release };
  }

  it('돌아온 직후 재조회로 그 알림이 사라지면 초점은 패널에 남는다', async () => {
    const { view, release } = renderWithHeldRefetch();
    await openSecond(view.user);
    await backByButton(view.user);
    expect(queryItem()).toHaveFocus();

    release();

    await waitFor(() => expect(queryItem()).not.toBeInTheDocument());
    expect(getPanel()).toHaveFocus();
  });

  it('돌아온 뒤 초점을 다른 곳으로 옮겼으면 알림이 사라져도 빼앗지 않는다', async () => {
    const { view, release } = renderWithHeldRefetch();
    await openSecond(view.user);
    await backByButton(view.user);
    const close = screen.getByRole('button', { name: '알림 패널 닫기' });
    close.focus();

    release();

    await waitFor(() => expect(queryItem()).not.toBeInTheDocument());
    expect(close).toHaveFocus();
  });
});

// WD-1798: 두 버튼이 disabled 였던 탓에 누르는 순간·사라지는 순간 초점이 body 로 떨어졌다
describe('AINotificationPanel 「전체 읽음」·「더 보기」 초점 (WD-1798)', () => {
  const all = Array.from({ length: 140 }, (_, i) => createMessage({ id: i + 1, title: '알림 ' + (i + 1), read: false }));
  const getPanel = () => screen.getByRole('dialog', { name: 'AI 인사이트 알림' });
  const getClose = () => screen.getByRole('button', { name: '알림 패널 닫기' });
  /** 높이 100 인 목록에서 알림(높이 50)이 모두 top 자리에 있는 것으로 흉내 낸다 — happy-dom 은 배치를 재지 않는다 */
  const mockItemTop = (top: number) =>
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.dataset.messageId !== undefined ? new DOMRect(0, top, 100, 50) : new DOMRect(0, 0, 100, 100);
    });
  // 단언이 실패해도 배치 흉내가 다음 시험으로 넘어가지 않게 한다
  afterEach(() => vi.restoreAllMocks());
  const itemOf = (id: number) => document.querySelector<HTMLElement>(`[data-message-id="${id}"]`);

  /** 「전체 읽음」 요청을 잡아 두는 패널. status 가 200 이면 이후 안 읽음 수가 0 이 된다 */
  async function renderMarkAll(status = 200) {
    const gate = createGate();
    const puts: string[] = [];
    let unread = 2;
    const view = renderPanel(all.slice(0, 2), [
      http.get('/api/v1/proactive/messages/unread-count', () => HttpResponse.json({ count: unread })),
      http.put('/api/v1/proactive/messages/read-all', async ({ request }) => {
        puts.push(request.url);
        await gate.promise;
        if (status === 200) unread = 0;
        return HttpResponse.json({}, { status });
      }),
    ]);
    const button = await screen.findByRole('button', { name: /전체를 읽음 처리/ });
    button.focus();
    return { view, button, puts, release: gate.release };
  }

  it('「전체 읽음」은 요청 중에도 초점을 지키고 겹쳐 보내지 않으며, 버튼이 사라지면 패널이 초점을 받는다', async () => {
    const { view, button, puts, release } = await renderMarkAll();

    await view.user.keyboard('{Enter}');
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));
    expect(button).toHaveFocus();
    expect(button).not.toHaveAttribute('disabled');
    await view.user.keyboard('{Enter}');
    expect(puts).toHaveLength(1);

    release();

    await waitFor(() => expect(button).not.toBeInTheDocument());
    expect(getPanel()).toHaveFocus();
    expect(puts).toHaveLength(1);
  });

  it('「전체 읽음」을 다시 그려지기 전에 두 번 눌러도 요청은 하나다', async () => {
    const { button, puts, release } = await renderMarkAll();

    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => expect(puts.length).toBeGreaterThan(0));
    release();

    await waitFor(() => expect(button).not.toBeInTheDocument());
    expect(puts).toHaveLength(1);
  });

  it('「전체 읽음」이 실패하면 버튼과 초점이 남고 다시 누를 수 있다', async () => {
    const { view, button, puts, release } = await renderMarkAll(500);

    await view.user.keyboard('{Enter}');
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));
    release();

    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'));
    expect(button).toHaveFocus();
    // WD-1857: 실패는 토스트 한 번으로 알린다
    expect(await screen.findByText('전체 읽음 처리에 실패했습니다.')).toBeInTheDocument();
    expect(screen.getAllByText('전체 읽음 처리에 실패했습니다.')).toHaveLength(1);
    // 누르고 있는 Enter 의 반복은 실패할 때마다 다시 보내지 않는다(취소된 keydown 은 버튼을 누르지 않는다)
    expect(fireEvent.keyDown(button, { key: 'Enter', repeat: true })).toBe(false);
    await view.user.keyboard('{Enter}');
    await waitFor(() => expect(puts).toHaveLength(2));
  });

  it('「전체 읽음」 요청 중 초점을 옮겼으면 끝난 뒤에도 빼앗지 않는다', async () => {
    const { view, button, release } = await renderMarkAll();

    await view.user.keyboard('{Enter}');
    await view.user.tab();
    expect(getClose()).toHaveFocus();
    release();

    await waitFor(() => expect(button).not.toBeInTheDocument());
    expect(getClose()).toHaveFocus();
  });

  /**
   * 첫 페이지는 바로, 그 뒤 「더 보기」 응답은 release 까지 잡아 두는 패널 — 「더 보기」에 초점을 둔 상태로 돌려준다.
   * next 가 null 이면 failStatus(기본 500)로 실패한다. server 를 바꾸면 그 뒤 요청의 응답(next)·대기(gate)가 바뀐다.
   * refetch 는 받은 뒤의 재조회가 다른 목록을 돌려주게 한다.
   */
  async function renderLoadMore(next: ProactiveMessage[] | null, failStatus = 500) {
    const gate = createGate();
    // first 는 첫 페이지 응답 — 바꾸면 다음 재조회부터 목록이 그만큼이 된다
    const server = { first: all.slice(0, 50), next, gate };
    const limits: number[] = [];
    const requests: URLSearchParams[] = [];
    const view = renderPanel(all.slice(0, 50), [
      http.get('/api/v1/proactive/messages', async ({ request }) => {
        const params = new URL(request.url).searchParams;
        const limit = Number(params.get('limit'));
        limits.push(limit);
        requests.push(params);
        if (limit === 50) return HttpResponse.json(server.first);
        await server.gate.promise;
        return server.next ? HttpResponse.json(server.next) : HttpResponse.json({ message: '조회 실패' }, { status: failStatus });
      }),
      http.get('/api/v1/proactive/messages/unread-count', () => HttpResponse.json({ count: 0 })),
    ]);
    const button = (await screen.findByText('더 보기')) as HTMLButtonElement;
    button.focus();
    const refetch = (messages: ProactiveMessage[]) => {
      server.next = messages;
      return act(() => view.queryClient.invalidateQueries({ queryKey: ['proactive', 'messages'] }));
    };
    return { view, button, limits, requests, server, release: gate.release, refetch };
  }

  /** 「더 보기」를 Enter 로 누르고 요청 중 상태가 된 것까지 확인한다 */
  async function pressLoadMore({ view, button }: Pick<Awaited<ReturnType<typeof renderLoadMore>>, 'view' | 'button'>) {
    await view.user.keyboard('{Enter}');
    await waitFor(() => expect(button).toHaveTextContent('불러오는 중…'));
  }

  it('「더 보기」는 받는 동안 남아 초점을 지키고, 받으면 새 첫 알림으로 옮긴다', async () => {
    const panel = await renderLoadMore(all.slice(0, 80));
    const { view, button, limits, release } = panel;

    await pressLoadMore(panel);
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toHaveAttribute('disabled');
    await view.user.keyboard('{Enter}');
    await waitFor(() => expect(limits).toContain(100));
    expect(limits).not.toContain(150);

    release();

    await waitFor(() => expect(itemOf(51)).toHaveFocus());
    expect(button).not.toBeInTheDocument();
    expect(limits).not.toContain(150);
  });

  it('「더 보기」를 다시 그려지기 전에 두 번 눌러도 한 페이지만 더 받는다', async () => {
    const { button, limits, release } = await renderLoadMore(all.slice(0, 80));

    act(() => {
      button.click();
      button.click();
    });
    release();

    await waitFor(() => expect(itemOf(51)).toHaveFocus());
    expect(limits).toContain(100);
    expect(limits).not.toContain(150);
  });

  it('더 남아 「더 보기」가 그대로여도 새 첫 알림으로 옮긴다', async () => {
    const panel = await renderLoadMore(all.slice(0, 100));

    await pressLoadMore(panel);
    panel.release();

    await waitFor(() => expect(itemOf(51)).toHaveFocus());
    expect(screen.getByText('더 보기')).not.toHaveAttribute('aria-disabled');
  });

  it.each([
    ['받는 사이 새 알림이 맨 위에 끼면 보던 마지막 알림의 다음으로', [createMessage({ id: 999, title: '새 알림' }), ...all.slice(0, 80)], 51],
    ['새 알림이 하나도 없으면 마지막 알림으로', all.slice(0, 50), 50],
    ['보던 마지막 알림이 사라졌으면 그 자리를 채운 알림으로', [...all.slice(0, 49), ...all.slice(50, 80)], 51],
    ['보던 알림이 끝에서 여럿 사라져도 새 알림을 건너뛰지 않고 첫 새 알림으로', [...all.slice(0, 45), ...all.slice(50, 80)], 51],
    [
      '보던 마지막 알림이 사라지고 새 알림이 맨 위에 끼어도 이미 본 알림이 아닌 첫 새 알림으로',
      [createMessage({ id: 999, title: '새 알림' }), ...all.slice(0, 49), ...all.slice(50, 80)],
      51,
    ],
  ])('%s 간다', async (_, next, expectedId) => {
    const panel = await renderLoadMore(next);

    await pressLoadMore(panel);
    panel.release();

    await waitFor(() => expect(itemOf(expectedId)).toHaveFocus());
  });

  it('「더 보기」로 초점을 받은 알림이 뒤이은 재조회로 사라지면 패널이 초점을 받는다', async () => {
    const panel = await renderLoadMore(all.slice(0, 80));
    await pressLoadMore(panel);
    panel.release();
    await waitFor(() => expect(itemOf(51)).toHaveFocus());

    await panel.refetch([...all.slice(0, 50), ...all.slice(51, 80)]);

    await waitFor(() => expect(itemOf(51)).toBeNull());
    expect(getPanel()).toHaveFocus();
  });

  it('「더 보기」 뒤 초점을 다른 곳으로 옮겼으면 그 알림이 사라져도 빼앗지 않는다', async () => {
    const panel = await renderLoadMore(all.slice(0, 80));
    await pressLoadMore(panel);
    panel.release();
    await waitFor(() => expect(itemOf(51)).toHaveFocus());
    getClose().focus();

    await panel.refetch([...all.slice(0, 50), ...all.slice(51, 80)]);

    await waitFor(() => expect(itemOf(51)).toBeNull());
    expect(getClose()).toHaveFocus();
  });

  it('Enter 를 누르고 있어도 초점을 받은 새 알림이 저절로 열리지 않는다', async () => {
    const panel = await renderLoadMore(all.slice(0, 80));
    await pressLoadMore(panel);
    panel.release();
    await waitFor(() => expect(itemOf(51)).toHaveFocus());

    // 브라우저는 keydown 이 취소되면 버튼을 누르지 않는다 — fireEvent 는 취소됐으면 false 를 돌려준다
    expect(fireEvent.keyDown(itemOf(51)!, { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyDown(itemOf(51)!, { key: 'Enter' })).toBe(true);
  });

  it.each([
    ['스크롤하지 않았으면 새 첫 알림이 보이게 옮긴다', 0, true],
    ['그사이 스크롤했으면 보던 자리를 그대로 둔다', 30, false],
  ])('「더 보기」를 기다리는 동안 %s', async (_, scrolledTo, moves) => {
    const panel = await renderLoadMore(all.slice(0, 80));
    const list = screen.getByRole('list', { name: 'AI 인사이트 알림 목록' });
    await pressLoadMore(panel);
    list.scrollTop = scrolledTo;
    // happy-dom 은 배치를 재지 않으므로, 새 알림이 목록 아래로 500px 벗어난 것으로 둔다
    mockItemTop(500);
    panel.release();

    await waitFor(() => expect(itemOf(51)).toHaveFocus());
    const settled = list.scrollTop;
    expect(settled !== scrolledTo).toBe(moves);

    // 뒤이은 재조회로 밀려나면 다시 보이게 하되, 사용자가 스크롤해 둔 자리는 그대로 둔다
    await panel.refetch(all.slice(0, 79));
    await waitFor(() => expect(itemOf(80)).toBeNull());
    expect(list.scrollTop !== settled).toBe(moves);
  });

  it('받은 목록이 짧아져 스크롤이 저절로 줄었으면 사용자가 스크롤한 것으로 보지 않는다', async () => {
    const panel = await renderLoadMore([...all.slice(0, 5), ...all.slice(50, 70)]);
    const list = screen.getByRole('list', { name: 'AI 인사이트 알림 목록' });
    list.scrollTop = 300;
    await pressLoadMore(panel);
    // 짧아진 목록의 끝(120)으로 브라우저가 스크롤을 당기고, 새 첫 알림은 보이는 자리 위로 벗어난 것으로 둔다
    vi.spyOn(list, 'scrollHeight', 'get').mockReturnValue(220);
    vi.spyOn(list, 'clientHeight', 'get').mockReturnValue(100);
    list.scrollTop = 120;
    mockItemTop(-60);
    panel.release();

    await waitFor(() => expect(itemOf(51)).toHaveFocus());
    expect(list.scrollTop).toBeLessThan(120);
  });

  // WD-1857: 「더 보기」가 실패해도 보던 목록이 남고, 안내와 「다시 시도」가 보여야 한다
  const FAILURE_TEXT = '다음 목록을 불러오지 못했습니다. 다시 시도하세요.';
  const queryRetry = () => screen.queryByRole('button', { name: '다시 시도' });

  /** 「더 보기」가 500 으로 실패해 「다시 시도」가 초점을 받은 패널 */
  async function renderFailed() {
    const panel = await renderLoadMore(null);
    await pressLoadMore(panel);
    panel.release();
    await waitFor(() => expect(queryRetry()).toHaveFocus());
    return panel;
  }

  it('「더 보기」가 실패하면 보던 알림이 남고 「다시 시도」가 초점을 받는다', async () => {
    await renderFailed();

    expect(itemOf(1)).not.toBeNull();
    expect(itemOf(50)).not.toBeNull();
    expect(await screen.findByText(FAILURE_TEXT)).toBeInTheDocument();
    expect(screen.queryByText('새 알림이 없습니다')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '더 보기' })).not.toBeInTheDocument();
  });

  it('403 이면 보던 알림은 남고 권한 안내만 보이며 초점은 안내 상자가 받는다 (WD-1878)', async () => {
    const panel = await renderLoadMore(null, 403);
    await pressLoadMore(panel);
    panel.release();

    expect(await screen.findByText('알림 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.')).toBeInTheDocument();
    expect(itemOf(50)).not.toBeNull();
    expect(queryRetry()).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '더 보기' })).not.toBeInTheDocument();
    const box = document.querySelector('[data-load-failure]');
    await waitFor(() => expect(box).toHaveFocus());
    expect(box).toHaveAttribute('tabindex', '-1');
  });

  it('403 안내 상자에 초점이 있는데 목록이 한 페이지보다 줄어 안내가 사라지면 패널이 초점을 받는다 (WD-1878)', async () => {
    const panel = await renderLoadMore(null, 403);
    await pressLoadMore(panel);
    panel.release();
    await waitFor(() => expect(document.querySelector('[data-load-failure]')).toHaveFocus());
    panel.server.first = all.slice(0, 40);

    await act(() => panel.view.queryClient.invalidateQueries({ queryKey: ['proactive', 'messages'] }));

    await waitFor(() => expect(itemOf(50)).toBeNull());
    expect(document.querySelector('[data-load-failure]')).toBeNull();
    expect(getPanel()).toHaveFocus();
  });

  it('「다시 시도」도 실패하면 안내를 다시 낭독하고 초점은 「다시 시도」에 남는다 (WD-1878)', async () => {
    const panel = await renderFailed();
    await waitFor(() => expect(screen.getByText(FAILURE_TEXT)).not.toHaveAttribute('aria-hidden'));
    const first = screen.getByText(FAILURE_TEXT);

    await panel.view.user.keyboard('{Enter}');

    await waitFor(() => expect(screen.getByText(FAILURE_TEXT)).not.toBe(first));
    expect(queryRetry()).toHaveFocus();
  });

  it.each([
    ['스크롤하지 않았으면 「다시 시도」가 보이게 옮긴다', 0, true],
    ['그사이 스크롤했으면 읽던 자리를 그대로 둔다', 30, false],
  ])('「더 보기」가 실패할 때 %s', async (_, scrolledTo, moves) => {
    const panel = await renderLoadMore(null);
    const list = screen.getByRole('list', { name: 'AI 인사이트 알림 목록' });
    await pressLoadMore(panel);
    list.scrollTop = scrolledTo;
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    // happy-dom 은 배치를 재지 않으므로, 「다시 시도」가 목록 아래로 500px 벗어난 것으로 둔다
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.closest('[data-load-failure]') ? new DOMRect(0, 500, 100, 50) : new DOMRect(0, 0, 100, 100);
    });
    panel.release();

    await waitFor(() => expect(queryRetry()).toHaveFocus());
    // 브라우저가 초점과 함께 스크롤하지 않게 한다 — happy-dom 은 초점으로 스크롤하지 않아 옵션으로 확인한다
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
    expect(list.scrollTop !== scrolledTo).toBe(moves);
  });

  it('「다시 시도」가 성공하면 안내가 사라지고 새 첫 알림으로 옮긴다', async () => {
    const { view, server, limits } = await renderFailed();
    server.next = all.slice(0, 80);

    await view.user.keyboard('{Enter}');

    await waitFor(() => expect(itemOf(51)).toHaveFocus());
    expect(screen.queryByText(FAILURE_TEXT)).not.toBeInTheDocument();
    expect(queryRetry()).not.toBeInTheDocument();
    expect(limits).not.toContain(150);
  });

  it('「다시 시도」도 실패하면 안내와 초점이 남는다', async () => {
    const { view, server, limits } = await renderFailed();
    server.gate = createGate();
    const retry = queryRetry()!;

    await view.user.keyboard('{Enter}');
    await waitFor(() => expect(retry).toHaveAttribute('aria-disabled', 'true'));
    expect(retry).toHaveFocus();
    // 요청 중에 또 눌러도 다음 쪽을 건너뛰지 않는다
    await view.user.keyboard('{Enter}');
    server.gate.release();

    await waitFor(() => expect(retry).not.toHaveAttribute('aria-disabled'));
    expect(queryRetry()).toBe(retry);
    expect(retry).toHaveFocus();
    expect(screen.getByText(FAILURE_TEXT)).toBeInTheDocument();
    expect(itemOf(50)).not.toBeNull();
    expect(limits.filter((limit) => limit === 100)).toHaveLength(2);
    expect(limits).not.toContain(150);
  });

  it('실패한 뒤 필터를 바꾸면 안내가 사라지고 첫 페이지부터 받는다', async () => {
    const { view, requests } = await renderFailed();

    await view.user.click(screen.getByRole('tab', { name: /안 읽음/ }));

    await waitFor(() => expect(requests.at(-1)?.get('unreadOnly')).toBe('true'));
    expect(requests.at(-1)?.get('limit')).toBe('50');
    expect(screen.queryByText(FAILURE_TEXT)).not.toBeInTheDocument();
    expect(queryRetry()).not.toBeInTheDocument();
  });

  /**
   * 다음 쪽(next)을 한 번 받아 캐시에 둔 뒤 첫 페이지로 돌아와, 그 캐시를 낡게 만들고 「더 보기」를 다시 누른 패널.
   * 캐시의 목록이 먼저 보이고 재조회는 release 까지 잡혀 있으며, 놓으면 500 으로 실패한다 (WD-1857)
   */
  async function renderCachedRefetch(next: ProactiveMessage[]) {
    const panel = await renderLoadMore(next);
    const { view, server, limits } = panel;
    await pressLoadMore(panel);
    panel.release();
    await waitFor(() => expect(itemOf(51)).toHaveFocus());

    // 필터를 오가 첫 페이지로 돌아온 뒤, 100건 캐시를 낡게 만들고 그 재조회를 실패시킨다
    await view.user.click(screen.getByRole('tab', { name: /안 읽음/ }));
    await view.user.click(screen.getByRole('tab', { name: '전체' }));
    await waitFor(() => expect(itemOf(51)).toBeNull());
    await waitFor(() => expect(screen.getByText('더 보기')).not.toHaveAttribute('aria-disabled'));
    server.next = null;
    server.gate = createGate();
    await act(() => view.queryClient.invalidateQueries({ queryKey: ['proactive', 'messages'], refetchType: 'none' }));
    const button = screen.getByText('더 보기');
    button.focus();
    await view.user.keyboard('{Enter}');
    // 캐시의 다음 쪽이 먼저 보이고 재조회가 끝나기 전까지 버튼은 잠긴 채 초점을 지킨다
    await waitFor(() => expect(itemOf(51)).not.toBeNull());
    await waitFor(() => expect(limits.filter((limit) => limit === 100)).toHaveLength(2));
    expect(button).toHaveFocus();
    return { ...panel, button, release: server.gate.release };
  }

  it('캐시로 먼저 보인 다음 쪽의 재조회가 실패해도 초점이 패널 안에 남는다', async () => {
    const panel = await renderCachedRefetch(all.slice(0, 80));
    panel.release();

    await waitFor(() => expect(queryRetry()).toHaveFocus());
    expect(itemOf(50)).not.toBeNull();
    expect(itemOf(51)).toBeNull();
  });

  it('재조회를 기다리며 곧 접힐 알림으로 초점을 옮겼어도 실패하면 「다시 시도」가 받는다', async () => {
    const panel = await renderCachedRefetch(all.slice(0, 100));
    // Shift+Tab 으로 캐시에만 있는 100번 알림에 올라간 상태
    itemOf(100)!.focus();
    expect(itemOf(100)).toHaveFocus();
    panel.release();

    await waitFor(() => expect(itemOf(100)).toBeNull());
    await waitFor(() => expect(queryRetry()).toHaveFocus());
  });

  it('실패 뒤 목록이 한 페이지보다 줄면 안내와 「다시 시도」를 거두고 초점은 패널이 받는다', async () => {
    const { view, server } = await renderFailed();
    server.first = all.slice(0, 40);

    await act(() => view.queryClient.invalidateQueries({ queryKey: ['proactive', 'messages'] }));

    await waitFor(() => expect(itemOf(50)).toBeNull());
    expect(itemOf(40)).not.toBeNull();
    expect(screen.queryByText(FAILURE_TEXT)).not.toBeInTheDocument();
    expect(queryRetry()).not.toBeInTheDocument();
    expect(getPanel()).toHaveFocus();
  });

  // WD-1857: 오프라인으로 멈춘 「더 보기」는 보던 목록을 지우지 않고 아래에 연결 대기 안내를 둔다
  it('오프라인 「더 보기」는 목록과 초점을 지키며 안내하고, 연결되면 새 첫 알림으로 옮긴다', async () => {
    const panel = await renderLoadMore(all.slice(0, 80));
    act(() => onlineManager.setOnline(false));

    await pressLoadMore(panel);

    const notice = await screen.findByText(OFFLINE_TEXT);
    // 스크롤되는 목록 안에 두면 초점 버튼 아래로 가려지므로 목록 밖에 둔다
    expect(screen.getByRole('list', { name: 'AI 인사이트 알림 목록' })).not.toContainElement(notice);
    expect(itemOf(50)).not.toBeNull();
    expect(panel.button).toHaveFocus();
    expect(panel.button).toHaveAttribute('aria-disabled', 'true');

    panel.release();
    act(() => onlineManager.setOnline(true));

    await waitFor(() => expect(itemOf(51)).toHaveFocus());
    expect(screen.queryByText(OFFLINE_TEXT)).not.toBeInTheDocument();
  });

  // 100건을 오래 보는 사이 첫 페이지 캐시가 정리되면(gcTime) 같은 탭을 다시 눌러도 앞 목록이 자리표시로 남는다 (WD-1877)
  it('첫 페이지 캐시가 정리된 뒤 오프라인에서 같은 탭을 다시 눌러도 목록을 지키며 안내한다 (WD-1877)', async () => {
    const panel = await renderLoadMore(all.slice(0, 80));
    await pressLoadMore(panel);
    panel.release();
    await waitFor(() => expect(itemOf(80)).not.toBeNull());
    panel.view.queryClient.removeQueries({ queryKey: ['proactive', 'messages'], type: 'inactive' });
    act(() => onlineManager.setOnline(false));

    await panel.view.user.click(screen.getByRole('tab', { name: '전체' }));

    expect(await screen.findByText(OFFLINE_TEXT)).toBeInTheDocument();
    expect(itemOf(1)).not.toBeNull();
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(screen.queryByText(OFFLINE_TEXT)).not.toBeInTheDocument());
  });

  it('「더 보기」를 기다리는 사이 초점을 옮겼으면 빼앗지 않는다', async () => {
    const panel = await renderLoadMore(all.slice(0, 80));

    await pressLoadMore(panel);
    getClose().focus();
    panel.release();

    await waitFor(() => expect(itemOf(80)).not.toBeNull());
    expect(getClose()).toHaveFocus();
  });

  it('「더 보기」를 기다리는 사이 필터를 바꾸면 새 목록에서 초점을 옮기지 않는다', async () => {
    const panel = await renderLoadMore(all.slice(0, 80));

    await pressLoadMore(panel);
    // 마우스로 눌러도 초점이 버튼에 남는 브라우저(Safari)처럼, 초점을 옮기지 않고 탭만 누른다
    fireEvent.click(screen.getByRole('tab', { name: /안 읽음/ }));
    // 새 필터의 첫 조회는 스피너라 누른 버튼이 사라지고 패널이 초점을 받는다 (WD-1877)
    expect(panel.button).not.toBeInTheDocument();
    expect(getPanel()).toHaveFocus();
    panel.release();

    // 새 목록이 그려진 뒤에도 초점을 알림으로 옮기지 않는다
    expect(await screen.findByText('더 보기')).toBeInTheDocument();
    expect(panel.requests.at(-1)?.get('unreadOnly')).toBe('true');
    expect(getPanel()).toHaveFocus();
  });

  it('「더 보기」를 기다리는 사이 받아 둔 필터로 바꾸면 캐시 목록에서 초점을 알림으로 옮기지 않는다 (WD-1877)', async () => {
    const panel = await renderLoadMore(all.slice(0, 80));
    const { view, requests, release } = panel;
    // 「안 읽음」을 한 번 받아 캐시에 둔 뒤 「전체」로 돌아온다 (WD-1877)
    await view.user.click(screen.getByRole('tab', { name: /안 읽음/ }));
    await waitFor(() => expect(requests.at(-1)?.get('unreadOnly')).toBe('true'));
    await screen.findByText('더 보기');
    await view.user.click(screen.getByRole('tab', { name: '전체' }));
    const button = screen.getByText('더 보기') as HTMLButtonElement;
    await waitFor(() => expect(button).not.toHaveAttribute('aria-disabled'));
    button.focus();
    await pressLoadMore({ view, button });

    // 캐시 목록은 스피너 없이 바로 그려져 「더 보기」가 남으므로, 적어 둔 자리를 버리지 않으면 알림으로 초점이 간다 (WD-1877)
    fireEvent.click(screen.getByRole('tab', { name: /안 읽음/ }));

    expect(screen.getByRole('tab', { name: /안 읽음/ })).toHaveAttribute('aria-selected', 'true');
    expect(itemOf(1)).not.toBeNull();
    expect(querySpinner()).toBeNull();
    expect(screen.getByText('더 보기')).toHaveFocus();
    release();
  });

  it('「안 읽음」에서 「더 보기」를 기다리는 동안 보던 알림이 남는다 (WD-1877)', async () => {
    const { view, requests, release } = await renderLoadMore(all.slice(0, 80));
    await view.user.click(screen.getByRole('tab', { name: /안 읽음/ }));
    await waitFor(() => expect(requests.at(-1)?.get('unreadOnly')).toBe('true'));
    const button = (await screen.findByText('더 보기')) as HTMLButtonElement;
    button.focus();

    await pressLoadMore({ view, button });
    await waitFor(() => expect(requests.at(-1)?.get('limit')).toBe('100'));

    expect(requests.at(-1)?.get('unreadOnly')).toBe('true');
    expect(itemOf(1)).not.toBeNull();
    expect(querySpinner()).toBeNull();
    release();
  });

  it('필터를 바꾼 뒤 응답을 기다리는 동안 「더 보기」가 생기지 않는다', async () => {
    const gate = createGate();
    let unreadRequested = false;
    const view = renderPanel(all.slice(0, 10), [
      http.get('/api/v1/proactive/messages', async ({ request }) => {
        if (new URL(request.url).searchParams.get('unreadOnly') === 'true') {
          unreadRequested = true;
          await gate.promise;
        }
        return HttpResponse.json(all.slice(0, 10));
      }),
    ]);
    await screen.findByRole('button', { name: 'AI 인사이트: 알림 1 (안 읽음)' });

    await view.user.click(screen.getByRole('tab', { name: /안 읽음/ }));
    await waitFor(() => expect(unreadRequested).toBe(true));

    expect(screen.queryByText('더 보기')).not.toBeInTheDocument();
    expect(screen.queryByText('불러오는 중…')).not.toBeInTheDocument();
    gate.release();
  });
});

// WD-1877: 필터를 바꾼 뒤 응답이 오기 전에 앞 필터의 알림(「안 읽음」 탭 아래 읽은 알림)이 보였다
describe('AINotificationPanel 필터를 바꾼 뒤 응답 전 (WD-1877)', () => {
  const readItem = () => screen.queryByRole('button', { name: 'AI 인사이트: 읽은 알림' });
  const unreadItem = () => screen.queryByRole('button', { name: 'AI 인사이트: 안 읽은 알림 (안 읽음)' });
  const clickTab = (name: RegExp, user: ReturnType<typeof renderPanel>['user']) => user.click(screen.getByRole('tab', { name }));

  /** 「전체」는 읽은·안 읽은 알림을 바로 주고, 「안 읽음」 응답은 release 까지 잡아 두는 패널 */
  async function renderFiltered() {
    const read = createMessage({ id: 1, title: '읽은 알림', read: true });
    const unread = createMessage({ id: 2, title: '안 읽은 알림', read: false });
    const gate = createGate();
    let unreadRequests = 0;
    const view = renderPanel([read, unread], [
      http.get('/api/v1/proactive/messages', async ({ request }) => {
        if (new URL(request.url).searchParams.get('unreadOnly') !== 'true') return HttpResponse.json([read, unread]);
        unreadRequests += 1;
        await gate.promise;
        return HttpResponse.json([unread]);
      }),
    ]);
    await screen.findByRole('button', { name: 'AI 인사이트: 읽은 알림' });
    const waitUnreadRequest = () => waitFor(() => expect(unreadRequests).toBe(1));
    return { view, release: gate.release, waitUnreadRequest };
  }

  it('「안 읽음」으로 바꾸면 응답이 올 때까지 앞 필터의 알림 대신 불러오는 중으로 보인다', async () => {
    const { view, release, waitUnreadRequest } = await renderFiltered();

    await clickTab(/안 읽음/, view.user);
    await waitUnreadRequest();

    expect(readItem()).not.toBeInTheDocument();
    expect(unreadItem()).not.toBeInTheDocument();
    expect(screen.queryByText('안 읽은 알림이 없습니다')).not.toBeInTheDocument();
    expect(querySpinner()).not.toBeNull();
    release();
    await waitFor(() => expect(unreadItem()).toBeInTheDocument());
    expect(readItem()).not.toBeInTheDocument();
  });

  it('오프라인에서 필터를 바꾼 뒤 연결이 돌아와도 응답 전에는 앞 필터의 알림이 보이지 않는다', async () => {
    const { view, release, waitUnreadRequest } = await renderFiltered();
    act(() => onlineManager.setOnline(false));
    await clickTab(/안 읽음/, view.user);
    expect(await screen.findByText(OFFLINE_TEXT)).toBeInTheDocument();

    act(() => onlineManager.setOnline(true));
    await waitUnreadRequest();

    expect(screen.queryByText(OFFLINE_TEXT)).not.toBeInTheDocument();
    expect(readItem()).not.toBeInTheDocument();
    expect(querySpinner()).not.toBeNull();
    release();
    await waitFor(() => expect(unreadItem()).toBeInTheDocument());
  });

  it('받아 둔 「전체」로 돌아오면 불러오는 중 없이 바로 보인다', async () => {
    const { view, release } = await renderFiltered();
    await clickTab(/안 읽음/, view.user);
    release();
    await waitFor(() => expect(readItem()).not.toBeInTheDocument());
    await waitFor(() => expect(unreadItem()).toBeInTheDocument());

    await clickTab(/^전체$/, view.user);

    expect(readItem()).toBeInTheDocument();
    expect(querySpinner()).toBeNull();
  });
});

// WD-1877 리뷰 후속: 「안 읽음」을 받아 둔 뒤 「전체」에서 읽고 돌아가면, 재조회가 끝날 때까지 방금 읽은 알림이 안 읽은 모습으로 보였다
describe('AINotificationPanel 읽음 처리한 뒤의 「안 읽음」 (WD-1877)', () => {
  const unreadItem = (n: number) => screen.queryByRole('button', { name: `AI 인사이트: 알림 ${n} (안 읽음)` });

  /** 읽음 상태를 기억하는 서버와 패널 — hold 뒤의 「안 읽음」 조회는 release 까지 잡아 둔다 */
  async function renderReadable() {
    const read = new Set<number>();
    const gate = createGate();
    const server = { held: false, heldRequests: 0 };
    const list = () => [1, 2].map((id) => createMessage({ id, jobId: null, executionId: null, title: `알림 ${id}`, read: read.has(id) }));
    const view = renderPanel([], [
      http.get('/api/v1/proactive/messages', async ({ request }) => {
        if (new URL(request.url).searchParams.get('unreadOnly') !== 'true') return HttpResponse.json(list());
        if (server.held) {
          server.heldRequests += 1;
          await gate.promise;
        }
        return HttpResponse.json(list().filter((m) => !m.read));
      }),
      http.get('/api/v1/proactive/messages/unread-count', () => HttpResponse.json({ count: 2 - read.size })),
      http.put('/api/v1/proactive/messages/read-all', () => {
        [1, 2].forEach((id) => read.add(id));
        return HttpResponse.json({});
      }),
      http.put('/api/v1/proactive/messages/:id/read', ({ params }) => {
        read.add(Number(params.id));
        return HttpResponse.json({});
      }),
    ]);
    // 「안 읽음」을 한 번 받아 둔다
    await screen.findByRole('button', { name: 'AI 인사이트: 알림 1 (안 읽음)' });
    await view.user.click(screen.getByRole('tab', { name: /안 읽음/ }));
    await waitFor(() => expect(querySpinner()).toBeNull());
    expect(unreadItem(1)).toBeInTheDocument();
    server.held = true;
    return { view, server, release: gate.release };
  }

  it.each([
    ['알림 하나를 읽으면', '하나'],
    ['「전체 읽음」을 누르면', '전체'],
  ])('「전체」에서 %s 「안 읽음」으로 돌아가도 응답 전에 읽은 알림이 보이지 않는다', async (_, kind) => {
    const { view, server, release } = await renderReadable();
    await view.user.click(screen.getByRole('tab', { name: '전체' }));

    if (kind === '하나') {
      await view.user.click(screen.getByRole('button', { name: 'AI 인사이트: 알림 1 (안 읽음)' }));
      await view.user.keyboard('{Escape}');
    } else {
      await view.user.click(screen.getByRole('button', { name: /전체를 읽음 처리/ }));
    }
    // 읽음 처리가 끝나 「전체」가 다시 받아질 때까지 기다린다
    expect(await screen.findByRole('button', { name: 'AI 인사이트: 알림 1' })).toBeInTheDocument();
    await view.user.click(screen.getByRole('tab', { name: /안 읽음/ }));
    await waitFor(() => expect(server.heldRequests).toBe(1));

    // 남은 알림은 불러오는 중으로 바뀌지 않고 바로 보인다
    const expectOnlyUnread = () => {
      expect(unreadItem(1)).not.toBeInTheDocument();
      expect(querySpinner()).toBeNull();
      if (kind === '하나') expect(unreadItem(2)).toBeInTheDocument();
      else expect(screen.getByText('안 읽은 알림이 없습니다')).toBeInTheDocument();
    };
    expectOnlyUnread();
    release();
    // 뺀 뒤에도 서버에서 다시 받는다
    await waitFor(() => expect(view.queryClient.isFetching({ queryKey: ['proactive', 'messages'] })).toBe(0));
    expectOnlyUnread();
  });

  it('「더 보기」를 기다리는 사이 하나를 읽고 「더 보기」가 실패해도 보던 목록이 남는다', async () => {
    const all = Array.from({ length: 50 }, (_, i) => createMessage({ id: i + 1, jobId: null, executionId: null, title: `알림 ${i + 1}`, read: false }));
    const gate = createGate();
    let failing = false;
    let failures = 0;
    const view = renderPanel(all, [
      http.get('/api/v1/proactive/messages', async () => {
        if (!failing) return HttpResponse.json(all);
        await gate.promise;
        failures += 1;
        return HttpResponse.json({}, { status: 400 });
      }),
    ]);
    await screen.findByRole('button', { name: 'AI 인사이트: 알림 1 (안 읽음)' });
    await view.user.click(screen.getByRole('tab', { name: /안 읽음/ }));
    const more = await screen.findByText('더 보기');
    await waitFor(() => expect(more).not.toHaveAttribute('aria-disabled'));
    failing = true;
    await view.user.click(more);
    await view.user.click(unreadItem(1)!);
    await view.user.keyboard('{Escape}');
    // 읽음 처리가 끝나 앞 쪽 캐시에서 빠질 때까지 기다린다
    await waitFor(() =>
      expect(view.queryClient.getQueryData(['proactive', 'messages', { limit: 50, unreadOnly: true }])).toHaveLength(49),
    );
    gate.release();

    await waitFor(() => expect(failures).toBeGreaterThan(1));
    await waitFor(() => expect(view.queryClient.isFetching({ queryKey: ['proactive', 'messages'] })).toBe(0));
    expect(unreadItem(2)).toBeInTheDocument();
    expect(screen.queryByText('알림 목록을 불러오지 못했습니다.')).not.toBeInTheDocument();
  });

  it('「안 읽음」을 보면서 읽으면 다시 받는 동안 보던 목록이 남는다', async () => {
    const { view, server, release } = await renderReadable();

    await view.user.click(unreadItem(1)!);
    await view.user.keyboard('{Escape}');
    await waitFor(() => expect(server.heldRequests).toBe(1));

    expect(querySpinner()).toBeNull();
    expect(unreadItem(2)).toBeInTheDocument();
    release();
    await waitFor(() => expect(unreadItem(1)).not.toBeInTheDocument());
    expect(unreadItem(2)).toBeInTheDocument();
  });

  it('필터를 바꿔 기다리는 동안 「알림을 불러오는 중」을 낭독하고, 받으면 거둔다', async () => {
    const gate = createGate();
    const message = createMessage({ id: 1, title: '알림 1', read: false });
    const view = renderPanel([message], [
      http.get('/api/v1/proactive/messages', async ({ request }) => {
        if (new URL(request.url).searchParams.get('unreadOnly') === 'true') await gate.promise;
        return HttpResponse.json([message]);
      }),
    ]);
    await screen.findByRole('button', { name: 'AI 인사이트: 알림 1 (안 읽음)' });
    await view.user.click(screen.getByRole('tab', { name: /안 읽음/ }));

    // 낭독 지연(DelayedStatus) 뒤 숨기지 않은 노드로 문구가 드러난다
    await waitFor(() => {
      const text = screen.getByText('알림을 불러오는 중');
      expect(text).not.toHaveAttribute('aria-hidden');
      expect(text.closest('[role="status"]')).not.toBeNull();
    });
    gate.release();
    await waitFor(() => expect(screen.queryByText('알림을 불러오는 중')).not.toBeInTheDocument());
    expect(unreadItem(1)).toBeInTheDocument();
  });
});

// WD-1857: 첫 조회 실패가 「새 알림이 없습니다」로 보였다 — 빈 상태가 아니라 실패로 알려야 한다
describe('AINotificationPanel 조회·전체 읽음 실패 안내 (WD-1857)', () => {
  const LOAD_FAILURE_TEXT = '알림 목록을 불러오지 못했습니다.';
  const message = createMessage({ id: 1, title: '알림 1', read: true });
  const getPanel = () => screen.getByRole('dialog', { name: 'AI 인사이트 알림' });
  const queryRetry = () => screen.queryByRole('button', { name: '다시 시도' });

  /** 목록 응답을 server.status 로 바꿀 수 있는 패널 — 200 이면 알림 한 건. server.wait 를 두면 그때까지 응답을 잡아 둔다 */
  function renderWithStatus(status: number) {
    const server: { status: number; wait?: Promise<unknown> } = { status };
    let requests = 0;
    const view = renderPanel([message], [
      http.get('/api/v1/proactive/messages', async () => {
        requests += 1;
        await server.wait;
        return server.status === 200 ? HttpResponse.json([message]) : HttpResponse.json({}, { status: server.status });
      }),
    ]);
    return { view, server, requests: () => requests };
  }

  it('첫 조회가 실패하면 빈 상태가 아니라 실패를 알리고 「다시 시도」로 다시 받는다', async () => {
    const { view, server } = renderWithStatus(500);

    expect(await screen.findByText(LOAD_FAILURE_TEXT)).toBeInTheDocument();
    expect(screen.queryByText('새 알림이 없습니다')).not.toBeInTheDocument();
    server.status = 200;
    queryRetry()!.focus();
    await view.user.keyboard('{Enter}');

    expect(await screen.findByRole('button', { name: 'AI 인사이트: 알림 1' })).toBeInTheDocument();
    expect(screen.queryByText(LOAD_FAILURE_TEXT)).not.toBeInTheDocument();
    // 눌렀던 버튼이 사라져도 초점은 패널 안에 남는다
    expect(getPanel().contains(document.activeElement)).toBe(true);
  });

  it('필터를 바꾼 첫 조회의 실패를 다시 시도하는 동안 앞 필터의 알림을 보이지 않는다', async () => {
    const { view, server, requests } = renderWithStatus(200);
    await screen.findByRole('button', { name: 'AI 인사이트: 알림 1' });
    server.status = 500;
    await view.user.click(screen.getByRole('tab', { name: /안 읽음/ }));
    await screen.findByText(LOAD_FAILURE_TEXT);
    const gate = createGate();
    server.wait = gate.promise;
    server.status = 200;
    const before = requests();

    await view.user.click(queryRetry()!);

    await waitFor(() => expect(requests()).toBe(before + 1));
    expect(queryRetry()).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'AI 인사이트: 알림 1' })).not.toBeInTheDocument();
    gate.release();
    expect(await screen.findByRole('button', { name: 'AI 인사이트: 알림 1' })).toBeInTheDocument();
  });

  it('다시 해도 같은 실패(403)는 권한 안내만 보이고 「다시 시도」가 없다', async () => {
    renderWithStatus(403);

    expect(
      await screen.findByText('알림 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.'),
    ).toBeInTheDocument();
    expect(queryRetry()).not.toBeInTheDocument();
    expect(screen.queryByText('새 알림이 없습니다')).not.toBeInTheDocument();
  });

  it('목록을 받은 뒤의 재조회가 실패하면 보던 목록을 그대로 둔다', async () => {
    const { view, server, requests } = renderWithStatus(200);
    await screen.findByRole('button', { name: 'AI 인사이트: 알림 1' });

    server.status = 400;
    await act(() => view.queryClient.invalidateQueries({ queryKey: ['proactive', 'messages'] }));

    expect(requests()).toBe(2);
    expect(screen.getByRole('button', { name: 'AI 인사이트: 알림 1' })).toBeInTheDocument();
    expect(screen.queryByText(LOAD_FAILURE_TEXT)).not.toBeInTheDocument();
    expect(queryRetry()).not.toBeInTheDocument();
  });

  // WD-1857: 멈춘(paused) 조회는 로딩도 실패도 아니라 「새 알림이 없습니다」로 보였다
  it('오프라인 첫 조회는 빈 상태가 아니라 연결 대기를 알리고, 연결되면 목록을 보인다', async () => {
    onlineManager.setOnline(false);
    renderWithStatus(200);

    expect(await screen.findByText(OFFLINE_TEXT)).toBeInTheDocument();
    expect(screen.queryByText('새 알림이 없습니다')).not.toBeInTheDocument();
    act(() => onlineManager.setOnline(true));

    expect(await screen.findByRole('button', { name: 'AI 인사이트: 알림 1' })).toBeInTheDocument();
    expect(screen.queryByText(OFFLINE_TEXT)).not.toBeInTheDocument();
  });

  it('오프라인에서 받아 둔 적 없는 필터로 바꾸면 앞 필터의 알림 대신 연결 대기를 알린다', async () => {
    const { view } = renderWithStatus(200);
    await screen.findByRole('button', { name: 'AI 인사이트: 알림 1' });
    act(() => onlineManager.setOnline(false));

    await view.user.click(screen.getByRole('tab', { name: /안 읽음/ }));

    expect(await screen.findByText(OFFLINE_TEXT)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'AI 인사이트: 알림 1' })).not.toBeInTheDocument();
  });
});
