/**
 * 워크스페이스(테넌트) 선택 게이트 E2E.
 *
 * <p>검증 대상은 "인증됐지만 토큰에 테넌트가 없는" 상태의 처리다. 이 상태는 두 경로로 생긴다 —
 * 로그인 시 멤버십이 2개 이상이라 백엔드가 자동 선택을 하지 않은 경우, 그리고 세션 중 테넌트가
 * 정지돼 `refresh` 가 토큰을 강등한 경우. 둘 다 `refresh` 응답의 `activeTenantId === null` 로
 * 나타나므로 여기서는 그 응답을 모킹해 재현한다.
 *
 * <p>WD-1440: 선택 화면·정지 안내·게이트·세션 중 강등 등 브라우저가 필요 없는 검증은 src/pages/SelectTenantPage.test.tsx(vitest)로 옮겼다.
 * 여기에는 선택 → 하드 리로드(window.location.assign) → 앱 진입 전 구간만 남긴다(@platform, 화면 대표 흐름 @wiring).
 */
import type { TokenResponse } from '../../src/types/auth';
import type { MembershipResponse } from '../../src/types/tenant';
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

test.describe('워크스페이스 선택 게이트', () => {
  // ST-02: 선택 → API payload → 재진입까지 전체 파이프라인. refresh 응답을 선택 전후로 바꿔
  // 하드 리로드 후 앱이 실제로 열리는 것까지 확인한다(상태만 갱신하면 이 검증이 불가능하다).
  test('ST-02: 워크스페이스를 선택하면 tenantId가 전달되고 앱으로 진입한다', { tag: ['@platform', '@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    let selected = false;
    const capturedPayloads: unknown[] = [];

    // refresh 는 선택 전에는 미선택 토큰, 선택 후에는 선택된 토큰을 준다 — 하드 리로드 뒤의
    // 부팅이 이 응답 하나로 테넌트 상태를 복원하기 때문에 이 전환이 곧 검증 대상이다.
    await page.route(
      (url) => url.pathname === '/api/v1/auth/refresh',
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(
            selected
              ? { ...MOCK_TOKEN_RESPONSE, activeTenantId: TENANT_B.tenantId, memberships: [TENANT_A, TENANT_B] }
              : tenantLessToken([TENANT_A, TENANT_B]),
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

    await page.goto('/');
    await page.getByRole('button', { name: `${TENANT_B.tenantName} 워크스페이스 선택` }).click();

    // payload 검증
    await expect.poll(() => capturedPayloads.length).toBeGreaterThan(0);
    expect(capturedPayloads[0]).toEqual({ tenantId: TENANT_B.tenantId });
    // 하드 리로드 후 선택 화면이 사라지고 앱이 열린다.
    await expect(page.getByRole('heading', { name: '워크스페이스 선택' })).toBeHidden();
  });
});
