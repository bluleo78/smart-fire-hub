import { createAiCredential, createAiSettings } from '../../factories/admin.factory';
import {
  mockAiClassifyCredential,
  mockAiCredential,
  setupAdminAuth,
  setupSettingsMocks,
} from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { setupSecurityLevelMocks } from '../../fixtures/security-level.fixture';

/**
 * WD-1252 — 설정 탭을 주소(?tab=)에 담는다.
 *
 * 남은 시험 하나는 새로고침 뒤에도 고른 탭이 유지되는지다 — 실제 문서 새로고침이라 `@platform`.
 * 잘못된 tab 값·권한 없는 security·늦은 권한 응답·ai-classify 진입 조회 네 가지는 happy-dom + MSW 로
 * 재지되어 `src/pages/admin/SettingsPage.screen.test.tsx` 로 옮겼다(WD-1435 Task 1).
 */
test.describe('설정 탭 주소 보존(WD-1252)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupSettingsMocks(page, { ai: createAiSettings() });
    await mockAiCredential(page, createAiCredential());
    await mockAiClassifyCredential(page);
    await setupSecurityLevelMocks(page);
  });

  test('탭을 고르면 주소에 담기고 새로고침해도 유지된다', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    await page.goto('/admin/settings');
    await page.getByRole('tab', { name: '이메일' }).click();
    await expect(page).toHaveURL(/[?&]tab=email(&|$)/);
    await page.reload();
    await expect(page.getByRole('tab', { name: '이메일' })).toHaveAttribute('aria-selected', 'true');
    // 기본 탭으로 돌아오면 주소에서 tab 이 빠진다.
    await page.getByRole('tab', { name: 'AI 에이전트' }).click();
    await expect(page).toHaveURL(/\/admin\/settings$/);
  });
});
