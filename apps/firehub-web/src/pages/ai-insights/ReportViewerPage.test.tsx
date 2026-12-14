/**
 * ReportViewerPage — E2E report-viewer·report-recipient-view·report-security-level·report-html-error-text 중 화면 판정을 옮겼다(WD-1438).
 *
 * 남은 E2E: 인쇄 print() 호출(@platform, 실제 sandbox 의 allow-modals 필요), 앱 셸 기록을 타는 뒤로 가기(@flow),
 * 리포트 목록 → 뷰어 대표 흐름(@wiring, e2e/pages/ai-insights/report-viewer.spec.ts).
 * 뒤로 가기 목적지는 ReportViewerPage.back-fallback.test.tsx 가 본다. 시험 QueryClient 는 재시도를 끄므로 오류 응답 한 번이 확정이다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { REPORT_IFRAME_SANDBOX } from '@/hooks/useReportActions';
import { server } from '@/test/msw/server';
import { captureRequests, expectNoRequest, expectQueriesSettled } from '@/test/screenAssertions';

import { PROACTIVE, renderAiInsight } from './aiInsightsTest.test-helpers';
import ReportViewerPage from './ReportViewerPage';

const ROUTE = '/ai-insights/jobs/:jobId/executions/:executionId/report';
const PATH = '/ai-insights/jobs/1/executions/1/report';
const HTML_URL = PROACTIVE + '/jobs/1/executions/1/html';
const HTML_MISSING = '이 실행에는 HTML 리포트가 없습니다.';
const LOAD_ERROR = '리포트를 불러올 수 없습니다.';
const LEVEL_BLOCKED_TEXT = '현재 보안 등급으로 열 수 없는 리포트입니다';
const READ_FORBIDDEN_TEXT = /스마트 작업 조회 권한이 필요합니다/;
const REPORT_NOT_FOUND = '리포트를 찾을 수 없습니다. 리포트 전문은 작업을 만든 사람만 열 수 있습니다.';
const CACHED_HTML = '<html><body>리포트 본문</body></html>';

const errorBody = (status: number, message: string, code?: string) => ({ status, error: 'Error', message, ...(code ? { code } : {}) });
const htmlOk = (html: string) => http.get(HTML_URL, () => HttpResponse.text(html, { headers: { 'Content-Type': 'text/html' } }));
const htmlFail = (status: number, message: string, code?: string) =>
  http.get(HTML_URL, () => HttpResponse.json(errorBody(status, message, code), { status }));

/** 뷰어를 연다 — 실행 1 의 HTML 응답 핸들러를 정한다 */
const renderViewer = (handler: ReturnType<typeof http.get>, path = PATH) =>
  renderAiInsight(<ReportViewerPage />, { path, route: ROUTE, handlers: [handler] });

