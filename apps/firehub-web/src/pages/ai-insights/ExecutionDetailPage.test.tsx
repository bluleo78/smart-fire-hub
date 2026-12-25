/**
 * ExecutionDetailPage — 리포트 발송 실패(WD-1508) 표시.
 *
 * 완료됐지만 전달된 채널이 하나도 없고 사유(errorMessage)가 있는 실행은 「전달 채널」 카드에 주황 「보내지 못함」과
 * 그 아래 주황 경고 「리포트 발송 실패」+ 사유를 보인다. 상태는 「완료」(초록)이고 요약·리포트 본문은 그대로 열람되며 빨강 실패 카드는 없다.
 * 채널이 있는 완료·실패·건너뜀은 지금과 같아야 한다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { authHandlers } from '@/test/msw/baseHandlers';
import { renderScreen } from '@/test/renderScreen';

import { createJob, createJobExecution } from '../../../e2e/factories/ai-insight.factory';
import { createLevelSummary } from '../../../e2e/factories/security-level.factory';
import { createGate } from '../admin/adminShared.test-helpers';
import { renderAiInsight, stubBrowserApis } from './aiInsightsTest.test-helpers';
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

// 실행 상세의 돌아가기 목적지(WD-661·WD-671) — 앱 셸(NavigationHistoryTracker)이 없는 시험이라 모든 화면이 「기록 없이 연」 첫 화면이다
describe('ExecutionDetailPage 기록 없이 연 화면의 돌아가기 (WD-661·WD-671)', () => {
  const ROUTE = '/ai-insights/jobs/:jobId/executions/:executionId';
  const NOT_FOUND = { status: 404, error: 'Not Found', message: '실행을 찾을 수 없습니다' };

  stubBrowserApis();

  it('실행 id 만 잘못되면 「실행을 찾을 수 없음」이고 돌아가기가 리포트 목록으로 보낸다', async () => {
    const { user, location } = renderAiInsight(<ExecutionDetailPage />, { path: '/ai-insights/jobs/1/executions/abc', route: ROUTE });

    expect(await screen.findByTestId('execution-not-found')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '돌아가기' }));

    expect(location()).toBe('/ai-insights/reports');
  });

  it('없는 실행(404)은 돌아가기가 작업 상세가 아니라 리포트 목록으로 보낸다', async () => {
    const { user, location } = renderAiInsight(<ExecutionDetailPage />, {
      path: '/ai-insights/jobs/1/executions/5',
      route: ROUTE,
      handlers: [
        http.get(API + '/proactive/jobs/1/executions/5', () => HttpResponse.json(NOT_FOUND, { status: 404 })),
        http.get(API + '/proactive/jobs/1', () => HttpResponse.json(createJob({ id: 1 }))),
        http.get(API + '/proactive/jobs/1/executions/5/html', () => HttpResponse.json(NOT_FOUND, { status: 404 })),
      ],
    });

    expect(await screen.findByTestId('execution-not-found')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '돌아가기' }));

    expect(location()).toBe('/ai-insights/reports');
  });

  it.each([
    [404, '삭제된 작업·작성자 아님(404)'],
    [403, '권한 없음(403)'],
  ])('%i %s — 새 탭으로 열면 돌아가기가 리포트 보기와 같은 리포트 목록으로 보낸다', async (status) => {
    const body = (message: string) => HttpResponse.json({ status, error: 'Error', message }, { status });
    const { user, location } = renderAiInsight(<ExecutionDetailPage />, {
      path: '/ai-insights/jobs/1/executions/5',
      route: ROUTE,
      handlers: [
        http.get(API + '/proactive/jobs/1', () => body('작업')),
        http.get(API + '/proactive/jobs/1/executions/5', () => body('실행을 읽을 수 없습니다')),
        http.get(API + '/proactive/jobs/1/executions/5/html', () => body('리포트')),
      ],
    });

    await user.click(await screen.findByRole('button', { name: '돌아가기' }));

    expect(location()).toBe('/ai-insights/reports');
  });

  it('실행을 읽었으면 기록 없이 열어도 머리 「뒤로」가 작업 상세로 보낸다', async () => {
    const execution = createJobExecution({ id: 5, jobId: 1 });
    const { user, location } = renderAiInsight(<ExecutionDetailPage />, {
      path: '/ai-insights/jobs/1/executions/5',
      route: ROUTE,
      handlers: [
        http.get(API + '/proactive/jobs/1', () => HttpResponse.json(createJob({ id: 1 }))),
        http.get(API + '/proactive/jobs/1/executions/5', () => HttpResponse.json(execution)),
        http.get(API + '/proactive/jobs/1/executions/5/html', () => HttpResponse.text('<p>본문</p>', { headers: { 'Content-Type': 'text/html' } })),
      ],
    });

    await user.click(await screen.findByRole('button', { name: '뒤로' }));

    expect(location()).toBe('/ai-insights/jobs/1');
  });
});

// 서버 시각 16:39:05 UTC — 시험 환경의 브라우저는 Asia/Seoul 이라 서울 작업은 브라우저와 같고, 뉴욕 작업과 「작업을 못 읽음」이 브라우저 시각으로 찍는 결함을 가른다
describe('ExecutionDetailPage 실행 시각의 시간대 (WD-1175)', () => {
  const AT = '2026-11-24T16:39:05';
  const execution = createJobExecution({ id: 5, jobId: 1, status: 'COMPLETED', startedAt: AT, completedAt: '2026-11-24T16:40:05' });

  stubBrowserApis();

  /** 작업 응답(시간대 출처)을 바꿔 실행 상세를 연다 — 작업이 오류면 status 로 실패시킨다 */
  function renderWithJob(job: ReturnType<typeof createJob> | { message: string }, status = 200) {
    return renderAiInsight(<ExecutionDetailPage />, {
      path: '/ai-insights/jobs/1/executions/5',
      route: '/ai-insights/jobs/:jobId/executions/:executionId',
      handlers: [
        http.get(API + '/proactive/jobs/1', () => HttpResponse.json(job, { status })),
        http.get(API + '/proactive/jobs/1/executions/5', () => HttpResponse.json(execution)),
        http.get(API + '/proactive/jobs/1/executions/5/html', () => HttpResponse.json({ message: '없음' }, { status: 404 })),
      ],
    });
  }
  const timeValue = async () => (await screen.findByText('실행 시각', { exact: true })).nextElementSibling as HTMLElement;

  it('서울 작업의 실행 시각은 작업 시간대+약어다', async () => {
    renderWithJob(createJob({ id: 1, timezone: 'Asia/Seoul' }));

    await waitFor(async () => expect(await timeValue()).toHaveTextContent('2026-11-25 (수) 01:39 KST'));
  });

  it('뉴욕 작업의 실행 시각은 뉴욕 시각(EST)이고 브라우저 시각이 아니다', async () => {
    renderWithJob(createJob({ id: 1, timezone: 'America/New_York' }));

    await waitFor(async () => expect(await timeValue()).toHaveTextContent('2026-11-24 (화) 11:39 EST'));
  });

  it('작업을 읽지 못하면 실행 시각은 Asia/Seoul 로 단정하지 않고 브라우저 시간대+약어로 보인다', async () => {
    renderWithJob({ message: '작업을 찾을 수 없습니다.' }, 404);

    // 시험 환경의 브라우저 시간대는 Asia/Seoul 이다
    await waitFor(async () => expect(await timeValue()).toHaveTextContent('2026-11-25 (수) 01:39 KST'));
  });
});

