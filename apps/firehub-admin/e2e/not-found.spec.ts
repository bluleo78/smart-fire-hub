import { createTenant } from './factories/platform.factory';
import { mockApi } from './fixtures/api-mock';
import { expect, test } from './fixtures/auth.fixture';

// 운영자 콘솔 404 안내(WD-1336) — 없는 주소를 조용히 목록으로 보내지 않고 안내를 보인다.
test.describe('없는 주소 404 안내', () => {
  test('없는 주소를 열면 404 안내를 보이고 주소는 그대로다', async ({ authenticatedPage: page }) => {
    await page.goto('/accounts/new');
    await expect(page.getByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeVisible();
    await expect(page).toHaveURL('/accounts/new');
  });

  test('테넌트 하위의 없는 주소도 404 안내를 보인다', async ({ authenticatedPage: page }) => {
    await page.goto('/tenants/8/edit');
    await expect(page.getByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeVisible();
    await expect(page).toHaveURL('/tenants/8/edit');
  });

  test('「테넌트 목록으로」를 누르면 /tenants 로 간다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', [createTenant({ id: 1, name: '한빛소방서', slug: 'hanbit' })]);
    await page.goto('/accounts/new');
    await page.getByRole('button', { name: '테넌트 목록으로' }).click();
    await expect(page).toHaveURL('/tenants');
  });

  test('앱 안에서 이동해 온 404 에서 「이전 페이지로」는 직전 화면으로 돌아간다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', [createTenant({ id: 1, name: '한빛소방서', slug: 'hanbit' })]);
    await page.goto('/tenants');
    // page.goto 는 매번 새로 불러 history.state.idx 가 0 이 되므로, 앱 안 이동(idx 1)을 라우터가 보는 방식으로 흉내 낸다.
    await page.evaluate(() => {
      window.history.pushState({ idx: 1, key: 'wd1336' }, '', '/accounts/new');
      window.dispatchEvent(new PopStateEvent('popstate', { state: { idx: 1, key: 'wd1336' } }));
    });
    await expect(page.getByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toBeVisible();
    const before = await page.evaluate(() => window.history.length);
    await page.getByRole('button', { name: '이전 페이지로' }).click();
    // 폴백(navigate('/tenants'))과 구분한다 — 폴백은 항목을 새로 쌓아 history 길이가 늘고, 뒤로 가기는 그대로다.
    await expect(page).toHaveURL('/tenants');
    expect(await page.evaluate(() => window.history.length)).toBe(before);
    await expect(page.getByRole('heading', { name: '페이지를 찾을 수 없습니다' })).toHaveCount(0);
  });

  test('새 탭처럼 기록 없이 바로 연 404 에서 「이전 페이지로」는 테넌트 목록으로 보낸다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', [createTenant({ id: 1, name: '한빛소방서', slug: 'hanbit' })]);
    // 이 페이지의 첫 진입(history.state.idx 없음/0)이라 navigate(-1) 이면 about:blank 로 나가 버린다.
    await page.goto('/accounts/new');
    await page.getByRole('button', { name: '이전 페이지로' }).click();
    await expect(page).toHaveURL('/tenants');
  });
});
