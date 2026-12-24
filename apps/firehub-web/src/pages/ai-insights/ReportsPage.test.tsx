/**
 * 리포트 화면(ReportsPage)의 「생성된 리포트」 「더 보기」 시험 — E2E load-more-error 중 happy-dom 으로 판정되는 부분을 옮겼다(WD-1438).
 * 포커스 이동·키보드·오프라인·시계 의존 시험(WD-1016·1032·1035·1036·1037)은 E2E 에 @input·@platform 태그로 남아 있다.
 * 시험 QueryClient 는 전역 재시도(lib/query-client.ts 의 1회)를 끄므로, 실패 한 번이 요청 한 번이다(E2E 는 요청+재시도 두 번으로 센다).
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { offlineListMessage } from '@/hooks/useOnlineStatus';
import { expectNoRequest, expectQueriesSettled, sleep } from '@/test/screenAssertions';
import { pressTab, tapKey } from '@/test/tabPress';

import { createJob, createReport, createTemplate } from '../../../e2e/factories/ai-insight.factory';
import { createLevelSummary } from '../../../e2e/factories/security-level.factory';
import { createGate } from '../admin/adminShared.test-helpers';
import { resetConnectionAfterEach, setOnline } from '../admin/adminTest.test-helpers';
import { PROACTIVE, renderAiInsight } from './aiInsightsTest.test-helpers';
import ReportsPage from './ReportsPage';

const FAIL_MESSAGE = '다음 목록을 불러오지 못했습니다. 다시 시도하세요.';

const reportRows = (n: number) =>
  Array.from({ length: n }, (_, i) => createReport({ executionId: i + 1, title: `리포트 ${i + 1}` }));

/**
 * limit 쿼리별로 응답하는 리포트 목록 핸들러 — limit 별 요청 기록(limits)을 돌려준다.
 * @param failUntil40 limit=40 요청 수가 이 값 이하인 동안 500 (그 뒤는 성공)
 * @param build limit 건 응답 본문을 만드는 함수
 */
function limitedReports(failUntil40: number, build: (limit: number) => unknown[] = reportRows) {
  const limits: number[] = [];
  const handler = http.get(`${PROACTIVE}/reports`, ({ request }) => {
    const limit = Number(new URL(request.url).searchParams.get('limit') ?? '20');
    limits.push(limit);
    if (limit === 40 && limits.filter((l) => l === 40).length <= failUntil40) {
      return HttpResponse.json({ status: 500, error: 'Internal Server Error', message: 'boom' }, { status: 500 });
    }
    return HttpResponse.json(build(limit));
  });
  return { handler, limits, count: (limit: number) => limits.filter((l) => l === limit).length };
}

