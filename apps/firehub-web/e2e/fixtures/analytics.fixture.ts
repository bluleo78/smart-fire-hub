import type { Page } from '@playwright/test';

import type { Dashboard, DeleteImpact } from '../../src/types/analytics';
import {
  createChart,
  createChartListItem,
  createDashboard,
  createDashboardListItem,
  createDeleteImpact,
  createQueryResult,
  createSavedQuery,
  createSavedQueryList,
  createSchemaInfo,
} from '../factories/analytics.factory';
import { createPageResponse, mockApi } from './api-mock';

/**
 * 분석(Analytics) 도메인 모킹 헬퍼
 * - 쿼리/차트/대시보드 페이지 테스트에서 공통으로 사용하는 API 모킹 함수를 제공한다.
 * - 백엔드 없이 분석 관련 E2E 테스트를 실행할 수 있도록 지원한다.
 */

/** 삭제 영향 범위 엔드포인트 경로 — GET /api/v1/analytics/{queries|charts}/{id}/delete-impact */
const DELETE_IMPACT_PATH = /^\/api\/v1\/analytics\/(queries|charts)\/\d+\/delete-impact$/;

/**
 * 삭제 영향 범위 API 모킹(WD-86) — 쿼리·차트 삭제 확인 창이 열릴 때 부른다.
 * 나중에 등록한 route 가 우선하므로, 목록 셋업의 기본값("연결 없음")을 테스트에서 다시 불러 덮어쓸 수 있다.
 * @param impact - 응답 본문(기본값: 연결 없음)
 * @param status - 응답 상태(실패 경로 검증용)
 */
export async function mockDeleteImpact(
  page: Page,
  impact: DeleteImpact = createDeleteImpact(),
  status = 200,
) {
  await page.route(
    (url) => DELETE_IMPACT_PATH.test(url.pathname),
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(status === 200 ? impact : { status, error: 'Internal Server Error', message: '오류' }),
      });
    },
  );
}

/**
 * 목록 첫 행의 삭제 확인 창을 열고 창 locator 를 돌려준다(WD-86 영향 범위 안내 테스트 공통).
 * 행 삭제 아이콘 이름은 「<항목 이름> 삭제」(WD-1639)·창 확인 버튼은 「삭제」라 부분 일치로 둘 다 걸리지만, 열기 전에는 목록 쪽 버튼만 있다.
 */
export async function openFirstRowDeleteDialog(page: Page) {
  await page.getByRole('button', { name: '삭제' }).first().click();
  return page.getByRole('alertdialog');
}

/** 분석 관리자 권한(analytics:admin) — 실제 ADMIN 처럼 읽기·쓰기도 함께 준다. 조건부 「워크스페이스 전체」 탭이 보이게 한다(WD-199) */
export async function mockAnalyticsAdminPermissions(page: Page) {
  await mockApi(page, 'GET', '/api/v1/auth/me/permissions', ['analytics:read', 'analytics:write', 'analytics:admin']);
}

/**
 * 쿼리 목록 페이지 API 모킹
 * - 저장된 쿼리 목록, 폴더 목록을 모킹한다.
 * @param count - 목록에 포함할 쿼리 수 (기본값: 5)
 */
export async function setupQueryListMocks(page: Page, count = 5) {
  await mockApi(
    page,
    'GET',
    '/api/v1/analytics/queries',
    createPageResponse(createSavedQueryList(count)),
  );
  await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', []);
  await mockDeleteImpact(page);
}

/**
 * 쿼리 에디터 페이지 API 모킹 (기존 쿼리 편집)
 * - 저장된 쿼리 상세, 스키마 정보, 폴더 목록을 모킹한다.
 * @param queryId - 모킹할 쿼리 ID (기본값: 1)
 */
export async function setupQueryEditorMocks(page: Page, queryId = 1) {
  const query = createSavedQuery({ id: queryId });
  await mockApi(page, 'GET', `/api/v1/analytics/queries/${queryId}`, query);
  await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', createSchemaInfo());
  await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', []);
}

/**
 * 새 쿼리 에디터 페이지 API 모킹
 * - 스키마 정보, 폴더 목록만 모킹한다 (새 쿼리이므로 쿼리 상세 불필요).
 */
export async function setupNewQueryEditorMocks(page: Page) {
  await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', createSchemaInfo());
  await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', []);
}

/**
 * 쿼리 실행 결과 API 모킹
 * - ad-hoc 쿼리 실행 결과를 모킹한다.
 */
