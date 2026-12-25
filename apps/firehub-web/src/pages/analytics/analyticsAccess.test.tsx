/**
 * 분석 화면 접근 권한 vitest (WD-1437) — E2E analytics-workspace-admin(WD-199)·analytics-nonowner-readonly(WD-196)에서 happy-dom 으로 옮길 수 있는 시험을 옮겼다.
 * 한 파일에 둔 까닭: 두 spec 이 모두 「누가 무엇을 볼 수 있나」(analytics:admin 의 「워크스페이스 전체」 탭, 남이 공유한 항목의 읽기 전용)를
 * 쿼리·차트·대시보드 세 화면에 걸쳐 같은 방식으로 지킨다. 화면별 describe 로 나눈다.
 * 옮기지 않은 것(E2E 에 판정 태그로 남음): 「검색 초기화」를 Enter 로 눌렀을 때 초점이 검색 입력으로 가는지·공유 해제 확인 창 더블클릭 연타(@input).
 * 대시보드 목록의 「남의 줄에는 편집·설정·삭제가 없다」(WD-196)는 DashboardListPage.test.tsx 에 옮겨 두었다.
 */
import { onlineManager } from '@tanstack/react-query';
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactElement } from 'react';
import { Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';

import type { AnalyticsAdminItem } from '@/types/analytics';

import {
  createChart,
  createChartListItem,
  createDashboard,
  createDashboardListItem,
  createDeleteImpact,
  createQueryResult,
  createSavedQuery,
  createSavedQueryListItem,
  createWidget,
} from '../../../e2e/factories/analytics.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import {
  ANALYTICS_ADMIN_PERMISSIONS,
  ANALYTICS_PERMISSIONS,
  API,
  captureRequests,
  chartBuilderHandlers,
  chartBuilderRoutes,
  chartListHandlers,
  dashboardListHandlers,
  editEditorSql,
  expectNoRequest,
  expectNoToast,
  expectTableErrorAlert,
  findToast,
  queryEditorHandlers,
  queryListHandlers,
  renderAnalytics,
} from './analyticsTest.test-helpers';
import ChartBuilderPage from './ChartBuilderPage';
import ChartListPage from './ChartListPage';
import DashboardEditorPage from './DashboardEditorPage';
import DashboardListPage from './DashboardListPage';
import QueryEditorPage from './QueryEditorPage';
import QueryListPage from './QueryListPage';

/** 로그인 사용자(E2E MOCK_USER.id = 1)가 아닌 작성자 */
const OTHER_USER_ID = 2;
const OWNER_NAME = '작성자B';
const WORKSPACE_TAB = '워크스페이스 전체';

afterEach(() => {
  // 오프라인 시험이 실패로 끝나도 다음 시험으로 새지 않게 되돌린다
  onlineManager.setOnline(true);
});

/** 「워크스페이스 전체」 목록 한 건 */
function createAdminItem(overrides?: Partial<AnalyticsAdminItem>): AnalyticsAdminItem {
  return {
    id: 10,
    name: '남의 자산',
    ownerId: 99,
    ownerName: '홍길동',
    ownerActive: true,
    isShared: true,
    updatedAt: '2026-10-20T09:00:00',
    ...overrides,
  };
}

/** 수정·삭제 요청(PUT/PATCH/DELETE)을 기록한다 — 읽기 전용 화면에서는 한 건도 없어야 한다. 다른 핸들러보다 앞에 둔다 */
function trackWrites(pathPrefix: string) {
  const calls: string[] = [];
  const handler = http.all(API + pathPrefix + '/*', ({ request }) => {
    if (['PUT', 'PATCH', 'DELETE'].includes(request.method)) calls.push(request.method + ' ' + request.url);
    return undefined;
  });
  return { handler, calls };
}

/** 관리자 목록 API 호출을 센다 — 권한 없는 사용자 화면에서는 0이어야 한다 */
function countAdminCalls() {
  const calls: string[] = [];
  const handler = http.all(API + '/analytics/admin/*', ({ request }) => {
    calls.push(request.url);
    return HttpResponse.json([]);
  });
  return { handler, calls };
}

// ───────────────────────────── 워크스페이스 전체 (WD-199) ─────────────────────────────