describe('리포트 「더 보기」 조회 실패 (WD-956)', () => {
  it('403 이면 받은 행은 남고 권한 안내만 보이며 초점은 안내 상자가 받는다 (WD-1878)', async () => {
    const { user } = renderAiInsight(<ReportsPage />, {
      path: '/ai-insights/reports',
      handlers: [
        http.get(`${PROACTIVE}/reports`, ({ request }) => {
          const limit = Number(new URL(request.url).searchParams.get('limit') ?? '20');
          return limit === 40 ? HttpResponse.json({ status: 403 }, { status: 403 }) : HttpResponse.json(reportRows(limit));
        }),
      ],
    });
    await screen.findByRole('link', { name: '리포트 1' });

    screen.getByRole('button', { name: '더 보기' }).focus();
    await user.keyboard('{Enter}');

    expect(await screen.findByText('리포트 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '리포트 20' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '더 보기' })).not.toBeInTheDocument();
    const box = document.querySelector('[data-load-failure]');
    await waitFor(() => expect(box).toHaveFocus());
    expect(box).toHaveAttribute('tabindex', '-1');
  });

  it('「다시 시도」도 실패하면 안내를 다시 낭독하고 초점은 「다시 시도」에 남는다 (WD-1878)', async () => {
    const reports = limitedReports(99);
    const { user } = renderAiInsight(<ReportsPage />, { path: '/ai-insights/reports', handlers: [reports.handler] });
    await screen.findByRole('link', { name: '리포트 1' });
    await user.click(screen.getByRole('button', { name: '더 보기' }));
    await waitFor(() => expect(screen.getByText(FAIL_MESSAGE)).not.toHaveAttribute('aria-hidden'));
    const first = screen.getByText(FAIL_MESSAGE);

    screen.getByRole('button', { name: '다시 시도' }).focus();
    await user.keyboard('{Enter}');

    await waitFor(() => expect(screen.getByText(FAIL_MESSAGE)).not.toBe(first));
    expect(screen.getByRole('button', { name: '다시 시도' })).toHaveFocus();
  });

  it('실패하면 보던 20건이 남고 실패가 알려지며 「다시 시도」로 이어 받는다', async () => {
    const reports = limitedReports(1);
    const { user } = renderAiInsight(<ReportsPage />, { path: '/ai-insights/reports', handlers: [reports.handler] });
    expect(await screen.findByRole('link', { name: '리포트 1' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '더 보기' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(FAIL_MESSAGE));
    expect(screen.getByRole('link', { name: '리포트 1' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '더 보기' })).not.toBeInTheDocument();
    expect(reports.count(40)).toBe(1);

    await user.click(screen.getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByRole('link', { name: '리포트 21' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // 다시 시도는 요청을 하나만 보냈고 그 뒤 더 늘지 않는다
    expect(reports.count(40)).toBe(2);
    // 첫 조회 20 + 더 보기 40 + 다시 시도 40 = 3건이 기준 — 그 뒤 더 늘지 않는다
    await expectNoRequest(() => reports.limits, 300, { from: 3 });
  });

  it('「다시 시도」도 실패하면 안내와 보던 행이 그대로 남는다', async () => {
    const reports = limitedReports(99);
    const { user } = renderAiInsight(<ReportsPage />, { path: '/ai-insights/reports', handlers: [reports.handler] });
    expect(await screen.findByRole('link', { name: '리포트 1' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '더 보기' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(FAIL_MESSAGE));
    expect(reports.count(40)).toBe(1);

    await user.click(screen.getByRole('button', { name: '다시 시도' }));

    // 다시 시도 한 번 = 요청 한 번, 실패해 합계 2
    await waitFor(() => expect(reports.count(40)).toBe(2));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(FAIL_MESSAGE));
    expect(screen.getByRole('link', { name: '리포트 1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    // 첫 조회 20 + 더 보기 40 + 다시 시도 40 = 3건이 기준
    await expectNoRequest(() => reports.limits, 300, { from: 3 });
  });
});

describe('리포트 「더 보기」 응답 대기 (WD-1016)', () => {
  it('응답이 끝 목록이면 모두 보이고 「더 보기」 버튼이 사라진다', async () => {
    const reports = limitedReports(0, (limit) => reportRows(Math.min(limit, 25)));
    const { user } = renderAiInsight(<ReportsPage />, { path: '/ai-insights/reports', handlers: [reports.handler] });
    await screen.findByRole('link', { name: '리포트 1' });
    expect(screen.getAllByRole('link', { name: /^리포트 \d+$/ })).toHaveLength(20);

    await user.click(screen.getByRole('button', { name: '더 보기' }));

    await waitFor(() => expect(screen.getAllByRole('link', { name: /^리포트 \d+$/ })).toHaveLength(25));
    expect(screen.queryByRole('button', { name: '더 보기' })).not.toBeInTheDocument();
  });
});

describe('리포트 목록 「더 보기」 재조회 (WD-1037)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('낡은 캐시로 먼저 보인 40건의 재조회가 500 이면 실패를 알리고 20건으로 돌아가며, 오류 캐시로 「다시 시도」하면 요청이 나가 40건이 보인다', async () => {
    // limit=40 의 두 번째 요청(낡은 캐시 재조회)만 실패하고 그 뒤는 성공한다 — E2E 는 전역 재시도 1회까지 두 번 실패시키지만 시험 QueryClient 는 재시도를 끈다
    const limits: number[] = [];
    const gate = createGate();
    const handler = http.get(`${PROACTIVE}/reports`, async ({ request }) => {
      const limit = Number(new URL(request.url).searchParams.get('limit') ?? '20');
      limits.push(limit);
      if (limit === 40 && limits.filter((l) => l === 40).length === 2) {
        await gate.promise;
        return HttpResponse.json({ message: 'boom' }, { status: 500 });
      }
      return HttpResponse.json(reportRows(limit));
    });
    const { user } = renderAiInsight(<ReportsPage />, {
      path: '/ai-insights/reports',
      handlers: [handler, http.get(`${PROACTIVE}/templates`, () => HttpResponse.json([]))],
    });
    const rows = () => screen.queryAllByRole('link', { name: /^리포트 \d+$/ });
    await waitFor(() => expect(rows()).toHaveLength(20));
    await user.click(screen.getByRole('button', { name: '더 보기' }));
    await waitFor(() => expect(rows()).toHaveLength(40));

    // 시계를 넘기고 다른 탭에 갔다 오면 limit 이 20 으로 돌아오고 40 캐시는 staleTime 을 지난다(Date 만 가짜로 — 타이머는 그대로)
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 60_000);
    await user.click(screen.getByRole('tab', { name: '리포트 양식' }));
    await waitFor(() => expect(rows()).toHaveLength(0));
    await user.click(screen.getByRole('tab', { name: '생성된 리포트' }));
    await waitFor(() => expect(rows()).toHaveLength(20));

    await user.click(screen.getByRole('button', { name: '더 보기' }));
    await waitFor(() => expect(limits.filter((l) => l === 40)).toHaveLength(2));
    gate.release();
    // 실패는 묻히지 않는다 — 안내가 알려지고 보던 20행으로 돌아간다
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(FAIL_MESSAGE));
    expect(rows()).toHaveLength(20);

    // 40 캐시는 이제 오류+데이터 — 다시 시도가 같은 렌더에서 접히지 않고 요청이 나가 40행을 받는다
    const before = limits.filter((l) => l === 40).length;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(limits.filter((l) => l === 40).length).toBeGreaterThan(before));
    await waitFor(() => expect(rows()).toHaveLength(40));
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

// 리포트 목록의 생성 시각은 행마다 그 작업의 시간대로 찍는다(WD-1101) — 서버 시각 16:39:05 UTC, 시험 환경 브라우저는 Asia/Seoul
describe('리포트 목록 생성 시각의 시간대 (WD-1101)', () => {
  const AT = '2026-11-24T16:39:05';

  it('행마다 그 작업 시간대로 보인다(서울 KST·뉴욕 EST), jobTimezone 이 없으면 Asia/Seoul', async () => {
    renderAiInsight(<ReportsPage />, {
      path: '/ai-insights/reports',
      handlers: [
        http.get(PROACTIVE + '/reports', () =>
          HttpResponse.json([
            createReport({ executionId: 1, title: '서울 리포트', completedAt: AT }),
            createReport({ executionId: 2, title: '뉴욕 리포트', jobTimezone: 'America/New_York', completedAt: AT }),
            createReport({ executionId: 3, title: '무시간대 리포트', jobTimezone: null, completedAt: AT }),
          ]),
        ),
        http.get(PROACTIVE + '/jobs', () => HttpResponse.json([])),
      ],
    });

    const rowOf = async (title: string) => (await screen.findByText(title)).closest('tr') as HTMLElement;
    expect(await rowOf('서울 리포트')).toHaveTextContent('2026-11-25 (수) 01:39 KST');
    expect(await rowOf('뉴욕 리포트')).toHaveTextContent('2026-11-24 (화) 11:39 EST');
    expect(await rowOf('무시간대 리포트')).toHaveTextContent('2026-11-25 (수) 01:39 KST');
  });
});

// ── E2E report-list·report-list-load-error·report-security-level(목록)·list-row-click(리포트 목록)을 옮겼다(WD-1438).
// 남은 E2E: 대표 렌더(@wiring)·키보드 Tab/Enter(@input)·PDF 다운로드(@platform)·line-clamp 높이(@layout)·초점 복귀(@input)·글자 끌기/Shift 클릭(@input). ──
const JOB = createJob({ id: 3, name: '월간 화재 통계' });
const REPORT_URL = '/ai-insights/jobs/3/executions/11/report';
const REPORTS_PATH = '/ai-insights/reports';

/** 리포트 한 건·작업 한 건의 기본 목록 핸들러 */
const listHandlers = (reports: unknown[] = [createReport()], jobs: unknown[] = [JOB]) => [
  http.get(PROACTIVE + '/reports', () => HttpResponse.json(reports)),
  http.get(PROACTIVE + '/jobs', () => HttpResponse.json(jobs)),
  http.get(PROACTIVE + '/templates', () => HttpResponse.json([createTemplate({ id: 5, name: '월간 양식' })])),
];

describe('리포트 목록 렌더·이동', () => {
  it('생성된 리포트가 제목·요약과 함께 보이고 작업 이름은 링크가 아닌 배지로만 보인다', async () => {
    renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: listHandlers() });

    expect(await screen.findByText('8월 화재 통계 리포트')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '리포트' })).toBeInTheDocument();
    // 제목 아래 요약 한 줄
    expect(screen.getByText('8월 화재 건수는 전월 대비 12% 감소했습니다.')).toBeInTheDocument();
    // 제목 링크는 뷰어로 간다(키보드는 이 링크로 연다 — Tab·Enter 는 E2E @input)
    expect(screen.getByRole('link', { name: '8월 화재 통계 리포트' })).toHaveAttribute('href', REPORT_URL);
    // 잡 이름은 배지로만 — 링크가 아니어야 한다
    expect(screen.getByText('월간 화재 통계')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: '월간 화재 통계' })).not.toBeInTheDocument();
  });

  it('행을 클릭하면 리포트 뷰어로 이동한다', async () => {
    const { user, location } = renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: listHandlers() });

    await user.click(await screen.findByText('8월 화재 통계 리포트'));

    expect(location()).toBe(REPORT_URL);
  });

  it('행 액션 「스마트 작업 보기」는 행 클릭(뷰어)과 구분되어 그 작업 상세로만 이동한다', async () => {
    const { user, location } = renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: listHandlers() });

    // 행 클릭(뷰어)과 구분되는 별도 액션 — stopPropagation 이 동작해야 한다
    await user.click(await screen.findByRole('button', { name: '스마트 작업 보기' }));

    expect(location()).toBe('/ai-insights/jobs/3');
  });

  it('양식 탭으로 전환하면 URL 에 tab=templates 가 남고 양식 목록이 보인다', async () => {
    const { user, location } = renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: listHandlers() });
    await screen.findByText('8월 화재 통계 리포트');

    await user.click(screen.getByRole('tab', { name: '리포트 양식' }));

    expect(location()).toContain('tab=templates');
    expect(await screen.findByText('월간 양식')).toBeInTheDocument();
  });
});