export async function setupQueryExecuteMock(page: Page) {
  await mockApi(
    page,
    'POST',
    '/api/v1/analytics/queries/execute',
    createQueryResult(),
  );
}

/**
 * 차트 목록 페이지 API 모킹
 * - 차트 목록을 모킹한다.
 * @param count - 목록에 포함할 차트 수 (기본값: 3)
 */
export async function setupChartListMocks(page: Page, count = 3) {
  const charts = Array.from({ length: count }, (_, i) =>
    createChartListItem({ id: i + 1, name: `테스트 차트 ${i + 1}` }),
  );
  await mockApi(page, 'GET', '/api/v1/analytics/charts', createPageResponse(charts));
  await mockDeleteImpact(page);
}

/**
 * 차트 빌더 페이지 API 모킹 (기존 차트 편집)
 * - 차트 상세, 쿼리 목록을 모킹한다.
 * @param chartId - 모킹할 차트 ID (기본값: 1)
 */
export async function setupChartBuilderMocks(page: Page, chartId = 1) {
  const chart = createChart({ id: chartId });
  await mockApi(page, 'GET', `/api/v1/analytics/charts/${chartId}`, chart);
  await mockApi(
    page,
    'GET',
    '/api/v1/analytics/queries',
    createPageResponse(createSavedQueryList(3)),
  );
}

/**
 * 새 차트 빌더 페이지 API 모킹
 * - 쿼리 목록만 모킹한다 (새 차트이므로 차트 상세 불필요).
 */
export async function setupNewChartBuilderMocks(page: Page) {
  await mockApi(
    page,
    'GET',
    '/api/v1/analytics/queries',
    createPageResponse(createSavedQueryList(3)),
  );
}

/**
 * 대시보드 목록 페이지 API 모킹
 * - 대시보드 목록을 모킹한다.
 * @param count - 목록에 포함할 대시보드 수 (기본값: 3)
 */
export async function setupDashboardListMocks(page: Page, count = 3) {
  const dashboards = Array.from({ length: count }, (_, i) =>
    createDashboardListItem({ id: i + 1, name: `테스트 대시보드 ${i + 1}` }),
  );
  await mockApi(page, 'GET', '/api/v1/analytics/dashboards', createPageResponse(dashboards));
}

/**
 * 대시보드 에디터 페이지 API 모킹
 * - 대시보드 상세, 위젯 차트의 단건 메타·데이터, 차트 목록을 모킹한다.
 * - 대시보드 화면은 위젯마다 `/charts/{id}/data` 로 표시 데이터를 가져온다(#778 — 일괄
 *   `/dashboards/{id}/data` 는 호출하지 않는다). 응답은 실제 API 계약(`{chart, queryResult}`)과 같은 형태다.
 * @param dashboardId - 모킹할 대시보드 ID (기본값: 1)
 * @param dashboardOverrides - 대시보드 상세 응답에 덮어쓸 필드 (예: isShared)
 */
export async function setupDashboardEditorMocks(
  page: Page,
  dashboardId = 1,
  dashboardOverrides?: Partial<Dashboard>,
) {
  const dashboard = createDashboard({ id: dashboardId, ...dashboardOverrides });
  await mockApi(page, 'GET', `/api/v1/analytics/dashboards/${dashboardId}`, dashboard);
  // 위젯 차트(기본 위젯 chartId=1)의 메타와 단건 데이터 — 실제 ChartDataResponse 형태
  const chart = createChart({ id: 1, name: '테스트 차트' });
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1', chart);
  await mockApi(page, 'GET', '/api/v1/analytics/charts/1/data', {
    chart,
    queryResult: createQueryResult({
      columns: ['name', 'value'],
      rows: [{ name: '항목 A', value: 100 }],
      totalRows: 1,
    }),
    // S4: 조회자 기준 내보내기 가능 — 대시보드 PDF 버튼 노출 조건(기본 허용)
    exportAllowed: true,
  });
  // 위젯 추가 다이얼로그에서 사용할 차트 목록
  await mockApi(page, 'GET', '/api/v1/analytics/charts', createPageResponse([]));
}

/**
 * 대시보드 편집 모드로 진입한다(WD-1360).
 * 툴바 「편집」과 위젯 0개 빈 상태 「편집」은 같은 handleStartEdit 이라 둘이 함께 보일 수 있다 —
 * 순서(.first())에 기대지 않고 툴바 범위 안의 버튼을 누른다(WD-1360 리뷰 후속).
 */
export async function enterDashboardEditMode(page: Page) {
  await page.getByTestId('dashboard-toolbar').getByRole('button', { name: '편집', exact: true }).click();
}