describe('분석 자산 「워크스페이스 전체」 보기 (WD-199)', () => {
  /** 관리자 권한으로 목록 화면을 그리고 「워크스페이스 전체」 탭을 연다 */
  async function openWorkspace(ui: ReactElement, path: string, handlers: Parameters<typeof renderAnalytics>[1]['handlers']) {
    const view = renderAnalytics(ui, { path, handlers, permissions: ANALYTICS_ADMIN_PERMISSIONS });
    await view.user.click(await screen.findByRole('tab', { name: WORKSPACE_TAB }));
    return view;
  }

  it.each([
    ['/analytics/charts', '내 차트', () => <ChartListPage />, () => chartListHandlers([createChartListItem()])],
    ['/analytics/dashboards', '내 대시보드', () => <DashboardListPage />, () => dashboardListHandlers([createDashboardListItem()])],
    ['/analytics/queries', '내 쿼리', () => <QueryListPage />, () => queryListHandlers()],
  ])('권한 없는 사용자 — %s 에 「워크스페이스 전체」 탭이 없고 관리자 API 를 부르지 않는다', async (path, mineTab, ui, handlers) => {
    const admin = countAdminCalls();
    renderAnalytics(ui(), { path, handlers: [admin.handler, ...handlers()], permissions: ANALYTICS_PERMISSIONS });
    expect(await screen.findByRole('tab', { name: mineTab })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '공유됨' })).toBeInTheDocument();
    // 권한 조회가 끝난 뒤에도 탭이 없다 — 늦게 오는 권한 응답까지 기다린다
    await expectNoRequest(admin.calls);
    expect(screen.queryByRole('tab', { name: WORKSPACE_TAB })).not.toBeInTheDocument();
    expect(admin.calls).toHaveLength(0);
  });

  // WD-1255: 「워크스페이스 전체」 표의 작업 열 머리글이 비어 있어 스크린리더가 열 이름을 읽지 못했다 — thead 에 이름 「작업」이 정확히 하나 있어야 한다.
  it('워크스페이스 전체 표 작업 열 머리글이 스크린리더 이름을 가진다 (WD-1255)', async () => {
    await openWorkspace(<ChartListPage />, '/analytics/charts', [
      http.get(API + '/analytics/admin/charts', () => HttpResponse.json([createAdminItem({ id: 10, name: '남의 차트' })])),
      ...chartListHandlers([createChartListItem()]),
    ]);
    const table = await screen.findByRole('table', { name: '워크스페이스 전체 차트' });
    const thead = table.querySelector('thead') as HTMLElement;
    expect(within(thead).getAllByRole('columnheader', { name: '작업' })).toHaveLength(1);
  });

  it('관리자 차트 — 작성자·공유 여부와 함께 보이고 공유 해제·삭제가 관리자 API 로 간다', async () => {
    const list = captureRequests('GET', '/analytics/admin/charts', () => [
      createAdminItem({ id: 10, name: '정지된 사람 공유 차트', ownerName: '홍길동', ownerActive: false, isShared: true }),
      createAdminItem({ id: 11, name: '비공개 차트', ownerName: '김철수', isShared: false }),
    ]);
    const unshare = captureRequests('POST', '/analytics/admin/charts/10/unshare');
    const impact = captureRequests('GET', '/analytics/admin/charts/11/delete-impact', () =>
      createDeleteImpact({ widgetCount: 2, hiddenDashboardCount: 2 }),
    );
    const del = captureRequests('DELETE', '/analytics/admin/charts/11');
    const { user, location } = renderAnalytics(<ChartListPage />, {
      path: '/analytics/charts',
      permissions: ANALYTICS_ADMIN_PERMISSIONS,
      handlers: [list.handler, unshare.handler, impact.handler, del.handler, ...chartListHandlers([createChartListItem()])],
    });
    // 기본은 내 차트
    expect(await screen.findByRole('table', { name: '차트 목록' })).toBeInTheDocument();

    await user.click(await screen.findByRole('tab', { name: WORKSPACE_TAB }));
    await waitFor(() => expect(list.calls).toHaveLength(1));
    const table = await screen.findByRole('table', { name: '워크스페이스 전체 차트' });
    for (const header of ['이름', '작성자', '공유', '수정일']) {
      expect(within(table).getByRole('columnheader', { name: header })).toBeInTheDocument();
    }
    // 작성자 목록 표(차트 목록)는 이 보기에서 그리지 않는다
    expect(screen.queryByRole('table', { name: '차트 목록' })).not.toBeInTheDocument();

    const row10 = await screen.findByTestId('workspace-analytics-charts-10');
    expect(row10).toHaveTextContent('정지된 사람 공유 차트');
    expect(row10).toHaveTextContent('홍길동');
    expect(row10).toHaveTextContent('비활성 작성자');
    expect(row10).toHaveTextContent('공유');
    const row11 = screen.getByTestId('workspace-analytics-charts-11');
    expect(row11).toHaveTextContent('김철수');
    expect(row11).toHaveTextContent('비공개');
    expect(row11).not.toHaveTextContent('비활성 작성자');

    // 행 동작은 공유 해제·삭제뿐 — 비공개 항목에는 공유 해제가 없다. 편집·보기 버튼도 없다
    const labels = (row: HTMLElement) => within(row).getAllByRole('button').map((b) => b.textContent?.trim());
    expect(labels(row10)).toEqual(['공유 해제', '삭제']);
    expect(labels(row11)).toEqual(['삭제']);

    // 행을 눌러도 상세(남의 비공개 → 404)로 가지 않는다
    await user.click(within(row10).getByText('정지된 사람 공유 차트'));
    expect(location()).toBe('/analytics/charts');

    // 공유 해제 — 확인 창(브라우저 confirm 아님)을 거친다
    await user.click(within(row10).getByRole('button', { name: '정지된 사람 공유 차트 공유 해제' }));
    const unshareDialog = await screen.findByRole('alertdialog');
    expect(unshareDialog).toHaveTextContent('차트 공유 해제');
    expect(unshareDialog).toHaveTextContent('작성자: 홍길동');
    await user.click(within(unshareDialog).getByRole('button', { name: '공유 해제' }));
    await waitFor(() => expect(unshare.calls).toHaveLength(1));
    expect(await findToast('차트 "정지된 사람 공유 차트"의 공유를 해제했습니다.')).toBeInTheDocument();

    // 삭제 — 관리자 영향 범위 API 로 함께 사라지는 위젯을 보이고, 작성자를 함께 보여 오삭제를 막는다
    await user.click(within(screen.getByTestId('workspace-analytics-charts-11')).getByRole('button', { name: '비공개 차트 삭제' }));
    const deleteDialog = await screen.findByRole('alertdialog');
    await waitFor(() => expect(impact.calls).toHaveLength(1));
    expect(deleteDialog).toHaveTextContent('작성자: 김철수');
    expect(await within(deleteDialog).findByTestId('delete-impact')).toHaveTextContent('2개');
    await user.click(within(deleteDialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(await findToast('차트 "비공개 차트"가 삭제되었습니다.')).toBeInTheDocument();
  });

  it('관리자 대시보드 — 일반 삭제 확인 창으로 관리자 삭제 API 를 부른다', async () => {
    const unshare = captureRequests('POST', '/analytics/admin/dashboards/20/unshare');
    const del = captureRequests('DELETE', '/analytics/admin/dashboards/20');
    const { user } = await openWorkspace(<DashboardListPage />, '/analytics/dashboards', [
      http.get(API + '/analytics/admin/dashboards', () => HttpResponse.json([createAdminItem({ id: 20, name: '정지된 사람 대시보드', ownerActive: false })])),
      unshare.handler,
      del.handler,
      ...dashboardListHandlers([createDashboardListItem()]),
    ]);
    const row = await screen.findByTestId('workspace-analytics-dashboards-20');
    expect(row).toHaveTextContent('비활성 작성자');

    await user.click(within(row).getByRole('button', { name: '정지된 사람 대시보드 공유 해제' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '공유 해제' }));
    await waitFor(() => expect(unshare.calls).toHaveLength(1));
    expect(await findToast('대시보드 "정지된 사람 대시보드"의 공유를 해제했습니다.')).toBeInTheDocument();

    await user.click(within(screen.getByTestId('workspace-analytics-dashboards-20')).getByRole('button', { name: '정지된 사람 대시보드 삭제' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('대시보드 삭제');
    expect(dialog).toHaveTextContent('작성자: 홍길동');
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(del.calls).toHaveLength(1));
    expect(await findToast('대시보드 "정지된 사람 대시보드"가 삭제되었습니다.')).toBeInTheDocument();
  });

  it('관리자 쿼리 — 함께 삭제되는 남의 차트는 개수만 보이고, 삭제 실패는 한국어 토스트로 보인다', async () => {
    // 작성자 경로의 영향 조회는 소유자 관문(404) — 관리자 창이 이것을 부르면 「본인이 만든 항목만」으로 막힌다
    const ownerImpact = captureRequests('GET', '/analytics/queries/30/delete-impact', () =>
      HttpResponse.json({ message: '찾을 수 없습니다' }, { status: 404 }),
    );
    const { user } = await openWorkspace(<QueryListPage />, '/analytics/queries', [
      ownerImpact.handler,
      http.get(API + '/analytics/admin/queries', () => HttpResponse.json([createAdminItem({ id: 30, name: '정지된 사람 쿼리', isShared: true })])),
      http.get(API + '/analytics/admin/queries/30/delete-impact', () =>
        HttpResponse.json(
          createDeleteImpact({ charts: [{ id: 1, name: '공유된 차트' }], hiddenChartCount: 2, widgetCount: 3, hiddenDashboardCount: 1 }),
        ),
      ),
      http.delete(API + '/analytics/admin/queries/30', () =>
        HttpResponse.json({ status: 500, error: 'Internal Server Error', message: '일시적인 오류가 발생했습니다' }, { status: 500 }),
      ),
      ...queryListHandlers(),
    ]);
    const row = await screen.findByTestId('workspace-analytics-queries-30');
    await user.click(within(row).getByRole('button', { name: '정지된 사람 쿼리 삭제' }));
    const dialog = await screen.findByRole('alertdialog');
    const impact = await within(dialog).findByTestId('delete-impact');
    expect(impact).toHaveTextContent('이 쿼리로 만든 차트 3개');
    expect(impact).toHaveTextContent('공유된 차트');
    expect(impact).toHaveTextContent('볼 수 없는 차트 2개');
    await expectNoRequest(ownerImpact.calls);

    await user.click(within(dialog).getByRole('button', { name: '삭제' }));
    expect(await findToast('일시적인 오류가 발생했습니다')).toBeInTheDocument();
    // 실패해도 목록 행은 그대로 남는다
    expect(screen.getByTestId('workspace-analytics-queries-30')).toBeInTheDocument();
  });

  it('관리자 — 이미 지워진 항목의 삭제 창은 확인 버튼을 막고 안내한다', async () => {
    const { user } = await openWorkspace(<ChartListPage />, '/analytics/charts', [
      http.get(API + '/analytics/admin/charts', () => HttpResponse.json([createAdminItem({ id: 12, name: '지워진 차트' })])),
      http.get(API + '/analytics/admin/charts/12/delete-impact', () =>
        HttpResponse.json({ status: 404, error: 'Not Found', message: '차트를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.' }, { status: 404 }),
      ),
      ...chartListHandlers([createChartListItem()]),
    ]);
    await user.click(within(await screen.findByTestId('workspace-analytics-charts-12')).getByRole('button', { name: '지워진 차트 삭제' }));
    const dialog = await screen.findByRole('alertdialog');
    expect((await within(dialog).findByTestId('delete-not-owner')).textContent).toBe('이미 삭제되었거나 찾을 수 없는 항목입니다.');
    expect(within(dialog).getByRole('button', { name: '삭제' })).toBeDisabled();
  });

  it('관리자 — 차트 목록 오류는 빈 상태가 아니라 불러오기 실패로 보인다', async () => {
    await openWorkspace(<ChartListPage />, '/analytics/charts', [
      http.get(API + '/analytics/admin/charts', () => HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 })),
      ...chartListHandlers([createChartListItem()]),
    ]);
    // WD-1345: 실패 안내는 표 안 TableErrorRow(role=alert)로 옮겨 data-testid 가 없다 — 서버가 준 사유가 보인다
    const table = await screen.findByRole('table', { name: '워크스페이스 전체 차트' });
    expect(await within(table).findByRole('alert')).toHaveTextContent('서버 오류');
    expect(screen.queryByText('워크스페이스에 차트가 없습니다.')).not.toBeInTheDocument();
  });

  it('관리자 — 쿼리 검색은 이름·작성자로 거른다', async () => {
    const { user } = await openWorkspace(<QueryListPage />, '/analytics/queries', [
      http.get(API + '/analytics/admin/queries', () =>
        HttpResponse.json([
          createAdminItem({ id: 31, name: '매출 쿼리', ownerName: '홍길동' }),
          createAdminItem({ id: 32, name: '재고 쿼리', ownerName: '김철수' }),
        ]),
      ),
      ...queryListHandlers(),
    ]);
    await screen.findByTestId('workspace-analytics-queries-31');
    await user.type(screen.getByPlaceholderText('이름·작성자 검색...'), '김철수');
    await waitFor(() => expect(screen.queryByTestId('workspace-analytics-queries-31')).not.toBeInTheDocument());
    expect(screen.getByTestId('workspace-analytics-queries-32')).toBeInTheDocument();
  });

  // WD-1345: 목록 조회가 실패하면 고정 문장 두 줄만 보이고 「다시 시도」도 서버 사유도 없었다 — 「내 ○○」 탭(TableErrorRow)과 같게 맞춘다.
  it('관리자 — 대시보드 목록 조회가 500 이면 서버 사유와 「다시 시도」가 보이고, 누르면 다시 조회해 행이 나온다 (WD-1345)', async () => {
    let failing = true;
    let calls = 0;
    const { user } = await openWorkspace(<DashboardListPage />, '/analytics/dashboards', [
      http.get(API + '/analytics/admin/dashboards', () => {
        calls += 1;
        return failing
          ? HttpResponse.json({ status: 500, message: '요청을 처리하지 못했습니다' }, { status: 500 })
          : HttpResponse.json([createAdminItem({ id: 20, name: '복구된 대시보드' })]);
      }),
      ...dashboardListHandlers([createDashboardListItem()]),
    ]);
    const table = await screen.findByRole('table', { name: '워크스페이스 전체 대시보드' });
    // 서버가 준 사유가 표 안 role=alert 로 보이고, 빈 상태 문구는 없다
    await expectTableErrorAlert('요청을 처리하지 못했습니다', { action: '다시 시도' });
    expect(screen.queryByText('워크스페이스에 대시보드가 없습니다.')).not.toBeInTheDocument();

    // 다시 시도 → 서버가 회복된 뒤 다시 조회해 행이 나오고 실패 안내는 사라진다
    failing = false;
    const callsBeforeRetry = calls;
    await user.click(within(table).getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByTestId('workspace-analytics-dashboards-20')).toHaveTextContent('복구된 대시보드');
    expect(within(table).queryByRole('alert')).not.toBeInTheDocument();
    expect(calls).toBe(callsBeforeRetry + 1);
  });

  // WD-1345 리뷰 후속: 목록을 한 번도 받지 못한 채 오프라인이면 isLoading·isError 가 모두 false 라 「워크스페이스에 ○○이(가) 없습니다」로 오인됐다 —
  // 「내 ○○」 탭과 같이 연결 대기 안내를 보이고, 다시 연결되면 저절로 재조회해 행이 나온다.
  it('관리자 — 오프라인으로 처음 탭을 열면 빈 상태가 아니라 연결 대기 안내가 보이고, 다시 연결되면 행이 나온다 (WD-1345 리뷰 후속)', async () => {
    const { user } = renderAnalytics(<DashboardListPage />, {
      path: '/analytics/dashboards',
      permissions: ANALYTICS_ADMIN_PERMISSIONS,
      handlers: [
        http.get(API + '/analytics/admin/dashboards', () => HttpResponse.json([createAdminItem({ id: 21, name: '연결 뒤 대시보드' })])),
        ...dashboardListHandlers([createDashboardListItem()]),
      ],
    });
    // 권한 조회가 끝나 탭이 보인 뒤, 탭을 열기 직전에 오프라인으로 — 「워크스페이스 전체」 목록은 탭을 열 때 처음 조회한다
    const workspaceTab = await screen.findByRole('tab', { name: WORKSPACE_TAB });
    onlineManager.setOnline(false);
    await user.click(workspaceTab);

    const table = await screen.findByRole('table', { name: '워크스페이스 전체 대시보드' });
    expect(await within(table).findByText(/인터넷 연결이 없어 워크스페이스 대시보드 목록을 불러오지 못하고 있습니다/)).toBeInTheDocument();
    // 받은 목록이 없는데 정리할 것이 없다고 오인하게 하는 빈 상태·실패 안내는 없다
    expect(screen.queryByText('워크스페이스에 대시보드가 없습니다.')).not.toBeInTheDocument();
    expect(within(table).queryByRole('alert')).not.toBeInTheDocument();

    onlineManager.setOnline(true);
    expect(await screen.findByTestId('workspace-analytics-dashboards-21')).toHaveTextContent('연결 뒤 대시보드');
    expect(within(table).queryByText(/인터넷 연결이 없어/)).not.toBeInTheDocument();
  });

  it('관리자 — 실패 뒤 오프라인에서 「다시 시도」를 눌러도 빈 상태가 아니라 연결 대기 안내가 보이고, 다시 연결되면 행이 나온다 (WD-1345 리뷰 후속)', async () => {
    let failing = true;
    const { user } = await openWorkspace(<ChartListPage />, '/analytics/charts', [
      http.get(API + '/analytics/admin/charts', () =>
        failing
          ? HttpResponse.json({ status: 500, message: '요청을 처리하지 못했습니다' }, { status: 500 })
          : HttpResponse.json([createAdminItem({ id: 22, name: '연결 뒤 차트' })]),
      ),
      ...chartListHandlers([createChartListItem()]),
    ]);
    await expectTableErrorAlert('요청을 처리하지 못했습니다', { action: '다시 시도' });

    // 오프라인에서 재시도 — 재조회가 멈춘(paused) 동안 빈 상태로 바뀌지 않고 연결 대기 안내가 보인다
    const table = screen.getByRole('table', { name: '워크스페이스 전체 차트' });
    onlineManager.setOnline(false);
    await user.click(within(table).getByRole('button', { name: '다시 시도' }));
    expect(await within(table).findByText(/인터넷 연결이 없어 워크스페이스 차트 목록을 불러오지 못하고 있습니다/)).toBeInTheDocument();
    expect(screen.queryByText('워크스페이스에 차트가 없습니다.')).not.toBeInTheDocument();

    failing = false;
    onlineManager.setOnline(true);
    expect(await screen.findByTestId('workspace-analytics-charts-22')).toHaveTextContent('연결 뒤 차트');
  });

  // WD-1345: 서버가 계속 실패하면 「다시 시도」 뒤에도 같은 실패 안내(사유 + 버튼)가 다시 보여야 한다 — 눌러도 아무 반응이 없는 것처럼 보이면 안 된다.
  it('관리자 — 차트 목록 조회가 계속 500 이면 「다시 시도」 뒤에도 서버 사유와 버튼이 다시 보인다 (WD-1345)', async () => {
    let calls = 0;
    const { user } = await openWorkspace(<ChartListPage />, '/analytics/charts', [
      http.get(API + '/analytics/admin/charts', () => {
        calls += 1;
        return HttpResponse.json({ status: 500, message: '차트 목록을 처리하지 못했습니다' }, { status: 500 });
      }),
      ...chartListHandlers([createChartListItem()]),
    ]);
    const table = await screen.findByRole('table', { name: '워크스페이스 전체 차트' });
    await expectTableErrorAlert('차트 목록을 처리하지 못했습니다', { action: '다시 시도' });
    const callsBeforeRetry = calls;

    await user.click(within(table).getByRole('button', { name: '다시 시도' }));
    // 클릭이 실제로 다시 조회를 일으킨다
    await waitFor(() => expect(calls).toBeGreaterThan(callsBeforeRetry));
    // 계속 실패해도 같은 사유와 버튼이 다시 보인다 — 빈 상태 문구로 바뀌지 않는다
    await expectTableErrorAlert('차트 목록을 처리하지 못했습니다', { action: '다시 시도' });
    expect(screen.queryByText('워크스페이스에 차트가 없습니다.')).not.toBeInTheDocument();
  });

  // WD-1345: 403(권한 없음)은 다시 눌러도 같은 결과라 「다시 시도」 없이 권한 안내(role=status)만 보인다 — 쿼리 탭 기준.
  it('관리자 — 쿼리 목록 조회가 403 이면 권한 안내만 보이고 「다시 시도」 버튼은 없다 (WD-1345)', async () => {
    await openWorkspace(<QueryListPage />, '/analytics/queries', [
      http.get(API + '/analytics/admin/queries', () => HttpResponse.json({ status: 403, message: '접근 권한이 없습니다' }, { status: 403 })),
      ...queryListHandlers(),
    ]);
    const table = await screen.findByRole('table', { name: '워크스페이스 전체 쿼리' });
    // 권한 문제는 재시도로 풀리지 않는다 — 흐린 안내(role=status)만 보이고 오류 alert·버튼·빈 상태 문구는 없다
    await within(table).findByRole('status');
    expect(within(table).getByRole('status')).toHaveTextContent('워크스페이스 쿼리 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.');
    expect(within(table).getByRole('status')).toHaveAttribute('aria-live', 'polite');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(within(table).queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expect(screen.queryByText('워크스페이스에 저장된 쿼리가 없습니다.')).not.toBeInTheDocument();
  });

  // WD-1345: 400 같은 4xx 는 재시도해도 같은 응답이라 서버가 준 사유만 보이고 「다시 시도」는 없다 — 차트 탭 기준.
  it('관리자 — 차트 목록 조회가 400 이면 서버 사유만 보이고 「다시 시도」 버튼은 없다 (WD-1345)', async () => {
    await openWorkspace(<ChartListPage />, '/analytics/charts', [
      http.get(API + '/analytics/admin/charts', () => HttpResponse.json({ status: 400, message: '요청 형식이 올바르지 않습니다' }, { status: 400 })),
      ...chartListHandlers([createChartListItem()]),
    ]);
    const table = await screen.findByRole('table', { name: '워크스페이스 전체 차트' });
    // action 을 주지 않으면 셀 문구가 사유와 정확히 같아야 하므로 버튼이 없다는 것도 함께 확인된다
    await expectTableErrorAlert('요청 형식이 올바르지 않습니다');
    expect(within(table).queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expect(screen.queryByText('워크스페이스에 차트가 없습니다.')).not.toBeInTheDocument();
  });
});

// ───────────────────────────── 남이 공유한 항목은 읽기 전용 (WD-196) ─────────────────────────────

describe('대시보드 — 남이 공유한 대시보드는 보기 전용 (WD-196)', () => {
  /** 대시보드 상세 핸들러 — 위젯이 있으면 그 차트 메타·데이터도 준다(E2E setupDashboardEditorMocks 와 같은 응답) */
  function detailHandlers(dashboard: ReturnType<typeof createDashboard>) {
    const chart = createChart({ id: 1, name: '테스트 차트' });
    return [
      http.get(API + '/analytics/dashboards/' + dashboard.id, () => HttpResponse.json(dashboard)),
      http.get(API + '/analytics/charts/1', () => HttpResponse.json(chart)),
      http.get(API + '/analytics/charts/1/data', () =>
        HttpResponse.json({
          chart,
          queryResult: createQueryResult({ columns: ['name', 'value'], rows: [{ name: '항목 A', value: 100 }], totalRows: 1 }),
          exportAllowed: true,
        }),
      ),
      http.get(API + '/analytics/charts', () => HttpResponse.json(createPageResponse([]))),
    ];
  }

  function renderDetail(id: number, dashboard: ReturnType<typeof createDashboard>, extra: Parameters<typeof renderAnalytics>[1]['handlers'] = []) {
    return renderAnalytics(<DashboardEditorPage />, {
      path: '/analytics/dashboards/' + id,
      route: '/analytics/dashboards/:id',
      handlers: [...extra, ...detailHandlers(dashboard)],
    });
  }

  it('편집·차트 추가 버튼 없이 「보기 전용」 배지를 보이고, 새로고침·PDF·전체화면·링크 복사는 그대로다', async () => {
    const writes = trackWrites('/analytics/dashboards');
    const { user } = renderDetail(
      2,
      createDashboard({ id: 2, name: '공유 현황판', isShared: true, createdBy: OTHER_USER_ID, createdByName: OWNER_NAME, widgets: [createWidget()] }),
      [writes.handler],
    );
    expect(await screen.findByRole('heading', { name: '공유 현황판' })).toBeInTheDocument();
    // 위젯은 그대로 보인다(읽기)
    expect(await screen.findByText('테스트 차트', { exact: true })).toBeInTheDocument();
    // 편집 진입점이 없다
    expect(screen.queryByRole('button', { name: '편집' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '차트 추가' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '완료' })).not.toBeInTheDocument();
    // 읽기 전용 배지 + 누가 공유했는지(툴팁)
    const badge = screen.getByTestId('dashboard-readonly-badge');
    expect(badge.textContent).toBe('보기 전용');
    expect(badge).toHaveAttribute('title', OWNER_NAME + '님이 공유한 대시보드입니다. 작성자만 고칠 수 있습니다.');
    // 조회 성격 기능은 남는다 — 툴바 새로고침(위젯 카드에도 같은 이름의 버튼이 있어 첫 번째 = 툴바)
    const toolbarRefresh = screen.getAllByRole('button', { name: '새로고침' })[0];
    expect(toolbarRefresh).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'PDF로 내보내기' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '공유 링크 복사' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '전체화면' })).toBeInTheDocument();

    // 새로고침을 눌러도 수정 요청은 나가지 않는다
    await user.click(toolbarRefresh);
    await expectNoRequest(writes.calls);
    expect(writes.calls).toEqual([]);
  });

  it('위젯이 없는 남의 대시보드는 「편집」을 권하지 않는다', async () => {
    renderDetail(2, createDashboard({ id: 2, name: '빈 공유 현황판', isShared: true, widgets: [], createdBy: OTHER_USER_ID, createdByName: OWNER_NAME }));
    expect(await screen.findByText('위젯이 없습니다.')).toBeInTheDocument();
    expect(screen.getByText('작성자가 아직 차트를 추가하지 않았습니다.')).toBeInTheDocument();
    expect(screen.queryByText('편집 모드에서 차트를 추가하세요.')).not.toBeInTheDocument();
    expect(screen.queryByText('「편집」을 눌러 차트를 추가하세요.')).not.toBeInTheDocument();
    expect(screen.queryByText('「차트 추가」로 차트를 넣어 보세요.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '편집' })).not.toBeInTheDocument();
  });

  it('내 대시보드는 지금처럼 편집할 수 있다(양성 대조)', async () => {
    const { user } = renderDetail(1, createDashboard({ id: 1, name: '내 현황판', createdBy: 1, widgets: [] }));
    expect(await screen.findByRole('heading', { name: '내 현황판' })).toBeInTheDocument();
    expect(screen.queryByTestId('dashboard-readonly-badge')).not.toBeInTheDocument();
    await user.click(within(screen.getByTestId('dashboard-toolbar')).getByRole('button', { name: '편집' }));
    expect(await screen.findByRole('button', { name: '차트 추가' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '완료' })).toBeInTheDocument();
  });

  it('없는 대시보드 주소는 화면 안 안내만 보이고 토스트는 겹쳐 띄우지 않는다', async () => {
    // 서버(WD-196)는 없는 대시보드·남의 비공개 대시보드를 같은 한국어 404 로 답한다.
    // WD-240: 서버 문구에서 번호를 뺐다. WD-581: 화면 안 안내와 같은 내용이라 진입 404 의 토스트는 띄우지 않는다.
    renderAnalytics(<DashboardEditorPage />, {
      path: '/analytics/dashboards/999',
      route: '/analytics/dashboards/:id',
      handlers: [
        http.get(API + '/analytics/dashboards/999', () =>
          HttpResponse.json({ status: 404, error: 'Not Found', message: '대시보드를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.' }, { status: 404 }),
        ),
      ],
    });
    expect(await screen.findByText('대시보드를 찾을 수 없습니다.', { exact: true })).toBeInTheDocument();
    await expectNoToast();
    expect(screen.queryByText(/찾을 수 없습니다: 999/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Dashboard not found/)).not.toBeInTheDocument();
  });
});

describe('차트 빌더 — 남이 공유한 차트는 저장할 수 없다 (WD-196)', () => {
  it('저장 버튼 대신 안내를 보이고, 설정을 바꿔도 「미저장 변경사항」·이탈 경고가 뜨지 않는다', async () => {
    const writes = trackWrites('/analytics/charts');
    const chart = createChart({ id: 2, name: '공유 차트', isShared: true, createdBy: OTHER_USER_ID, createdByName: OWNER_NAME });
    const { user, location } = renderAnalytics(chartBuilderRoutes(ChartBuilderPage), {
      path: '/analytics/charts/2',
      handlers: [writes.handler, ...chartBuilderHandlers({ chart })],
    });
    expect(await screen.findByRole('heading', { name: '공유 차트' })).toBeInTheDocument();

    expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument();
    expect(screen.getByTestId('chart-shared-readonly').textContent).toBe(
      OWNER_NAME + '님이 공유한 차트입니다 — 설정을 바꿔 볼 수는 있지만 저장·이름 변경은 작성자만 할 수 있습니다.',
    );
    // 남의 공유 차트를 내 대시보드에 넣는 것은 허용된다(WD-195)
    await waitFor(() => expect(screen.getByRole('button', { name: '대시보드에 추가' })).toBeEnabled());

    // 설정을 바꿔 보는 것은 되지만 저장할 수 없으니 미저장 경고는 없다 — 바로 목록으로 나간다
    await user.click(screen.getByRole('button', { name: '선 차트' }));
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await waitFor(() => expect(location()).toBe('/analytics/charts'));
    // location() 은 렌더 전에 바뀐다(WD-1659) — 새 화면(차트 목록 자리표시)을 먼저 기다린 뒤 부재를 본다 (WD-1663)
    expect(await screen.findByText('차트 목록 화면')).toBeInTheDocument();
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();
    expect(writes.calls).toEqual([]);
  });

  it('「대시보드에 추가」 창은 내 대시보드만 고르게 한다 — 남의 공유 대시보드는 목록에 없다', async () => {
    // 목록 API 는 내 것 + 남이 공유한 것을 함께 준다(보기용) — 위젯은 작성자만 넣을 수 있으므로 창에서는 걸러야 한다
    const { user } = renderAnalytics(chartBuilderRoutes(ChartBuilderPage), {
      path: '/analytics/charts/1',
      handlers: [
        http.get(API + '/analytics/dashboards', () =>
          HttpResponse.json(
            createPageResponse([
              createDashboardListItem({ id: 10, name: '내 대시보드' }),
              createDashboardListItem({ id: 20, name: '남의 공유 대시보드', isShared: true, createdBy: OTHER_USER_ID }),
            ]),
          ),
        ),
        ...chartBuilderHandlers({ chart: createChart({ id: 1 }) }),
      ],
    });
    await user.click(await screen.findByRole('button', { name: '대시보드에 추가' }));
    const dialog = await screen.findByRole('dialog', { name: '대시보드에 추가' });
    expect(await within(dialog).findByRole('button', { name: /내 대시보드/ })).toBeInTheDocument();
    expect(within(dialog).queryByText('남의 공유 대시보드')).not.toBeInTheDocument();
  });

  it('설정이 잠긴 공유 차트의 안내는 설정을 바꿔 볼 수 있다고 말하지 않는다 (WD-1952)', async () => {
    const chart = createChart({ id: 2, name: '공유 차트', isShared: true, createdBy: OTHER_USER_ID, createdByName: OWNER_NAME, config: null, configWithheld: true });
    renderAnalytics(chartBuilderRoutes(ChartBuilderPage), {
      path: '/analytics/charts/2',
      handlers: chartBuilderHandlers({ chart }),
    });
    expect(await screen.findByTestId('chart-config-withheld')).toHaveTextContent('설정 잠김');
    expect(screen.getByTestId('chart-shared-readonly').textContent).toBe(
      OWNER_NAME + '님이 공유한 차트입니다 — 저장·이름 변경은 작성자만 할 수 있습니다.',
    );
  });

  it('작성자가 연 잠긴 차트에는 공유 안내가 없다 (WD-1952)', async () => {
    const chart = createChart({ id: 1, name: '내 잠긴 차트', isShared: true, config: null, configWithheld: true });
    renderAnalytics(chartBuilderRoutes(ChartBuilderPage), {
      path: '/analytics/charts/1',
      handlers: chartBuilderHandlers({ chart }),
    });
    await screen.findByTestId('chart-config-withheld');
    expect(screen.queryByTestId('chart-shared-readonly')).not.toBeInTheDocument();
  });

  it('내 차트는 지금처럼 저장 버튼이 있고 안내가 없다(양성 대조)', async () => {
    renderAnalytics(chartBuilderRoutes(ChartBuilderPage), {
      path: '/analytics/charts/1',
      handlers: chartBuilderHandlers({ chart: createChart({ id: 1, name: '테스트 차트' }) }),
    });
    expect(await screen.findByRole('heading', { name: '테스트 차트' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '저장' })).toBeInTheDocument();
    expect(screen.queryByTestId('chart-shared-readonly')).not.toBeInTheDocument();
  });
});

describe('쿼리 편집기 — 남이 공유한 쿼리는 복제해서 고친다 (WD-196)', () => {
  /** 상세·새 쿼리 라우트 — 복제 뒤 이동한 사본(id 31)도 같은 화면이다 */
  function EditorRoutes() {
    return (
      <Routes>
        <Route path="/analytics/queries/:id" element={<QueryEditorPage />} />
      </Routes>
    );
  }
  const SHARED_SQL = 'SELECT 1 AS shared';
  const sharedQuery = () =>
    createSavedQuery({ id: 3, name: '공유 쿼리', sqlText: SHARED_SQL, isShared: true, createdBy: OTHER_USER_ID, createdByName: OWNER_NAME });

  it('저장 버튼 대신 안내를 보이고, 실행은 그대로 된다', async () => {
    const writes = trackWrites('/analytics/queries');
    const exec = captureRequests('POST', '/analytics/queries/execute', () => createQueryResult());
    const { user } = renderAnalytics(<EditorRoutes />, {
      path: '/analytics/queries/3',
      handlers: [writes.handler, exec.handler, ...queryEditorHandlers({ query: sharedQuery() })],
    });
    expect(await screen.findByRole('heading', { name: '공유 쿼리' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '저장' })).not.toBeInTheDocument();
    expect(screen.getByTestId('query-shared-readonly')).toHaveTextContent(
      OWNER_NAME + '님이 공유한 쿼리입니다 — 실행해 볼 수 있고, 고치려면 복제해서 내 쿼리로 만드세요.',
    );

    // SQL 을 고쳐 실행해 볼 수 있다 — 저장할 수 없으니 미저장 표시는 없다
    await editEditorSql({ append: ' + 1' });
    expect(screen.queryByText('미저장 변경사항')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '실행' }));
    await waitFor(() => expect(exec.calls).toHaveLength(1));
    expect(exec.calls[0].body).toMatchObject({ sql: 'SELECT 1 AS shared + 1' });
    expect(writes.calls).toEqual([]);
  });

  it('「복제」를 누르면 서버 복제 후 내 사본 편집기로 옮겨 저장할 수 있다', async () => {
    const copy = createSavedQuery({ id: 31, name: '공유 쿼리 (복사본)', sqlText: SHARED_SQL, isShared: false });
    const clone = captureRequests('POST', '/analytics/queries/3/clone', () => copy);
    const { user, location } = renderAnalytics(<EditorRoutes />, {
      path: '/analytics/queries/3',
      handlers: [clone.handler, http.get(API + '/analytics/queries/31', () => HttpResponse.json(copy)), ...queryEditorHandlers({ query: sharedQuery() })],
    });
    await screen.findByRole('heading', { name: '공유 쿼리' });
    await user.click(within(screen.getByTestId('query-shared-readonly')).getByRole('button', { name: '복제' }));

    await waitFor(() => expect(clone.calls).toHaveLength(1));
    await waitFor(() => expect(location()).toBe('/analytics/queries/31'));
    expect(await findToast('복사본을 만들었습니다: 공유 쿼리 (복사본)')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: '공유 쿼리 (복사본)' })).toBeInTheDocument();
    // 사본은 내 것 — 안내가 사라지고 저장 버튼이 돌아온다
    expect(screen.queryByTestId('query-shared-readonly')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '저장' })).toBeInTheDocument();
  });

  it('내 쿼리는 지금처럼 저장 버튼이 있고 안내가 없다(양성 대조)', async () => {
    renderAnalytics(<EditorRoutes />, {
      path: '/analytics/queries/1',
      handlers: queryEditorHandlers({ query: createSavedQuery({ id: 1, name: '테스트 쿼리' }) }),
    });
    expect(await screen.findByRole('heading', { name: '테스트 쿼리' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '저장' })).toBeInTheDocument();
    expect(screen.queryByTestId('query-shared-readonly')).not.toBeInTheDocument();
  });
});