// 리포트 목록 행 클릭 판정(WD-1291) — 새 탭·같은 탭 이동은 window.open 인자와 주소로 본다. 글자 끌기·Shift 클릭은 E2E 에 @input 으로 남아 있다
describe('리포트 목록 행 클릭 판정 (WD-1291)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });
  /** 「생성일」 칸(0: 제목, 1: 스마트 작업, 2: 생성일) — 링크·버튼이 없는 글자 칸 */
  const dateCell = async () => {
    await screen.findByText('8월 화재 통계 리포트');
    return screen.getAllByRole('row')[1].querySelectorAll('td')[2] as HTMLElement;
  };

  it('Ctrl 클릭은 새 탭 인자로 window.open 을 부르고 지금 화면은 목록에 남는다', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { user, location } = renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: listHandlers() });
    const cell = await dateCell();

    await user.keyboard('{Control>}');
    await user.click(cell);
    await user.keyboard('{/Control}');

    expect(open.mock.calls).toEqual([[REPORT_URL, '_blank', 'noopener']]);
    expect(location()).toBe(REPORTS_PATH);
  });

  it('가운데 클릭은 새 탭 인자로 window.open 을 부르고 지금 화면은 목록에 남는다', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { user, location } = renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: listHandlers() });

    await user.pointer({ keys: '[MouseMiddle]', target: await dateCell() });

    expect(open.mock.calls).toEqual([[REPORT_URL, '_blank', 'noopener']]);
    expect(location()).toBe(REPORTS_PATH);
  });

  it('글자를 고르지 않은 일반 클릭은 새 탭 없이 같은 화면에서 뷰어로 이동한다', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { user, location } = renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: listHandlers() });

    await user.click(await dateCell());

    expect(location()).toBe(REPORT_URL);
    expect(open).not.toHaveBeenCalled();
  });

  it('PDF 버튼 가운데 클릭은 새 탭을 열지 않는다', async () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const { user, location } = renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: listHandlers() });
    await screen.findByText('8월 화재 통계 리포트');

    await user.pointer({ keys: '[MouseMiddle]', target: screen.getByRole('button', { name: 'PDF 다운로드' }) });
    // 늦게 오는 보조 클릭까지 지나가게 한다
    await sleep(100);

    expect(open).not.toHaveBeenCalled();
    expect(location()).toBe(REPORTS_PATH);
  });
});

