/**
 * 워크스페이스(테넌트) 선택 게이트 E2E.
 *
 * <p>검증 대상은 "인증됐지만 토큰에 테넌트가 없는" 상태의 처리다. 이 상태는 두 경로로 생긴다 —
 * 로그인 시 멤버십이 2개 이상이라 백엔드가 자동 선택을 하지 않은 경우, 그리고 세션 중 테넌트가
 * 정지돼 `refresh` 가 토큰을 강등한 경우. 둘 다 `refresh` 응답의 `activeTenantId === null` 로
 * 나타나므로 여기서는 그 응답을 모킹해 재현한다.
 *
 * <p>WD-1440: 선택 화면·정지 안내·게이트·세션 중 강등 등 브라우저가 필요 없는 검증은 src/pages/SelectTenantPage.test.tsx(vitest)로 옮겼다.
 * 여기에는 선택 → 하드 리로드 → 앱 진입 전 구간과, 리로드 뒤 어느 주소가 열리는지(WD-2064)만 남긴다(@platform, 화면 대표 흐름 @wiring).
 */
import type { Page } from '@playwright/test';

import type { TokenResponse } from '../../src/types/auth';
import type { MembershipResponse } from '../../src/types/tenant';
import { createUser } from '../factories/auth.factory';
import { mockApi } from '../fixtures/api-mock';
import { expect, MOCK_TOKEN_RESPONSE, test } from '../fixtures/auth.fixture';

const TENANT_A: MembershipResponse = {
  tenantId: 11,
  tenantSlug: 'alpha',
  tenantName: '알파 워크스페이스',
  role: 'OWNER',
};
const TENANT_B: MembershipResponse = {
  tenantId: 22,
  tenantSlug: 'beta',
  tenantName: '베타 워크스페이스',
  role: 'MEMBER',
};

/** 테넌트 미선택(또는 강등) 상태의 토큰 응답. */
function tenantLessToken(memberships: MembershipResponse[]): TokenResponse {
  return { ...MOCK_TOKEN_RESPONSE, activeTenantId: null, memberships, unavailableWorkspaces: [] };
}

/**
 * 선택 전후를 흉내 내는 refresh·select-tenant 목. 돌려주는 배열에 select-tenant 요청 본문이 쌓인다.
 * refresh 는 선택 전에는 미선택 토큰, 선택 후에는 선택된 토큰을 준다 — 하드 리로드 뒤의
 * 부팅이 이 응답 하나로 테넌트 상태를 복원하기 때문에 이 전환이 곧 검증 대상이다.
 * passwordChanged 를 주면 선택 전 토큰의 비밀번호 변경 강제 표식이 그 값에 따라 켜지고 꺼진다(WD-2094).
 */
async function mockSelectTenantFlow(page: Page, passwordChanged: () => boolean = () => true): Promise<unknown[]> {
  let selected = false;
  const capturedPayloads: unknown[] = [];
  await page.route(
    (url) => url.pathname === '/api/v1/auth/refresh',
    (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          selected
            ? { ...MOCK_TOKEN_RESPONSE, activeTenantId: TENANT_B.tenantId, memberships: [TENANT_A, TENANT_B] }
            : { ...tenantLessToken([TENANT_A, TENANT_B]), mustChangePassword: !passwordChanged() },
        ),
      }),
  );
  await page.route(
    (url) => url.pathname === '/api/v1/auth/select-tenant',
    (route) => {
      capturedPayloads.push(route.request().postDataJSON());
      selected = true;
      // 실제 백엔드처럼 memberships 는 빈 배열로 준다 — 이걸로 기존 목록을 덮으면 안 된다.
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...MOCK_TOKEN_RESPONSE, activeTenantId: TENANT_B.tenantId, memberships: [] }),
      });
    },
  );
  return capturedPayloads;
}

/** 링크로 열려던 보호 화면 주소 — 쿼리와 해시가 모두 있어야 「그대로 남는가」를 볼 수 있다. */
const DEEP_LINK = '/data/datasets?search=abc#row-3';

/** 로그인 화면에서 테스트 계정으로 로그인한다. */
async function loginViaForm(page: Page) {
  await page.getByLabel('아이디 (이메일)').fill('test@example.com');
  await page.getByLabel('비밀번호', { exact: true }).fill('testpassword123');
  await page.getByRole('button', { name: '로그인' }).click();
}

