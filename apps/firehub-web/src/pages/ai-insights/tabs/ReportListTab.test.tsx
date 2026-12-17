/**
 * ReportListTab — 열 수 없는 리포트 행 제목 회귀 테스트 (WD-1442)
 *
 * 등급 때문에 열 수 없는 리포트는 서버가 목록 행의 title 을 작업 이름으로, summary 를 null 로 내려준다.
 * 화면이 그 제목을 그대로 링크로 그리고 등급 배지로 안내하는지 실제 요청(MSW)으로 확인한다.
 */
import { screen, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { authHandlers } from '@/test/msw/baseHandlers';
import { renderScreen } from '@/test/renderScreen';

import type { ReportListItem } from '../../../api/proactive';
import ReportListTab from './ReportListTab';

/** 등급 때문에 막힌 행 — title 은 작업 이름, summary 는 null, securityLevel 은 있음 */
const blockedRow: ReportListItem = {
  executionId: 90,
  jobId: 9,
  jobName: '월간 화재 통계',
  title: '월간 화재 통계',
  summary: null,
  completedAt: '2026-11-09T00:00:00',
  securityLevel: {
    id: 3,
    name: '기밀',
    rank: 3,
    allowlistRequired: true,
    exportPolicy: 'DENY',
    aiPolicy: 'DENY',
    sharePolicy: 'DENY',
    auditAccess: true,
  },
};

describe('ReportListTab 열 수 없는 리포트 제목 (WD-1442)', () => {
  it('막힌 행은 작업 이름 제목과 등급 배지로 보이고 AI 제목·요약은 없다', async () => {
    renderScreen(<ReportListTab />, {
      handlers: [
        // 작업 만들기 권한 조회(useCanWriteProactive)가 부르는 내 권한
        ...authHandlers(),
        http.get('/api/v1/proactive/reports', () => HttpResponse.json([blockedRow])),
      ],
    });

    const link = await screen.findByRole('link', { name: '월간 화재 통계' });
    const row = link.closest('tr') as HTMLElement;
    // 등급 안내는 행의 등급 배지
    expect(within(row).getByTestId('security-level-badge')).toHaveTextContent('기밀');
    // AI 가 지은 제목 문구는 어디에도 없고, 요약 줄도 없다
    expect(screen.queryByText('AI가 지은 비밀 제목')).toBeNull();
    expect(row.querySelector('.text-xs.text-muted-foreground.truncate')).toBeNull();
  });
});

/**
 * 머무는 동안의 동기화(WD-1609) — 다른 세션이 만든 리포트가 화면을 떠나지 않고도 60초 안팎에 보여야 한다.
 * fake timers 는 이 describe 안에서만 켠다(shouldAdvanceTime — MSW·Testing Library 의 실제 대기가 멈추지 않게).
 */
describe('ReportListTab 다른 세션 변경 반영 (WD-1609)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('머무는 동안 60초가 지나면 다른 세션이 만든 리포트가 보인다 (WD-1609)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let calls = 0;
    const fresh: ReportListItem = { ...blockedRow, executionId: 91, jobName: '새로 생긴 점검', title: '새로 생긴 점검' };
    renderScreen(<ReportListTab />, {
      handlers: [
        ...authHandlers(),
        http.get('/api/v1/proactive/reports', () => {
          calls += 1;
          return HttpResponse.json(calls === 1 ? [blockedRow] : [fresh, blockedRow]);
        }),
      ],
    });

    expect(await screen.findByRole('link', { name: '월간 화재 통계' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '새로 생긴 점검' })).not.toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(await screen.findByRole('link', { name: '새로 생긴 점검' })).toBeInTheDocument();
  });
});
