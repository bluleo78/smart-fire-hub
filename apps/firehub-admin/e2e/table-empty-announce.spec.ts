import { createAccountPage, createAuditPage } from './factories/platform.factory';
import { mockApi } from './fixtures/api-mock';
import { expect, test } from './fixtures/auth.fixture';

// WD-1269: 목록의 0건 안내가 role="status" 라이브 리전 안에 있어 스크린리더가 낭독해야 한다(WCAG 4.1.3).
// 지연 낭독(WD-815) 뒤에는 낭독되는 노드가 aria-hidden 이 아니어야 하므로, status 안 aria-hidden 노드가 0개인지까지 본다.
test.describe('목록 검색 0건 빈 상태 낭독 (WD-1269)', () => {
  test('테넌트 목록 검색 0건 문구가 status 로 낭독된다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', []);
    await page.goto('/tenants');

    await page.getByPlaceholder('이름 또는 식별자로 검색...').fill('없는이름');

    const status = page.getByRole('status').filter({ hasText: "'없는이름'에 대한 결과가 없습니다." });
    await expect(status).toBeVisible();
    await expect(status.locator('[aria-hidden="true"]')).toHaveCount(0);
  });

  test('테넌트 목록 0건인 채 검색어만 바꿔도 status 문구가 새 검색어로 바뀐다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', []);
    await page.goto('/tenants');

    const search = page.getByPlaceholder('이름 또는 식별자로 검색...');
    await search.fill('없는이름');
    await expect(page.getByRole('status').filter({ hasText: "'없는이름'에 대한 결과가 없습니다." })).toBeVisible();

    // 같은 0건 분기에서 검색어만 바뀌면 같은 status 영역의 문구가 바뀐다 — 새 문구가 보조기술에 노출돼야 한다
    await search.fill('다른이름');
    const status = page.getByRole('status').filter({ hasText: "'다른이름'에 대한 결과가 없습니다." });
    await expect(status).toBeVisible();
    await expect(status.locator('[aria-hidden="true"]')).toHaveCount(0);
  });

  test('계정 목록 검색 0건 문구가 status 로 낭독된다', async ({ authenticatedPage: page }) => {
    // 계정 검색은 서버 쿼리(q)라 빈 페이지를 돌려줘야 0건 UI 가 나온다
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([]));
    await page.goto('/accounts');

    await page.getByRole('textbox', { name: '계정 검색' }).fill('없는이름');

    const status = page.getByRole('status').filter({ hasText: "'없는이름'에 대한 결과가 없습니다." });
    await expect(status).toBeVisible();
    await expect(status.locator('[aria-hidden="true"]')).toHaveCount(0);
  });

  test('감사 로그 0건 문구가 status 로 낭독된다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/audit-logs', createAuditPage([]));
    await page.goto('/audit-logs');

    const status = page.getByRole('status').filter({ hasText: /^감사 로그가 없습니다\.$/ });
    await expect(status).toBeVisible();
    await expect(status.locator('[aria-hidden="true"]')).toHaveCount(0);
  });
});
