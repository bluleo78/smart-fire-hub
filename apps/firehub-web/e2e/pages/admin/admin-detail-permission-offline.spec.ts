import type { Page } from '@playwright/test';

import { PERMISSIONS_OFFLINE_MESSAGE } from '../../../src/hooks/useOnlineStatus';
import { createAdminUserDetail, createRole } from '../../factories/auth.factory';
import { setupRoleDetailMocks, setupUserDetailMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { pausePermissionsQuery, setBrowserOnline } from '../../fixtures/permissions-offline.fixture';

/**
 * WD-1238: 관리 상세 화면(사용자·역할 상세)이 권한을 모르는 채 첫 렌더 값으로 역할 할당·권한 편집 가능 여부를 고정하던 결함.
 * 권한 조회가 오프라인으로 멈추면 ADMIN 은 가드가 그대로 들이므로, 상세가 빈 권한으로 그려져 읽기 전용에 갇힐 수 있다.
 * - 멈춘 동안에는 연결 대기 안내를 보이고, 연결되어 권한을 받으면 역할 할당이 켜진다.
 * - 온라인이라도 권한 응답이 늦으면 골격을 보인 뒤 받은 권한으로 그린다.
 * - 권한 조회가 실패하면(ADMIN) 빈 권한으로 그리지 않고 다시 시도를 준다. 다시 받으면 역할 할당이 켜진다.
 */
const GRANTED = ['user:read', 'user:write', 'role:read', 'role:assign'];

/**
 * 역할 목록 — 시스템 USER 는 기본 역할이라 항상 잠겨 있어(WD-1197) 「켜졌는가」 판정에 쓸 수 없다.
 * 잠금 사유가 권한뿐인 사용자 정의 역할 EDITOR 를 덧붙여 이 체크박스로 역할 할당 활성 여부를 본다.
 */
async function mockRoles(page: Page) {
  await mockApi(page, 'GET', '/api/v1/roles', [
    createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true }),
    createRole({ id: 3, name: 'EDITOR', description: '편집자', isSystem: false }),
  ]);
}

/** ADMIN 으로 사용자 1 상세를 여는 공통 준비 — 내 정보·사용자 상세·역할 목록(EDITOR 포함) */
async function setupAdminUserDetail(page: Page) {
  await mockApi(page, 'GET', '/api/v1/users/me', createAdminUserDetail());
  await setupUserDetailMocks(page, 1);
  await mockRoles(page);
}

