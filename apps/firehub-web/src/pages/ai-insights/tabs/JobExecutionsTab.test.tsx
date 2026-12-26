/**
 * JobExecutionsTab — 리포트 발송 실패(WD-1508) 표시.
 *
 * 완료됐지만 전달된 채널이 하나도 없고 사유(errorMessage)가 있는 실행은 「전달 채널」 칸에 주황 「보내지 못함」 뱃지를 보인다.
 * 상태 칸은 「완료」(초록) 그대로다. 채널이 있는 실행·실패·건너뜀은 지금과 같아야 한다.
 */
import { act, fireEvent, screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { readListPosition } from '@/lib/list-position';
import { authHandlers } from '@/test/msw/baseHandlers';
import { renderScreen } from '@/test/renderScreen';

import { createJobExecution } from '../../../../e2e/factories/ai-insight.factory';
import { createLevelSummary } from '../../../../e2e/factories/security-level.factory';
import { stubBrowserApis } from '../aiInsightsTest.test-helpers';
import JobExecutionsTab from './JobExecutionsTab';

const API = '/api/v1';

/** 주어진 실행들로 실행 이력 탭을 띄운다 */
function renderTab(executions: ReturnType<typeof createJobExecution>[]) {
  return renderScreen(<JobExecutionsTab jobId={1} timezone="Asia/Seoul" />, {
    path: '/ai-insights/jobs/1',
    handlers: [
      ...authHandlers({ permissions: ['proactive:read'] }),
      http.get(`${API}/proactive/jobs/1/executions`, () => HttpResponse.json(executions)),
    ],
  });
}

/** 실행 id 의 행 — 시작 시각 링크의 주소로 찾는다 */
async function findRow(id: number) {
  const link = await screen.findByRole('link', { name: (_, el) => (el as HTMLAnchorElement).href.endsWith(`/executions/${id}`) });
  return within(link.closest('tr') as HTMLElement);
}

describe('JobExecutionsTab 발송 실패 표시 (WD-1508)', () => {
  beforeEach(() => {
    // Table 래퍼가 넘침 감지에 ResizeObserver 를 쓰는데 jsdom 에는 없다
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  });

  it('채널이 비고 사유가 있는 완료 실행은 「완료」 상태 옆이 아니라 전달 채널 칸에 주황 「보내지 못함」을 보인다', async () => {
    renderTab([
      createJobExecution({ id: 11, status: 'COMPLETED', deliveredChannels: [], errorMessage: '이메일 발송 실패: SMTP 연결 거부' }),
    ]);
    const row = await findRow(11);

    const badge = row.getByText('보내지 못함');
    expect(badge).toBeInTheDocument();
    // 주황 계열(caution 토큰) — 빨강(destructive)이 아니다
    expect(badge.className).toContain('text-caution');
    expect(badge.className).not.toContain('text-destructive');
    // 상태는 그대로 「완료」
    expect(row.getByText('완료')).toBeInTheDocument();
  });

  it('채널이 있는 완료 실행은 채널만 보이고 「보내지 못함」이 없다', async () => {
    renderTab([createJobExecution({ id: 12, status: 'COMPLETED', deliveredChannels: ['EMAIL'], errorMessage: null })]);
    const row = await findRow(12);
    expect(row.getByText('EMAIL')).toBeInTheDocument();
    expect(row.queryByText('보내지 못함')).not.toBeInTheDocument();
  });

  it('실패·건너뜀 실행은 「보내지 못함」이 없고 상태 뱃지가 그대로다', async () => {
    renderTab([
      createJobExecution({ id: 13, status: 'FAILED', deliveredChannels: [], errorMessage: 'AI 호출 실패' }),
      createJobExecution({ id: 14, status: 'FAILED', deliveredChannels: [], errorMessage: '작업 주인이 정지되어 실행하지 않았습니다.' }),
    ]);
    const failed = await findRow(13);
    expect(failed.queryByText('보내지 못함')).not.toBeInTheDocument();
    expect(failed.getByText('실패')).toBeInTheDocument();

    const skipped = await findRow(14);
    expect(skipped.queryByText('보내지 못함')).not.toBeInTheDocument();
    expect(skipped.getByText('건너뜀')).toBeInTheDocument();
  });
});

// WD-198 — 서버가 실행 응답에 securityLevel 을 싣는다 → 이력 행에 데이터셋과 같은 등급 배지. 등급 없는 실행은 배지가 없다(E2E report-security-level 에서 옮김, WD-1438)
describe('JobExecutionsTab 리포트 등급 배지 (WD-198)', () => {
  stubBrowserApis();

  it('등급이 있는 실행 행에만 배지가 보이고 등급 없는 실행은 배지가 없다', async () => {
    renderTab([
      { ...createJobExecution({ id: 5, jobId: 1 }), securityLevel: createLevelSummary('민감') },
      { ...createJobExecution({ id: 4, jobId: 1 }), securityLevel: null },
    ]);

    const leveled = await findRow(5);
    expect(leveled.getByTestId('security-level-badge')).toHaveTextContent('민감');
    const legacy = await findRow(4);
    expect(legacy.queryByTestId('security-level-badge')).not.toBeInTheDocument();
  });
});

// WD-2009 — 실행 행이 막 만들어진 순간(PENDING, 시작 시각 없음)에 읽어도 「대기」·「NaN일 전」에 멈추지 않는다
describe('JobExecutionsTab 시작 전 실행 (WD-2009)', () => {
  stubBrowserApis();
  beforeEach(() => {
    // 5초 폴링을 즉시 흘린다 — 렌더 전에 켜야 폴링 타이머가 가짜로 잡힌다
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('PENDING 행은 실행중·「-」로 보이고, 다시 읽어 완료로 바뀐다', async () => {
    const executions = [createJobExecution({ id: 21, status: 'PENDING', startedAt: null, completedAt: null, deliveredChannels: [] })];
    renderTab(executions);

    const link = await screen.findByRole('link', { name: '실행 #21 상세' });
    expect(link).toHaveTextContent(/^-$/);
    expect(within(link.closest('tr') as HTMLElement).getByText('실행중')).toBeInTheDocument();
    expect(screen.queryByText(/NaN/)).not.toBeInTheDocument();

    executions[0] = createJobExecution({ id: 21, status: 'COMPLETED' });
    await act(async () => {
      vi.advanceTimersByTime(5_500);
    });

    expect(await screen.findByText('완료')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /2024-01-01.*전\)/ })).toBeInTheDocument();
  });
});

