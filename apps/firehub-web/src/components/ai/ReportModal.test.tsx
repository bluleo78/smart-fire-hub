/**
 * ReportModal — E2E report-html-error-text 중 모달 부분을 옮겼다(WD-1438, WD-1098·WD-1177).
 *
 * 리포트 보기·실행 상세와 같은 규칙(reportBodyState)으로 HTML·실행 조회 오류를 안내하는지, 등급 차단·권한 403 이 캐시·요약·폴백보다 앞서는지,
 * 차단·빈 상태에서 인쇄·PDF 가 잠기는지 본다. 알림 패널에서 모달을 여는 경로·닫힌 모달의 조회 억제는 AINotificationPanel.test.tsx 가 본다.
 * E2E 는 가짜 시계로 staleTime 을 넘겨 재조회를 만들었다 — 같은 캐시+오류 상태를 invalidateQueries 로 만든다(재시도가 꺼져 있어 응답 한 번이 확정이다).
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';

import { server } from '@/test/msw/server';
import { renderScreen } from '@/test/renderScreen';
import { expectQueriesSettled } from '@/test/screenAssertions';

import { createJobExecution } from '../../../e2e/factories/ai-insight.factory';
import ReportModal from './ReportModal';

// 리포트 창이 「실행 상세 보기」에서 AI 모드를 읽는다(WD-1841) — 이 시험은 AIProvider 없이 띄운다
vi.mock('./AIProvider', () => ({ useAI: () => ({ isOpen: true, mode: 'side', revealPage: vi.fn() }) }));

const API = '/api/v1/proactive/jobs/1/executions/3';
const HTML_MISSING = '이 실행에는 HTML 리포트가 없습니다.';
const LOAD_ERROR = '리포트를 불러올 수 없습니다.';
const LEVEL_BLOCKED_TEXT = '현재 보안 등급으로 열 수 없는 리포트입니다';
const CACHED_HTML = '<html><body>리포트 본문</body></html>';
const SUMMARY = '이번 주 화재 출동 12건';

const errorJson = (status: number, message: string, code?: string) =>
  HttpResponse.json({ status, error: 'Error', message, ...(code ? { code } : {}) }, { status });
const htmlFail = (status: number, message: string, code?: string) => http.get(API + '/html', () => errorJson(status, message, code));
const htmlOk = (html = CACHED_HTML) => http.get(API + '/html', () => HttpResponse.text(html, { headers: { 'Content-Type': 'text/html' } }));
const execution = (overrides: Parameters<typeof createJobExecution>[0] = {}) =>
  http.get(API, () => HttpResponse.json(createJobExecution({ id: 3, jobId: 1, status: 'COMPLETED', result: null, ...overrides })));

/** 모달을 연 채로 올린다 — 실행·HTML 응답은 시험이 정한다 */
const renderModal = (...handlers: ReturnType<typeof http.get>[]) =>
  renderScreen(<ReportModal open onClose={() => {}} jobId={1} executionId={3} />, { handlers });

const dialog = async () => within(await screen.findByRole('dialog'));

describe('ReportModal HTML·실행 조회 오류 안내 (WD-1098)', () => {
  it('실행 중 실행의 HTML 400 은 서버 문구를 보인다', async () => {
    const msg = '완료된 실행만 리포트를 열거나 내려받을 수 있습니다.';
    renderModal(execution({ status: 'RUNNING', completedAt: null }), htmlFail(400, msg));

    expect(await (await dialog()).findByText(msg)).toBeInTheDocument();
    expect((await dialog()).queryByText('리포트가 없습니다.')).not.toBeInTheDocument();
  });

  it('시작 전(PENDING) 실행은 「실행중」으로 보이고 「NaN일 전」이 없다 (WD-2009)', async () => {
    renderModal(execution({ status: 'PENDING', startedAt: null, completedAt: null }), htmlFail(400, '완료된 실행만 리포트를 열 수 있습니다.'));

    expect(await (await dialog()).findByText('실행중')).toBeInTheDocument();
    expect(screen.queryByText(/NaN/)).not.toBeInTheDocument();
  });

  it('HTML 500 은 고정 문구를 보이고 서버 원문은 숨긴다', async () => {
    renderModal(execution(), htmlFail(500, 'NullPointerException at X'));

    expect(await (await dialog()).findByText(LOAD_ERROR)).toBeInTheDocument();
    expect(screen.queryByText('NullPointerException', { exact: false })).not.toBeInTheDocument();
  });

  it('HTML 없음 404 이고 결과가 있으면 마크다운 폴백을 보인다', async () => {
    renderModal(execution({ result: { summary: SUMMARY } }), htmlFail(404, HTML_MISSING));

    expect(await (await dialog()).findByText(SUMMARY)).toBeInTheDocument();
    expect((await dialog()).queryByText(HTML_MISSING)).not.toBeInTheDocument();
  });

  it('HTML 없음 404 이고 결과가 없으면 서버 문구를 보인다', async () => {
    renderModal(execution(), htmlFail(404, HTML_MISSING));

    expect(await (await dialog()).findByText(HTML_MISSING)).toBeInTheDocument();
  });

  it('result 가 {} 이고 HTML 500 이어도 빈 화면이 아니라 고정 문구를 보인다', async () => {
    renderModal(execution({ result: {} }), htmlFail(500, 'NullPointerException at X'));

    expect(await (await dialog()).findByText(LOAD_ERROR)).toBeInTheDocument();
  });

  it('실행 조회가 500 이면 HTML 없음 404 보다 실행 조회 오류(고정 문구)를 먼저 보인다', async () => {
    renderModal(
      http.get(API, () => errorJson(500, 'NullPointerException at Y')),
      // HTML 은 없음 404 — 실행(섹션)을 못 읽었으니 「HTML 리포트가 없습니다」로 단정하지 않고 실행 조회 오류를 보여야 한다
      htmlFail(404, HTML_MISSING),
    );

    expect(await (await dialog()).findByText(LOAD_ERROR)).toBeInTheDocument();
    expect((await dialog()).queryByText(HTML_MISSING)).not.toBeInTheDocument();
    expect(screen.queryByText('NullPointerException', { exact: false })).not.toBeInTheDocument();
  });
});

