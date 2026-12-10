import type { Page } from '@playwright/test';

import { createRole, createUser } from '../../factories/auth.factory';
import { setupAdminAuth } from '../../fixtures/admin.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectTableErrorAlert } from '../../fixtures/table-error-alert';

/**
 * 사용자 관리 목록 조회 실패 「다시 시도」 (WD-1348)
 * - 5xx·네트워크 실패처럼 다시 하면 달라질 수 있는 실패에만 「다시 시도」를 둔다.
 * - 앱이 5xx 를 한 번 자동 재시도하므로(main.tsx) 요청 수를 절대값으로 맞추지 않고,
 *   "응답을 성공으로 바꾸고 클릭하면 다음 요청이 나가 성공 행이 보인다" 로 단언한다.
 */
const API = '/api/v1/users';
const SUCCESS_NAME = '재시도 후 사용자';

/** 목록 GET 이 돌려줄 결과 — 상태·본문, 또는 응답 없이 끊김(네트워크 오류) */
type Outcome = { status: number; body: unknown } | 'abort';

const SUCCESS: Outcome = {
  status: 200,
  body: createPageResponse([createUser({ id: 1, name: SUCCESS_NAME, username: 'retry@acme.io' })], {
    page: 0,
    size: 10,
    totalElements: 1,
    totalPages: 1,
  }),
};

/**
 * 목록 GET 을 가로채 지금 결과(outcome)로 응답한다. set() 으로 이후 응답을 바꾼다(실패 → 성공, 성공 → 실패).
 * 공용 enterWithListError(list-retry.ts)는 첫 응답이 500·고정 문구라, 상태·문구·끊김을 고르는 이 화면 테스트는 따로 둔다.
 */
async function mockUsers(page: Page, initial: Outcome) {
  const urls: string[] = [];
  let current = initial;
  await page.route(
    (url) => url.pathname === API,
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      urls.push(route.request().url());
      if (current === 'abort') return route.abort('failed');
      return route.fulfill({ status: current.status, contentType: 'application/json', body: JSON.stringify(current.body) });
    },
  );
  return { urls, set: (next: Outcome) => { current = next; } };
}

test('500 실패면 「다시 시도」를 누르면 같은 조회를 다시 해 목록이 보인다 (WD-1348)', async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  const mock = await mockUsers(page, { status: 500, body: { message: '사용자 목록 서버 오류' } });
  await page.goto('/admin/users');

  await expect(page.getByRole('alert')).toContainText('사용자 목록 서버 오류');
  const retry = page.getByRole('button', { name: '다시 시도' });
  await expect(retry).toBeVisible();

  const before = mock.urls.length;
  mock.set(SUCCESS);
  await retry.click();

  await expect(page.getByText(SUCCESS_NAME, { exact: true })).toBeVisible();
  await expect(retry).toHaveCount(0);
  expect(mock.urls.length).toBeGreaterThan(before);
});

test('검색어가 있으면 같은 검색어로 다시 조회한다 (WD-1348)', async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  const mock = await mockUsers(page, { status: 503, body: { message: '일시 장애' } });
  await page.goto('/admin/users?q=kim');

  const retry = page.getByRole('button', { name: '다시 시도' });
  await expect(retry).toBeVisible();
  const before = mock.urls.length;
  mock.set(SUCCESS);
  await retry.click();

  await expect(page.getByText(SUCCESS_NAME, { exact: true })).toBeVisible();
  expect(mock.urls.length).toBeGreaterThan(before);
  expect(new URL(mock.urls[mock.urls.length - 1]).searchParams.get('search')).toBe('kim');
});

