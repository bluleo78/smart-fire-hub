/**
 * ExecutionDetailPage — 리포트 발송 실패(WD-1508) 표시.
 *
 * 완료됐지만 전달된 채널이 하나도 없고 사유(errorMessage)가 있는 실행은 「전달 채널」 카드에 주황 「보내지 못함」과
 * 그 아래 주황 경고 「리포트 발송 실패」+ 사유를 보인다. 상태는 「완료」(초록)이고 요약·리포트 본문은 그대로 열람되며 빨강 실패 카드는 없다.
 * 채널이 있는 완료·실패·건너뜀은 지금과 같아야 한다.
 */
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { authHandlers } from '@/test/msw/baseHandlers';
import { renderScreen } from '@/test/renderScreen';

import { createJob, createJobExecution } from '../../../e2e/factories/ai-insight.factory';
import ExecutionDetailPage from './ExecutionDetailPage';

const API = '/api/v1';

/** 주어진 실행으로 상세 화면을 띄운다 — 리포트 HTML 은 고정 문구를 돌려준다 */
function renderDetail(execution: ReturnType<typeof createJobExecution>) {
  return renderScreen(<ExecutionDetailPage />, {
    path: `/ai-insights/jobs/1/executions/${execution.id}`,
    route: '/ai-insights/jobs/:jobId/executions/:executionId',
    handlers: [
      ...authHandlers({ permissions: ['proactive:read'] }),
      http.get(`${API}/proactive/jobs/1`, () => HttpResponse.json(createJob({ id: 1 }))),
      http.get(`${API}/proactive/jobs/1/executions/${execution.id}`, () => HttpResponse.json(execution)),
      http.get(`${API}/proactive/jobs/1/executions/${execution.id}/html`, () =>
        HttpResponse.text('<p>리포트 본문입니다</p>', { headers: { 'Content-Type': 'text/html' } }),
      ),
    ],
  });
}

/** 「전달 채널」 카드 안으로 범위를 좁힌다 */
async function deliveryCard() {
  const label = await screen.findByText('전달 채널');
  return within(label.closest('div') as HTMLElement);
}

describe('ExecutionDetailPage 발송 실패 표시 (WD-1508)', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  });

  it('발송 실패 실행은 카드에 「보내지 못함」, 아래 주황 경고에 제목과 사유를 보이고 상태는 「완료」다', async () => {
    const { container } = renderDetail(
      createJobExecution({ id: 5, status: 'COMPLETED', deliveredChannels: [], errorMessage: '이메일 발송 실패: SMTP 연결 거부' }),
    );

    const card = await deliveryCard();
    const badge = card.getByText('보내지 못함');
    expect(badge.className).toContain('text-caution');
    expect(badge.className).not.toContain('text-destructive');

    // 주황 경고 — role=status(정적 안내라 alert 가 아니다)에 제목 + 사유
    const banner = container.querySelector('[data-testid="delivery-failed-warning"]') as HTMLElement;
    expect(banner).not.toBeNull();
    expect(banner).toHaveAttribute('role', 'status');
    expect(banner).toHaveAttribute('data-variant', 'caution');
    expect(within(banner).getByText('리포트 발송 실패')).toBeInTheDocument();
    const reason = within(banner).getByText('이메일 발송 실패: SMTP 연결 거부');
    expect(reason.className).toContain('break-words');

    // 상태는 「완료」 그대로
    expect(screen.getByText('완료')).toBeInTheDocument();
    // 요약·리포트 본문은 지금처럼 열람된다
    expect(await screen.findByTestId('execution-summary')).toHaveTextContent('분석이 완료되었습니다.');
    await vi.waitFor(() => {
      expect(container.querySelector('iframe')?.getAttribute('srcdoc')).toContain('리포트 본문입니다');
    });
    // 빨강 실패 카드는 없다
    expect(screen.queryByTestId('execution-error')).not.toBeInTheDocument();
    expect(screen.queryByTestId('execution-skipped')).not.toBeInTheDocument();
  });

  it('채널이 있는 완료 실행은 경고도 「보내지 못함」도 없다', async () => {
    renderDetail(createJobExecution({ id: 6, status: 'COMPLETED', deliveredChannels: ['EMAIL'], errorMessage: null }));
    const card = await deliveryCard();
    expect(card.getByText('EMAIL')).toBeInTheDocument();
    expect(screen.queryByText('보내지 못함')).not.toBeInTheDocument();
    expect(screen.queryByText('리포트 발송 실패')).not.toBeInTheDocument();
  });

  it('실패 실행은 빨강 실패 카드 그대로이고 「보내지 못함」·발송 실패 경고가 없다', async () => {
    renderDetail(createJobExecution({ id: 7, status: 'FAILED', result: null, deliveredChannels: [], errorMessage: 'AI 호출 실패' }));
    const failed = await screen.findByTestId('execution-error');
    expect(failed.className).toContain('border-destructive');
    expect(screen.queryByText('보내지 못함')).not.toBeInTheDocument();
    expect(screen.queryByText('리포트 발송 실패')).not.toBeInTheDocument();
  });

  it('건너뜀 실행은 중립 건너뜀 카드 그대로이고 「보내지 못함」이 없다', async () => {
    renderDetail(
      createJobExecution({
        id: 8,
        status: 'FAILED',
        result: null,
        deliveredChannels: [],
        errorMessage: '작업 주인이 정지되어 실행하지 않았습니다.',
      }),
    );
    expect(await screen.findByTestId('execution-skipped')).toBeInTheDocument();
    expect(screen.queryByTestId('execution-error')).not.toBeInTheDocument();
    expect(screen.queryByText('보내지 못함')).not.toBeInTheDocument();
    expect(screen.queryByText('리포트 발송 실패')).not.toBeInTheDocument();
  });
});