describe('목록 — 남의 공유 항목 줄에는 편집·삭제가 없다 (WD-196)', () => {
  it('차트 목록: 남의 줄은 편집·삭제가 없고 내 줄은 있다', async () => {
    renderAnalytics(<ChartListPage />, {
      path: '/analytics/charts',
      handlers: chartListHandlers([
        createChartListItem({ id: 1, name: '내 차트' }),
        createChartListItem({ id: 2, name: '남의 차트', isShared: true, createdBy: OTHER_USER_ID }),
      ]),
    });
    const mine = await screen.findByRole('row', { name: /내 차트/ });
    const others = screen.getByRole('row', { name: /남의 차트/ });
    // 행 버튼 이름은 「<이름> 편집·삭제」(WD-1647·WD-1639)라 끝 낱말로 찾는다
    for (const name of [/ 편집$/, / 삭제$/]) {
      expect(within(mine).getAllByRole('button', { name })).toHaveLength(1);
      expect(within(others).queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });

  it('쿼리 목록: 남의 줄은 실행만 있고 편집·삭제가 없다', async () => {
    renderAnalytics(<QueryListPage />, {
      path: '/analytics/queries',
      handlers: queryListHandlers([
        createSavedQueryListItem({ id: 1, name: '내 쿼리' }),
        createSavedQueryListItem({ id: 2, name: '남의 쿼리', isShared: true, createdBy: OTHER_USER_ID }),
      ]),
    });
    const mine = await screen.findByRole('row', { name: /내 쿼리/ });
    const others = screen.getByRole('row', { name: /남의 쿼리/ });
    // 행 버튼 이름은 「<이름> 실행·편집·삭제」(WD-1647·WD-1639)라 끝 낱말로 찾는다
    expect(within(others).getAllByRole('button', { name: / 실행$/ })).toHaveLength(1);
    for (const name of [/ 편집$/, / 삭제$/]) {
      expect(within(mine).getAllByRole('button', { name })).toHaveLength(1);
      expect(within(others).queryByRole('button', { name })).not.toBeInTheDocument();
    }
  });
});