test('다시 시도 뒤 또 실패하면 초점이 「다시 시도」로 돌아온다 (WD-1348)', async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  const mock = await mockUsers(page, { status: 500, body: { message: '사용자 목록 서버 오류' } });
  await page.goto('/admin/users');

  const retry = page.getByRole('button', { name: '다시 시도' });
  await expect(retry).toBeVisible();
  const before = mock.urls.length;
  await retry.click();

  // 재조회 요청이 실제로 나간 뒤에야 오류 행·초점을 본다 — 낡은 오류 행으로 통과하지 않게
  await expect.poll(() => mock.urls.length).toBeGreaterThan(before);
  await expect(page.getByRole('alert')).toContainText('사용자 목록 서버 오류');
  await expect(retry).toBeFocused();
});

test('403 은 권한 안내만 두고 「다시 시도」를 두지 않는다 (WD-1348)', async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  await mockUsers(page, { status: 403, body: { message: '권한이 없습니다' } });
  await page.goto('/admin/users');

  // 403 은 빨간 실패(alert)가 아니라 흐린 권한 안내(status)로 나온다
  await expect(page.getByRole('status').getByText('사용자 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.')).toBeVisible();
  await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
});

test('400 은 서버 사유만 두고 「다시 시도」를 두지 않는다 (WD-1348)', async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  await mockUsers(page, { status: 400, body: { message: '잘못된 요청 사유' } });
  await page.goto('/admin/users');

  // 빨간 실패 행(alert)에 서버 사유만 있고 버튼은 없다 — 셀 문구 전체를 맞춰 버튼이 끼지 않았음도 함께 본다
  await expectTableErrorAlert(page, '잘못된 요청 사유');
  await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
});

test('네트워크가 끊겨 실패해도 「다시 시도」로 다시 조회한다 (WD-1348)', async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  // 응답 없이 끊긴 요청(axios 네트워크 오류)은 4xx 가 아니라 다시 하면 나아질 수 있는 실패다
  const mock = await mockUsers(page, 'abort');
  await page.goto('/admin/users');

  const retry = page.getByRole('button', { name: '다시 시도' });
  await expect(retry).toBeVisible();
  mock.set(SUCCESS);
  await retry.click();

  await expect(page.getByText(SUCCESS_NAME, { exact: true })).toBeVisible();
  await expect(retry).toHaveCount(0);
});

test('받아 둔 목록이 있으면 배경 재조회가 실패해도 행을 그대로 둔다 (WD-1348)', async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  const mock = await mockUsers(page, SUCCESS);
  // 멤버 추가 성공이 사용자 목록 캐시를 무효화해 배경 재조회를 일으킨다 — 그 흐름에 필요한 응답만 모킹한다
  await mockApi(page, 'GET', '/api/v1/roles', [createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true })]);
  await mockApi(page, 'POST', '/api/v1/users/member-lookup', { status: 'NEW', userId: null, name: null });
  await mockApi(page, 'POST', '/api/v1/users', { userId: 9, created: true }, { status: 201 });
  await page.goto('/admin/users');
  await expect(page.getByText(SUCCESS_NAME, { exact: true })).toBeVisible();

  // 이제부터 목록 GET 은 500 으로 실패시킨다
  mock.set({ status: 500, body: { message: '배경 재조회 실패' } });
  const before = mock.urls.length;
  await page.getByRole('button', { name: '멤버 추가' }).click();
  const dialog = page.getByRole('dialog', { name: '멤버 추가' });
  await dialog.getByLabel('이메일').fill('newbie@acme.io');
  await dialog.getByLabel('이름').fill('뉴비');
  await dialog.getByRole('button', { name: '추가' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '닫기' }).click();

  // 배경 재조회가 실제로 나가 (자동 재시도까지) 실패한 뒤에도 행이 남고, 버튼 없는 오류 행으로 바뀌지 않는다
  await expect.poll(() => mock.urls.length - before, { timeout: 15000 }).toBeGreaterThanOrEqual(2);
  await expect(page.getByText(SUCCESS_NAME, { exact: true })).toBeVisible();
  await expect(page.getByText('배경 재조회 실패')).toHaveCount(0);
});
