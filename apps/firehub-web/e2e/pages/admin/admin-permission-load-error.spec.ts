import { createAdminUserDetail } from '../../factories/auth.factory';
import { setupApiConnectionDetailMocks, setupRoleListMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { mockPermissionsFailThenSucceed, setBrowserOnline } from '../../fixtures/permissions-offline.fixture';

/**
 * WD-1240: 권한을 한 번도 받은 적 없이 조회가 실패하면, 상세 게이트가 없는 ADMIN 관리 화면(역할 목록·API 연결 상세 등)이
 * 빈 권한으로 열려 쓰기 버튼이 조용히 사라지던 결함.
 * - 라우트 가드가 화면 대신 실패 안내(screen-permission-error)와 「다시 시도」를 보이고, 다시 받으면 화면이 열린다.
 * - 실패 뒤 오프라인에서 다시 부르면 빈 권한으로 열지 않고 연결 대기 안내(screen-permission-offline)를 보인다.
 */

const ROLE_GRANTED = ['role:read', 'role:write', 'role:delete'];

test.describe('관리 화면 — ADMIN 권한 조회 실패 안내 (WD-1240)', () => {
  test('역할 목록 — 권한 조회가 실패하면 실패 안내·다시 시도를 보이고, 받으면 「새 역할」이 보인다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/users/me', createAdminUserDetail());
    await setupRoleListMocks(page);
    const permissions = await mockPermissionsFailThenSucceed(page, ROLE_GRANTED);
    await page.goto('/admin/roles');

    const banner = page.getByTestId('screen-permission-error');
    const retry = banner.getByRole('button', { name: '다시 시도' });
    await expect(retry).toBeEnabled({ timeout: 15_000 });
    await expect(banner).toContainText('권한 정보를 불러오지 못했습니다');
    await expect(page.getByRole('button', { name: '새 역할' })).toHaveCount(0);
    await expect(page.getByText('편집자')).toHaveCount(0);

    permissions.succeed();
    await retry.click();
    await expect(page.getByRole('button', { name: '새 역할' })).toBeVisible();
    await expect(page.getByText('편집자')).toBeVisible();
    await expect(page.getByTestId('screen-permission-error')).toHaveCount(0);
  });

  test('API 연결 상세 — 권한 조회가 실패하면 실패 안내·다시 시도를 보이고, 받으면 「인증 정보 변경」이 보인다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/users/me', createAdminUserDetail());
    await setupApiConnectionDetailMocks(page, 1);
    const permissions = await mockPermissionsFailThenSucceed(page, ['apiconnection:read', 'apiconnection:write']);
    await page.goto('/admin/api-connections/1');

    const banner = page.getByTestId('screen-permission-error');
    const retry = banner.getByRole('button', { name: '다시 시도' });
    await expect(retry).toBeEnabled({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: '인증 정보 변경' })).toHaveCount(0);

    permissions.succeed();
    await retry.click();
    await expect(page.getByRole('button', { name: '인증 정보 변경' })).toBeVisible();
    await expect(page.getByTestId('screen-permission-error')).toHaveCount(0);
  });

  test('역할 목록 — 실패 뒤 오프라인에서 다시 부르면 빈 권한으로 열지 않고 연결 대기 안내를 보이며, 연결되면 열린다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/users/me', createAdminUserDetail());
    await setupRoleListMocks(page);
    const permissions = await mockPermissionsFailThenSucceed(page, ROLE_GRANTED);
    await page.goto('/admin/roles');

    const retry = page.getByTestId('screen-permission-error').getByRole('button', { name: '다시 시도' });
    await expect(retry).toBeEnabled({ timeout: 15_000 });

    await setBrowserOnline(page, false);
    await retry.click();
    await expect(page.getByTestId('screen-permission-offline')).toBeVisible();
    await expect(page.getByText('편집자')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '새 역할' })).toHaveCount(0);

    permissions.succeed();
    await setBrowserOnline(page, true);
    await expect(page.getByRole('button', { name: '새 역할' })).toBeVisible();
    await expect(page.getByTestId('screen-permission-offline')).toHaveCount(0);
  });
});
