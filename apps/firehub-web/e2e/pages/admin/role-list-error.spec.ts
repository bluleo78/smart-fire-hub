import type { Page } from '@playwright/test';

import { createRole } from '../../factories/auth.factory';
import { setupAdminAuth, setupRoleDetailMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectTableErrorAlert } from '../../fixtures/table-error-alert';

/**
 * 역할 관리 목록 조회 실패 표시 (WD-1350)
 * - 조회가 실패하면 「역할이 없습니다.」 빈 목록이 아니라 오류 행으로 알리고, 다시 하면 나아질 수 있는 실패에만 「다시 시도」를 둔다.
 * - 「역할이 없습니다.」 는 실제로 0건을 받았을 때만 보인다.
 * - 앱이 5xx 를 한 번 자동 재시도하므로(main.tsx) 요청 수는 절대값으로 맞추지 않고 "응답을 성공으로 바꾸고 클릭하면 성공 행이 보인다" 로 단언한다.
 */
const API = '/api/v1/roles';
const SUCCESS_NAME = '재시도 후 역할';

/** 목록 GET 이 돌려줄 결과 — 상태·본문, 또는 응답 없이 끊김(네트워크 오류) */
type Outcome = { status: number; body: unknown } | 'abort';

const SUCCESS: Outcome = {
  status: 200,
  body: [createRole({ id: 9, name: SUCCESS_NAME, description: '재시도로 받은 역할', isSystem: false })],
};

/** 목록 GET 을 가로채 지금 결과(outcome)로 응답한다. set() 으로 이후 응답을 바꾼다. */
async function mockRoles(page: Page, initial: Outcome) {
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

test('500 실패면 빈 목록 문구 없이 오류 행을 보이고, 「다시 시도」로 목록을 받는다 (WD-1350)', async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  const mock = await mockRoles(page, { status: 500, body: { message: '역할 목록 서버 오류' } });
  await page.goto('/admin/roles');

  await expect(page.getByRole('alert')).toContainText('역할 목록 서버 오류');
  // 실패인데 「역할이 없습니다.」 라고 거짓으로 알리지 않는다
  await expect(page.getByText('역할이 없습니다.')).toHaveCount(0);
  const retry = page.getByRole('button', { name: '다시 시도' });
  await expect(retry).toBeVisible();

  const before = mock.urls.length;
  mock.set(SUCCESS);
  await retry.click();

  await expect(page.getByText(SUCCESS_NAME, { exact: true })).toBeVisible();
  await expect(retry).toHaveCount(0);
  expect(mock.urls.length).toBeGreaterThan(before);
});

test('다시 시도 뒤 또 실패하면 초점이 「다시 시도」로 돌아온다 (WD-1350)', async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  const mock = await mockRoles(page, { status: 500, body: { message: '역할 목록 서버 오류' } });
  await page.goto('/admin/roles');

  const retry = page.getByRole('button', { name: '다시 시도' });
  await expect(retry).toBeVisible();
  const before = mock.urls.length;
  await retry.click();

  await expect.poll(() => mock.urls.length).toBeGreaterThan(before);
  await expect(page.getByRole('alert')).toContainText('역할 목록 서버 오류');
  await expect(retry).toBeFocused();
});

test('403 은 권한 안내만 두고 「다시 시도」를 두지 않는다 (WD-1350)', async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  await mockRoles(page, { status: 403, body: { message: '권한이 없습니다' } });
  await page.goto('/admin/roles');

  await expect(page.getByRole('status').getByText('역할 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.')).toBeVisible();
  await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
  await expect(page.getByText('역할이 없습니다.')).toHaveCount(0);
});

test('400 은 서버 사유만 두고 「다시 시도」를 두지 않는다 (WD-1350)', async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  await mockRoles(page, { status: 400, body: { message: '잘못된 요청 사유' } });
  await page.goto('/admin/roles');

  await expectTableErrorAlert(page, '잘못된 요청 사유');
  await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
});

