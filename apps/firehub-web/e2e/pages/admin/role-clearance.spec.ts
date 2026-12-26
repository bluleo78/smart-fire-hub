import type { Page } from '@playwright/test';

import { setupAdminAuth, setupRoleDetailMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { setupSecurityLevelMocks } from '../../fixtures/security-level.fixture';

/**
 * 역할 상세 화면(RoleDetailPage)의 대표 정상 흐름 E2E — 화면 3(목업 s3): 세로 라디오 + 누적 설명, 별도 저장.
 * 라우트 → 역할 상세 페이지 → GET /roles/:id·clearance·security-levels → 열람 등급 카드 → 저장(PUT) 의 배선을 본다.
 * 미리보기·잠김 방지 2종·시스템 ADMIN 고정·이탈 경고 등 화면 로직은 vitest(RoleDetailPage.test.tsx)로 옮겼다(WD-1434).
 */
/** 역할 3(내부 자격, 사용자 14명) 상세 목과 저장 PUT 캡처 — 두 시험이 같은 화면 상태에서 시작한다. */
async function setupClearanceMocks(page: Page) {
  await setupRoleDetailMocks(page, 3, false);
  await mockApi(page, 'GET', '/api/v1/roles/3/clearance', {
    roleId: 3,
    securityLevelId: 2,
    userCount: 14,
    fixed: false,
  });
  await mockApi(page, 'POST', '/api/v1/roles/3/clearance/preview', {
    callerLostDatasetCount: 0,
    topLevelRoleCountAfter: 1,
    roleUserCount: 14,
  });
  return mockApi(page, 'PUT', '/api/v1/roles/3/clearance', {}, { status: 204, capture: true });
}

test.describe('역할 편집 — 데이터 열람 등급', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupSecurityLevelMocks(page);
  });

  test(
    '누적 설명과 함께 현재 자격이 선택돼 있고 저장 시 PUT',
    { tag: ['@wiring', '@smoke'] },
    async ({ authenticatedPage: page }) => {
      const put = await setupClearanceMocks(page);
      await page.goto('/admin/roles/3');
      const card = page.getByTestId('role-clearance-card');
      await expect(card).toContainText('이 역할이 볼 수 있는 가장 높은 보안 등급');
      await expect(card).toContainText('공개·내부 데이터셋 열람');
      await expect(card).toContainText('기밀까지 열람 — 단, 허용 목록에 있는 데이터셋만');
      await expect(card).toContainText('이 역할 사용자 14명. 여러 역할이 있으면 가장 높은 등급이 적용됩니다.');
      await expect(card.getByRole('radio', { name: /내부/ })).toBeChecked();
      await card.getByRole('radio', { name: /민감/ }).check();
      await card.getByRole('button', { name: '저장' }).click();
      expect((await put.waitForRequest()).payload).toEqual({
        securityLevelId: 3,
        expectedSecurityLevelId: 2,
      });
    },
  );

  /**
   * WD-1632: 화살표 키를 짧게 누르면(`keyboard.press` — keydown 직후 keyup) 포커스만 옮겨지고 선택은 남던 결함.
   * 실제 브라우저에서 포커스·선택·저장 payload 를 본다. 타이밍과 무관한 회귀 방어선은 radio-group.test.tsx.
   */
  test(
    '화살표 키를 짧게 눌러도 선택이 함께 바뀐다(WD-1632)',
    { tag: ['@input'] },
    async ({ authenticatedPage: page }) => {
      const put = await setupClearanceMocks(page);
      await page.goto('/admin/roles/3');
      const card = page.getByTestId('role-clearance-card');
      const internal = card.getByRole('radio', { name: /내부/ });
      const sensitive = card.getByRole('radio', { name: /민감/ });

      // 현재 자격(내부)에 포커스를 두고 아래 화살표를 한 번 짧게 누른다.
      await internal.click();
      await page.keyboard.press('ArrowDown');

      // 포커스뿐 아니라 선택도 다음 항목(민감)으로 옮겨져야 한다.
      await expect(sensitive).toBeFocused();
      await expect(sensitive).toBeChecked();
      await expect(internal).not.toBeChecked();

      // 바뀐 선택이 저장 payload 에 그대로 실린다.
      await card.getByRole('button', { name: '저장' }).click();
      expect((await put.waitForRequest()).payload).toEqual({
        securityLevelId: 3,
        expectedSecurityLevelId: 2,
      });
    },
  );

  test(
    '저장이 그사이 바뀐 등급과 충돌하면 초점이 지금 등급으로 옮겨진다(WD-2111)',
    { tag: ['@input'] },
    async ({ authenticatedPage: page }) => {
      await setupClearanceMocks(page);
      // 첫 조회는 내부(2), 저장을 거부당한 뒤의 조회는 다른 관리자가 낮춘 공개(1)
      let securityLevelId = 2;
      await page.route(
        (url) => url.pathname === '/api/v1/roles/3/clearance',
        (route) => {
          if (route.request().method() === 'PUT') {
            securityLevelId = 1;
            return route.fulfill({
              status: 409,
              contentType: 'application/json',
              body: JSON.stringify({ status: 409, code: 'EDIT_CONFLICT', message: '그사이 이 역할의 열람 등급이 바뀌었습니다.' }),
            });
          }
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ roleId: 3, securityLevelId, userCount: 14, fixed: false }),
          });
        },
      );
      await page.goto('/admin/roles/3');
      const card = page.getByTestId('role-clearance-card');
      await card.getByRole('radio', { name: /민감/ }).check();
      const save = card.getByRole('button', { name: '저장' });
      await expect(save).toBeEnabled();
      await save.focus();
      await page.keyboard.press('Enter');

      // 「저장」이 꺼져도 초점이 body 로 떨어지지 않고 새로 선택된 라디오에 남는다
      const open = card.getByRole('radio', { name: /공개/ });
      await expect(open).toBeChecked();
      await expect(open).toBeFocused();
      await expect(save).toBeDisabled();
    },
  );
});