describe('리포트 목록 빈 상태', () => {
  it('잡이 없으면 스마트 작업 생성을 유도하는 빈 상태와 「스마트 작업 만들기」 버튼을 보인다', async () => {
    renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: listHandlers([], []) });

    expect(await screen.findByText('생성된 리포트가 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('스마트 작업을 만들면 생성된 리포트가 여기에 쌓입니다.')).toBeInTheDocument();
    // 문구만 바뀌고 CTA 가 빠지는 반쪽 구현을 막는다
    expect(screen.getByRole('button', { name: '스마트 작업 만들기' })).toBeInTheDocument();
  });

  it('잡은 있고 리포트만 없으면 다른 빈 상태 문구와 「스마트 작업 보기」 버튼을 보인다', async () => {
    renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: listHandlers([], [JOB]) });

    expect(await screen.findByText('아직 생성된 리포트가 없습니다.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '스마트 작업 보기' })).toBeInTheDocument();
  });
});

describe('리포트 목록 빈 상태 4요소 (WD-1587)', () => {
  resetConnectionAfterEach();

  /** 제목을 품은 낭독 리전 */
  async function findStatus(title: string) {
    const el = (await screen.findByText(title, { exact: true })).closest('[role="status"]');
    expect(el).not.toBeNull();
    return el as HTMLElement;
  }

  /** 빈 상태 셀의 장식 아이콘이 정확히 하나(버튼 안 아이콘 제외)이고 FileText 인지 단언 */
  function expectSingleFileText(inside: HTMLElement) {
    const cell = inside.closest('[data-slot="table-visible-content"]') as HTMLElement;
    expect(cell).not.toBeNull();
    const icons = Array.from(cell.querySelectorAll('svg[aria-hidden="true"]')).filter((el) => !el.closest('button'));
    expect(icons).toHaveLength(1);
    expect(icons[0]).toHaveClass('lucide-file-text');
  }

  it('작업 없음·쓰기 권한 있음: 아이콘·굵은 제목·설명·버튼, 아이콘·버튼은 status 밖', async () => {
    renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: listHandlers([], []) });
    const status = await findStatus('생성된 리포트가 없습니다.');
    expect(within(status).getByText('생성된 리포트가 없습니다.', { exact: true })).toHaveClass('font-medium');
    expect(status.textContent?.trim()).toBe('생성된 리포트가 없습니다.스마트 작업을 만들면 생성된 리포트가 여기에 쌓입니다.');
    expect(status.querySelector('svg')).toBeNull();
    expect(within(status).queryByRole('button')).not.toBeInTheDocument();
    expectSingleFileText(status);
    expect(screen.getByRole('button', { name: '스마트 작업 만들기' })).toBeInTheDocument();
  });

  it('작업 없음·쓰기 권한 없음: 권한 없음 설명, 버튼 없음', async () => {
    renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: listHandlers([], []), permissions: ['proactive:read'] });
    const status = await findStatus('생성된 리포트가 없습니다.');
    await waitFor(() => expect(status.textContent?.trim()).toBe('생성된 리포트가 없습니다.스마트 작업 만들기 권한이 없습니다.'));
    expectSingleFileText(status);
    expect(screen.queryByRole('button', { name: '스마트 작업 만들기' })).not.toBeInTheDocument();
  });

  it('권한 조회가 실패해 권한을 모르면 「권한이 없습니다」 설명을 보이지 않는다', async () => {
    let permissionCalls = 0;
    const view = renderAiInsight(<ReportsPage />, {
      path: REPORTS_PATH,
      handlers: [
        http.get('/api/v1/auth/me/permissions', () => {
          permissionCalls += 1;
          return HttpResponse.json({ message: 'error' }, { status: 500 });
        }),
        ...listHandlers([], []),
      ],
    });
    const status = await findStatus('생성된 리포트가 없습니다.');
    // 고정 시간 대신 권한 조회가 실제로 실패하고 쿼리가 정착한 뒤에 본다 — 불러오는 중에도 설명이 비어 거짓 통과하지 않게 (WD-1587 리뷰)
    await waitFor(() => expect(permissionCalls).toBeGreaterThan(0));
    await expectQueriesSettled(view.queryClient);
    expect(status.textContent?.trim()).toBe('생성된 리포트가 없습니다.');
    expect(screen.queryByText('스마트 작업 만들기 권한이 없습니다.')).not.toBeInTheDocument();
    expectSingleFileText(status);
  });

  it('작업 있음: 새 제목·설명·「스마트 작업 보기」 버튼', async () => {
    renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: listHandlers([], [JOB]) });
    const status = await findStatus('아직 생성된 리포트가 없습니다.');
    expect(status.textContent?.trim()).toBe('아직 생성된 리포트가 없습니다.스마트 작업이 실행되면 생성된 리포트가 여기에 쌓입니다.');
    expect(status.querySelector('svg')).toBeNull();
    expectSingleFileText(status);
    expect(within(status).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '스마트 작업 보기' })).toBeInTheDocument();
  });

  it('오프라인 대기 행에는 아이콘·설명이 없다', async () => {
    setOnline(false);
    renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: listHandlers([], []) });
    const msg = await screen.findByText(offlineListMessage('리포트'));
    const cell = msg.closest('[data-slot="table-visible-content"]') as HTMLElement;
    expect(cell).not.toBeNull();
    expect(cell.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(0);
    expect(screen.queryByText('스마트 작업을 만들면 생성된 리포트가 여기에 쌓입니다.')).not.toBeInTheDocument();
  });
});