// ── E2E execution-detail·execution-number-check·execution-summary-fallback·report-html-error-text·report-security-level·report-recipient-view 중
// 화면 판정(상태별 카드·오류 문구·등급·본문 상태)을 옮겼다(WD-1438). 메타 카드 렌더는 E2E execution-detail 의 @wiring 이 지킨다. ──
const EXEC_ROUTE = '/ai-insights/jobs/:jobId/executions/:executionId';
const HTML_MISSING = '이 실행에는 HTML 리포트가 없습니다.';
const LOAD_ERROR = '리포트를 불러올 수 없습니다.';
const LEVEL_BLOCKED_TEXT = '현재 보안 등급으로 열 수 없는 리포트입니다';
const SUMMARY_TEXT = '이번 주 처리량이 지난주 대비 12% 증가했습니다.';
const SECTION_TEXT = '섹션 본문 내용';
const CACHED_HTML = '<html><body>리포트 본문</body></html>';

/** HTML 조회 오류 응답 — 서버 ErrorResponse 모양(code 는 등급 차단 403 에만 실린다) */
const htmlError = (status: number, message: string, code?: string) => () =>
  HttpResponse.json({ status, error: 'Error', message, ...(code ? { code } : {}) }, { status });
const htmlOk = (html: string) => () => HttpResponse.text(html, { headers: { 'Content-Type': 'text/html' } });

