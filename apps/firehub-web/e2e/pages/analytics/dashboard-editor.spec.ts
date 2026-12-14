import { setupDashboardEditorMocks } from '../../fixtures/analytics.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 대시보드 에디터 페이지 E2E 테스트 (WD-1437)
 * - 보기·편집 전환, 404·잘못된 id 안내, 「←」 이동은 vitest(DashboardEditorPage.test.tsx)로 옮기고,
 *   화면당 1건인 대표 정상 흐름(라우트 → 페이지 → API → 화면)만 남겼다.
 */
test.describe('대시보드 에디터 페이지', () => {
  test('대시보드 로드 시 이름이 툴바에 표시되고 위젯이 그려진다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    // 대시보드 ID=1 관련 API 모킹
    await setupDashboardEditorMocks(page, 1);

    await page.goto('/analytics/dashboards/1');

    // 대시보드 이름이 툴바에 표시되는지 확인 (팩토리 기본값: '테스트 대시보드')
    await expect(page.getByRole('heading', { name: '테스트 대시보드' })).toBeVisible();

    // 위젯이 렌더링되는지 확인
    // createDashboard 기본값: widgets[0].chartName = '테스트 차트'
    // setupDashboardEditorMocks의 /data 응답에서 chartName: '테스트 차트'가 포함됨
    await expect(page.getByText('테스트 차트', { exact: true })).toBeVisible();
  });
});
