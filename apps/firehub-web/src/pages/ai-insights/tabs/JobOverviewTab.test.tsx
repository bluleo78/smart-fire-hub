/**
 * JobOverviewTab — 「마지막 실행 상태」의 리포트 발송 실패(WD-1508) 표시.
 *
 * 개요 탭은 편집 폼·양식 목록 등 많은 입력이 얽혀 있어 단독으로 올리기보다, 이 탭을 처음 보이는 작업 상세 화면을
 * 실제 요청(MSW)으로 띄워 확인한다(ProactiveJobDetailPage.test.tsx 와 같은 구성).
 * 발송 실패 실행은 초록 「완료」 옆에 주황 「보내지 못함」과 주황 사유를 보이고, 채널이 있는 완료·실패·건너뜀은 지금과 같아야 한다.
 */
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { authHandlers } from '@/test/msw/baseHandlers';
import { renderScreen } from '@/test/renderScreen';

import { createJob, createJobExecution, createTemplates } from '../../../../e2e/factories/ai-insight.factory';
import { createCronPreview } from '../../../../e2e/factories/cron-preview.factory';
import { createPageResponse } from '../../../../e2e/fixtures/api-mock';
import ProactiveJobDetailPage from '../ProactiveJobDetailPage';

const API = '/api/v1';

/** 마지막 실행이 주어진 값인 작업의 상세 화면을 띄우고, 「마지막 실행 상태」 카드 안으로 범위를 좁혀 돌려준다 */
async function renderLastExecution(lastExecution: ReturnType<typeof createJobExecution>) {
  const job = createJob({
    id: 1,
    config: { channels: [{ type: 'CHAT', recipientUserIds: [], recipientEmails: [] }] },
    lastExecution,
  });
  renderScreen(<ProactiveJobDetailPage />, {
    path: '/ai-insights/jobs/1',
    route: '/ai-insights/jobs/:id',
    handlers: [
      ...authHandlers({ permissions: ['proactive:read', 'proactive:write'] }),
      http.get(`${API}/proactive/jobs/1`, () => HttpResponse.json(job)),
      http.get(`${API}/proactive/jobs/1/executions`, () => HttpResponse.json([])),
      http.get(`${API}/proactive/jobs/1/anomaly-events`, () => HttpResponse.json([])),
      http.get(`${API}/proactive/templates`, () => HttpResponse.json(createTemplates())),
      http.get(`${API}/proactive/jobs`, () => HttpResponse.json([job])),
      http.get(`${API}/proactive/jobs/cron-preview`, () => HttpResponse.json(createCronPreview())),
      http.get(`${API}/datasets`, () => HttpResponse.json(createPageResponse([]))),
    ],
  });
  const heading = await screen.findByRole('heading', { name: '마지막 실행 상태' });
  return within(heading.parentElement as HTMLElement);
}

describe('JobOverviewTab 마지막 실행 상태의 발송 실패 표시 (WD-1508)', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    window.HTMLElement.prototype.hasPointerCapture = vi.fn(() => false);
    window.HTMLElement.prototype.releasePointerCapture = vi.fn();
  });

  it('발송 실패 실행은 「완료」 옆에 주황 「보내지 못함」 뱃지와 주황(빨강 아님) 사유를 보인다', async () => {
    const card = await renderLastExecution(
      createJobExecution({ status: 'COMPLETED', deliveredChannels: [], errorMessage: '이메일 발송 실패: SMTP 연결 거부' }),
    );
    expect(card.getByText('완료')).toBeInTheDocument();
    const badge = card.getByText('보내지 못함');
    expect(badge.className).toContain('text-caution');

    const reason = card.getByTestId('last-execution-reason');
    expect(reason).toHaveTextContent('이메일 발송 실패: SMTP 연결 거부');
    expect(reason.className).toContain('text-caution');
    expect(reason.className).not.toContain('text-destructive');
    expect(reason.className).not.toContain('text-muted-foreground');
    // 모바일에서 사유가 칸 밖으로 넘치지 않고 줄바꿈된다
    expect(reason.className).toContain('break-words');
  });

  it('채널이 있는 완료 실행은 「보내지 못함」이 없다', async () => {
    const card = await renderLastExecution(createJobExecution({ status: 'COMPLETED', deliveredChannels: ['CHAT'], errorMessage: null }));
    expect(card.getByText('완료')).toBeInTheDocument();
    expect(card.queryByText('보내지 못함')).not.toBeInTheDocument();
    expect(card.queryByTestId('last-execution-reason')).not.toBeInTheDocument();
  });

  it('실패 실행의 사유는 빨강 그대로이고 「보내지 못함」이 없다', async () => {
    const card = await renderLastExecution(
      createJobExecution({ status: 'FAILED', deliveredChannels: [], errorMessage: 'AI 호출 실패' }),
    );
    expect(card.queryByText('보내지 못함')).not.toBeInTheDocument();
    expect(card.getByTestId('last-execution-reason').className).toContain('text-destructive');
  });

  it('건너뜀 실행의 사유는 회색 그대로이고 「보내지 못함」이 없다', async () => {
    const card = await renderLastExecution(
      createJobExecution({ status: 'FAILED', deliveredChannels: [], errorMessage: '작업 주인이 정지되어 실행하지 않았습니다.' }),
    );
    expect(card.getByText('건너뜀')).toBeInTheDocument();
    expect(card.queryByText('보내지 못함')).not.toBeInTheDocument();
    const reason = card.getByTestId('last-execution-reason');
    expect(reason.className).toContain('text-muted-foreground');
    expect(reason.className).not.toContain('text-destructive');
  });
});
