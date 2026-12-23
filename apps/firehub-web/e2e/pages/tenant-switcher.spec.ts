/**
 * 사이드바 하단 워크스페이스 전환 UI E2E.
 *
 * <p>검증의 축은 둘이다 — (1) 선택지가 하나면 **표시 전용**이어야 한다(누를 수 있는데 아무 일도
 * 없는 버튼을 만들지 않는다), (2) 둘 이상이면 전환이 `tenantId` 를 정확히 실어 보내고 하드 리로드
 * 후 새 워크스페이스로 들어간다.
 *
 * <p>WD-1440: 표시 전용·드롭다운 목록·거부·현재 항목 재선택 등 브라우저가 필요 없는 검증은 src/components/layout/TenantSwitcher.test.tsx(vitest)로 옮겼다.
 * 여기에는 전환 → 하드 리로드 → 새 워크스페이스 진입 전 구간만 남긴다(@platform, 화면 대표 흐름 @wiring).
 * 편집 중 전환의 이탈 확인이 브라우저 확인 창 없이 하드 이동하는지도 본다(WD-1800).
 */
import type { Page } from '@playwright/test';

import type { TokenResponse } from '../../src/types/auth';
import type { MembershipResponse } from '../../src/types/tenant';
import { setupNewQueryEditorMocks } from '../fixtures/analytics.fixture';
import { expect, MOCK_TOKEN_RESPONSE, test } from '../fixtures/auth.fixture';
import { expectUnsavedChangesDialogOpen, unsavedChangesDialog } from '../fixtures/dialog.fixture';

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

/** 활성 테넌트와 목록을 지정한 토큰 응답. */
function tokenWith(activeTenantId: number, memberships: MembershipResponse[]): TokenResponse {
  return { ...MOCK_TOKEN_RESPONSE, activeTenantId, memberships };
}

const SWITCH_TRIGGER = `워크스페이스 전환 (현재: ${TENANT_A.tenantName})`;

/** A 로 시작해 전환 요청 뒤에는 B 를 주는 토큰 모킹. 돌려주는 배열에 전환 요청 본문이 쌓인다. */
async function mockTenantSwitch(page: Page): Promise<unknown[]> {
  let switched = false;
  const capturedPayloads: unknown[] = [];

  await page.route(
    (url) => url.pathname === '/api/v1/auth/refresh',
    (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          tokenWith(switched ? TENANT_B.tenantId : TENANT_A.tenantId, [TENANT_A, TENANT_B]),
        ),
      }),
  );
  await page.route(
    (url) => url.pathname === '/api/v1/auth/select-tenant',
    (route) => {
      capturedPayloads.push(route.request().postDataJSON());
      switched = true;
      // 실제 백엔드처럼 memberships 는 빈 배열 — 이걸로 목록을 덮으면 전환 후 칩이 빈다.
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ ...MOCK_TOKEN_RESPONSE, activeTenantId: TENANT_B.tenantId, memberships: [] }),
      });
    },
  );
  return capturedPayloads;
}

test.describe('워크스페이스 전환 UI', () => {
  // TS-03: 전환 → payload → 하드 리로드 후 새 워크스페이스 진입까지 전 구간.
  test('TS-03: 다른 워크스페이스를 고르면 tenantId를 전달하고 그 워크스페이스로 진입한다', { tag: ['@platform', '@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    const capturedPayloads = await mockTenantSwitch(page);

    await page.goto('/');
    await page.getByRole('button', { name: SWITCH_TRIGGER }).click();
    await page.getByRole('menuitem').filter({ hasText: TENANT_B.tenantName }).click();

    await expect.poll(() => capturedPayloads.length).toBeGreaterThan(0);
    expect(capturedPayloads[0]).toEqual({ tenantId: TENANT_B.tenantId });
    // 하드 리로드 후 트리거가 새 워크스페이스를 현재로 표시한다 — 목록이 유지됐다는 증거도 된다
    // (덮였다면 일치 항목이 없어 컴포넌트가 아무것도 그리지 않는다).
    await expect(
      page.getByRole('button', { name: `워크스페이스 전환 (현재: ${TENANT_B.tenantName})` }),
    ).toBeVisible();
  });

  test('편집 중 전환은 묻고, 취소 뒤 열린 목록에서 다시 골라 이탈하면 브라우저 확인 없이 전환한다 (WD-1800)', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
    const capturedPayloads = await mockTenantSwitch(page);
    await setupNewQueryEditorMocks(page);
    // 브라우저(beforeunload) 확인 창이 뜨면 세고 받아들인다
    let browserDialogs = 0;
    page.on('dialog', (dialog) => {
      browserDialogs += 1;
      void dialog.accept();
    });

    await page.goto('/analytics/queries/new');
    await page.locator('.cm-content').click();
    await page.keyboard.type('SELECT 1');
    await expect(page.getByText('미저장 변경사항')).toBeVisible();

    const guard = unsavedChangesDialog(page);
    const target = page.getByRole('menuitem').filter({ hasText: TENANT_B.tenantName });
    await page.getByRole('button', { name: SWITCH_TRIGGER }).click();
    await target.click();
    await expectUnsavedChangesDialogOpen(page);
    await guard.getByRole('button', { name: '취소' }).click();
    await expect(guard).toBeHidden();
    await expect(page.locator('.cm-content')).toContainText('SELECT 1');
    expect(capturedPayloads).toHaveLength(0);

    await target.click();
    await expectUnsavedChangesDialogOpen(page);
    await guard.getByRole('button', { name: '이탈' }).click();
    await expect(
      page.getByRole('button', { name: `워크스페이스 전환 (현재: ${TENANT_B.tenantName})` }),
    ).toBeVisible();
    expect(capturedPayloads).toEqual([{ tenantId: TENANT_B.tenantId }]);
    expect(browserDialogs).toBe(0);
  });
});
