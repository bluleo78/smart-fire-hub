import type { Page } from '@playwright/test';

import { setupAdminAuth } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 역할 관리 목록 조회 실패 표시 (WD-1350)
 * - 오류 행·「다시 시도」·빈 목록 문구·캐시 재조회의 화면 로직은 vitest(RoleListPage.test.tsx)로 옮겼다(WD-1434).
 * - 여기에는 재시도가 또 실패했을 때 키보드 초점이 「다시 시도」로 돌아오는지(브라우저 포커스 동작)만 남긴다.
 * - 앱이 5xx 를 한 번 자동 재시도하므로(src/lib/query-client.ts) 요청 수는 절대값으로 맞추지 않는다.
 */
const API = '/api/v1/roles';

/** 목록 GET 을 가로채 항상 500 으로 응답하고 요청 URL 을 모은다. */
async function mockRolesFailing(page: Page) {
  const urls: string[] = [];
  await page.route(
    (url) => url.pathname === API,
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      urls.push(route.request().url());
      return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: '역할 목록 서버 오류' }) });
    },
  );
  return { urls };
}

test('다시 시도 뒤 또 실패하면 초점이 「다시 시도」로 돌아온다 (WD-1350)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  const mock = await mockRolesFailing(page);
  await page.goto('/admin/roles');

  const retry = page.getByRole('button', { name: '다시 시도' });
  await expect(retry).toBeVisible();
  const before = mock.urls.length;
  await retry.click();

  await expect.poll(() => mock.urls.length).toBeGreaterThan(before);
  await expect(page.getByRole('alert')).toContainText('역할 목록 서버 오류');
  await expect(retry).toBeFocused();
});