/** 실행 상세 화면을 띄운다 — 실행·작업·HTML 응답을 정한다(HTML 기본은 「HTML 없음」 404) */
function renderExecution(execution: ReturnType<typeof createJobExecution>, html: () => Response | Promise<Response> = htmlError(404, HTML_MISSING)) {
  return renderAiInsight(<ExecutionDetailPage />, {
    path: `/ai-insights/jobs/1/executions/${execution.id}`,
    route: EXEC_ROUTE,
    handlers: [
      http.get(API + '/proactive/jobs/1', () => HttpResponse.json(createJob({ id: 1 }))),
      http.get(`${API}/proactive/jobs/1/executions/${execution.id}`, () => HttpResponse.json(execution)),
      http.get(`${API}/proactive/jobs/1/executions/${execution.id}/html`, html),
    ],
  });
}

/** 상태 뱃지(data-slot=badge) 글자들 */
const badgeTexts = () => Array.from(document.querySelectorAll('[data-slot="badge"]')).map((b) => b.textContent);

describe('ExecutionDetailPage 상태별 화면', () => {
  stubBrowserApis();

  it('완료된 실행은 제목·상태 뱃지·실행 시각·전달 채널을 보인다', async () => {
    renderExecution(createJobExecution({ id: 1, jobId: 1, status: 'COMPLETED' }));

    expect(await screen.findByRole('heading', { name: '실행 #1' })).toBeInTheDocument();
    expect(screen.getByText('상태')).toBeInTheDocument();
    expect(badgeTexts()).toContain('완료');
    expect((await screen.findByText('실행 시각')).nextElementSibling).toHaveTextContent('2024-01-01');
    expect(screen.getByText('email')).toBeInTheDocument();
  });

  it('실패한 실행은 「실패」 뱃지와 서버 사유를 보인다', async () => {
    renderExecution(createJobExecution({ id: 2, jobId: 1, status: 'FAILED', errorMessage: 'AI 서비스 연결 실패', completedAt: null }));

    expect(await screen.findByText('AI 서비스 연결 실패')).toBeInTheDocument();
    expect(badgeTexts()).toContain('실패');
  });

  it('실행 중인 상태는 「실행중」 뱃지와 생성 중 안내를 보인다', async () => {
    renderExecution(createJobExecution({ id: 3, jobId: 1, status: 'RUNNING', completedAt: null }));

    expect(await screen.findByText('리포트를 생성하고 있습니다...')).toBeInTheDocument();
    expect(badgeTexts()).toContain('실행중');
  });

  // WD-191 — 서버 사유가 한국어로 바뀐 뒤 영어 키워드 분류기가 엉뚱한 제목·조언을 붙이던 회귀. 원문은 그대로, 제목·조언·카드 톤만 사유에 맞는다
  it('AI 키 미설정 실패는 AI 인증 정보 등록을 안내하고 재시도 안내를 하지 않는다 (WD-191)', async () => {
    const reason = 'AI API 키 또는 OAuth 토큰이 설정되지 않았습니다. 관리자 설정에서 등록하세요.';
    renderExecution(createJobExecution({ id: 5, jobId: 1, status: 'FAILED', errorMessage: reason, deliveredChannels: [] }));

    const card = within(await screen.findByTestId('execution-error'));
    expect(card.getByRole('heading', { name: 'AI 인증 정보 확인 필요' })).toBeInTheDocument();
    expect(card.getByText(reason)).toBeInTheDocument();
    expect(screen.getByTestId('execution-error')).toHaveTextContent('관리 > 설정 > AI 에이전트 탭에서 AI 인증 정보');
    expect(screen.getByTestId('execution-error')).not.toHaveTextContent('AI 모델 오류');
    expect(screen.getByTestId('execution-error')).not.toHaveTextContent('잠시 후 수동 실행');
    expect(badgeTexts()).toContain('실패');
  });

  // WD-766 — 제한 시간 초과 문구를 분류기가 몰라 「기타 오류 / 관리자에게 문의」로 보이던 것
  it('AI 응답 시간 초과 실패는 기타 오류가 아니라 다시 실행·범위 줄이기를 안내한다 (WD-766)', async () => {
    const reason = 'AI 응답이 제한 시간(15분)을 넘겨 리포트를 만들지 못했습니다. 잠시 후 다시 시도하거나 작업 범위를 줄여 주세요.';
    renderExecution(createJobExecution({ id: 7, jobId: 1, status: 'FAILED', errorMessage: reason, deliveredChannels: [] }));

    const card = await screen.findByTestId('execution-error');
    expect(within(card).getByRole('heading', { name: 'AI 응답 시간 초과' })).toBeInTheDocument();
    expect(within(card).getByText(reason)).toBeInTheDocument();
    expect(card).toHaveTextContent('잠시 후 다시 실행');
    expect(card).toHaveTextContent('데이터·기간을 줄여');
    expect(card).not.toHaveTextContent('기타 오류');
    expect(card).not.toHaveTextContent('관리자에게 문의');
    expect(card).not.toHaveTextContent('AI 인증 정보');
    expect(badgeTexts()).toContain('실패');
  });

  it('작업 주인 정지로 건너뛴 실행은 오류가 아닌 건너뜀으로 보인다 (WD-191)', async () => {
    // 서버는 건너뜀도 status=FAILED 로 남긴다 — 사유 문구로 건너뜀을 가려내야 한다
    const reason = '작업 주인이 정지됐거나 워크스페이스에서 제거돼 실행하지 않았습니다';
    renderExecution(createJobExecution({ id: 6, jobId: 1, status: 'FAILED', errorMessage: reason, deliveredChannels: [] }));

    const card = await screen.findByTestId('execution-skipped');
    expect(within(card).getByRole('heading', { name: '건너뜀' })).toBeInTheDocument();
    expect(within(card).getByText(reason)).toBeInTheDocument();
    expect(card).toHaveTextContent('오류가 아닙니다');
    expect(screen.queryByTestId('execution-error')).not.toBeInTheDocument();
    expect(screen.queryByText('기타 오류')).not.toBeInTheDocument();
    expect(badgeTexts()).toContain('건너뜀');
    expect(badgeTexts()).not.toContain('실패');
  });

  // WD-929 — 실패·건너뜀 두 결과 카드 모두 h1 바로 다음 단계(h2)여야 한다. 단계만 바꾸고 모양(색)은 그대로다
  it.each([
    ['실패 실행은 h1 다음에 결과 카드 제목이 h2 로 온다', 5, 'AI API 키 또는 OAuth 토큰이 설정되지 않았습니다. 관리자 설정에서 등록하세요.', 'execution-error', 'AI 인증 정보 확인 필요', /text-destructive/],
    ['건너뛴 실행도 결과 카드 제목이 h2 다', 6, '작업 주인이 정지됐거나 워크스페이스에서 제거돼 실행하지 않았습니다', 'execution-skipped', '건너뜀', /text-foreground/],
  ])('%s (WD-929)', async (_name, id, errorMessage, testId, title, colorClass) => {
    const { container } = renderExecution(
      createJobExecution({ id, jobId: 1, status: 'FAILED', errorMessage, deliveredChannels: [] }),
    );
    const card = await screen.findByTestId(testId);

    const headings = Array.from(container.querySelectorAll('h1, h2, h3, h4, h5, h6')).map((e) => e.tagName + ':' + e.textContent?.trim());
    expect(headings).toEqual([`H1:실행 #${id}`, `H2:${title}`]);
    expect(within(card).getByRole('heading', { level: 2, name: title }).className).toMatch(colorClass);
  });
});

