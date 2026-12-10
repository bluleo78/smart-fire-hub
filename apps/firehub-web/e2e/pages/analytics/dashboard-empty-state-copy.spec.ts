import { setupDashboardEditorMocks } from '../../fixtures/analytics.fixture';
import { expect, MOCK_USER, test } from '../../fixtures/auth.fixture';

/**
 * WD-1360 — 위젯이 0개인 내 대시보드의 빈 상태 문구·라벨.
 *
 * 예전에는 편집 모드에서도 「편집 모드에서 차트를 추가하세요.」가 남아 이미 편집 중인 사용자에게 같은 일을 권했고,
 * 뷰 모드에서는 툴바 「편집」과 빈 상태 「편집 모드」가 같은 동작(handleStartEdit)인데 라벨만 달랐다.
 * 이제 뷰 모드는 「편집」을 가리키고, 편집 모드는 「차트 추가」를 가리키며, 진입 라벨은 「편집」 하나로 통일한다.
 */
test.describe('대시보드 빈 상태 문구 (WD-1360)', () => {
  test('뷰 모드 — 「편집」을 눌러 차트를 추가하라고 안내하고 편집 진입 라벨은 「편집」 하나다', async ({
    authenticatedPage: page,
  }) => {
    await setupDashboardEditorMocks(page, 1, { name: '빈 내 현황판', widgets: [], createdBy: MOCK_USER.id });

    await page.goto('/analytics/dashboards/1');
    await expect(page.getByText('위젯이 없습니다.')).toBeVisible();
    await expect(page.getByText('「편집」을 눌러 차트를 추가하세요.')).toBeVisible();
    await expect(page.getByText('편집 모드에서 차트를 추가하세요.')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '편집 모드' })).toHaveCount(0);
    // 툴바 「편집」과 빈 상태 「편집」 — 같은 동작이라 같은 라벨을 자리마다 하나씩 둔다
    await expect(page.getByTestId('dashboard-toolbar').getByRole('button', { name: '편집', exact: true })).toHaveCount(1);
    await expect(page.getByTestId('dashboard-empty-state').getByRole('button', { name: '편집', exact: true })).toHaveCount(1);
  });

  test('편집 모드 — 이미 하는 일을 권하지 않고 「차트 추가」를 가리킨다', async ({ authenticatedPage: page }) => {
    await setupDashboardEditorMocks(page, 1, { name: '빈 내 현황판', widgets: [], createdBy: MOCK_USER.id });

    await page.goto('/analytics/dashboards/1');
    // 툴바가 아니라 빈 상태 영역 안의 「편집」 버튼으로 직접 진입한다
    const emptyState = page.getByTestId('dashboard-empty-state');
    await emptyState.getByRole('button', { name: '편집', exact: true }).click();
    // 진입 확인 — 「완료」가 보이고 빈 상태의 「편집」 버튼은 사라진다
    await expect(page.getByRole('button', { name: '완료' })).toBeVisible();
    await expect(emptyState.getByRole('button', { name: '편집', exact: true })).toHaveCount(0);

    await expect(page.getByText('「차트 추가」로 차트를 넣어 보세요.')).toBeVisible();
    await expect(page.getByText('편집 모드에서 차트를 추가하세요.')).toHaveCount(0);
    // 안내가 가리키는 「차트 추가」를 누르면 실제로 차트 추가 창이 열린다
    await page.getByRole('button', { name: '차트 추가' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: '차트 추가' })).toBeVisible();
  });
});
