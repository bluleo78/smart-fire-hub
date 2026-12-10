import type { Page } from '@playwright/test';

import { createMember, createPlatformUser, createTenant } from './factories/platform.factory';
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

  test('멤버가 50명을 넘는 테넌트에서 멤버를 추가하면 새 멤버가 있는 페이지로 옮겨 보여 준다 (리뷰 후속)', async ({
    authenticatedPage: page,
  }) => {
    // 첫 페이지(user0~49) + 둘째 페이지 10명 = 60명. 새 멤버는 서버 정렬(id 순)대로 맨 끝, 즉 둘째 페이지에 놓인다.
    const make = (i: number, userId = 100 + i, name = `user${i}`) =>
      createMember({
        userId,
        username: name,
        email: `${name}@example.com`,
        role: i === 0 ? 'OWNER' : 'MEMBER',
        status: 'ACTIVE',
        accountActive: true,
      });
    const before = Array.from({ length: 60 }, (_, i) => make(i));
    const after = [...before, make(60, 4242, 'newbie')];
    let added = false;
    await mockApi(
      page,
      'GET',
      '/api/platform/tenants/1',
      createTenant({ id: 1, name: '한빛소방서', slug: 'hanbit', status: 'ACTIVE', memberCount: 60 }),
    );
    await page.route(
      (url) => url.pathname === '/api/platform/tenants/1/members',
      (route) => {
        if (route.request().method() === 'POST') {
          added = true;
          return route.fulfill({ status: 201, json: { userId: 4242, created: false } });
        }
        return route.fulfill({ json: added ? after : before });
      },
    );
    await mockApi(page, 'GET', '/api/platform/users', [
      createPlatformUser({ id: 4242, email: 'newbie@example.com', name: '신입' }),
    ]);
    await page.goto('/tenants/1');
    await expect(page.getByText('총 60건 중 1-50')).toBeVisible();
    await expect(page).not.toHaveURL(/[?&]page=/);

    await page.getByRole('button', { name: '멤버 추가' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('combobox').fill('신입');
    await dialog.getByRole('option', { name: /신입/ }).click();
    await dialog.getByRole('button', { name: '추가', exact: true }).click();

    // 추가 뒤 둘째 페이지(51-61)로 옮겨 새 멤버가 보인다.
    await expect(page.getByText('총 61건 중 51-61')).toBeVisible();
    await expect(page.getByRole('cell', { name: 'newbie@example.com', exact: true })).toBeVisible();
    await expect(page).toHaveURL(/[?&]page=1(&|$)/);
  });
  test('멤버 추가 뒤 재조회가 늦는 사이 운영자가 고른 페이지는 덮어쓰지 않는다 (리뷰 후속)', async ({ authenticatedPage: page }) => {
    // 120명 + 새 멤버 → 새 멤버는 셋째 페이지(page=2)에 놓인다. 재조회를 붙잡아 두고 그사이 둘째 페이지(page=1)를 고른다.
    const make = (i: number, userId = 100 + i, name = `user${i}`) =>
      createMember({
        userId,
        username: name,
        email: `${name}@example.com`,
        role: i === 0 ? 'OWNER' : 'MEMBER',
        status: 'ACTIVE',
        accountActive: true,
      });
    const before = Array.from({ length: 120 }, (_, i) => make(i));
    const after = [...before, make(120, 4243, 'late')];
    let added = false;
    let releaseRefetch: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseRefetch = resolve;
    });
    await mockApi(
      page,
      'GET',
      '/api/platform/tenants/1',
      createTenant({ id: 1, name: '한빛소방서', slug: 'hanbit', status: 'ACTIVE', memberCount: 120 }),
    );
    await page.route(
      (url) => url.pathname === '/api/platform/tenants/1/members',
      async (route) => {
        if (route.request().method() === 'POST') {
          added = true;
          return route.fulfill({ status: 201, json: { userId: 4243, created: false } });
        }
        // 추가 뒤 첫 재조회는 풀어 줄 때까지 붙잡는다.
        if (added) await gate;
        return route.fulfill({ json: added ? after : before });
      },
    );
    await mockApi(page, 'GET', '/api/platform/users', [
      createPlatformUser({ id: 4243, email: 'late@example.com', name: '지각' }),
    ]);
    await page.goto('/tenants/1');
    await expect(page.getByText('총 120건 중 1-50')).toBeVisible();

    await page.getByRole('button', { name: '멤버 추가' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('combobox').fill('지각');
    await dialog.getByRole('option', { name: /지각/ }).click();
    await dialog.getByRole('button', { name: '추가', exact: true }).click();
    await expect(page.getByText('지각님을 멤버로 추가했습니다')).toBeVisible();

    // 재조회가 끝나기 전에 운영자가 둘째 페이지를 고른다.
    await page.getByRole('button', { name: '다음 페이지' }).click();
    await expect(page.getByText('총 120건 중 51-100')).toBeVisible();
    releaseRefetch();

    // 재조회가 끝나 총 121건이 되어도(51-100) 운영자가 고른 둘째 페이지에 머문다 — 새 멤버 페이지(101-121)로 끌려가지 않는다.
    await expect(page.getByText('총 121건 중 51-100')).toBeVisible();
    await expect(page).toHaveURL(/[?&]page=1(&|$)/);
    await page.waitForTimeout(500);
    await expect(page).toHaveURL(/[?&]page=1(&|$)/);
  });
});