// WD-767 — api 가 result.numberCheck 에 저장한 검증 결과를 배너로 보인다. checked === true 이고 unverifiedTotal > 0 일 때만 보인다
describe('ExecutionDetailPage 출처 미확인 수치 경고 (WD-767)', () => {
  const DESCRIPTION =
    '리포트의 아래 수치를 이 실행의 조회 결과에서 찾지 못했습니다. 계산하거나 지어낸 값일 수 있으니 확인하세요.';

  stubBrowserApis();

  /** numberCheck 를 result 에 실은 COMPLETED 실행을 열고 요약이 보일 때까지 기다린다 */
  async function openWith(numberCheck: unknown) {
    const result: Record<string, unknown> = {
      summary: '요약 본문',
      sections: [{ key: 'detail', type: 'text', label: '상세', content: '섹션 본문' }],
    };
    if (numberCheck !== undefined) result.numberCheck = numberCheck;
    renderExecution(createJobExecution({ id: 1, jobId: 1, status: 'COMPLETED', result }));
    await screen.findByTestId('execution-summary');
  }

  it('미확인 수치 2개면 제목·설명·수치·문맥이 보인다', async () => {
    await openWith({
      checked: true,
      unverifiedTotal: 2,
      unverified: [
        { text: '4.5억', context: '60일 내 마감 가중 4.5억 원' },
        { text: '100억', context: '연 100억 원 계약액' },
      ],
    });

    const banner = await screen.findByTestId('number-check-banner');
    expect(banner).toHaveTextContent('출처를 확인하지 못한 수치 2개');
    expect(banner).toHaveTextContent(DESCRIPTION);
    expect(banner).toHaveTextContent('4.5억');
    expect(banner).toHaveTextContent('60일 내 마감 가중 4.5억 원');
    expect(banner).toHaveTextContent('100억');
    expect(banner).toHaveTextContent('연 100억 원 계약액');
    expect(banner).not.toHaveTextContent('외 ');
  });

  it('목록이 잘리면 총 개수를 제목에, 나머지를 「외 N개」로 보인다', async () => {
    const unverified = Array.from({ length: 20 }, (_, i) => ({ text: `${i + 1}00억`, context: `문맥 ${i + 1}` }));
    await openWith({ checked: true, unverifiedTotal: 25, unverified });

    const banner = await screen.findByTestId('number-check-banner');
    expect(banner).toHaveTextContent('출처를 확인하지 못한 수치 25개');
    expect(within(banner).getAllByRole('listitem')).toHaveLength(20);
    expect(banner).toHaveTextContent('외 5개');
  });

  it('checked 가 false 면 배너가 없다', async () => {
    await openWith({ checked: false, unverifiedTotal: 1, unverified: [{ text: '4.5억', context: '문맥' }] });
    expect(screen.queryByTestId('number-check-banner')).not.toBeInTheDocument();
  });

  it('numberCheck 가 없는 옛 실행에는 배너가 없다', async () => {
    await openWith(undefined);
    expect(screen.queryByTestId('number-check-banner')).not.toBeInTheDocument();
  });
});

