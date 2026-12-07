import { PERMISSIONS_OFFLINE_MESSAGE } from '../../../src/hooks/useOnlineStatus';
import { createAdminUserDetail } from '../../factories/auth.factory';
import { setupUserListMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import {
  PAUSE_SETTLE_MS,
  pausePermissionsQuery,
  setBrowserOnline,
  setTabVisible,
} from '../../fixtures/permissions-offline.fixture';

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

  // WD-1247: 실패 안내를 다시 부르는 동안 유지하는 분기가 오프라인 분기보다 앞서면, 끊긴 채 누른 다시 시도가 연결 대기 안내 대신
  // 「다시 불러오는 중…」에 머문다. 분기 순서(오프라인 먼저)를 고정한다.
  test('비 ADMIN — 권한 조회 실패 뒤 연결이 끊긴 채 다시 시도하면 실패 안내가 아니라 연결 대기 안내를 보인다 (WD-1247)', async ({
    authenticatedPage: page,
  }) => {
    await setupUserListMocks(page);
    await mockApi(page, 'GET', '/api/v1/auth/me/permissions', { message: 'error' }, { status: 500 });
    await page.goto('/admin/users');
    const error = page.getByTestId('screen-permission-error');
    await expect(error).toBeVisible();

    await setBrowserOnline(page, false);
    await error.getByRole('button', { name: '다시 시도' }).click();
    await expect(page.getByTestId('screen-permission-offline')).toBeVisible();
    await expect(page.getByTestId('screen-permission-error')).toHaveCount(0);
    await expect(page.getByTestId('screen-permission-loading')).toHaveCount(0);

    // 연결이 돌아오면 멈춘 조회가 다시 나가 권한대로 화면이 열린다
    await mockApi(page, 'GET', '/api/v1/auth/me/permissions', ['user:read']);
    await setBrowserOnline(page, true);
    await expect(page.getByRole('heading', { level: 1, name: '사용자 관리' })).toBeVisible();
    await expect(page.getByTestId('screen-permission-offline')).toHaveCount(0);
  });

  test('탭이 숨겨져 재시도가 이미 멈춘 뒤 연결이 끊겨도 골격 대신 연결 대기 안내로 바뀐다 (리뷰 후속)', async ({
    authenticatedPage: page,
  }) => {
    await setupUserListMocks(page);
    // 1) 탭 숨김 → 2) 첫 조회 실패 — 온라인이지만 숨김이라 재시도가 멈춘다(골격 유지가 맞다)
    const permissions = await pausePermissionsQuery(page, '/admin/users', ['user:read'], () => setTabVisible(page, false), false);
    await expect(page.getByTestId('screen-permission-loading')).toBeVisible();
    await expect(page.getByTestId('screen-permission-offline')).toHaveCount(0);

    // 3) 이미 멈춘 채 연결이 끊김 — 쿼리 상태는 그대로지만 연결 대기 안내로 바뀌어야 한다
    await setBrowserOnline(page, false);
    await expect(page.getByTestId('screen-permission-offline')).toBeVisible();
    await expect(page.getByTestId('screen-permission-offline')).toContainText(PERMISSIONS_OFFLINE_MESSAGE);
    await expect(page.getByTestId('screen-permission-loading')).toHaveCount(0);

    // 4) 포커스가 돌아와도 오프라인이라 그대로 안내 — 재시도는 비동기로 나가므로 잠시 기다린 뒤 센다
    await setTabVisible(page, true);
    await page.waitForTimeout(PAUSE_SETTLE_MS);
    await expect(page.getByTestId('screen-permission-offline')).toBeVisible();
    expect(permissions.hits()).toBe(1);

    // 연결되면 다시 조회해 실제 권한대로 화면이 열린다
    await permissions.open();
    await expect(page.getByRole('heading', { level: 1, name: '사용자 관리' })).toBeVisible();
    await expect(page.getByTestId('screen-permission-offline')).toHaveCount(0);
  });

  // 탭이 숨겨진 채 연결이 돌아오면 재시도는 숨김 때문에 여전히 멈춰 있다 — 그 사이 화면이 골격으로 뒤집히면
  // ADMIN 은 관리 화면이 내려가(작성 중 내용 유실) 비 ADMIN 은 안내가 골격으로 깜빡인다. 포커스가 돌아오면 재조회로 풀린다.
  for (const isAdmin of [false, true]) {
    const who = isAdmin ? 'ADMIN' : '비 ADMIN';
    test(`${who} — 탭이 숨겨진 채 연결이 돌아와도 골격으로 뒤집히지 않고, 포커스가 돌아오면 화면이 열린다 (리뷰 후속)`, async ({
      authenticatedPage: page,
    }) => {
      if (isAdmin) await mockApi(page, 'GET', '/api/v1/users/me', createAdminUserDetail());
      await setupUserListMocks(page);
      const permissions = await pausePermissionsQuery(page, '/admin/users', ['user:read']);
      const pausedView = isAdmin
        ? page.getByRole('heading', { level: 1, name: '사용자 관리' })
        : page.getByTestId('screen-permission-offline');
      await expect(pausedView).toBeVisible();

      await setTabVisible(page, false);
      await permissions.open();
      await page.waitForTimeout(PAUSE_SETTLE_MS);
      expect(permissions.hits()).toBe(1);
      await expect(pausedView).toBeVisible();
      await expect(page.getByTestId('screen-permission-loading')).toHaveCount(0);

      await setTabVisible(page, true);
      await expect.poll(() => permissions.hits()).toBe(2);
      await expect(page.getByRole('heading', { level: 1, name: '사용자 관리' })).toBeVisible();
      await expect(page.getByTestId('screen-permission-offline')).toHaveCount(0);
    });
  }
});