test('네트워크가 끊겨 실패해도 「다시 시도」로 다시 조회한다 (WD-1350)', async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  const mock = await mockRoles(page, 'abort');
  await page.goto('/admin/roles');

  const retry = page.getByRole('button', { name: '다시 시도' });
  await expect(retry).toBeVisible();
  mock.set(SUCCESS);
  await retry.click();

  await expect(page.getByText(SUCCESS_NAME, { exact: true })).toBeVisible();
  await expect(retry).toHaveCount(0);
});

test('실제로 0건을 받으면 「역할이 없습니다.」 를 보이고 오류 행은 없다 (WD-1350)', async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  await mockRoles(page, { status: 200, body: [] });
  await page.goto('/admin/roles');

  await expect(page.getByText('역할이 없습니다.')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
});

test('상세에서 이름을 저장하면 PUT 본문에 새 이름이 실리고 목록에도 새 이름이 보인다 (WD-1350)', async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  // 목록 GET 은 저장 전엔 옛 이름, 저장 뒤엔 새 이름을 돌려준다(목록을 다시 열 때 재조회가 새 이름을 받는지는 아래 시험들이 따로 고정한다)
  let saved = false;
  await page.route(
    (url) => url.pathname === API,
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const name = saved ? 'EDITOR_NEW' : 'EDITOR';
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([createRole({ id: 3, name, description: '편집자 역할', isSystem: false })]) });
    },
  );
  await setupRoleDetailMocks(page, 3, false);
  // PUT 본문을 캡처해 입력한 이름이 그대로 서버로 가는지 단언한다
  let putBody: unknown;
  await page.route(
    (url) => url.pathname === '/api/v1/roles/3',
    (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      putBody = route.request().postDataJSON();
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 3, name: 'EDITOR_NEW', description: '편집자 역할', isSystem: false, permissions: [] }) });
    },
  );
  await page.goto('/admin/roles');
  await expect(page.getByRole('link', { name: 'EDITOR', exact: true })).toBeVisible();

  // 목록 → 상세(앱 안 이동이라 목록 캐시가 살아 있다)
  await page.getByRole('link', { name: 'EDITOR', exact: true }).click();
  await expect(page.getByRole('heading', { name: '역할 상세' })).toBeVisible();
  const nameInput = page.getByLabel('역할 이름');
  await nameInput.clear();
  await nameInput.fill('EDITOR_NEW');
  saved = true;
  await page.getByRole('button', { name: '저장', exact: true }).click();
  await expect(page.getByText('역할 정보가 업데이트되었습니다.')).toBeVisible();
  expect(putBody).toMatchObject({ name: 'EDITOR_NEW' });

  await page.getByRole('button', { name: '목록으로 돌아가기' }).click();
  await expect(page.getByRole('link', { name: 'EDITOR_NEW', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'EDITOR', exact: true })).toHaveCount(0);
});