// #363 — HTML 없는 폴백 경로(/html 404)에서 AI 총평(result.summary)이 통째로 사라지던 회귀. 요소 존재가 아니라 값이 화면에 나오는지 본다
describe('ExecutionDetailPage HTML 없는 폴백의 요약 (#363)', () => {
  stubBrowserApis();
  const fallbackExecution = (id = 1) =>
    createJobExecution({
      id,
      jobId: 1,
      status: 'COMPLETED',
      result: { summary: SUMMARY_TEXT, sections: [{ key: 'detail', type: 'text', label: '상세', content: SECTION_TEXT }] },
    });

  it('htmlContent 가 없어도 result.summary 가 화면에 표시되고 섹션 폴백도 함께 보인다', async () => {
    renderExecution(fallbackExecution());

    expect(await screen.findByTestId('execution-summary')).toHaveTextContent(SUMMARY_TEXT);
    expect(await screen.findByText(SECTION_TEXT)).toBeInTheDocument();
  });

  it('HTML 리포트가 있는 경로에서도 요약이 계속 표시된다', async () => {
    const { container } = renderExecution(fallbackExecution(), htmlOk('<html><body><h1>리포트 본문</h1></body></html>'));

    expect(await screen.findByTestId('execution-summary')).toHaveTextContent(SUMMARY_TEXT);
    await waitFor(() => expect(container.querySelector('iframe')?.getAttribute('srcdoc')).toContain('리포트 본문'));
  });

  it('summary 가 없으면 빈 요약 블록을 만들지 않는다', async () => {
    renderExecution(
      createJobExecution({
        id: 2,
        jobId: 1,
        status: 'COMPLETED',
        result: { sections: [{ key: 'detail', type: 'text', label: '상세', content: SECTION_TEXT }] },
      }),
    );

    expect(await screen.findByText(SECTION_TEXT)).toBeInTheDocument();
    expect(screen.queryByTestId('execution-summary')).not.toBeInTheDocument();
  });
});

