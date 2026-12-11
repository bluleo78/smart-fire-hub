/**
 * API 연결 상세 — 동시 수정 충돌(낙관적 잠금) E2E (WD-1446)
 *
 * 결함: 두 사람(또는 두 탭)이 같은 API 연결을 고쳐 저장하면 나중 저장이 먼저 저장된 변경(Base URL·인증 등)을 경고 없이 되돌렸다.
 * 이제 기본 정보·인증 저장 요청이 편집 기준 시각(expectedUpdatedAt)을 싣고, 서버가 409 EDIT_CONFLICT 로 거부하면
 * 충돌 안내 창(다시 불러오기 / 내 변경으로 덮어쓰기)이 뜬다.
 *
 * 서버는 버전을 가진 상태 기반 모킹이다 — 기준 시각이 다르면 실제 서버처럼 409 를 돌려준다.
 */

import type { Page, Route } from '@playwright/test';

import type { UpdateApiConnectionRequest } from '@/types/api-connection';

import { createApiConnection } from '../../factories/admin.factory';
import { setupAdminAuth, setupApiConnectionDetailMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/** 서버 기준 시각 — 마이크로초까지 있는 문자열을 그대로 되돌려 보내는지 확인하려고 소수점 6자리를 쓴다 */
const V1 = '2026-12-11T13:12:07.130653';
const URL_PATH = '/api/v1/api-connections/1';

/** 버전을 가진 가짜 API 연결 서버. PUT 의 기준 시각이 다르면 409 EDIT_CONFLICT, 같거나 없으면 반영하고 버전을 올린다 */
async function mockVersionedConnection(page: Page) {
  let version = V1;
  let seq = 0;
  let baseUrl = 'https://api.example.com';
  let headerName = 'X-Api-Key';
  const puts: UpdateApiConnectionRequest[] = [];
  /** true 면 상세 GET 이 500 으로 실패한다(다시 불러오기 실패 재현) */
  let getStatus: number | null = null;
  let getCount = 0;
  /** 값이 있으면 충돌 409 응답을 이 Promise 가 풀릴 때까지 붙든다(저장 중 입력을 고치는 경우 재현) */
  let holdConflict: Promise<void> | null = null;

  const nextVersion = () => {
    seq += 1;
    return `2026-12-11T13:12:0${8 + seq}.${String(seq).repeat(6)}`;
  };
  const detail = () =>
    createApiConnection({
      id: 1,
      baseUrl,
      maskedAuthConfig: { placement: 'header', headerName, apiKey: '****abcd' },
      updatedAt: version,
    });
  /** 다른 탭(다른 사람)이 먼저 저장했다 — 서버 Base URL 과 버전이 바뀐다 */
  const otherTabSaves = (url: string) => {
    baseUrl = url;
    version = nextVersion();
  };

  await setupApiConnectionDetailMocks(page, 1);
  // 나중에 등록한 라우트가 먼저 처리된다 — 상세 GET 과 PUT 을 버전 서버로 바꾼다
  await page.route(
    (url) => url.pathname === URL_PATH,
    async (route: Route) => {
      const method = route.request().method();
      if (method === 'PUT') {
        const body = route.request().postDataJSON() as UpdateApiConnectionRequest;
        puts.push(body);
        if ('expectedUpdatedAt' in body && body.expectedUpdatedAt !== version) {
          if (holdConflict) await holdConflict;
          return route.fulfill({
            status: 409,
            contentType: 'application/json',
            body: JSON.stringify({
              status: 409,
              code: 'EDIT_CONFLICT',
              message: '이 API 연결은 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.',
            }),
          });
        }
        baseUrl = body.baseUrl ?? baseUrl;
        headerName = body.authConfig?.headerName ?? headerName;
        version = nextVersion();
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(detail()) });
      }
      if (method !== 'GET') return route.fallback();
      getCount += 1;
      if (getStatus !== null) {
        return route.fulfill({ status: getStatus, contentType: 'application/json', body: `{"status":${getStatus},"message":"boom"}` });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(detail()) });
    },
  );

  return {
    puts,
    otherTabSaves,
    /** 상세 GET 이 이 상태 코드로 실패하게 한다(null 이면 정상) */
    setGetStatus: (status: number | null) => {
      getStatus = status;
    },
    getCount: () => getCount,
    holdNextConflict: () => {
      let release!: () => void;
      holdConflict = new Promise<void>((r) => (release = r));
      return () => {
        holdConflict = null;
        release();
      };
    },
    version: () => version, baseUrl: () => baseUrl, headerName: () => headerName };
}