describe('ReportViewerPage 인쇄·PDF 버튼 (#39)', () => {
  it('rawHtml 이 null 이면 「리포트가 없습니다.」와 함께 인쇄·PDF 버튼이 비활성화된다', async () => {
    renderViewer(http.get(HTML_URL, () => HttpResponse.json(null)));

    expect(await screen.findByText('리포트가 없습니다.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '인쇄' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'PDF' })).toBeDisabled();
  });

  it('rawHtml 이 있으면 인쇄·PDF 버튼이 활성화되고, 리포트 iframe 은 스크립트를 막고 인쇄만 허용한다', async () => {
    renderViewer(htmlOk('<html><body><h1>리포트</h1></body></html>'));

    const frame = await screen.findByTitle('리포트');
    expect(screen.getByRole('button', { name: '인쇄' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'PDF' })).toBeEnabled();
    // 스크립트는 막고(allow-scripts 없음) 인쇄(allow-modals)만 허용한다 — 실제 print() 호출은 E2E @platform 이 본다
    expect(frame.getAttribute('sandbox')?.split(' ').sort()).toEqual(['allow-modals', 'allow-same-origin']);
    expect(REPORT_IFRAME_SANDBOX.split(' ').sort()).toEqual(['allow-modals', 'allow-same-origin']);
  });
});

describe('ReportViewerPage 잘못된 주소 (#542)', () => {
  it('jobId·executionId 가 숫자가 아니면 NaN·깨진 링크 없이 잘못된 요청으로 분기하고 조회하지 않는다', async () => {
    const html = captureRequests('get', '/proactive/jobs/:jobId/executions/:executionId/html');
    const { container } = renderAiInsight(<ReportViewerPage />, { path: '/ai-insights/jobs/abc/executions/xyz/report', route: ROUTE, handlers: [html.handler] });

    // 헤더에 NaN 이 노출되지 않는다
    expect(await screen.findByRole('heading', { name: '리포트' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /NaN/ })).not.toBeInTheDocument();
    // 일반 빈 상태가 아니라 명시적인 잘못된 요청 메시지
    expect(screen.getByText('잘못된 요청입니다.')).toBeInTheDocument();
    expect(screen.queryByText('리포트가 없습니다.')).not.toBeInTheDocument();
    // 깨진 링크(예: /ai-insights/jobs/NaN)를 노출하지 않고, 돌아가기만 준다
    expect(screen.queryByRole('link', { name: '작업 상세 보기' })).not.toBeInTheDocument();
    expect(container.querySelector('a[href*="NaN"]')).toBeNull();
    expect(screen.getByRole('button', { name: '돌아가기' })).toBeInTheDocument();
    await expectNoRequest(html.calls);
  });
});

describe('ReportViewerPage 기록 없이 연 화면의 작업 상세 이동 (WD-347·WD-661)', () => {
  it('조회가 성공하면 「뒤로」 대신 「작업 상세」 버튼이 보이고 누르면 그 작업 상세로 간다', async () => {
    const { user, location } = renderViewer(htmlOk(CACHED_HTML));

    await user.click(await screen.findByRole('button', { name: '작업 상세' }));

    expect(screen.queryByRole('button', { name: '뒤로' })).not.toBeInTheDocument();
    expect(location()).toBe('/ai-insights/jobs/1');
  });
});

// WD-1096 — 오류 화면이 서버가 준 원인 문구(WD-1088)를 보인다. 서버 문구가 없으면 기존 고정 문구로 돌아간다
describe('ReportViewerPage 오류 문구 (WD-1096)', () => {
  it('400 이면 서버가 준 원인 문구를 보인다', async () => {
    renderViewer(htmlFail(400, '완료된 실행만 리포트를 열거나 내려받을 수 있습니다.'));

    expect(await screen.findByText('완료된 실행만 리포트를 열거나 내려받을 수 있습니다.')).toBeInTheDocument();
    expect(screen.queryByText(LOAD_ERROR)).not.toBeInTheDocument();
  });

  it('HTML 없음 404 면 서버 문구만 보이고 작성자 안내는 없다', async () => {
    renderViewer(htmlFail(404, HTML_MISSING));

    expect(await screen.findByTestId('report-not-found')).toHaveTextContent(HTML_MISSING);
    expect(within(screen.getByTestId('report-not-found')).getByText(HTML_MISSING).tagName).toBe('P');
    expect(screen.queryByText('리포트 전문은 작업을 만든 사람만', { exact: false })).not.toBeInTheDocument();
  });

  it('작업 없음 404 의 내부 문구는 보이지 않고 기존 안내를 보인다', async () => {
    renderViewer(htmlFail(404, '스마트 작업을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.'));

    const box = await screen.findByTestId('report-not-found');
    expect(box.querySelector('p')).toHaveTextContent(REPORT_NOT_FOUND);
    expect(screen.queryByText('Proactive Job')).not.toBeInTheDocument();
    expect(screen.queryByText('스마트 작업을 찾을 수 없습니다.', { exact: false })).not.toBeInTheDocument();
  });

  it('본문 없는 404 는 기존 안내를 그대로 보인다', async () => {
    renderViewer(http.get(HTML_URL, () => new HttpResponse('', { status: 404 })));

    expect(await screen.findByTestId('report-not-found')).toHaveTextContent(REPORT_NOT_FOUND);
  });

  it('서버 문구가 있는 500 도 고정 문구를 보인다', async () => {
    renderViewer(htmlFail(500, '서버 오류'));

    expect(await screen.findByText(LOAD_ERROR)).toBeInTheDocument();
    expect(screen.queryByText('서버 오류')).not.toBeInTheDocument();
  });

  it('본문 없는 500 은 기존 문구를 보인다', async () => {
    renderViewer(http.get(HTML_URL, () => new HttpResponse('', { status: 500 })));

    expect(await screen.findByText(LOAD_ERROR)).toBeInTheDocument();
  });
});

// WD-162 — 받은 사람이 주소로 직접 열면 서버는 「없음」과 「남의 작업」을 똑같이 404 로 숨긴다 → 두 경우를 함께 말하는 안내
describe('ReportViewerPage 받은 사람의 404 (WD-162)', () => {
  it('404 면 두 경우를 함께 말하는 안내를 보이고 일시 오류·빈 상태 문구는 없으며 인쇄·PDF 가 잠긴다', async () => {
    renderViewer(htmlFail(404, '스마트 작업을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.'));

    expect(await screen.findByTestId('report-not-found')).toHaveTextContent(REPORT_NOT_FOUND);
    expect(screen.queryByText(LOAD_ERROR)).not.toBeInTheDocument();
    expect(screen.queryByText('리포트가 없습니다.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '돌아가기' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '인쇄' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'PDF' })).toBeDisabled();
  });

  it('404 가 아닌 오류(500)면 기존 「불러올 수 없습니다」를 유지한다(대조군)', async () => {
    renderViewer(htmlFail(500, '서버 오류'));

    expect(await screen.findByText(LOAD_ERROR)).toBeInTheDocument();
    expect(screen.queryByTestId('report-not-found')).not.toBeInTheDocument();
  });
});

// WD-198 — 리포트 등급이 작성자의 현재 등급보다 높으면 403 REPORT_SECURITY_LEVEL_BLOCKED → 권한 요청 안내가 아니라 등급 안내
describe('ReportViewerPage 리포트 등급 차단 (WD-198)', () => {
  it('등급 차단 403 이면 등급 안내를 보이고 조회 권한 안내는 보이지 않는다', async () => {
    renderViewer(htmlFail(403, LEVEL_BLOCKED_TEXT, 'REPORT_SECURITY_LEVEL_BLOCKED'), '/ai-insights/jobs/1/executions/1/report');

    expect(await screen.findByTestId('report-level-blocked')).toHaveTextContent(LEVEL_BLOCKED_TEXT);
    expect(screen.queryByTestId('report-forbidden')).not.toBeInTheDocument();
    expect(screen.queryByText(READ_FORBIDDEN_TEXT)).not.toBeInTheDocument();
    expect(screen.queryByText(LOAD_ERROR)).not.toBeInTheDocument();
  });

  it('조회 권한 403(코드 없음)은 여전히 조회 권한 안내다(대조)', async () => {
    renderViewer(htmlFail(403, '권한 없음'));

    expect(await screen.findByTestId('report-forbidden')).toBeInTheDocument();
    expect(screen.queryByTestId('report-level-blocked')).not.toBeInTheDocument();
  });
});

// WD-1177 — 캐시된 HTML 을 갖고 있다가 재조회가 오류로 바뀌어도 한 화면에는 한 상태만 보인다.
// E2E 는 가짜 시계로 staleTime 을 넘기고 목록을 다녀왔다 — 같은 캐시+오류 상태를 invalidateQueries 로 만든다(요청 한 번이 곧 오류 확정이다)
describe('ReportViewerPage 캐시된 HTML 뒤 재조회 오류 (WD-1177)', () => {
  /** 캐시 HTML 로 먼저 그린 뒤 같은 경로를 오류로 바꿔 재조회한다 — 재조회 응답이 처리될 때까지 기다린다 */
  async function reloadWithError(status: number, message: string, code?: string) {
    const view = renderViewer(htmlOk(CACHED_HTML));
    expect(await screen.findByTitle('리포트')).toBeInTheDocument();
    server.use(htmlFail(status, message, code));
    await view.queryClient.invalidateQueries();
    await expectQueriesSettled(view.queryClient);
    return view;
  }

  it('재조회가 403 이면 권한 안내만 보이고 캐시 iframe 은 없다', async () => {
    await reloadWithError(403, 'Forbidden');

    expect(await screen.findByTestId('report-forbidden')).toBeInTheDocument();
    expect(screen.queryByTestId('report-level-blocked')).not.toBeInTheDocument();
    expect(screen.queryByTitle('리포트')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '인쇄' })).toBeDisabled();
  });

  it('재조회가 등급 차단 403 이면 등급 안내만 보이고 캐시 iframe 은 없다', async () => {
    await reloadWithError(403, LEVEL_BLOCKED_TEXT, 'REPORT_SECURITY_LEVEL_BLOCKED');

    expect(await screen.findByTestId('report-level-blocked')).toBeInTheDocument();
    expect(screen.queryByTitle('리포트')).not.toBeInTheDocument();
  });

  it.each([
    [404, HTML_MISSING],
    [500, 'NullPointerException at X'],
  ])('재조회가 %i 이면 오류 블록 없이 캐시 iframe 만 보이고 인쇄·PDF 도 쓸 수 있다', async (status, message) => {
    await reloadWithError(status, message);

    // 「403 밖 오류는 캐시 내용이 이김」 — 오류 블록은 캐시 iframe 을 덮지 못한다
    await waitFor(() => expect(screen.getAllByTitle('리포트')).toHaveLength(1));
    expect(screen.queryByTestId('report-not-found')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '인쇄' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'PDF' })).toBeEnabled();
    expect(screen.queryByText(message)).not.toBeInTheDocument();
    expect(screen.queryByText(LOAD_ERROR)).not.toBeInTheDocument();
  });
});
