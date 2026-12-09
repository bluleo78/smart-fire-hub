import type { Page } from '@playwright/test';

import type { AnalyticsAdminItem } from '../../../src/types/analytics';
import { createDeleteImpact } from '../../factories/analytics.factory';
import { setupChartListMocks, setupDashboardListMocks, setupQueryListMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { holdApi } from '../../fixtures/hold-api';
import { expectTableErrorAlert } from '../../fixtures/table-error-alert';

/**
 * 워크스페이스 분석 자산 관리 E2E (WD-199).
 *
 * 대시보드·차트·저장 쿼리의 수정·삭제는 작성자 한정이라, 작성자가 정지·제거되면 그가 공유한 자산을 아무도(관리자도) 정리할 수 없었다.
 * analytics:admin 이 있으면 세 목록 화면의 「워크스페이스 전체」 보기에서 남의 자산을 최소 정보로 보고 공유 해제·삭제만 할 수 있다
 * (WD-192 스마트 작업 「워크스페이스 전체」와 같은 방식). 권한이 없으면 탭 자체가 없다.
 */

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

/** 관리자 권한(analytics:admin) — 실제 ADMIN 처럼 읽기·쓰기도 함께 준다 */
async function mockAdminPermissions(page: Page) {
  await mockApi(page, 'GET', '/api/v1/auth/me/permissions', ['analytics:read', 'analytics:write', 'analytics:admin']);
}

/** 관리자 목록 API 호출 수를 센다 — 권한 없는 사용자 화면에서는 0이어야 한다 */
function countAdminCalls(page: Page) {
  const calls: string[] = [];
  page.on('request', (req) => {
    if (new URL(req.url()).pathname.startsWith('/api/v1/analytics/admin/')) calls.push(req.url());
  });
  return calls;
}

test.describe('분석 자산 「워크스페이스 전체」 보기 (WD-199)', () => {
  test('권한 없는 사용자 — 세 목록 모두 「워크스페이스 전체」 탭이 없고 관리자 API 를 부르지 않는다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/auth/me/permissions', ['analytics:read', 'analytics:write']);
    await setupChartListMocks(page, 1);
    await setupDashboardListMocks(page, 1);
    await setupQueryListMocks(page, 1);
    const calls = countAdminCalls(page);

    for (const [path, mineTab] of [
      ['/analytics/charts', '내 차트'],
      ['/analytics/dashboards', '내 대시보드'],
      ['/analytics/queries', '내 쿼리'],
    ] as const) {
      await page.goto(path);
      await expect(page.getByRole('tab', { name: mineTab })).toBeVisible();
      await expect(page.getByRole('tab', { name: '공유됨' })).toBeVisible();
      await expect(page.getByRole('tab', { name: '워크스페이스 전체' })).toHaveCount(0);
    }
    expect(calls).toHaveLength(0);
  });

  // WD-1255: 「워크스페이스 전체」 표의 작업 열 머리글이 비어 있어 스크린리더가 열 이름을 읽지 못했다 — 이 표의 thead 에 sr-only 이름 「작업」이 정확히 하나 있어야 한다.
  test('워크스페이스 전체 표 작업 열 머리글이 스크린리더 이름을 가진다 (WD-1255)', async ({ authenticatedPage: page }) => {
    await setupChartListMocks(page, 1);
    await mockAdminPermissions(page);
    await mockApi(page, 'GET', '/api/v1/analytics/admin/charts', [
      createAdminItem({ id: 10, name: '남의 차트', ownerName: '홍길동', isShared: true }),
    ]);

    await page.goto('/analytics/charts');
    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();

    const table = page.getByRole('table', { name: '워크스페이스 전체 차트' });
    await expect(table.locator('thead').getByRole('columnheader', { name: '작업', exact: true })).toHaveCount(1);
  });

  test('관리자 차트 — 작성자·공유 여부와 함께 보이고 공유 해제·삭제가 관리자 API 로 간다', { tag: '@smoke' }, async ({
    authenticatedPage: page,
  }) => {
    await setupChartListMocks(page, 1);
    await mockAdminPermissions(page);
    const listCapture = await mockApi(
      page,
      'GET',
      '/api/v1/analytics/admin/charts',
      [
        createAdminItem({ id: 10, name: '정지된 사람 공유 차트', ownerName: '홍길동', ownerActive: false, isShared: true }),
        createAdminItem({ id: 11, name: '비공개 차트', ownerName: '김철수', isShared: false }),
      ],
      { capture: true },
    );
    const unshareCapture = await mockApi(page, 'POST', '/api/v1/analytics/admin/charts/10/unshare', {}, { capture: true });
    const impactCapture = await mockApi(
      page,
      'GET',
      '/api/v1/analytics/admin/charts/11/delete-impact',
      createDeleteImpact({ widgetCount: 2, hiddenDashboardCount: 2 }),
      { capture: true },
    );
    const deleteCapture = await mockApi(page, 'DELETE', '/api/v1/analytics/admin/charts/11', {}, { capture: true });

    await page.goto('/analytics/charts');
    // 기본은 내 차트
    await expect(page.getByRole('table', { name: '차트 목록' })).toBeVisible();

    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();
    await listCapture.waitForRequest();
    const table = page.getByRole('table', { name: '워크스페이스 전체 차트' });
    for (const header of ['이름', '작성자', '공유', '수정일']) {
      await expect(table.getByRole('columnheader', { name: header, exact: true })).toBeVisible();
    }
    // 작성자 목록 표(차트 목록)는 이 보기에서 그리지 않는다
    await expect(page.getByRole('table', { name: '차트 목록' })).toHaveCount(0);

    const row10 = page.getByTestId('workspace-analytics-charts-10');
    await expect(row10).toContainText('정지된 사람 공유 차트');
    await expect(row10).toContainText('홍길동');
    await expect(row10).toContainText('비활성 작성자');
    await expect(row10).toContainText('공유');
    const row11 = page.getByTestId('workspace-analytics-charts-11');
    await expect(row11).toContainText('김철수');
    await expect(row11).toContainText('비공개');
    await expect(row11).not.toContainText('비활성 작성자');

    // 행 동작은 공유 해제·삭제뿐 — 비공개 항목에는 공유 해제가 없다. 편집·보기 버튼도 없다
    await expect(row10.getByRole('button')).toHaveText(['공유 해제', '삭제']);
    await expect(row11.getByRole('button')).toHaveText(['삭제']);

    // 행을 눌러도 상세(남의 비공개 → 404)로 가지 않는다
    await row10.getByText('정지된 사람 공유 차트').click();
    await expect(page).toHaveURL(/\/analytics\/charts$/);

    // 공유 해제 — 확인 창(브라우저 confirm 아님)을 거친다
    await row10.getByRole('button', { name: '정지된 사람 공유 차트 공유 해제' }).click();
    const unshareDialog = page.getByRole('alertdialog');
    await expect(unshareDialog).toContainText('차트 공유 해제');
    await expect(unshareDialog).toContainText('작성자: 홍길동');
    await unshareDialog.getByRole('button', { name: '공유 해제' }).click();
    await unshareCapture.waitForRequest();
    await expect(page.getByText('차트 "정지된 사람 공유 차트"의 공유를 해제했습니다.')).toBeVisible();

    // 삭제 — 관리자 영향 범위 API 로 함께 사라지는 위젯을 보이고, 작성자를 함께 보여 오삭제를 막는다
    await row11.getByRole('button', { name: '비공개 차트 삭제' }).click();
    const deleteDialog = page.getByRole('alertdialog');
    await impactCapture.waitForRequest();
    await expect(deleteDialog).toContainText('작성자: 김철수');
    await expect(deleteDialog.getByTestId('delete-impact')).toContainText('2개');
    await deleteDialog.getByRole('button', { name: '삭제' }).click();
    await deleteCapture.waitForRequest();
    await expect(page.getByText('차트 "비공개 차트"가 삭제되었습니다.')).toBeVisible();
  });

  test('관리자 대시보드 — 일반 삭제 확인 창으로 관리자 삭제 API 를 부른다', async ({ authenticatedPage: page }) => {
    await setupDashboardListMocks(page, 1);
    await mockAdminPermissions(page);
    await mockApi(page, 'GET', '/api/v1/analytics/admin/dashboards', [
      createAdminItem({ id: 20, name: '정지된 사람 대시보드', ownerActive: false }),
    ]);
    const unshareCapture = await mockApi(page, 'POST', '/api/v1/analytics/admin/dashboards/20/unshare', {}, { capture: true });
    const deleteCapture = await mockApi(page, 'DELETE', '/api/v1/analytics/admin/dashboards/20', {}, { capture: true });

    await page.goto('/analytics/dashboards');
    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();
    const row = page.getByTestId('workspace-analytics-dashboards-20');
    await expect(row).toContainText('비활성 작성자');

    await row.getByRole('button', { name: '정지된 사람 대시보드 공유 해제' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '공유 해제' }).click();
    await unshareCapture.waitForRequest();
    await expect(page.getByText('대시보드 "정지된 사람 대시보드"의 공유를 해제했습니다.')).toBeVisible();

    await row.getByRole('button', { name: '정지된 사람 대시보드 삭제' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toContainText('대시보드 삭제');
    await expect(dialog).toContainText('작성자: 홍길동');
    await dialog.getByRole('button', { name: '삭제' }).click();
    await deleteCapture.waitForRequest();
    await expect(page.getByText('대시보드 "정지된 사람 대시보드"가 삭제되었습니다.')).toBeVisible();
  });

  test('관리자 쿼리 — 함께 삭제되는 남의 차트는 개수만 보이고, 삭제 실패는 한국어 토스트로 보인다', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryListMocks(page, 1);
    await mockAdminPermissions(page);
    await mockApi(page, 'GET', '/api/v1/analytics/admin/queries', [
      createAdminItem({ id: 30, name: '정지된 사람 쿼리', isShared: true }),
    ]);
    // 작성자 경로의 영향 조회는 소유자 관문(404) — 관리자 창이 이것을 부르면 「본인이 만든 항목만」으로 막힌다
    const ownerImpactCalls: string[] = [];
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/v1/analytics/queries/30/delete-impact') ownerImpactCalls.push(req.url());
    });
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/admin/queries/30/delete-impact',
      createDeleteImpact({ charts: [{ id: 1, name: '공유된 차트' }], hiddenChartCount: 2, widgetCount: 3, hiddenDashboardCount: 1 }),
    );
    await mockApi(
      page,
      'DELETE',
      '/api/v1/analytics/admin/queries/30',
      { status: 500, error: 'Internal Server Error', message: '일시적인 오류가 발생했습니다' },
      { status: 500 },
    );

    await page.goto('/analytics/queries');
    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();
    const row = page.getByTestId('workspace-analytics-queries-30');
    await row.getByRole('button', { name: '정지된 사람 쿼리 삭제' }).click();
    const dialog = page.getByRole('alertdialog');
    const impact = dialog.getByTestId('delete-impact');
    await expect(impact).toContainText('이 쿼리로 만든 차트 3개');
    await expect(impact).toContainText('공유된 차트');
    await expect(impact).toContainText('볼 수 없는 차트 2개');
    expect(ownerImpactCalls).toHaveLength(0);

    await dialog.getByRole('button', { name: '삭제' }).click();
    await expect(page.getByText('일시적인 오류가 발생했습니다').first()).toBeVisible();
    // 실패해도 목록 행은 그대로 남는다
    await expect(row).toBeVisible();
  });

  test('관리자 — 이미 지워진 항목의 삭제 창은 확인 버튼을 막고 안내한다', async ({ authenticatedPage: page }) => {
    await setupChartListMocks(page, 1);
    await mockAdminPermissions(page);
    await mockApi(page, 'GET', '/api/v1/analytics/admin/charts', [createAdminItem({ id: 12, name: '지워진 차트' })]);
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/admin/charts/12/delete-impact',
      { status: 404, error: 'Not Found', message: '차트를 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.' },
      { status: 404 },
    );

    await page.goto('/analytics/charts');
    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();
    await page.getByTestId('workspace-analytics-charts-12').getByRole('button', { name: '지워진 차트 삭제' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByTestId('delete-not-owner')).toHaveText('이미 삭제되었거나 찾을 수 없는 항목입니다.');
    await expect(dialog.getByRole('button', { name: '삭제' })).toBeDisabled();
  });

  test('관리자 — 목록 오류는 빈 상태가 아니라 불러오기 실패로 보이고, 검색은 이름·작성자로 거른다', async ({
    authenticatedPage: page,
  }) => {
    await setupChartListMocks(page, 1);
    await mockAdminPermissions(page);
    await mockApi(page, 'GET', '/api/v1/analytics/admin/queries', [
      createAdminItem({ id: 31, name: '매출 쿼리', ownerName: '홍길동' }),
      createAdminItem({ id: 32, name: '재고 쿼리', ownerName: '김철수' }),
    ]);
    await setupQueryListMocks(page, 1);
    await mockApi(page, 'GET', '/api/v1/analytics/admin/charts', { status: 500, message: '서버 오류' }, { status: 500 });

    await page.goto('/analytics/charts');
    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();
    // WD-1345: 실패 안내는 표 안 TableErrorRow(role=alert)로 옮겨 data-testid 가 없다 — 서버가 준 사유가 보인다
    await expect(page.getByRole('table', { name: '워크스페이스 전체 차트' }).getByRole('alert')).toContainText('서버 오류');
    await expect(page.getByText('워크스페이스에 차트가 없습니다.')).toHaveCount(0);

    await page.goto('/analytics/queries');
    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();
    await page.getByPlaceholder('이름·작성자 검색...').fill('김철수');
    await expect(page.getByTestId('workspace-analytics-queries-32')).toBeVisible();
    await expect(page.getByTestId('workspace-analytics-queries-31')).toHaveCount(0);
  });

  // WD-1345: 목록 조회가 실패하면 고정 문장 두 줄만 보이고 「다시 시도」도 서버 사유도 없었다 — 「내 ○○」 탭(TableErrorRow)과 같게 맞춘다.
  test('관리자 — 대시보드 목록 조회가 500 이면 서버 사유와 「다시 시도」가 보이고, 누르면 다시 조회해 행이 나온다 (WD-1345)', async ({
    authenticatedPage: page,
  }) => {
    await setupDashboardListMocks(page, 1);
    await mockAdminPermissions(page);
    // 쿼리가 5xx 를 한 번 자동으로 다시 시도하므로 요청 횟수가 아니라 플래그로 응답을 바꾼다 —
    // 사용자가 「다시 시도」를 누르기 전까지는 계속 500, 누른 뒤부터 성공
    let failing = true;
    let calls = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/admin/dashboards',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        calls += 1;
        if (failing) {
          return route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ status: 500, message: '요청을 처리하지 못했습니다' }),
          });
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([createAdminItem({ id: 20, name: '복구된 대시보드' })]),
        });
      },
    );

    await page.goto('/analytics/dashboards');
    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();

    // 서버가 준 사유가 표 안 role=alert 로 보이고, 빈 상태 문구는 없다
    const table = page.getByRole('table', { name: '워크스페이스 전체 대시보드' });
    await expectTableErrorAlert(page, '요청을 처리하지 못했습니다', { action: '다시 시도' });
    await expect(page.getByText('워크스페이스에 대시보드가 없습니다.')).toHaveCount(0);

    // 다시 시도 → 서버가 회복된 뒤 다시 조회해 행이 나오고 실패 안내는 사라진다
    failing = false;
    const callsBeforeRetry = calls;
    await table.getByRole('button', { name: '다시 시도' }).click();
    await expect(page.getByTestId('workspace-analytics-dashboards-20')).toContainText('복구된 대시보드');
    await expect(table.getByRole('alert')).toHaveCount(0);
    expect(calls).toBe(callsBeforeRetry + 1);
  });

  // WD-1345 리뷰 후속: 목록을 한 번도 받지 못한 채 오프라인이면 isLoading·isError 가 모두 false 라 「워크스페이스에 ○○이(가) 없습니다」로 오인됐다 —
  // 「내 ○○」 탭과 같이 연결 대기 안내를 보이고, 다시 연결되면 저절로 재조회해 행이 나온다.
  test('관리자 — 오프라인으로 처음 탭을 열면 빈 상태가 아니라 연결 대기 안내가 보이고, 다시 연결되면 행이 나온다 (WD-1345 리뷰 후속)', async ({
    authenticatedPage: page,
    context,
  }) => {
    await setupDashboardListMocks(page, 1);
    await mockAdminPermissions(page);
    await mockApi(page, 'GET', '/api/v1/analytics/admin/dashboards', [createAdminItem({ id: 21, name: '연결 뒤 대시보드' })]);

    await page.goto('/analytics/dashboards');
    // 권한 조회가 끝나 탭이 보인 뒤, 탭을 열기 직전에 오프라인으로 — 「워크스페이스 전체」 목록은 탭을 열 때 처음 조회한다
    const workspaceTab = page.getByRole('tab', { name: '워크스페이스 전체' });
    await expect(workspaceTab).toBeVisible();
    await context.setOffline(true);
    await workspaceTab.click();

    const table = page.getByRole('table', { name: '워크스페이스 전체 대시보드' });
    await expect(table.getByText(/인터넷 연결이 없어 워크스페이스 대시보드 목록을 불러오지 못하고 있습니다/)).toBeVisible();
    // 받은 목록이 없는데 정리할 것이 없다고 오인하게 하는 빈 상태·실패 안내는 없다
    await expect(page.getByText('워크스페이스에 대시보드가 없습니다.')).toHaveCount(0);
    await expect(table.getByRole('alert')).toHaveCount(0);

    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByTestId('workspace-analytics-dashboards-21')).toContainText('연결 뒤 대시보드', { timeout: 15_000 });
    await expect(table.getByText(/인터넷 연결이 없어/)).toHaveCount(0);
  });

  test('관리자 — 실패 뒤 오프라인에서 「다시 시도」를 눌러도 빈 상태가 아니라 연결 대기 안내가 보이고, 다시 연결되면 행이 나온다 (WD-1345 리뷰 후속)', async ({
    authenticatedPage: page,
    context,
  }) => {
    await setupChartListMocks(page, 1);
    await mockAdminPermissions(page);
    let failing = true;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/admin/charts',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        if (failing) {
          return route.fulfill({
            status: 500,
            contentType: 'application/json',
            body: JSON.stringify({ status: 500, message: '요청을 처리하지 못했습니다' }),
          });
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([createAdminItem({ id: 22, name: '연결 뒤 차트' })]),
        });
      },
    );

    await page.goto('/analytics/charts');
    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();
    await expectTableErrorAlert(page, '요청을 처리하지 못했습니다', { action: '다시 시도' });

    // 오프라인에서 재시도 — 재조회가 멈춘(paused) 동안 빈 상태로 바뀌지 않고 연결 대기 안내가 보인다
    const table = page.getByRole('table', { name: '워크스페이스 전체 차트' });
    await context.setOffline(true);
    await table.getByRole('button', { name: '다시 시도' }).click();
    await expect(table.getByText(/인터넷 연결이 없어 워크스페이스 차트 목록을 불러오지 못하고 있습니다/)).toBeVisible();
    await expect(page.getByText('워크스페이스에 차트가 없습니다.')).toHaveCount(0);

    failing = false;
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(page.getByTestId('workspace-analytics-charts-22')).toContainText('연결 뒤 차트', { timeout: 15_000 });
  });

  // WD-1345: 서버가 계속 실패하면 「다시 시도」 뒤에도 같은 실패 안내(사유 + 버튼)가 다시 보여야 한다 — 눌러도 아무 반응이 없는 것처럼 보이면 안 된다.
  test('관리자 — 차트 목록 조회가 계속 500 이면 「다시 시도」 뒤에도 서버 사유와 버튼이 다시 보인다 (WD-1345)', async ({
    authenticatedPage: page,
  }) => {
    await setupChartListMocks(page, 1);
    await mockAdminPermissions(page);
    // 5xx 는 쿼리가 한 번 자동으로 다시 시도하므로 요청 수는 정확한 값이 아니라 「늘었는가」로 본다
    let calls = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/admin/charts',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        calls += 1;
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ status: 500, message: '차트 목록을 처리하지 못했습니다' }),
        });
      },
    );

    await page.goto('/analytics/charts');
    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();

    const table = page.getByRole('table', { name: '워크스페이스 전체 차트' });
    await expectTableErrorAlert(page, '차트 목록을 처리하지 못했습니다', { action: '다시 시도' });
    const retryButton = table.getByRole('button', { name: '다시 시도' });

    // 실패 안내는 쿼리의 자동 재시도가 끝난 뒤에야 그려지므로 이 시점의 요청 수는 이미 안정돼 있다 — 기준으로 삼는다
    const callsBeforeRetry = calls;

    await retryButton.click();
    // 클릭이 실제로 다시 조회를 일으킨다
    await expect.poll(() => calls).toBeGreaterThan(callsBeforeRetry);
    // 계속 실패해도 같은 사유와 버튼이 다시 보인다 — 빈 상태 문구로 바뀌지 않는다
    await expectTableErrorAlert(page, '차트 목록을 처리하지 못했습니다', { action: '다시 시도' });
    await expect(page.getByText('워크스페이스에 차트가 없습니다.')).toHaveCount(0);
  });

  // WD-1345: 403(권한 없음)은 다시 눌러도 같은 결과라 「다시 시도」 없이 권한 안내(role=status)만 보인다 — 쿼리 탭 기준.
  test('관리자 — 쿼리 목록 조회가 403 이면 권한 안내만 보이고 「다시 시도」 버튼은 없다 (WD-1345)', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryListMocks(page, 1);
    await mockAdminPermissions(page);
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/admin/queries',
      { status: 403, message: '접근 권한이 없습니다' },
      { status: 403 },
    );

    await page.goto('/analytics/queries');
    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();

    const table = page.getByRole('table', { name: '워크스페이스 전체 쿼리' });
    // 권한 문제는 재시도로 풀리지 않는다 — 흐린 안내(role=status)만 보이고 오류 alert·버튼·빈 상태 문구는 없다
    await expectTableErrorAlert(page, '워크스페이스 쿼리 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.', {
      tone: 'muted',
    });
    await expect(table.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
    await expect(page.getByText('워크스페이스에 저장된 쿼리가 없습니다.')).toHaveCount(0);
  });

  // WD-1345: 400 같은 4xx 는 재시도해도 같은 응답이라 서버가 준 사유만 보이고 「다시 시도」는 없다 — 차트 탭 기준.
  test('관리자 — 차트 목록 조회가 400 이면 서버 사유만 보이고 「다시 시도」 버튼은 없다 (WD-1345)', async ({
    authenticatedPage: page,
  }) => {
    await setupChartListMocks(page, 1);
    await mockAdminPermissions(page);
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/admin/charts',
      { status: 400, message: '요청 형식이 올바르지 않습니다' },
      { status: 400 },
    );

    await page.goto('/analytics/charts');
    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();

    const table = page.getByRole('table', { name: '워크스페이스 전체 차트' });
    // action 을 주지 않으면 셀 문구가 사유와 정확히 같아야 하므로 버튼이 없다는 것도 함께 확인된다
    await expectTableErrorAlert(page, '요청 형식이 올바르지 않습니다');
    await expect(table.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
    await expect(page.getByText('워크스페이스에 차트가 없습니다.')).toHaveCount(0);
  });

  test('관리자 — 검색 초기화를 Enter 로 누르면 초점이 검색 입력으로 간다 (WD-985)', async ({ authenticatedPage: page }) => {
    await setupChartListMocks(page, 1);
    await mockAdminPermissions(page);
    await mockApi(page, 'GET', '/api/v1/analytics/admin/queries', [
      createAdminItem({ id: 31, name: '매출 쿼리', ownerName: '홍길동' }),
    ]);
    await setupQueryListMocks(page, 1);

    await page.goto('/analytics/queries');
    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();
    const input = page.getByPlaceholder('이름·작성자 검색...');
    await input.fill('없는말');
    const reset = page.getByRole('button', { name: '검색 초기화' });
    await expect(reset).toBeVisible();
    // 키보드로 누르면 버튼이 사라져도 초점이 body 로 떨어지지 않고 검색 입력으로 가야 한다
    await reset.focus();
    await page.keyboard.press('Enter');
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();
  });

  // WD-524: 공유 해제 확인 창의 「공유 해제」를 더블클릭하면 닫힘 애니메이션 동안 남은 버튼이 두 번째 클릭을 받아
  // unshare POST 가 두 번 나갔다. 응답을 붙잡아 진행 중에도 두 번째 요청이 나가지 않는지 세 종류 모두 본다.
  test('관리자 — 공유 해제 확인 창의 「공유 해제」를 더블클릭해도 unshare 요청은 한 번만 나간다 (WD-524)', async ({
    authenticatedPage: page,
  }) => {
    await mockAdminPermissions(page);
    await setupDashboardListMocks(page, 1);
    await setupChartListMocks(page, 1);
    await setupQueryListMocks(page, 1);

    for (const [kind, entity, id] of [
      ['dashboards', '대시보드', 40],
      ['charts', '차트', 41],
      ['queries', '쿼리', 42],
    ] as const) {
      const name = `공유된 ${entity}`;
      await mockApi(page, 'GET', `/api/v1/analytics/admin/${kind}`, [createAdminItem({ id, name })]);
      const unshare = await holdApi(page, 'POST', `/api/v1/analytics/admin/${kind}/${id}/unshare`, 200, {});

      await page.goto(`/analytics/${kind}`);
      await page.getByRole('tab', { name: '워크스페이스 전체' }).click();
      await page.getByTestId(`workspace-analytics-${kind}-${id}`).getByRole('button', { name: `${name} 공유 해제` }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: '공유 해제' }).dblclick();

      // 첫 요청이 붙잡힌 동안 두 번째 클릭이 요청을 더 보내지 않아야 한다
      await expect.poll(() => unshare.requests.length).toBe(1);
      await page.waitForTimeout(300);
      expect(unshare.requests).toHaveLength(1);

      unshare.release();
      await expect(page.getByText(`${entity} "${name}"의 공유를 해제했습니다.`)).toBeVisible();
      expect(unshare.requests).toHaveLength(1);
    }
  });
});