/** 403 안내로 표가 빠졌다 돌아온 뒤에도 새 표의 스크롤이 저장돼야 한다(WD-2060 리뷰 후속) */
describe('JobExecutionsTab 권한 안내 뒤 자리 (WD-2060)', () => {
  stubBrowserApis();
  beforeEach(() => {
    // 5초 폴링을 즉시 흘린다 — 렌더 전에 켜야 폴링 타이머가 가짜로 잡힌다
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('403 안내 뒤 표가 다시 그려지면 자리를 되살리고 새 스크롤을 저장한다 (WD-2060)', async () => {
    let forbidden = false;
    renderScreen(<JobExecutionsTab jobId={1} timezone="Asia/Seoul" />, {
      path: '/ai-insights/jobs/1',
      handlers: [
        ...authHandlers({ permissions: ['proactive:read'] }),
        http.get('/api/v1/proactive/jobs/1/executions', () =>
          forbidden
            ? HttpResponse.json({ status: 403, error: 'Forbidden', message: '권한이 없습니다' }, { status: 403 })
            : HttpResponse.json([createJobExecution({ id: 31, status: 'RUNNING', completedAt: null })]),
        ),
      ],
    });
    // 표 상자 — ref 가 달린 바깥 스크롤 상자
    const findBox = async () => (await screen.findByRole('table')).closest('.border.rounded-md') as HTMLElement;
    const poll = () => act(() => vi.advanceTimersByTimeAsync(5_000));
    await screen.findByRole('link', { name: /\(.*\)$/ });
    const first = await findBox();
    first.scrollTop = 300;
    fireEvent.scroll(first);

    forbidden = true;
    await poll();
    await screen.findByTestId('executions-forbidden');
    forbidden = false;
    await poll();

    const second = await findBox();
    expect(second).not.toBe(first);
    expect(second.scrollTop).toBe(300);
    second.scrollTop = 500;
    fireEvent.scroll(second);
    expect(readListPosition('default:executions-1')?.scrollTop).toBe(500);
  });
});
