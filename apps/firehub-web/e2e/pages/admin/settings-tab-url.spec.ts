import { createAiCredential, createAiSettings } from '../../factories/admin.factory';
import {
  mockAiClassifyCredential,
  mockAiCredential,
  setupAdminAuth,
  setupSettingsMocks,
} from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { setupSecurityLevelMocks } from '../../fixtures/security-level.fixture';

/** WD-1252 — 설정 탭을 주소(?tab=)에 담는다: 새로고침·링크 공유에도 고른 탭이 유지된다. */
const ADMIN_PERMISSIONS = [
  'user:read', 'user:write', 'role:assign', 'role:read', 'role:write', 'role:delete', 'permission:read',
  'audit:read', 'apiconnection:read', 'apiconnection:write', 'apiconnection:delete',
  'dataset:read', 'dataset:classify', 'dataset:grant',
];

test.describe('설정 탭 주소 보존(WD-1252)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupSettingsMocks(page, { ai: createAiSettings() });
    await mockAiCredential(page, createAiCredential());
    await mockAiClassifyCredential(page);
    await setupSecurityLevelMocks(page);
  });

  test('탭을 고르면 주소에 담기고 새로고침해도 유지된다', async ({ authenticatedPage: page }) => {
    await page.goto('/admin/settings');
    await page.getByRole('tab', { name: '이메일' }).click();
    await expect(page).toHaveURL(/[?&]tab=email(&|$)/);
    await page.reload();
    await expect(page.getByRole('tab', { name: '이메일' })).toHaveAttribute('aria-selected', 'true');
    // 기본 탭으로 돌아오면 주소에서 tab 이 빠진다.
    await page.getByRole('tab', { name: 'AI 에이전트' }).click();
    await expect(page).toHaveURL(/\/admin\/settings$/);
  });

  test('잘못된 tab 값이면 기본 탭', async ({ authenticatedPage: page }) => {
    await page.goto('/admin/settings?tab=nope');
    await expect(page.getByRole('tab', { name: 'AI 에이전트' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tabpanel', { name: 'AI 에이전트' })).toBeVisible();
  });

  test('보안 권한이 없으면 ?tab=security 는 기본 탭', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/auth/me/permissions', ADMIN_PERMISSIONS);
    await page.goto('/admin/settings?tab=security');
    await expect(page.getByRole('tab', { name: 'AI 에이전트' })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('tab', { name: '데이터 보안' })).toHaveCount(0);
  });

  test('보안 권한 응답이 늦어도 ?tab=security 가 열린다', async ({ authenticatedPage: page }) => {
    await page.route(
      (url) => url.pathname === '/api/v1/auth/me/permissions',
      async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([...ADMIN_PERMISSIONS, 'security:settings']),
        });
      },
    );
    await page.goto('/admin/settings?tab=security');
    await expect(page.getByRole('tab', { name: '데이터 보안' })).toHaveAttribute('aria-selected', 'true', {
      timeout: 10_000,
    });
    await expect(page).toHaveURL(/[?&]tab=security(&|$)/);
  });

  test('?tab=ai-classify 로 들어오면 분류 자격증명을 조회한다', async ({ authenticatedPage: page }) => {
    let gets = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/settings/ai-classify-credential',
      (route) => {
        if (route.request().method() === 'GET') gets += 1;
        return route.fallback();
      },
    );
    await page.goto('/admin/settings?tab=ai-classify');
    await expect(page.getByRole('tabpanel', { name: 'AI 분류' })).toBeVisible();
    await expect(page.getByText('분류 모델 설정')).toBeVisible();
    expect(gets).toBe(1);
  });
});