describe('ReportModal 403 이 내용보다 앞선다 (WD-1098·WD-1177)', () => {
  it('HTML 403(등급 코드 없음)은 권한 안내를 보이고 고정 문구는 숨긴다', async () => {
    renderModal(execution(), htmlFail(403, 'Forbidden'));

    expect(await (await dialog()).findByTestId('report-modal-forbidden')).toBeInTheDocument();
    expect((await dialog()).queryByText(LOAD_ERROR)).not.toBeInTheDocument();
  });

  it('HTML 403(등급 코드 없음)이면 결과가 있어도 마크다운 폴백 없이 권한 안내만 보인다', async () => {
    renderModal(execution({ result: { summary: SUMMARY } }), htmlFail(403, 'Forbidden'));

    expect(await (await dialog()).findByTestId('report-modal-forbidden')).toBeInTheDocument();
    expect((await dialog()).queryByText(SUMMARY)).not.toBeInTheDocument();
  });

  it('HTML 403 등급 차단이면 결과가 있어도 마크다운 폴백 없이 등급 안내만 보인다', async () => {
    renderModal(execution({ result: { summary: SUMMARY } }), htmlFail(403, LEVEL_BLOCKED_TEXT, 'REPORT_SECURITY_LEVEL_BLOCKED'));

    expect(await (await dialog()).findByTestId('report-modal-level-blocked')).toBeInTheDocument();
    expect((await dialog()).queryByText(SUMMARY)).not.toBeInTheDocument();
  });

  it('실행 조회가 등급 차단이면 HTML 이 읽혀도 리포트 없이 등급 안내만 보인다', async () => {
    renderModal(
      http.get(API, () => errorJson(403, LEVEL_BLOCKED_TEXT, 'REPORT_SECURITY_LEVEL_BLOCKED')),
      // HTML 은 (예: 등급이 낮아지기 전 캐시처럼) 읽힌다 — 등급 차단이 먼저라 리포트 본문을 보이지 않아야 한다
      htmlOk('<html><body>기밀 리포트 본문</body></html>'),
    );

    const modal = await dialog();
    expect(await modal.findByTestId('report-modal-level-blocked')).toBeInTheDocument();
    expect(screen.queryByTitle('리포트')).not.toBeInTheDocument();
  });

  it('캐시된 HTML 뒤 재조회가 403 이면 권한 안내만 보이고 iframe 도 인쇄·PDF 도 없다 (WD-1177)', async () => {
    const view = renderModal(execution(), htmlOk());
    expect(await screen.findByTitle('리포트')).toBeInTheDocument();
    expect(screen.getByTitle('인쇄')).toBeEnabled();

    server.use(htmlFail(403, 'Forbidden'));
    await view.queryClient.invalidateQueries();
    await expectQueriesSettled(view.queryClient);

    const modal = await dialog();
    expect(await modal.findByTestId('report-modal-forbidden')).toBeInTheDocument();
    // 캐시 HTML 이 권한 안내를 덮지 않는다
    expect(screen.queryByTitle('리포트')).not.toBeInTheDocument();
    // 권한이 막혔으니 인쇄·PDF 도 쓸 수 없다
    expect(modal.getByTitle('인쇄')).toBeDisabled();
    expect(modal.getByTitle('PDF 다운로드')).toBeDisabled();
  });
});

describe('ReportModal 차단·빈 상태의 인쇄·PDF (WD-1177)', () => {
  it('HTML 리포트가 있으면 인쇄·PDF 가 켜진다', async () => {
    renderModal(execution(), htmlOk());

    expect(await screen.findByTitle('리포트')).toBeInTheDocument();
    expect(screen.getByTitle('인쇄')).toBeEnabled();
    expect(screen.getByTitle('PDF 다운로드')).toBeEnabled();
  });

  it('등급 차단 403 + result 요약이면 등급 안내만 보이고 두 버튼이 잠긴다', async () => {
    renderModal(execution({ result: { summary: SUMMARY } }), htmlFail(403, LEVEL_BLOCKED_TEXT, 'REPORT_SECURITY_LEVEL_BLOCKED'));

    const modal = await dialog();
    expect(await modal.findByTestId('report-modal-level-blocked')).toBeInTheDocument();
    expect(modal.queryByText(SUMMARY)).not.toBeInTheDocument();
    expect(modal.getByTitle('인쇄')).toBeDisabled();
    expect(modal.getByTitle('PDF 다운로드')).toBeDisabled();
  });

  it('HTML 없음 404 + result 없음이면 서버 문구와 함께 두 버튼이 잠긴다', async () => {
    renderModal(execution(), htmlFail(404, HTML_MISSING));

    const modal = await dialog();
    expect(await modal.findByText(HTML_MISSING)).toBeInTheDocument();
    // exact 로 한정한다 — 서버 문구(「…리포트가 없습니다.」)에 같은 부분 문자열이 있어 부분 일치로는 자기 자신과 겹친다
    expect(modal.queryByText('리포트가 없습니다.', { exact: true })).not.toBeInTheDocument();
    await waitFor(() => expect(modal.getByTitle('인쇄')).toBeDisabled());
    expect(modal.getByTitle('PDF 다운로드')).toBeDisabled();
  });
});