test('저장 응답이 오기 전에 목록으로 돌아가도 응답이 온 뒤 새 이름이 보인다 (WD-1350)', async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  // 목록 GET 은 PUT 이 끝난 뒤(saved)에만 새 이름을 돌려준다
  let saved = false;
  await page.route(
    (url) => url.pathname === API,
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const name = saved ? 'EDITOR_NEW' : 'EDITOR';
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([createRole({ id: 3, name, description: '편집자 역할', isSystem: false })]) });
    },
  );
  await setupRoleDetailMocks(page, 3, false);
  // PUT 응답을 시험이 직접 푸는 관문(gate)으로 붙잡아, 응답 전에 화면을 떠나(언마운트) 저장 뒤 처리가 isMounted 거짓으로 도는 상황을 만든다 — 타이머에 기대지 않는다
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route(
    (url) => url.pathname === '/api/v1/roles/3',
    async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      await gate;
      saved = true;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ id: 3, name: 'EDITOR_NEW', description: '편집자 역할', isSystem: false, permissions: [] }) });
    },
  );
  await page.goto('/admin/roles');
  await page.getByRole('link', { name: 'EDITOR', exact: true }).click();
  await expect(page.getByRole('heading', { name: '역할 상세' })).toBeVisible();
  const nameInput = page.getByLabel('역할 이름');
  await nameInput.clear();
  await nameInput.fill('EDITOR_NEW');
  await page.getByRole('button', { name: '저장', exact: true }).click();

  // 응답 전에 곧바로 목록으로 — 응답이 오기 전이라 폼은 아직 dirty 라 미저장 경고가 늘 뜬다
  await page.getByRole('button', { name: '목록으로 돌아가기' }).click();
  await page.getByRole('button', { name: '이탈' }).click();
  await expect(page).toHaveURL(/\/admin\/roles$/);
  // 목록이 옛 이름을 받아 둔 상태에서(언마운트 뒤) 응답을 푼다 — 무효화가 없으면 이 옛 이름이 그대로 남는다
  await expect(page.getByRole('link', { name: 'EDITOR', exact: true })).toBeVisible();
  release();

  await expect(page.getByRole('link', { name: 'EDITOR_NEW', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'EDITOR', exact: true })).toHaveCount(0);
});

test('목록을 다시 열면 30초 안에도 서버에서 다시 읽는다 (WD-1350)', async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  const editor = createRole({ id: 3, name: 'EDITOR', description: '편집자 역할', isSystem: false });
  const viewer = createRole({ id: 4, name: 'VIEWER', description: '조회자 역할', isSystem: false });
  let rows = [editor, viewer];
  await page.route(
    (url) => url.pathname === API,
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows) });
    },
  );
  await setupRoleDetailMocks(page, 3, false);
  await page.goto('/admin/roles');
  await expect(page.getByRole('link', { name: 'EDITOR', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'VIEWER', exact: true })).toBeVisible();

  await page.getByRole('link', { name: 'EDITOR', exact: true }).click();
  await expect(page.getByRole('heading', { name: '역할 상세' })).toBeVisible();
  // 다른 세션이 EDITOR 를 지웠다 — 캐시(30초)가 아직 신선해도 목록을 열면 다시 읽어야 한다
  rows = [viewer];
  await page.getByRole('button', { name: '목록으로 돌아가기' }).click();

  await expect(page.getByRole('link', { name: 'VIEWER', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'EDITOR', exact: true })).toHaveCount(0);
});

test('받아 둔 목록이 비어 있어도 다시 열 때 재조회가 실패하면 「역할이 없습니다.」 대신 오류 행을 보인다 (WD-1350 리뷰 후속)', async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  const mock = await mockRoles(page, { status: 200, body: [] });
  await setupRoleDetailMocks(page, 3, false);
  await page.goto('/admin/roles');
  // 처음에는 실제 0건 — 빈 목록 문구가 맞다
  await expect(page.getByText('역할이 없습니다.')).toBeVisible();

  // 목록 캐시([])를 둔 채 상세로 갔다가 돌아온다(SPA 이동 — 새로고침하면 캐시가 사라진다). 그사이 서버가 실패한다.
  await page.evaluate(() => {
    window.history.pushState({}, '', '/admin/roles/3');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page.getByRole('heading', { name: '역할 상세' })).toBeVisible();
  mock.set({ status: 500, body: { message: '역할 목록 서버 오류' } });
  await page.getByRole('button', { name: '목록으로 돌아가기' }).click();

  // 재조회 실패인데 캐시가 빈 배열이라고 「없음」으로 거짓 안내하지 않는다 — 오류 행과 「다시 시도」
  await expect(page.getByRole('alert')).toContainText('역할 목록 서버 오류');
  await expect(page.getByText('역할이 없습니다.')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '다시 시도' })).toBeVisible();
});