/** 로그아웃 상태로 딥링크를 열고 로그인해 선택 화면까지 간다. */
async function openDeepLinkAndLogin(page: Page) {
  // 로그인 응답도 멤버십이 둘이라 테넌트가 없다
  await mockApi(page, 'POST', '/api/v1/auth/login', tenantLessToken([TENANT_A, TENANT_B]));
  await page.goto(DEEP_LINK);
  await loginViaForm(page);
  await expect(page.getByRole('heading', { name: '워크스페이스 선택' })).toBeVisible();
}

const selectTenantB = (page: Page) => page.getByRole('button', { name: `${TENANT_B.tenantName} 워크스페이스 선택` }).click();

test.describe('워크스페이스 선택 게이트', () => {
  // ST-02: 선택 → API payload → 재진입까지 전체 파이프라인. refresh 응답을 선택 전후로 바꿔
  // 하드 리로드 후 앱이 실제로 열리는 것까지 확인한다(상태만 갱신하면 이 검증이 불가능하다).
  test('ST-02: 워크스페이스를 선택하면 tenantId가 전달되고 앱으로 진입한다', { tag: ['@platform', '@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    const capturedPayloads = await mockSelectTenantFlow(page);

    await page.goto('/');
    await selectTenantB(page);

    // payload 검증
    await expect.poll(() => capturedPayloads.length).toBeGreaterThan(0);
    expect(capturedPayloads[0]).toEqual({ tenantId: TENANT_B.tenantId });
    // 하드 리로드 후 선택 화면이 사라지고 앱이 열린다.
    await expect(page.getByRole('heading', { name: '워크스페이스 선택' })).toBeHidden();
  });

  test('ST-14: 링크로 들어와 로그인한 뒤 워크스페이스를 고르면 열려던 주소가 열린다 (WD-2064)', { tag: '@platform' }, async ({ authMockedPage: page }) => {
    await mockSelectTenantFlow(page);
    await openDeepLinkAndLogin(page);

    // 문서를 다시 읽으면 사라지는 표식 — 상태만 갱신하고 넘어간 것이 아닌지 본다
    await page.evaluate(() => Object.assign(window, { __beforeSelect: true }));
    await selectTenantB(page);

    await expect(page.getByRole('navigation').first()).toBeVisible();
    expect(await page.evaluate(() => '__beforeSelect' in window)).toBe(false);
    await expect(page).toHaveURL(DEEP_LINK);
  });

  test('ST-15: 선택 화면에서 로그아웃하고 다시 로그인하면 앞 사람이 열려던 주소가 아니라 홈으로 들어간다 (WD-276)', { tag: '@platform' }, async ({ authMockedPage: page }) => {
    await mockSelectTenantFlow(page);
    await mockApi(page, 'POST', '/api/v1/auth/logout', {});
    await openDeepLinkAndLogin(page);

    await page.getByRole('button', { name: '로그아웃' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await loginViaForm(page);
    await selectTenantB(page);

    await expect(page.getByRole('navigation').first()).toBeVisible();
    await expect(page).toHaveURL('/');
  });

  test('ST-18: 임시 비밀번호로 로그인하면 비밀번호 변경과 워크스페이스 선택을 거쳐 열려던 주소가 열린다 (WD-2094)', { tag: '@platform' }, async ({ authMockedPage: page }) => {
    let changed = false;
    await mockSelectTenantFlow(page, () => changed);
    await mockApi(page, 'POST', '/api/v1/auth/login', { ...tenantLessToken([TENANT_A, TENANT_B]), mustChangePassword: true });
    await mockApi(page, 'GET', '/api/v1/auth/me', createUser({ mustChangePassword: true }));
    await page.route((url) => url.pathname === '/api/v1/users/me/password', (route) => {
      changed = true;
      return route.fulfill({ status: 204 });
    });

    await page.goto(DEEP_LINK);
    await loginViaForm(page);
    await page.getByLabel(/^현재\(임시\) 비밀번호\*?$/).fill('testpassword123');
    await page.getByLabel(/^새 비밀번호\*?$/).fill('NewPass1x');
    await page.getByLabel(/^새 비밀번호 확인\*?$/).fill('NewPass1x');
    await page.getByRole('button', { name: '변경하고 계속' }).click();
    await selectTenantB(page);

    await expect(page.getByRole('navigation').first()).toBeVisible();
    await expect(page).toHaveURL(DEEP_LINK);
  });
});
