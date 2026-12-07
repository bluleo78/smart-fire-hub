import type { Page } from '@playwright/test';

import { PERMISSIONS_OFFLINE_MESSAGE } from '../../../src/hooks/useOnlineStatus';
import { createAdminUserDetail, createRole } from '../../factories/auth.factory';
import { setupUserDetailMocks, setupUserListMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { pausePermissionsQuery, setBrowserOnline } from '../../fixtures/permissions-offline.fixture';

/**
 * WD-1246: 오프라인으로 권한을 모른 채 들인 ADMIN 의 관리 화면이, 연결 뒤 권한 재조회가 시작되면
 * 골격으로 내려가 화면 안 입력값이 사라지던 결함.
 * 왜: 가드가 permLoading 을 골격 분기로 보내 Outlet 이 언마운트되기 때문 — 이미 들인 화면은 유지해야 한다.
 */
/** ADMIN 으로 권한 조회를 오프라인 멈춤에 둔 채 /admin/users 에 들어가(가드가 들인다) 검색란에 '홍길동' 을 입력한다 */
async function openUsersOfflineTyped(page: Page) {
  await mockApi(page, 'GET', '/api/v1/users/me', createAdminUserDetail());
  await setupUserListMocks(page);
  const permissions = await pausePermissionsQuery(page, '/admin/users', ['user:read']);
  const search = page.getByPlaceholder('이름 또는 아이디로 검색...');
  await search.fill('홍길동');
  return { permissions, search };
}

test.describe('관리 화면 가드 — 오프라인으로 들인 ADMIN 의 화면 유지 (WD-1246)', () => {
  test('연결 뒤 권한 재조회 동안 골격으로 내리지 않고 입력값을 유지한다', async ({ authenticatedPage: page }) => {
    const { permissions, search } = await openUsersOfflineTyped(page);

    // 재조회 요청을 붙잡아 둔 채(진행 중) 화면 상태를 본다
    const release = await permissions.openHeld();
    // 붙잡힌 재조회 요청이 실제로 도착한 뒤(= 재조회 중 상태)에만 단언한다 — 그 전에는 React 가 다시 그리기 전이라 통과해 버린다
    await expect.poll(() => permissions.heldCount()).toBeGreaterThan(0);
    await expect(page.getByTestId('screen-permission-loading')).toHaveCount(0);
    await expect(search).toHaveValue('홍길동');
    await expect(page.getByRole('heading', { level: 1, name: '사용자 관리' })).toBeVisible();

    // 응답이 와서 권한을 알게 된 뒤에도 입력값이 남아 있다
    const responded = page.waitForResponse('**/auth/me/permissions');
    await release();
    await responded;
    await expect(page.getByTestId('screen-permission-loading')).toHaveCount(0);
    await expect(search).toHaveValue('홍길동');
  });

  test('연결 뒤 재조회가 실패하면 화면을 유지하고 얇은 배너로 알리며, 다시 시도로 받으면 배너가 사라진다', async ({
    authenticatedPage: page,
  }) => {
    const { permissions, search } = await openUsersOfflineTyped(page);

    await permissions.openFailing();
    const banner = page.getByTestId('screen-permission-error-banner');
    const retry = banner.getByRole('button', { name: '다시 시도' });
    await expect(retry).toBeEnabled({ timeout: 15_000 });
    await expect(banner).toContainText('권한 정보를 불러오지 못했습니다');
    await expect(page.getByTestId('screen-permission-error')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: '사용자 관리' })).toBeVisible();
    await expect(search).toHaveValue('홍길동');

    permissions.succeed();
    await retry.click();
    await expect(banner).toHaveCount(0);
    await expect(search).toHaveValue('홍길동');
  });

  test('실패 뒤 오프라인에서 다시 시도하면 화면을 유지하고 연결 대기 배너를 보인다', async ({
    authenticatedPage: page,
  }) => {
    const { permissions, search } = await openUsersOfflineTyped(page);

    await permissions.openFailing();
    const errorBanner = page.getByTestId('screen-permission-error-banner');
    const retry = errorBanner.getByRole('button', { name: '다시 시도' });
    await expect(retry).toBeEnabled({ timeout: 15_000 });

    await setBrowserOnline(page, false);
    await retry.click();
    const offlineBanner = page.getByTestId('screen-permission-offline-banner');
    await expect(offlineBanner).toBeVisible();
    await expect(offlineBanner).toContainText(PERMISSIONS_OFFLINE_MESSAGE);
    await expect(page.getByTestId('screen-permission-offline')).toHaveCount(0);
    await expect(errorBanner).toHaveCount(0);
    await expect(search).toHaveValue('홍길동');
  });

  // WD-1246 리뷰 후속: 다른 권한 코드의 가드로 옮기면 래치가 풀려야 한다 — 남아 있으면 같은 화면으로 돌아왔을 때
  // 들이지 않은 실패 상태인데도 화면+얇은 배너가 되살아난다(전체 실패 안내여야 한다).
  test('실패 뒤 다른 권한 화면을 거쳐 돌아오면 화면을 되살리지 않고 전체 실패 안내를 보인다', async ({
    authenticatedPage: page,
  }) => {
    const { permissions } = await openUsersOfflineTyped(page);

    await permissions.openFailing();
    const banner = page.getByTestId('screen-permission-error-banner');
    await expect(banner.getByRole('button', { name: '다시 시도' })).toBeEnabled({ timeout: 15_000 });

    // 다른 권한 코드(role:read)의 형제 가드로 클라이언트 이동 — 라우터는 가드를 리마운트하지 않는다
    await page.evaluate(() => {
      window.history.pushState({}, '', '/admin/roles');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page.getByTestId('screen-permission-error')).toBeVisible();

    // 같은 화면으로 돌아와도 래치가 되살아나지 않는다 — 전체 실패 안내, 얇은 배너·화면 없음
    await page.goBack();
    await expect(page).toHaveURL(/\/admin\/users(\?|$)/);
    await expect(page.getByTestId('screen-permission-error')).toBeVisible();
    await expect(banner).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: '사용자 관리' })).toHaveCount(0);
  });

  test('파이프라인 만들기(/pipelines/new)도 재조회 실패 시 입력을 유지하고 얇은 배너로 알린다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/users/me', createAdminUserDetail());
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: [],
      page: 0,
      size: 1000,
      totalElements: 0,
      totalPages: 0,
    });
    const permissions = await pausePermissionsQuery(page, '/pipelines/new', ['pipeline:write']);
    const name = page.getByRole('textbox', { name: '파이프라인 이름' });
    await name.fill('야간 적재');

    await permissions.openFailing();
    const banner = page.getByTestId('screen-permission-error-banner');
    await expect(banner.getByRole('button', { name: '다시 시도' })).toBeEnabled({ timeout: 15_000 });
    await expect(page.getByTestId('screen-permission-error')).toHaveCount(0);
    await expect(name).toHaveValue('야간 적재');
  });

  // 상세 화면은 게이트(PermissionsReadyGate)가 권한을 안 뒤에만 그린다 — 들인 뒤 실패하면 빈 권한으로 그리지 않고(읽기 전용 고정 방지)
  // 가드의 얇은 배너만 보이며, 다시 시도로 받으면 역할 할당이 켜진 상세가 그려진다. 연결 대기 안내가 두 번 보이지 않는다.
  test('사용자 상세 — 들인 뒤 재조회가 실패하면 빈 권한으로 그리지 않고 배너만 보이며, 받으면 역할 할당이 켜진다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/users/me', createAdminUserDetail());
    await setupUserDetailMocks(page, 1);
    await mockApi(page, 'GET', '/api/v1/roles', [
      createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true }),
      createRole({ id: 3, name: 'EDITOR', description: '편집자', isSystem: false }),
    ]);
    const permissions = await pausePermissionsQuery(page, '/admin/users/1', [
      'user:read',
      'user:write',
      'role:read',
      'role:assign',
    ]);
    await expect(page.getByTestId('detail-permission-offline')).toBeVisible();

    await permissions.openFailing();
    const banner = page.getByTestId('screen-permission-error-banner');
    const retry = banner.getByRole('button', { name: '다시 시도' });
    await expect(retry).toBeEnabled({ timeout: 15_000 });
    await expect(page.getByRole('checkbox', { name: /EDITOR/ })).toHaveCount(0);
    await expect(page.getByTestId('screen-permission-error')).toHaveCount(0);

    // 실패 뒤 오프라인 재시도 — 가드 배너 하나만, 게이트의 연결 대기 안내는 겹치지 않는다
    await setBrowserOnline(page, false);
    await retry.click();
    await expect(page.getByTestId('screen-permission-offline-banner')).toBeVisible();
    await expect(page.getByTestId('detail-permission-offline')).toHaveCount(0);

    permissions.succeed();
    await setBrowserOnline(page, true);
    await expect(page.getByRole('checkbox', { name: /EDITOR/ })).toBeEnabled({ timeout: 15_000 });
    await expect(page.getByTestId('screen-permission-offline-banner')).toHaveCount(0);
    await expect(page.getByTestId('screen-permission-error-banner')).toHaveCount(0);
  });
});
