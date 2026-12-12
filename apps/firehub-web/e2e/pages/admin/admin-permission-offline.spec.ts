import { PERMISSIONS_OFFLINE_MESSAGE } from '../../../src/hooks/useOnlineStatus';
import { setupAdminAuth, setupUserListMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import {
  PAUSE_SETTLE_MS,
  pausePermissionsQuery,
  setTabVisible,
} from '../../fixtures/permissions-offline.fixture';

/**
 * WD-1234 리뷰 후속: 권한 조회가 오프라인으로 멈춘(pending + paused) 동안 관리 화면 진입 가드가 끝없는 골격에 갇히던 결함.
 * - ADMIN 은 진입 판정에 권한 코드가 필요 없으므로 멈춘 채로도 관리 화면을 그대로 연다(예전 동작).
 * - 그 밖의 사용자는 골격 대신 연결 대기 안내(role=status)를 보고, 연결되면 실제 권한대로 그려진다.
 *
 * 가드의 분기(ADMIN 진입·비 ADMIN 안내·실패 뒤 오프라인 재시도·탭 숨김 조합)는 vitest 가 맡는다 —
 * adminPermissionGuard.test.tsx (onlineManager·focusManager 상태를 직접 바꿔 같은 상태를 만든다).
 * 여기에는 브라우저의 실제 offline/online·visibilitychange 이벤트가 TanStack Query 의 연결·포커스 상태로 이어지는 배선만 남긴다(@platform).
 */

test.describe('관리 화면 가드 — 권한 조회 오프라인 멈춤 (WD-1234)', () => {
  test(
    '비 ADMIN — 골격 대신 연결 대기 안내를 보이고, 연결되어 권한을 받으면 화면이 열린다',
    { tag: '@platform' },
    async ({ authenticatedPage: page }) => {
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
    },
  );

  // 탭이 숨겨진 채 연결이 돌아오면 재시도는 숨김 때문에 여전히 멈춰 있다 — 그 사이 안내가 골격으로 깜빡이면 안 된다.
  // 포커스가 돌아오면 재조회로 풀린다. (브라우저의 visibilitychange → focusManager 배선)
  test(
    '비 ADMIN — 탭이 숨겨진 채 연결이 돌아와도 골격으로 뒤집히지 않고, 포커스가 돌아오면 화면이 열린다 (리뷰 후속)',
    { tag: '@platform' },
    async ({ authenticatedPage: page }) => {
      await setupUserListMocks(page);
      const permissions = await pausePermissionsQuery(page, '/admin/users', ['user:read']);
      const pausedView = page.getByTestId('screen-permission-offline');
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
    },
  );

  // ADMIN 은 진입 판정에 권한 코드가 필요 없어, 멈춘 채로도·탭이 숨겨진 채 연결이 돌아와도 화면이 내려가지 않는다.
  // (브라우저의 offline/online·visibilitychange 이벤트가 ADMIN 가드까지 이어지는 배선 — vitest 는 매니저 상태를 직접 바꾼다)
  test(
    'ADMIN — 권한 조회가 멈춰도 관리 화면을 그대로 열고, 연결·탭 숨김 이벤트에도 화면이 유지된다',
    { tag: '@platform' },
    async ({ authenticatedPage: page }) => {
      await setupAdminAuth(page);
      await setupUserListMocks(page);
      const permissions = await pausePermissionsQuery(page, '/admin/users', ['user:read']);
      const heading = page.getByRole('heading', { level: 1, name: '사용자 관리' });
      await expect(heading).toBeVisible();
      await expect(page.getByTestId('screen-permission-offline')).toHaveCount(0);

      await setTabVisible(page, false);
      await permissions.open();
      await page.waitForTimeout(PAUSE_SETTLE_MS);
      await expect(heading).toBeVisible();
      await expect(page.getByTestId('screen-permission-loading')).toHaveCount(0);

      await setTabVisible(page, true);
      await expect.poll(() => permissions.hits()).toBe(2);
      await expect(heading).toBeVisible();
    },
  );
});