describe('리포트 「더 보기」 기존 행 유지', () => {
  it('limit 이 바뀌어 새 응답을 기다리는 동안에도 이미 보이던 행이 사라지지 않는다', async () => {
    // limit 이 쿼리 키에 포함되므로 「더 보기」는 새 캐시 엔트리를 만든다. keepPreviousData 가 없으면 그 순간 목록이 스켈레톤으로 바뀌어 깜빡인다
    const page1 = reportRows(20).map((r) => ({ ...r, summary: null }));
    const page2 = [...page1, createReport({ executionId: 200, title: '리포트 21', summary: null })];
    const gate = createGate();
    const handler = http.get(PROACTIVE + '/reports', async ({ request }) => {
      if (new URL(request.url).searchParams.get('limit') === '40') {
        // 응답 전에도 기존 행이 남아 있는지 보도록 응답을 붙잡는다(시간 대기 대신 시험이 직접 푼다)
        await gate.promise;
        return HttpResponse.json(page2);
      }
      return HttpResponse.json(page1);
    });
    const { user } = renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: [handler, ...listHandlers().slice(1)] });
    expect(await screen.findByText('리포트 1', { exact: true })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '더 보기' }));

    // 응답을 붙잡은 채로 — 기존 행이 그대로 있고 새 행은 아직 없다
    expect(screen.getByText('리포트 1', { exact: true })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /^리포트 \d+$/ })).toHaveLength(20);
    expect(screen.queryByText('리포트 21', { exact: true })).not.toBeInTheDocument();
    // 응답이 도착하면 추가 행이 붙는다
    gate.release();
    expect(await screen.findByText('리포트 21', { exact: true })).toBeInTheDocument();
  });
});