test.describe('관리 상세 — 권한 조회 오프라인 멈춤 (WD-1238)', () => {
  test('사용자 상세 — 멈춘 동안 연결 대기 안내, 연결되어 권한을 받으면 역할 할당이 켜진다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminUserDetail(page);
    const permissions = await pausePermissionsQuery(page, '/admin/users/1', GRANTED);

    await expect(page.getByTestId('detail-permission-offline')).toBeVisible();
    await expect(page.getByTestId('detail-permission-offline')).toContainText(PERMISSIONS_OFFLINE_MESSAGE);
    await expect(page.getByRole('checkbox', { name: /EDITOR/ })).toHaveCount(0);

    await permissions.open();
    await expect(page.getByRole('checkbox', { name: /EDITOR/ })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /EDITOR/ })).toBeEnabled();
    await expect(page.getByRole('button', { name: '역할 저장' })).toBeVisible();
    await expect(page.getByTestId('detail-permission-offline')).toHaveCount(0);
  });

  test('사용자 상세 — 온라인에서 권한 응답이 늦으면 권한을 받은 뒤에 그린다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminUserDetail(page);
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/v1/auth/me/permissions', async (route) => {
      await gate;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(GRANTED) });
    });
    await page.goto('/admin/users/1');

    // 온라인 로딩은 라우트 가드의 골격이 먼저 받는다 — 상세(게이트)의 골격은 가드가 멈춤 중 ADMIN 을 들인 경우의 방어선이다
    await expect(page.getByTestId('screen-permission-loading')).toBeVisible();
    await expect(page.getByTestId('detail-permission-offline')).toHaveCount(0);
    await expect(page.getByRole('checkbox', { name: /EDITOR/ })).toHaveCount(0);

    release();
    await expect(page.getByRole('checkbox', { name: /EDITOR/ })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /EDITOR/ })).toBeEnabled();
  });

  test('역할 상세 — 멈춘 동안 연결 대기 안내, 연결되어 권한을 받으면 권한 편집이 켜진다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/users/me', createAdminUserDetail());
    await setupRoleDetailMocks(page, 3);
    const permissions = await pausePermissionsQuery(page, '/admin/roles/3', [
      'role:read',
      'role:write',
      'permission:read',
    ]);

    await expect(page.getByTestId('detail-permission-offline')).toBeVisible();
    await expect(page.getByRole('button', { name: '권한 저장' })).toHaveCount(0);

    await permissions.open();
    await expect(page.getByRole('button', { name: '권한 저장' })).toBeVisible();
    // 첫 권한(DATASET_READ, id 1)의 체크박스 — 권한 편집 영역의 것만 집는다
    await expect(page.locator('#perm-1')).toBeEnabled();
    await expect(page.getByTestId('detail-permission-offline')).toHaveCount(0);
  });

  test('사용자 상세 — 권한 조회가 실패하면 다시 시도를 주고, 다시 받으면 역할 할당이 켜진다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminUserDetail(page);
    // 처음 요청들(재시도 포함)은 500, 「다시 시도」를 누른 뒤부터 권한을 준다
    let fail = true;
    await page.route('**/api/v1/auth/me/permissions', async (route) => {
      if (fail) {
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'boom' }) });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(GRANTED) });
    });
    let hits = 0;
    page.on('request', (r) => {
      if (r.url().includes('/api/v1/auth/me/permissions')) hits += 1;
    });
    await page.goto('/admin/users/1');

    const retry = page.getByTestId('detail-permission-error').getByRole('button', { name: '다시 시도' });
    // 요청이 멎어 「다시 시도」가 켜진 때를 기준점으로 삼는다
    await expect(retry).toBeEnabled({ timeout: 15_000 });
    await expect(page.getByRole('checkbox', { name: /EDITOR/ })).toHaveCount(0);
    // 실패 뒤 요청이 끝없이 이어지지 않는다 — 요청 수가 멎은 뒤(두 번 읽어 같을 때) 더 늘지 않는다.
    // 예전에는 가드 골격 ↔ 화면이 번갈아 그려지며 몇 초 만에 수십 번 요청했다. 끝없음은 시간을 두고서만 볼 수 있다.
    let last = -1;
    await expect
      .poll(
        () => {
          const same = hits === last;
          last = hits;
          return same;
        },
        { intervals: [300] },
      )
      .toBe(true);
    const settled = hits;
    await page.waitForTimeout(1500);
    expect(hits).toBe(settled);

    fail = false;
    await retry.click();
    await expect(page.getByRole('checkbox', { name: /EDITOR/ })).toBeEnabled();
    await expect(page.getByRole('button', { name: '역할 저장' })).toBeVisible();
    await expect(page.getByTestId('detail-permission-error')).toHaveCount(0);
  });

  test('사용자 상세 — 다시 시도가 도는 동안 버튼이 꺼지고, 또 실패하면 다시 켜진다', async ({ authenticatedPage: page }) => {
    await setupAdminUserDetail(page);
    // 「다시 시도」 요청만 붙잡았다가 다시 실패시킨다
    let holdNext = false;
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/api/v1/auth/me/permissions', async (route) => {
      if (holdNext) await held;
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'boom' }) });
    });
    await page.goto('/admin/users/1');
    const banner = page.getByTestId('detail-permission-error');
    await expect(banner.getByRole('button', { name: '다시 시도' })).toBeEnabled({ timeout: 15_000 });

    holdNext = true;
    await banner.getByRole('button', { name: '다시 시도' }).click();
    await expect(banner.getByRole('button', { name: '다시 불러오는 중…' })).toBeDisabled();

    release();
    await expect(banner.getByRole('button', { name: '다시 시도' })).toBeEnabled({ timeout: 15_000 });
    await expect(page.getByRole('checkbox', { name: /EDITOR/ })).toHaveCount(0);
  });

  test('사용자 상세 — 실패 뒤 오프라인에서 다시 부르면 실패 안내 대신 연결 대기 안내를 보인다', async ({
    authenticatedPage: page,
  }) => {
    await setupAdminUserDetail(page);
    await page.route('**/api/v1/auth/me/permissions', async (route) => {
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: 'boom' }) });
    });
    await page.goto('/admin/users/1');
    const retry = page.getByTestId('detail-permission-error').getByRole('button', { name: '다시 시도' });
    await expect(retry).toBeEnabled({ timeout: 15_000 });

    await setBrowserOnline(page, false);
    await retry.click();
    await expect(page.getByTestId('detail-permission-offline')).toBeVisible();
    await expect(page.getByTestId('detail-permission-error')).toHaveCount(0);
  });
});
