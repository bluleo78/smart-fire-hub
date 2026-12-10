import type { Page } from '@playwright/test';

import { createMember, createTenant } from './factories/platform.factory';
import { mockApi } from './fixtures/api-mock';
import { expect, test } from './fixtures/auth.fixture';

// WD-1405: 멤버 수백 명을 한 번에 그리면 긴 작업이 한 덩어리로 돌았다 — 50명씩 페이지로 나눠 그린다.
// 서버는 멤버 전체 배열을 주므로(페이징 파라미터 없음) 페이지 나누기는 화면 쪽이 한다.
const ROWS = 'table[aria-label="테넌트 멤버 목록"] tbody tr';

/** user0 ~ user(count-1) 멤버를 모킹해 테넌트 상세를 연다. 첫 사람만 OWNER. */
async function openWithMembers(page: Page, count: number, path = '/tenants/1') {
  const members = Array.from({ length: count }, (_, i) =>
    createMember({
      userId: 100 + i,
      username: `user${i}`,
      email: `user${i}@example.com`,
      role: i === 0 ? 'OWNER' : 'MEMBER',
      status: 'ACTIVE',
      accountActive: true,
    }),
  );
  await mockApi(
    page,
    'GET',
    '/api/platform/tenants/1',
    createTenant({ id: 1, name: '한빛소방서', slug: 'hanbit', status: 'ACTIVE', memberCount: count }),
  );
  await mockApi(page, 'GET', '/api/platform/tenants/1/members', members);
  await page.goto(path);
}

test.describe('테넌트 상세 멤버 표 페이지네이션 (WD-1405)', () => {
  test('멤버 120명은 첫 페이지에 50행만 그리고 다음·마지막 페이지로 넘어간다', async ({ authenticatedPage: page }) => {
    await openWithMembers(page, 120);

    // (a) 첫 페이지: 정확히 50행, user49 까지.
    await expect(page.getByRole('cell', { name: 'user49@example.com', exact: true })).toBeVisible();
    await expect(page.locator(ROWS)).toHaveCount(50);
    await expect(page.getByRole('cell', { name: 'user50@example.com', exact: true })).toHaveCount(0);
    // (b) 건수 안내.
    await expect(page.getByText('총 120건 중 1-50')).toBeVisible();

    // (c) 다음 페이지: 51-100, user50 이 보이고 user0 은 사라지며 주소에 page=1.
    await page.getByRole('button', { name: '다음 페이지' }).click();
    await expect(page.getByText('총 120건 중 51-100')).toBeVisible();
    await expect(page.getByRole('cell', { name: 'user50@example.com', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'user0@example.com', exact: true })).toHaveCount(0);
    await expect(page.locator(ROWS)).toHaveCount(50);
    await expect(page).toHaveURL(/[?&]page=1(&|$)/);

    // (d) 마지막 페이지: 101-120, 20행.
    await page.getByRole('button', { name: '마지막 페이지' }).click();
    await expect(page.getByText('총 120건 중 101-120')).toBeVisible();
    await expect(page.locator(ROWS)).toHaveCount(20);
    await expect(page.getByRole('cell', { name: 'user119@example.com', exact: true })).toBeVisible();
  });

  test('범위를 넘는 page 값으로 직접 들어오면 마지막 페이지로 보정한다', async ({ authenticatedPage: page }) => {
    // (e)
    await openWithMembers(page, 120, '/tenants/1?page=99');

    await expect(page.getByText('총 120건 중 101-120')).toBeVisible();
    await expect(page.locator(ROWS)).toHaveCount(20);
  });

  test('멤버가 한 페이지 분량 이하(12명)면 페이지네이션 줄을 그리지 않는다', async ({ authenticatedPage: page }) => {
    // (f)
    await openWithMembers(page, 12);

    await expect(page.locator(ROWS)).toHaveCount(12);
    await expect(page.getByRole('button', { name: '다음 페이지' })).toHaveCount(0);
    await expect(page.getByText(/총 \d+건/)).toHaveCount(0);
  });
});