// WD-1058 — 서버 상한(100)을 흉내 낸 150건. 100건을 넘는 구간은 두 번째 조각(offset 100)으로 받는다
describe('리포트 100건 넘은 「더 보기」 (WD-1058)', () => {
  const ALL = Array.from({ length: 150 }, (_, i) => createReport({ executionId: 1000 + i, title: `리포트 ${i + 1}`, summary: null }));

  /** 서버 상한과 같은 클램프로 응답하고 받은 요청을 limit=<n>&offset=<n> 꼴로 쌓는다 */
  function clamped(options: { failOffset?: number; shiftFromOffset?: number } = {}) {
    const requests: string[] = [];
    const handler = http.get(PROACTIVE + '/reports', ({ request }) => {
      const q = new URL(request.url).searchParams;
      const limit = Number(q.get('limit') ?? 20);
      const offset = Number(q.get('offset') ?? 0);
      requests.push(`limit=${limit}&offset=${offset}`);
      if (options.failOffset !== undefined && offset === options.failOffset) {
        return HttpResponse.json({ status: 500, error: 'Internal Server Error', message: 'boom' }, { status: 500 });
      }
      const size = Math.min(Math.max(limit, 1), 100);
      // 새 리포트가 뒤 offset 을 모두 한 칸 미는 서버 상태
      const from = options.shiftFromOffset !== undefined && offset >= options.shiftFromOffset ? offset - 1 : offset;
      return HttpResponse.json(ALL.slice(from, from + size));
    });
    return { handler, requests };
  }
  const rowCount = (container: HTMLElement) => container.querySelectorAll('tbody tr').length;
  const linkOf = (n: number) => screen.queryAllByRole('link', { name: `리포트 ${n}` });

  /** 「더 보기」를 눌러 20건씩 늘며 행 수가 to 가 될 때까지 매번 늘어난 수를 확인한다 */
  async function clickMoreUntil(user: ReturnType<typeof renderAiInsight>['user'], container: HTMLElement, to: number) {
    for (let n = rowCount(container) + 20; n <= to; n += 20) {
      await user.click(screen.getByRole('button', { name: '더 보기' }));
      await waitFor(() => expect(rowCount(container)).toBe(n));
    }
  }

  it('100건을 넘어도 더 보기로 101번째부터 보이고 끝에서만 버튼이 사라진다', async () => {
    const server = clamped();
    const { user, container } = renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: [server.handler] });
    await waitFor(() => expect(rowCount(container)).toBe(20));

    // 20 -> 120: 100건 이후 구간은 두 번째 조각(offset 100)으로 받아야 한다
    await clickMoreUntil(user, container, 120);
    expect(linkOf(120)).toHaveLength(1);
    expect(screen.getByRole('button', { name: '더 보기' })).toBeInTheDocument();
    expect(server.requests).toContain('limit=100&offset=0');
    expect(server.requests).toContain('limit=20&offset=100');

    // 120 -> 150: 서버 끝(150건)에서만 버튼이 사라지고 끝 안내가 나온다
    await user.click(screen.getByRole('button', { name: '더 보기' }));
    await waitFor(() => expect(rowCount(container)).toBe(140));
    await user.click(screen.getByRole('button', { name: '더 보기' }));
    await waitFor(() => expect(rowCount(container)).toBe(150));
    expect(screen.queryByRole('button', { name: '더 보기' })).not.toBeInTheDocument();
    // 140 -> 150 은 10건이 늘었으므로 「없습니다」가 아니라 「마지막 리포트입니다」로 끝을 알린다(120 에서 잘못 끝나지 않는다)
    await waitFor(() =>
      expect(screen.getByTestId('reports-load-status')).toHaveTextContent('리포트 10건을 더 불러왔습니다. 마지막 리포트입니다.'),
    );
  });

  it('조각이 한 행 겹쳐도 거짓 끝 없이 limit 만큼 보이고 중복·누락이 없다', async () => {
    const server = clamped({ shiftFromOffset: 100 });
    const { user, container } = renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: [server.handler] });
    await waitFor(() => expect(rowCount(container)).toBe(20));

    await clickMoreUntil(user, container, 120);

    // 두 번째 조각이 한 행 겹쳐도 부족분을 더 받아 120행이 채워지고 중복 행이 없다
    expect(linkOf(100)).toHaveLength(1);
    // 밀린 뒤 구간(101~120)이 하나도 빠지지 않는다
    for (let i = 101; i <= 120; i++) expect(linkOf(i)).toHaveLength(1);
    expect(screen.getByRole('button', { name: '더 보기' })).toBeInTheDocument();
    expect(screen.queryByText('마지막 리포트입니다', { exact: false })).not.toBeInTheDocument();
    expect(server.requests.some((r) => /^limit=\d+&offset=1[12]\d$/.test(r))).toBe(true);
  });

  it('뒤 조각이 실패하면 보던 행이 남고 「다시 시도」로 이어 받을 수 있다', async () => {
    const server = clamped({ failOffset: 100 });
    const { user, container } = renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: [server.handler] });
    await waitFor(() => expect(rowCount(container)).toBe(20));

    // 100행까지는 첫 조각 하나라 성공한다
    await clickMoreUntil(user, container, 100);
    // 120 요청은 두 번째 조각(offset 100)이 500 — 부분 결과 없이 실패해 보던 100행으로 돌아간다
    await user.click(screen.getByRole('button', { name: '더 보기' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(FAIL_MESSAGE));
    expect(rowCount(container)).toBe(100);
    // 실패 안내 아래에서 「다시 시도」로 이어 받을 수 있다(WD-956 방식)
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
  });
});