// WD-1098·WD-1177 — 모달·리포트 보기와 같은 규칙(reportBodyState)으로 HTML 조회 오류를 안내한다. 403 이 요약·수치 배너보다 앞선다
describe('ExecutionDetailPage 리포트 HTML 조회 오류 안내 (WD-1098·WD-1177)', () => {
  stubBrowserApis();
  const withResult = (result: Record<string, unknown> | null) => createJobExecution({ id: 5, jobId: 1, status: 'COMPLETED', result });
  const SUMMARY_RESULT = { summary: '이번 주 화재 출동 12건' };

  it('섹션 없는 완료 실행의 HTML 없음 404 는 서버 문구를 보인다', async () => {
    renderExecution(withResult({}), htmlError(404, HTML_MISSING));
    expect(await screen.findByTestId('execution-report-html-error')).toHaveTextContent(HTML_MISSING);
  });

  it('HTML 500 이고 섹션이 없으면 고정 문구만 보이고 서버 원문은 숨긴다', async () => {
    renderExecution(withResult({}), htmlError(500, 'NullPointerException at X'));
    expect(await screen.findByTestId('execution-report-html-error')).toHaveTextContent(LOAD_ERROR);
    expect(screen.queryByText('NullPointerException', { exact: false })).not.toBeInTheDocument();
  });

  it('HTML 403 등급 차단 코드면 등급 안내를 보인다', async () => {
    renderExecution(withResult({}), htmlError(403, LEVEL_BLOCKED_TEXT, 'REPORT_SECURITY_LEVEL_BLOCKED'));
    expect(await screen.findByTestId('execution-report-level-blocked')).toBeInTheDocument();
    expect(screen.queryByTestId('execution-report-html-error')).not.toBeInTheDocument();
  });

  it('HTML 403(등급 코드 없음)은 권한 안내를 보인다', async () => {
    renderExecution(withResult({}), htmlError(403, 'Forbidden'));
    expect(await screen.findByTestId('execution-report-forbidden')).toBeInTheDocument();
    expect(screen.queryByText(LOAD_ERROR)).not.toBeInTheDocument();
  });

  // 서버는 결과 없는 실행의 HTML 을 400 「이 실행에는 리포트 결과가 없습니다.」로 거절한다(ProactiveJobController MSG_NO_RESULT)
  it('결과가 없는(result null) 완료 실행도 HTML 을 조회해 서버 문구를 보인다', async () => {
    const noResult = '이 실행에는 리포트 결과가 없습니다.';
    renderExecution(withResult(null), htmlError(400, noResult));
    expect(await screen.findByTestId('execution-report-html-error')).toHaveTextContent(noResult);
  });

  it('result 에 요약이 있어도 HTML 403 등급 차단이면 안내만 보인다', async () => {
    renderExecution(withResult(SUMMARY_RESULT), htmlError(403, LEVEL_BLOCKED_TEXT, 'REPORT_SECURITY_LEVEL_BLOCKED'));
    expect(await screen.findByTestId('execution-report-level-blocked')).toBeInTheDocument();
    expect(screen.queryByTestId('execution-summary')).not.toBeInTheDocument();
    expect(screen.queryByText('이번 주 화재 출동 12건')).not.toBeInTheDocument();
  });

  it('result 에 요약이 있어도 HTML 403(등급 코드 없음)이면 권한 안내만 보인다', async () => {
    renderExecution(withResult(SUMMARY_RESULT), htmlError(403, 'Forbidden'));
    expect(await screen.findByTestId('execution-report-forbidden')).toBeInTheDocument();
    expect(screen.queryByTestId('execution-summary')).not.toBeInTheDocument();
    expect(screen.queryByText('이번 주 화재 출동 12건')).not.toBeInTheDocument();
  });

  it('HTML 400 이어도 요약은 그대로 보인다(403 만 내용을 이긴다)', async () => {
    renderExecution(withResult(SUMMARY_RESULT), htmlError(400, '완료된 실행만 리포트를 열거나 내려받을 수 있습니다.'));
    const card = await screen.findByTestId('execution-summary');
    // 요약 카드 안에 실제 텍스트가 있는지 본다 — 폴백 섹션도 같은 문구를 그리므로 카드에 한정한다
    expect(within(card).getByText('이번 주 화재 출동 12건')).toBeInTheDocument();
  });

  it('HTML 403 차단 때 수치 출처 경고 배너도 안 보인다 (WD-1177)', async () => {
    renderExecution(
      withResult({
        summary: '이번 주 화재 출동 12건',
        numberCheck: { checked: true, unverifiedTotal: 1, unverified: [{ text: '12건', context: '리포트 요약' }] },
      }),
      htmlError(403, LEVEL_BLOCKED_TEXT, 'REPORT_SECURITY_LEVEL_BLOCKED'),
    );
    expect(await screen.findByTestId('execution-report-level-blocked')).toBeInTheDocument();
    expect(screen.queryByTestId('number-check-banner')).not.toBeInTheDocument();
  });

  // 로딩 중에 「리포트가 없습니다」 카드가 잠깐이라도 뜨면 안 된다 — 응답을 붙잡아 그 구간을 직접 만든다
  it('HTML 조회가 끝나기 전에는 빈 상태 카드를 보이지 않고, 응답이 오면 서버 문구 카드가 뜬다 (WD-1177)', async () => {
    const gate = createGate();
    renderExecution(withResult(null), async () => {
      await gate.promise;
      return htmlError(404, HTML_MISSING)();
    });

    // 로딩 표시가 뜬 = HTML 응답 오기 전 창이다 — 이 창에서 세어 0 인 가짜 통과를 막는다
    expect(await screen.findByTestId('execution-report-loading')).toBeInTheDocument();
    expect(screen.getByText('실행 #5')).toBeInTheDocument();
    expect(screen.queryByTestId('execution-report-html-error')).not.toBeInTheDocument();

    gate.release();
    expect(await screen.findByTestId('execution-report-html-error')).toHaveTextContent(HTML_MISSING);
  });

  it('느린 HTML 403 에서 요약·수치 배너가 처음부터 보이지 않는다 (WD-1177)', async () => {
    const gate = createGate();
    renderExecution(
      withResult({
        summary: '이번 주 화재 출동 12건',
        numberCheck: { checked: true, unverifiedTotal: 1, unverified: [{ text: '12건', context: '리포트 요약' }] },
      }),
      async () => {
        await gate.promise;
        return htmlError(403, LEVEL_BLOCKED_TEXT, 'REPORT_SECURITY_LEVEL_BLOCKED')();
      },
    );

    // 로딩 표시가 뜬 = 403 확정 전 창이다 — 이 창에서 요약·배너는 이미 감춰져 있다
    expect(await screen.findByTestId('execution-report-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('execution-summary')).not.toBeInTheDocument();
    expect(screen.queryByTestId('number-check-banner')).not.toBeInTheDocument();

    gate.release();
    expect(await screen.findByTestId('execution-report-level-blocked')).toBeInTheDocument();
    expect(screen.queryByTestId('execution-report-loading')).not.toBeInTheDocument();
    expect(screen.queryByTestId('execution-summary')).not.toBeInTheDocument();
    expect(screen.queryByTestId('number-check-banner')).not.toBeInTheDocument();
  });

  it('느린 HTML 로딩 표시 뒤 본문 iframe 이 그려지고 요약도 함께 보인다 (WD-1177)', async () => {
    const gate = createGate();
    const { container } = renderExecution(withResult(SUMMARY_RESULT), async () => {
      await gate.promise;
      return htmlOk(CACHED_HTML)();
    });

    // 로딩 중 — 본문 자리에 로딩 표시가 있고(빈칸 아님) 아직 iframe 도 요약도 없다
    expect(await screen.findByTestId('execution-report-loading')).toBeInTheDocument();
    expect(screen.queryByTestId('execution-summary')).not.toBeInTheDocument();
    expect(container.querySelector('iframe')).toBeNull();

    gate.release();
    await waitFor(() => expect(container.querySelectorAll('iframe')).toHaveLength(1));
    expect(screen.queryByTestId('execution-report-loading')).not.toBeInTheDocument();
    expect(screen.getByTestId('execution-summary')).toBeInTheDocument();
  });
});

// WD-198 — 서버가 실행 응답에 securityLevel 을 싣는다 → 데이터셋과 같은 등급 배지. 등급 차단 403 은 권한 안내가 아니라 등급 안내
describe('ExecutionDetailPage 리포트 등급 (WD-198)', () => {
  stubBrowserApis();

  it('실행 상세는 등급 배지를 보인다', async () => {
    renderExecution({ ...createJobExecution({ id: 5, jobId: 1, result: { summary: '요약' } }), securityLevel: createLevelSummary('내부') });

    expect(await screen.findByRole('heading', { name: '실행 #5' })).toBeInTheDocument();
    expect(screen.getByTestId('security-level-badge')).toHaveTextContent('내부');
  });

  it('실행 조회가 등급 차단 403 이면 등급 안내를 보이고 조회 권한 안내·없음 안내는 보이지 않는다', async () => {
    renderAiInsight(<ExecutionDetailPage />, {
      path: '/ai-insights/jobs/1/executions/6',
      route: EXEC_ROUTE,
      handlers: [
        http.get(API + '/proactive/jobs/1', () => HttpResponse.json(createJob({ id: 1 }))),
        http.get(API + '/proactive/jobs/1/executions/6', htmlError(403, LEVEL_BLOCKED_TEXT, 'REPORT_SECURITY_LEVEL_BLOCKED')),
      ],
    });

    expect(await screen.findByTestId('execution-level-blocked')).toHaveTextContent(LEVEL_BLOCKED_TEXT);
    expect(screen.queryByText(/스마트 작업 조회 권한이 필요합니다/)).not.toBeInTheDocument();
    expect(screen.queryByText('실행 정보를 찾을 수 없습니다.')).not.toBeInTheDocument();
  });
});

// WD-162 — 리포트를 받은 사람(작업 작성자가 아님)이 주소로 직접 열면 서버가 존재 여부를 숨겨 404 를 준다 → 두 경우를 함께 말하는 안내
describe('ExecutionDetailPage 받은 사람의 404 (WD-162)', () => {
  it('실행 상세가 404 면 「실행 정보를 찾을 수 없습니다. 실행 결과는 작업을 만든 사람만 열 수 있습니다.」를 보인다', async () => {
    renderAiInsight(<ExecutionDetailPage />, {
      path: '/ai-insights/jobs/7/executions/3',
      route: EXEC_ROUTE,
      handlers: [
        http.get(API + '/proactive/jobs/7/executions/3', htmlError(404, '스마트 작업을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')),
        http.get(API + '/proactive/jobs/7', htmlError(404, '없음')),
      ],
    });

    expect(await screen.findByTestId('execution-not-found')).toHaveTextContent(
      '실행 정보를 찾을 수 없습니다. 실행 결과는 작업을 만든 사람만 열 수 있습니다.',
    );
  });
});

// WD-2009 — 시작 전(PENDING, 시작 시각 없음) 실행은 진행 중으로 그린다
describe('ExecutionDetailPage 시작 전 실행 (WD-2009)', () => {
  stubBrowserApis();

  it('PENDING 은 실행중·진행 중 안내로 보이고 「NaN일 전」이 없다', async () => {
    renderDetail(
      createJobExecution({ id: 31, status: 'PENDING', result: null, startedAt: null, completedAt: null, deliveredChannels: [] }),
    );

    expect(await screen.findByText('리포트를 생성하고 있습니다...')).toBeInTheDocument();
    expect(screen.getByText('실행중')).toBeInTheDocument();
    expect(screen.getByText('진행중...')).toBeInTheDocument();
    const startedCard = screen.getByText('실행 시각').closest('div') as HTMLElement;
    expect(startedCard).toHaveTextContent(/^실행 시각-$/);
    expect(screen.queryByText(/NaN/)).not.toBeInTheDocument();
  });
});
