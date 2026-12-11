import { createAdminUserDetail, createUserDetail } from '../../factories/auth.factory';
import { setupApiConnectionListMocks, setupUserListMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { gotoWithPermissions, sidebarLink } from '../../fixtures/permission-nav';

/**
 * 관리 화면 권한 기반 접근 (WD-121).
 *
 * 관리 화면은 예전에 역할 이름(ADMIN)으로만 열려, 역할에 user:read·role:read·audit:read 를 줘도 웹에서 아무 효과가 없었고
 * 「자동화 > API 연결」은 모두에게 보이는데 누르면 말없이 홈으로 튕겼다. 이제 화면·메뉴는 화면별 권한 코드(ADMIN 은 전부)로,
 * 화면 안 추가·수정·삭제 버튼은 서버가 막는 권한 코드로만 노출하고, 권한 없는 직접 URL 은 레이아웃 안 안내를 보인다.
 *
 * 권한 코드별 메뉴·버튼·안내·역할 잠금·저장 payload 는 vitest 가 맡는다 — adminPermissionAccess.test.tsx.
 * 여기에는 사이드바에서 라우트까지 가는 대표 흐름(사이드바 메뉴 → 목록, @flow — 화면당 @wiring 은 api-connections.spec.ts 가 맡는다)과, 하드 이동으로 사용자가 바뀌는 로그아웃 → 다른 사용자 로그인(@platform)만 남긴다.
 *
 * 기본 사용자(authenticatedPage)는 USER 역할(비 ADMIN)이고, 권한 코드는 각 테스트가 /auth/me/permissions 로 준다.
 */

const FORBIDDEN_MESSAGE = '이 화면을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.';

// 일반 USER 역할의 시드 권한(V1·V26) — apiconnection:read 를 기본으로 가진다.
const USER_ROLE_PERMISSIONS = ['user:read:self', 'user:write:self', 'apiconnection:read'];

test.describe('API 연결 — apiconnection:read', () => {
  test(
    '일반 USER 가 「자동화 > API 연결」을 누르면 홈으로 튕기지 않고 목록이 열린다',
    { tag: ['@flow', '@smoke'] },
    async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/v1/auth/me/permissions', USER_ROLE_PERMISSIONS);
      await setupApiConnectionListMocks(page);

      await gotoWithPermissions(page, '/');
      await sidebarLink(page, 'API 연결').click();
      await expect(page).toHaveURL(/\/admin\/api-connections$/);
      await expect(page.getByRole('heading', { level: 1, name: 'API 연결 관리' })).toBeVisible();
      await expect(page.getByRole('cell', { name: '공공 데이터 API', exact: true })).toBeVisible();
      // 읽기만 가능 — 새 연결·전체 갱신·삭제 진입점이 없다.
      await expect(page.getByRole('button', { name: '새 연결' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: '전체 갱신' })).toHaveCount(0);
      await expect(page.getByRole('row', { name: /공공 데이터 API/ }).getByRole('button')).toHaveCount(0);
      // USER 는 관리 권한이 하나도 없으므로 「관리」 그룹은 통째로 없다.
      await expect(page.getByRole('navigation').getByRole('button', { name: '관리', exact: true })).toHaveCount(0);
    },
  );
});

test.describe('로그아웃 후 다른 사용자 로그인', () => {
  test(
    'A(관리 권한)로 로그인했다가 로그아웃하고 새로고침 없이 B(권한 없음)로 로그인하면 A 의 권한이 남지 않는다',
    { tag: '@platform' },
    async ({ authMockedPage: page }) => {
      // A: ADMIN 역할 + 관리 권한
      await mockApi(page, 'GET', '/api/v1/users/me', createAdminUserDetail({ id: 2, name: '관리자 A' }));
      await mockApi(page, 'GET', '/api/v1/auth/me/permissions', ['user:read', 'role:read', 'audit:read', 'apiconnection:read']);
      await mockApi(page, 'POST', '/api/v1/auth/logout', {});
      await setupUserListMocks(page);

      await page.goto('/login');
      await page.getByLabel('아이디 (이메일)').fill('a@example.com');
      await page.getByLabel('비밀번호', { exact: true }).fill('password123');
      await page.getByRole('button', { name: '로그인' }).click();
      await expect(page).toHaveURL(/\/$/);
      await expect(sidebarLink(page, '사용자 관리')).toBeVisible();

      // 로그아웃 — /login 으로 하드 리로드해 캐시를 비운다(WD-276). 권한이 캐시에 남지 않는지는 여기서도 그대로 본다.
      await page.getByText('관리자 A', { exact: true }).click();
      await page.getByRole('menuitem', { name: '로그아웃' }).click();
      await page.waitForURL('**/login');

      // B: USER 역할 + 관리 권한 없음
      await mockApi(page, 'GET', '/api/v1/users/me', createUserDetail({ id: 7, name: '일반 B' }));
      const bPermissions = await mockApi(page, 'GET', '/api/v1/auth/me/permissions', [], { capture: true });
      await page.getByLabel('아이디 (이메일)').fill('b@example.com');
      await page.getByLabel('비밀번호', { exact: true }).fill('password123');
      await page.getByRole('button', { name: '로그인' }).click();
      await expect(page).toHaveURL(/\/$/);
      await expect(page.getByText('일반 B', { exact: true })).toBeVisible();

      // 새로고침 없이 앱 안에서 관리 화면으로 가면 권한 안내가 보인다 — A 의 캐시로 판정하면 목록이 열린다.
      await page.evaluate(() => {
        window.history.pushState({}, '', '/admin/users');
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await expect(page.getByTestId('screen-forbidden')).toHaveText(FORBIDDEN_MESSAGE);
      await expect(page).toHaveURL(/\/admin\/users$/);
      await expect(page.getByRole('heading', { level: 1, name: '사용자 관리' })).toHaveCount(0);
      // 레이아웃 안 — 사이드바가 함께 그려져 있다.
      await expect(sidebarLink(page, '홈')).toBeVisible();
      await expect(sidebarLink(page, '사용자 관리')).toHaveCount(0);
      await expect(page.getByRole('navigation').getByRole('button', { name: '관리', exact: true })).toHaveCount(0);
      // B 의 권한을 실제로 다시 물었다(A 의 캐시로 판정하지 않았다).
      expect(bPermissions.requests.length).toBeGreaterThan(0);
    },
  );
});