// WD-871 — ?tab= 이 없는 탭이거나 빈 값이면 활성 탭이 없어 본문이 비던 문제 — 기본 탭으로 되돌린다
describe('리포트 ?tab= 보정 (WD-871)', () => {
  it.each(['?tab=zzz', '?tab='])('%s 이면 「생성된 리포트」 탭이 선택되고 본문이 보인다', async (query) => {
    renderAiInsight(<ReportsPage />, { path: REPORTS_PATH + query, handlers: listHandlers() });

    expect(await screen.findByText('8월 화재 통계 리포트')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '생성된 리포트' })).toHaveAttribute('aria-selected', 'true');
    // 기본 탭 본문 — 목 목록의 리포트 제목·요약이 실제로 그려진다
    expect(screen.getByText('8월 화재 건수는 전월 대비 12% 감소했습니다.')).toBeInTheDocument();
  });

  it('?tab=templates 이면 「리포트 양식」 탭이 선택되고 리포트 목록은 보이지 않는다', async () => {
    renderAiInsight(<ReportsPage />, { path: REPORTS_PATH + '?tab=templates', handlers: listHandlers() });

    expect(await screen.findByText('월간 양식')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '리포트 양식' })).toHaveAttribute('aria-selected', 'true');
    // 양식 탭 본문 — 목 양식 이름이 보이고 리포트 목록 내용은 보이지 않는다
    expect(screen.queryByText('8월 화재 통계 리포트')).not.toBeInTheDocument();
  });
});

// WD-198 — 서버가 목록 응답에 securityLevel 을 싣는다 → 데이터셋과 같은 등급 배지. 등급 없는 리포트(이전 리포트)는 배지 없이 지금처럼 보인다(대조)
describe('리포트 목록 등급 배지 (WD-198)', () => {
  it('등급이 있는 행에만 배지가 보인다', async () => {
    renderAiInsight(<ReportsPage />, {
      path: REPORTS_PATH,
      handlers: listHandlers([
        { ...createReport({ executionId: 11, title: '민감 리포트', summary: null }), securityLevel: createLevelSummary('민감') },
        { ...createReport({ executionId: 12, title: '이전 리포트' }), securityLevel: null },
      ]),
    });

    const rowOf = async (title: string) => within((await screen.findByText(title)).closest('tr') as HTMLElement);
    expect((await rowOf('민감 리포트')).getByTestId('security-level-badge')).toHaveTextContent('민감');
    expect((await rowOf('이전 리포트')).queryByTestId('security-level-badge')).not.toBeInTheDocument();
  });
});