const conflictDialog = (page: Page) => page.getByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
const baseUrlInput = (page: Page) => page.getByLabel(/Base URL/);

/** 기본 정보 카드의 「저장」을 누른다 */
async function clickSaveInfo(page: Page) {
  await page
    .locator('div[data-slot="card"]')
    .filter({ has: page.getByText('기본 정보', { exact: true }) })
    .getByRole('button', { name: '저장', exact: true })
    .click();
}

/** 인증 편집을 열어 헤더 이름을 바꾼다 */
async function openAuthAndEdit(page: Page, value: string) {
  await page.getByRole('button', { name: '인증 정보 변경' }).click();
  await page.getByPlaceholder('Authorization').fill(value);
}

test.describe('API 연결 상세 — 동시 수정 충돌 (WD-1446)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  test('저장 요청에 불러온 기준 시각을 그대로 보낸다', async ({ authenticatedPage: page }) => {
    const server = await mockVersionedConnection(page);
    await page.goto('/admin/api-connections/1');
    await expect(baseUrlInput(page)).toHaveValue('https://api.example.com');

    await baseUrlInput(page).fill('https://api.example.org');
    await clickSaveInfo(page);
    await expect.poll(() => server.puts.length).toBe(1);
    // 서버가 준 문자열 그대로(마이크로초 포함) — Date 로 바꾸면 잘려서 매번 충돌한다
    expect(server.puts[0].expectedUpdatedAt).toBe(V1);
  });

  test('기본 정보 저장 뒤 인증 저장은 응답 기준으로 이어진다', async ({ authenticatedPage: page }) => {
    const server = await mockVersionedConnection(page);
    await page.goto('/admin/api-connections/1');
    await expect(baseUrlInput(page)).toHaveValue('https://api.example.com');

    await baseUrlInput(page).fill('https://api.example.org');
    await clickSaveInfo(page);
    await expect.poll(() => server.puts.length).toBe(1);
    const afterFirst = server.version();

    await openAuthAndEdit(page, 'X-Custom-Key');
    await page.getByRole('button', { name: '인증 저장' }).click();
    await expect.poll(() => server.puts.length).toBe(2);
    expect(server.puts[1].expectedUpdatedAt).toBe(afterFirst);
    await expect(conflictDialog(page)).toHaveCount(0);
    expect(server.headerName()).toBe('X-Custom-Key');
  });

  test('다른 곳에서 먼저 바뀌면 충돌 창을 띄우고 오류 토스트는 없다', async ({ authenticatedPage: page }) => {
    const server = await mockVersionedConnection(page);
    await page.goto('/admin/api-connections/1');
    await expect(baseUrlInput(page)).toHaveValue('https://api.example.com');

    await baseUrlInput(page).fill('https://mine.example.com');
    server.otherTabSaves('https://other.example.com');
    await clickSaveInfo(page);

    await expect(conflictDialog(page)).toBeVisible();
    await expect(conflictDialog(page)).toContainText('API 연결');
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
    expect(server.baseUrl()).toBe('https://other.example.com');
  });

  test('「계속 편집」은 입력을 그대로 둔다', async ({ authenticatedPage: page }) => {
    const server = await mockVersionedConnection(page);
    await page.goto('/admin/api-connections/1');
    await expect(baseUrlInput(page)).toHaveValue('https://api.example.com');

    await baseUrlInput(page).fill('https://mine.example.com');
    server.otherTabSaves('https://other.example.com');
    await clickSaveInfo(page);
    await expect(conflictDialog(page)).toBeVisible();

    await conflictDialog(page).getByRole('button', { name: '계속 편집' }).click();
    await expect(conflictDialog(page)).toHaveCount(0);
    await expect(baseUrlInput(page)).toHaveValue('https://mine.example.com');
  });

  test('「다시 불러오기」는 서버 값을 보여 주고 그 뒤 저장은 새 기준으로 성공한다', async ({ authenticatedPage: page }) => {
    const server = await mockVersionedConnection(page);
    await page.goto('/admin/api-connections/1');
    await expect(baseUrlInput(page)).toHaveValue('https://api.example.com');

    await baseUrlInput(page).fill('https://mine.example.com');
    server.otherTabSaves('https://other.example.com');
    await clickSaveInfo(page);
    await expect(conflictDialog(page)).toBeVisible();

    await conflictDialog(page).getByRole('button', { name: '다시 불러오기' }).click();
    await expect(conflictDialog(page)).toHaveCount(0);
    await expect(baseUrlInput(page)).toHaveValue('https://other.example.com');

    const latest = server.version();
    await baseUrlInput(page).fill('https://after-reload.example.com');
    await clickSaveInfo(page);
    await expect.poll(() => server.puts.length).toBe(2);
    expect(server.puts[1].expectedUpdatedAt).toBe(latest);
    await expect(conflictDialog(page)).toHaveCount(0);
    expect(server.baseUrl()).toBe('https://after-reload.example.com');
  });

  test('「내 변경으로 덮어쓰기」는 기준 시각 없이 다시 보내 저장한다', async ({ authenticatedPage: page }) => {
    const server = await mockVersionedConnection(page);
    await page.goto('/admin/api-connections/1');
    await expect(baseUrlInput(page)).toHaveValue('https://api.example.com');

    await baseUrlInput(page).fill('https://mine.example.com');
    server.otherTabSaves('https://other.example.com');
    await clickSaveInfo(page);
    await expect(conflictDialog(page)).toBeVisible();

    await conflictDialog(page).getByRole('button', { name: '내 변경으로 덮어쓰기' }).click();
    await expect.poll(() => server.puts.length).toBe(2);
    expect('expectedUpdatedAt' in server.puts[1]).toBe(false);
    // 기준 시각만 빠지고 나머지는 첫 저장과 같다
    expect(server.puts[1]).toEqual({ ...server.puts[0], expectedUpdatedAt: undefined });
    await expect(conflictDialog(page)).toHaveCount(0);
    expect(server.baseUrl()).toBe('https://mine.example.com');
  });

  test('인증 저장에서도 충돌 창이 뜨고, 다시 불러오기는 인증 칸을 서버 값으로 되돌린다', async ({ authenticatedPage: page }) => {
    const server = await mockVersionedConnection(page);
    await page.goto('/admin/api-connections/1');
    await expect(baseUrlInput(page)).toHaveValue('https://api.example.com');

    await openAuthAndEdit(page, 'X-Mine');
    server.otherTabSaves('https://other.example.com');
    await page.getByRole('button', { name: '인증 저장' }).click();

    await expect(conflictDialog(page)).toBeVisible();
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);

    await conflictDialog(page).getByRole('button', { name: '다시 불러오기' }).click();
    await expect(conflictDialog(page)).toHaveCount(0);
    await expect(page.getByPlaceholder('Authorization')).toHaveValue('X-Api-Key');
  });

  test('인증 저장 충돌을 다시 불러와도 고치는 중인 기본 정보의 기준은 그대로라, 이어지는 기본 정보 저장은 충돌한다', async ({
    authenticatedPage: page,
  }) => {
    const server = await mockVersionedConnection(page);
    await page.goto('/admin/api-connections/1');
    await expect(baseUrlInput(page)).toHaveValue('https://api.example.com');

    // Base URL 을 고쳐 두고(미저장) 인증 편집도 연다
    await baseUrlInput(page).fill('https://mine.example.com');
    await openAuthAndEdit(page, 'X-Mine');
    // 다른 사람이 Base URL 을 바꿔 저장했다
    server.otherTabSaves('https://other.example.com');
    await page.getByRole('button', { name: '인증 저장' }).click();
    await expect(conflictDialog(page)).toBeVisible();
    await conflictDialog(page).getByRole('button', { name: '다시 불러오기' }).click();
    await expect(conflictDialog(page)).toHaveCount(0);
    // 내가 고친 Base URL 은 그대로다
    await expect(baseUrlInput(page)).toHaveValue('https://mine.example.com');

    // 기본 정보 저장은 다른 사람의 Base URL 변경을 조용히 덮어쓰면 안 된다 — 충돌 창이 떠야 한다
    await clickSaveInfo(page);
    await expect(conflictDialog(page)).toBeVisible();
    expect(server.baseUrl()).toBe('https://other.example.com');
  });

  test('인증 저장 뒤 기본 정보 저장도 응답 기준으로 이어진다', async ({ authenticatedPage: page }) => {
    const server = await mockVersionedConnection(page);
    await page.goto('/admin/api-connections/1');
    await expect(baseUrlInput(page)).toHaveValue('https://api.example.com');

    await openAuthAndEdit(page, 'X-Custom-Key');
    await page.getByRole('button', { name: '인증 저장' }).click();
    await expect.poll(() => server.puts.length).toBe(1);
    const afterFirst = server.version();

    await baseUrlInput(page).fill('https://api.example.org');
    await clickSaveInfo(page);
    await expect.poll(() => server.puts.length).toBe(2);
    expect(server.puts[1].expectedUpdatedAt).toBe(afterFirst);
    await expect(conflictDialog(page)).toHaveCount(0);
    expect(server.baseUrl()).toBe('https://api.example.org');
  });

  test('다시 불러오기가 실패하면 창·다른 섹션의 입력을 그대로 두고 토스트는 하나, 목록으로 옮기지 않는다', async ({
    authenticatedPage: page,
  }) => {
    const server = await mockVersionedConnection(page);
    await page.goto('/admin/api-connections/1');
    await expect(baseUrlInput(page)).toHaveValue('https://api.example.com');

    await baseUrlInput(page).fill('https://mine.example.com');
    await openAuthAndEdit(page, 'X-Mine');
    server.otherTabSaves('https://other.example.com');
    await page.getByRole('button', { name: '인증 저장' }).click();
    await expect(conflictDialog(page)).toBeVisible();

    server.setGetStatus(500);
    await conflictDialog(page).getByRole('button', { name: '다시 불러오기' }).click();
    // 재조회 재시도(1회)가 끝나 실패 토스트가 뜰 때까지 기다린다
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '불러오는 데 실패' })).toHaveCount(1, {
      timeout: 15_000,
    });
    await expect(conflictDialog(page)).toBeVisible();
    await expect(page).toHaveURL(/\/admin\/api-connections\/1$/);
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(1);
    // 창을 닫으면 고치던 입력이 그대로 있다
    await conflictDialog(page).getByRole('button', { name: '계속 편집' }).click();
    await expect(baseUrlInput(page)).toHaveValue('https://mine.example.com');
    await expect(page.getByPlaceholder('Authorization')).toHaveValue('X-Mine');
  });

  test('덮어쓰기가 클라이언트 검증에 걸리면 창을 닫고 칸 오류를 보인다', async ({ authenticatedPage: page }) => {
    const server = await mockVersionedConnection(page);
    await page.goto('/admin/api-connections/1');
    await expect(baseUrlInput(page)).toHaveValue('https://api.example.com');

    await baseUrlInput(page).fill('https://mine.example.com');
    server.otherTabSaves('https://other.example.com');
    const release = server.holdNextConflict();
    await clickSaveInfo(page);
    // 충돌 응답을 기다리는 동안 Base URL 을 비운다 — 덮어쓰기 때 검증에 걸린다
    await expect.poll(() => server.puts.length).toBe(1);
    await baseUrlInput(page).fill('');
    release();
    await expect(conflictDialog(page)).toBeVisible();

    await conflictDialog(page).getByRole('button', { name: '내 변경으로 덮어쓰기' }).click();
    await expect(conflictDialog(page)).toHaveCount(0);
    await expect(page.getByText(/Base URL.*(입력|필수|비워)/).first()).toBeVisible();
    expect(server.puts.length).toBe(1);
  });

  test('인증 편집 중 기본 정보를 덮어써 서버 값이 바뀐 뒤 편집을 닫고 다시 열어 저장해도 가짜 충돌이 없다', async ({
    authenticatedPage: page,
  }) => {
    const server = await mockVersionedConnection(page);
    await page.goto('/admin/api-connections/1');
    await expect(baseUrlInput(page)).toHaveValue('https://api.example.com');

    // 인증 편집을 연 채(인증 기준 고정) 다른 곳이 바뀌고, 내가 기본 정보를 덮어써 재조회가 새 값을 가져온다
    await page.getByRole('button', { name: '인증 정보 변경' }).click();
    await baseUrlInput(page).fill('https://mine.example.com');
    server.otherTabSaves('https://other.example.com');
    await clickSaveInfo(page);
    await expect(conflictDialog(page)).toBeVisible();
    await conflictDialog(page).getByRole('button', { name: '내 변경으로 덮어쓰기' }).click();
    await expect.poll(() => server.puts.length).toBe(2);
    // 저장 뒤 무효화 재조회가 도착할 때까지 기다린다
    await expect.poll(() => server.getCount()).toBeGreaterThanOrEqual(2);
    await expect(conflictDialog(page)).toHaveCount(0);

    // 편집을 닫았다 다시 열면 칸은 지금 연결 값으로 채워진다 — 기준도 그 값이어야 한다
    await page.getByRole('button', { name: '취소' }).click();
    const latest = server.version();
    await openAuthAndEdit(page, 'X-Reopened');
    await page.getByRole('button', { name: '인증 저장' }).click();
    await expect.poll(() => server.puts.length).toBe(3);
    expect(server.puts[2].expectedUpdatedAt).toBe(latest);
    await expect(conflictDialog(page)).toHaveCount(0);
    expect(server.headerName()).toBe('X-Reopened');
  });

  test('이미 받은 상세를 재조회했더니 404 면(다른 곳에서 삭제) 토스트와 함께 목록으로 간다', async ({
    authenticatedPage: page,
  }) => {
    const server = await mockVersionedConnection(page);
    await page.goto('/admin/api-connections/1');
    await expect(baseUrlInput(page)).toHaveValue('https://api.example.com');

    // 저장 성공 뒤 무효화 재조회가 404 가 된다
    server.setGetStatus(404);
    await baseUrlInput(page).fill('https://api.example.org');
    await clickSaveInfo(page);

    await expect(page).toHaveURL(/\/admin\/api-connections$/);
    await expect(page.getByText('연결 정보를 불러오는 데 실패했습니다.')).toBeVisible();
  });

  test('충돌 창의 다시 불러오기가 404 를 받으면 창을 닫고 목록으로 간다', async ({ authenticatedPage: page }) => {
    const server = await mockVersionedConnection(page);
    await page.goto('/admin/api-connections/1');
    await expect(baseUrlInput(page)).toHaveValue('https://api.example.com');

    await baseUrlInput(page).fill('https://mine.example.com');
    server.otherTabSaves('https://other.example.com');
    await clickSaveInfo(page);
    await expect(conflictDialog(page)).toBeVisible();

    server.setGetStatus(404);
    await conflictDialog(page).getByRole('button', { name: '다시 불러오기' }).click();
    await expect(page).toHaveURL(/\/admin\/api-connections$/);
    await expect(page.getByText('연결 정보를 불러오는 데 실패했습니다.')).toBeVisible();
    await expect(conflictDialog(page)).toHaveCount(0);
  });
});
