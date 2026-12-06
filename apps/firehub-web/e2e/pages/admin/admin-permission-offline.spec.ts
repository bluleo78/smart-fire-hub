import { PERMISSIONS_OFFLINE_MESSAGE } from '../../../src/hooks/useOnlineStatus';
import { createAdminUserDetail } from '../../factories/auth.factory';
import { setupUserListMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { pausePermissionsQuery } from '../../fixtures/permissions-offline.fixture';

/**
 * WD-1234 리뷰 후속: 권한 조회가 오프라인으로 멈춘(pending + paused) 동안 관리 화면 진입 가드가 끝없는 골격에 갇히던 결함.
 * - ADMIN 은 진입 판정에 권한 코드가 필요 없으므로 멈춘 채로도 관리 화면을 그대로 연다(예전 동작).
 * - 그 밖의 사용자는 골격 대신 연결 대기 안내(role=status)를 보고, 연결되면 실제 권한대로 그려진다.
 */


test.describe('관리 화면 가드 — 권한 조회 오프라인 멈춤 (WD-1234)', () => {
  test('ADMIN — 권한 조회가 멈춰도 관리 화면을 그대로 연다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/users/me', createAdminUserDetail());
    await setupUserListMocks(page);
    const permissions = await pausePermissionsQuery(page, '/admin/users', ['user:read']);

    await expect(page.getByRole('heading', { level: 1, name: '사용자 관리' })).toBeVisible();
    await expect(page.getByTestId('screen-permission-loading')).toHaveCount(0);
    await expect(page.getByTestId('screen-permission-offline')).toHaveCount(0);

    await permissions.open();
    await expect(page.getByRole('heading', { level: 1, name: '사용자 관리' })).toBeVisible();
  });

  test('비 ADMIN — 골격 대신 연결 대기 안내를 보이고, 연결되어 권한을 받으면 화면이 열린다', async ({
    authenticatedPage: page,
  }) => {
    await setupUserListMocks(page);
    const permissions = await pausePermissionsQuery(page, '/admin/users', ['user:read']);

    await expect(page.getByTestId('screen-permission-offline')).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: PERMISSIONS_OFFLINE_MESSAGE })).toBeVisible();
    await expect(page.getByTestId('screen-permission-offline')).toContainText(PERMISSIONS_OFFLINE_MESSAGE);
    await expect(page.getByTestId('screen-permission-loading')).toHaveCount(0);
    await expect(page.getByTestId('screen-forbidden')).toHaveCount(0);

    await permissions.open();
    await expect(page.getByRole('heading', { level: 1, name: '사용자 관리' })).toBeVisible();
    await expect(page.getByTestId('screen-permission-offline')).toHaveCount(0);
  });
});