// WD-1347 — 고정 문장 대신 서버 사유와 「다시 시도」, 4xx 는 버튼 없이 사유만, 403 은 권한 안내
describe('리포트 목록 조회 실패 (WD-1347)', () => {
  const REASON = '요청을 처리하지 못했습니다';
  const REPORT = { executionId: 11, jobId: 3, jobName: '월간 화재 통계', title: '복구된 리포트', summary: null, securityLevel: null, completedAt: '2026-08-01T00:00:00Z', jobTimezone: 'Asia/Seoul' };

  /** failing 이 true 인 동안 주어진 상태로 실패하고 false 가 되면 정상 응답으로 돌아가는 핸들러 — 호출 수는 새 조회가 실제로 나갔는지 가르는 데 쓴다 */
  function flaky(status: number, message: string, state: { failing: boolean; calls: number }) {
    return http.get(PROACTIVE + '/reports', () => {
      state.calls += 1;
      return state.failing ? HttpResponse.json({ status, message }, { status }) : HttpResponse.json([REPORT]);
    });
  }
  const extra = [http.get(PROACTIVE + '/jobs', () => HttpResponse.json([]))];

  it('500 이면 서버 사유와 「다시 시도」가 alert 밖에 보이고, 누르면 다시 조회해 행이 나온다', async () => {
    const state = { failing: true, calls: 0 };
    const { user } = renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: [flaky(500, REASON, state), ...extra] });

    const alert = await screen.findByRole('alert');
    await waitFor(() => expect(alert).toHaveTextContent(REASON));
    expect(alert).toHaveAttribute('aria-live', 'assertive');
    expect(within(alert).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();

    state.failing = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));

    expect(await screen.findByText('복구된 리포트')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('계속 500 이면 「다시 시도」 뒤 새 조회가 나가고 서버 사유와 버튼이 다시 보인다', async () => {
    const state = { failing: true, calls: 0 };
    const { user } = renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: [flaky(500, REASON, state), ...extra] });
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(REASON));
    const before = state.calls;

    await user.click(screen.getByRole('button', { name: '다시 시도' }));

    // 눌렀을 때 새 조회가 실제로 나가야 한다 — 이전 안내가 그대로 남아 통과하는 것을 막는다(초점 복귀는 E2E @input)
    await waitFor(() => expect(state.calls).toBeGreaterThan(before));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(REASON));
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
  });

  it('400 이면 서버 사유만 보이고 「다시 시도」는 없다', async () => {
    renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: [flaky(400, '요청 형식이 올바르지 않습니다', { failing: true, calls: 0 }), ...extra] });

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('요청 형식이 올바르지 않습니다'));
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });

  it('403 이면 기존 권한 안내가 보이고 「다시 시도」는 없다', async () => {
    renderAiInsight(<ReportsPage />, { path: REPORTS_PATH, handlers: [flaky(403, '접근 권한이 없습니다', { failing: true, calls: 0 }), ...extra] });

    expect(await screen.findByTestId('reports-forbidden')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });
});

// 주소는 바로 바뀌어도 화면의 탭 값은 늦게 바뀐다 — 그 사이에 원래 탭을 눌러도 마지막 누름이 이겨야 한다 (WD-1823)
describe('탭 잇달아 누르기 (WD-1823)', () => {
  const open = async (query = '') => {
    const view = renderAiInsight(<ReportsPage />, { path: REPORTS_PATH + query, handlers: listHandlers() });
    await screen.findByRole('tab', { name: '생성된 리포트' });
    return view;
  };

  const tabOf = (name: string) => screen.getByRole('tab', { name });
  /** 주소와 선택된 탭이 함께 원래 탭인지 본다 */
  const expectOriginal = (location: () => string) => {
    expect(location()).toBe(REPORTS_PATH + '?tab=list');
    expect(tabOf('생성된 리포트')).toHaveAttribute('aria-selected', 'true');
  };

  it('전환이 끝나기 전에 원래 탭을 다시 누르면 원래 탭에 남는다', async () => {
    const { location } = await open('?tab=list');
    act(() => {
      pressTab(tabOf('리포트 양식'));
      pressTab(tabOf('생성된 리포트'));
    });
    expectOriginal(location);
  });

  it('전환이 끝나기 전에 화살표 키로 돌아와도 원래 탭에 남는다', async () => {
    const { location } = await open('?tab=list');
    const other = tabOf('리포트 양식');
    await act(async () => {
      pressTab(other);
      tapKey(other, 'ArrowLeft');
      await sleep(0);
    });
    expect(tabOf('생성된 리포트')).toHaveFocus();
    expectOriginal(location);
  });

  it('한 번 누름에 이력은 쌓이지 않고, 선택된 탭을 다시 눌러도 그대로다', async () => {
    const { location } = await open('?tab=list');
    const before = window.history.length;
    act(() => pressTab(tabOf('리포트 양식')));
    expect(location()).toBe(REPORTS_PATH + '?tab=templates');
    expect(window.history.length).toBe(before);
    act(() => pressTab(tabOf('리포트 양식')));
    expect(location()).toBe(REPORTS_PATH + '?tab=templates');
    expect(window.history.length).toBe(before);
  });

  it('허용 밖 주소에서 기본 탭을 눌러도 이동하지 않는다', async () => {
    const { location } = await open('?tab=zzz');
    act(() => pressTab(tabOf('생성된 리포트')));
    expect(location()).toBe(REPORTS_PATH + '?tab=zzz');
  });

  it('다른 화면으로 떠나는 중에 기본 탭을 누르면 이 화면에 남는다', async () => {
    const { location } = await open();
    act(() => pressTab(tabOf('리포트 양식')));
    act(() => {
      // 지연 로딩 화면으로 가는 동안 — 주소는 이미 다음 화면이고 이 화면이 아직 보인다
      window.history.pushState(null, '', '/next-page');
      pressTab(tabOf('생성된 리포트'));
    });
    expectOriginal(location);
  });

  it('다른 화면으로 떠나는 중에 지금 선택된 탭을 누르면 떠나는 이동을 되돌리지 않는다', async () => {
    const { location } = await open('?tab=templates');
    act(() => {
      window.history.pushState(null, '', '/next-page');
      pressTab(tabOf('리포트 양식'));
    });
    expect(location()).toBe('/next-page');
  });
});
