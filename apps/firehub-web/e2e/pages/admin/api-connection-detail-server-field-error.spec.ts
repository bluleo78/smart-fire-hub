import type { Page } from '@playwright/test';

import { createApiConnections } from '../../factories/admin.factory';
import { setupAdminAuth, setupApiConnectionDetailMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * WD-1333: API 연결 상세의 「기본 정보 저장」에서 서버가 칸을 지목한 400(errors)을 받으면
 * 토스트가 아니라 그 칸의 인라인 오류·포커스로 보인다(목록 대화상자 WD-1249 와 같은 규칙).
 */

const DNS_MESSAGE = '호스트 이름을 찾을 수 없습니다: 33nonexistent.invalid';
const BAD_URL = 'https://33nonexistent.invalid';

/** 서버 400 본문 — errors 를 주면 칸을 지목한 거절, 없으면 칸 없는 거절(토스트 경로) */
function rejection(message: string, errors?: Record<string, string>) {
  return { status: 400, error: 'Bad Request', message, ...(errors ? { errors } : {}) };
}

/** 기본 정보 카드의 「저장」을 누른다 */
async function clickSave(page: Page) {
  // 기본 정보 카드 범위로 좁혀 카드 순서에 기대지 않는다
  await page
    .locator('div[data-slot="card"]')
    .filter({ has: page.getByText('기본 정보', { exact: true }) })
    .getByRole('button', { name: '저장', exact: true })
    .click();
}

test.describe('API 연결 상세 저장 — 서버 필드 오류 칸 오류 (WD-1333)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  test('기본 정보 저장 400 errors.baseUrl → Base URL 칸 인라인 오류·포커스, 토스트 없음, 고치면 오류 사라짐', async ({
    authenticatedPage: page,
  }) => {
    await setupApiConnectionDetailMocks(page, 1);
    const capture = await mockApi(
      page,
      'PUT',
      '/api/v1/api-connections/1',
      rejection(DNS_MESSAGE, { baseUrl: DNS_MESSAGE }),
      { status: 400, capture: true },
    );
    await page.goto('/admin/api-connections/1');
    await page.getByLabel(/Base URL/).fill(BAD_URL);
    await clickSave(page);

    const baseUrlInput = page.getByLabel(/Base URL/);
    await expect(baseUrlInput).toHaveAttribute('aria-invalid', 'true');
    await expect(baseUrlInput).toBeFocused();
    await expect(baseUrlInput).toHaveValue(BAD_URL);
    await expect(page.locator('p[id$="-error"]').filter({ hasText: DNS_MESSAGE })).toBeVisible();
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: DNS_MESSAGE })).toHaveCount(0);
    expect(capture.requests[0].payload).toMatchObject({ baseUrl: BAD_URL });

    await baseUrlInput.fill('https://api.example.org');
    await expect(page.locator('p[id$="-error"]').filter({ hasText: DNS_MESSAGE })).toHaveCount(0);
    await expect(baseUrlInput).not.toHaveAttribute('aria-invalid', 'true');
  });

  test('errors 없는 400 은 토스트, 칸 오류 없음', async ({ authenticatedPage: page }) => {
    await setupApiConnectionDetailMocks(page, 1);
    await mockApi(page, 'PUT', '/api/v1/api-connections/1', rejection('그 밖의 잘못된 요청입니다.'), { status: 400 });
    await page.goto('/admin/api-connections/1');
    await page.getByLabel(/Base URL/).fill(BAD_URL);
    await clickSave(page);

    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '그 밖의 잘못된 요청입니다.' })).toBeVisible();
    await expect(page.getByLabel(/Base URL/)).not.toHaveAttribute('aria-invalid', 'true');
  });

  test('모르는 칸 오류가 섞이면 토스트로 모두 알린다', async ({ authenticatedPage: page }) => {
    await setupApiConnectionDetailMocks(page, 1);
    await mockApi(
      page,
      'PUT',
      '/api/v1/api-connections/1',
      rejection('입력값 검증에 실패했습니다.', { baseUrl: DNS_MESSAGE, description: '설명은 500자 이하여야 합니다.' }),
      { status: 400 },
    );
    await page.goto('/admin/api-connections/1');
    await page.getByLabel(/Base URL/).fill(BAD_URL);
    await clickSave(page);

    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '(외 1건)' })).toBeVisible();
    await expect(page.getByLabel(/Base URL/)).not.toHaveAttribute('aria-invalid', 'true');
  });

  test('이름 칸 400 errors.name → 연결 이름 칸 오류·포커스', async ({ authenticatedPage: page }) => {
    await setupApiConnectionDetailMocks(page, 1);
    await mockApi(
      page,
      'PUT',
      '/api/v1/api-connections/1',
      rejection('이미 있는 연결 이름입니다.', { name: '이미 있는 연결 이름입니다.' }),
      { status: 400 },
    );
    await page.goto('/admin/api-connections/1');
    await page.getByLabel(/Base URL/).fill(BAD_URL);
    await clickSave(page);

    const nameInput = page.getByLabel(/연결 이름/);
    await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    await expect(nameInput).toBeFocused();
  });

  // ── 인증 저장 (WD-1333) ──

  const KEY_MESSAGE = 'API 키 형식이 올바르지 않습니다.';
  const USERINFO_MESSAGE = 'baseUrl 에 사용자 정보(아이디:비밀번호@)를 넣으려면 인증 방식을 BASIC 으로 고르세요';

  /** 재조회가 돌려줄, 다른 곳에서 바뀐 Base URL (리뷰 후속) */
  const CHANGED_URL = 'https://api.changed.example.com';

  /** 인증 저장이 errors.baseUrl 로 거절돼 Base URL 칸에 오류가 달린 상태를 만들고 그 칸을 돌려준다 (리뷰 후속) */
  async function seedAuthSaveBaseUrlError(page: Page) {
    await setupApiConnectionDetailMocks(page, 1);
    const capture = await mockApi(
      page,
      'PUT',
      '/api/v1/api-connections/1',
      rejection(USERINFO_MESSAGE, { baseUrl: USERINFO_MESSAGE }),
      { status: 400, capture: true },
    );
    await page.goto('/admin/api-connections/1');
    await saveAuthWithKey(page);
    const baseUrlInput = page.getByLabel(/Base URL/);
    await expect(baseUrlInput).toHaveAttribute('aria-invalid', 'true');
    return { baseUrlInput, capture };
  }

  /** Base URL 칸 아래 인증 저장 거절 문구 */
  const userinfoErrorText = (page: Page) => page.locator('p[id$="-error"]').filter({ hasText: USERINFO_MESSAGE });

  /** 인증 편집을 열고 새 API 키를 입력한 뒤 인증 카드의 「인증 저장」을 누른다 (기본 모킹 연결은 API_KEY) */
  async function saveAuthWithKey(page: Page) {
    await page.getByRole('button', { name: '인증 정보 변경' }).click();
    // 모킹 연결에는 헤더 이름이 없어 클라이언트 검증을 통과하도록 채운다
    await page.getByLabel('헤더 이름').fill('X-Api-Key');
    await page.getByLabel(/키 값/).fill('new-secret-key');
    await page.getByRole('button', { name: '인증 저장' }).click();
  }

  test('인증 저장 400 errors.apiKey → 키 값 칸 인라인 오류·포커스, 토스트 없음, 편집 유지', async ({
    authenticatedPage: page,
  }) => {
    await setupApiConnectionDetailMocks(page, 1);
    await mockApi(page, 'PUT', '/api/v1/api-connections/1', rejection(KEY_MESSAGE, { apiKey: KEY_MESSAGE }), {
      status: 400,
    });
    await page.goto('/admin/api-connections/1');
    await saveAuthWithKey(page);

    const keyInput = page.getByLabel(/키 값/);
    await expect(keyInput).toHaveAttribute('aria-invalid', 'true');
    await expect(keyInput).toBeFocused();
    await expect(keyInput).toHaveValue('new-secret-key');
    await expect(page.locator('p[id$="-error"]').filter({ hasText: KEY_MESSAGE })).toBeVisible();
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: KEY_MESSAGE })).toHaveCount(0);

    await keyInput.fill('another-key');
    await expect(keyInput).not.toHaveAttribute('aria-invalid', 'true');
  });

  test('인증 저장 400 errors.baseUrl → 기본 정보 Base URL 칸 인라인 오류·포커스, 토스트 없음', async ({
    authenticatedPage: page,
  }) => {
    await setupApiConnectionDetailMocks(page, 1);
    await mockApi(
      page,
      'PUT',
      '/api/v1/api-connections/1',
      rejection(USERINFO_MESSAGE, { baseUrl: USERINFO_MESSAGE }),
      { status: 400 },
    );
    await page.goto('/admin/api-connections/1');
    await saveAuthWithKey(page);

    const baseUrlInput = page.getByLabel(/Base URL/);
    await expect(baseUrlInput).toHaveAttribute('aria-invalid', 'true');
    await expect(baseUrlInput).toBeFocused();
    await expect(page.locator('p[id$="-error"]').filter({ hasText: USERINFO_MESSAGE })).toBeVisible();
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: USERINFO_MESSAGE })).toHaveCount(0);
  });

  test('인증 저장 errors 없는 400 은 토스트, 칸 오류 없음', async ({ authenticatedPage: page }) => {
    await setupApiConnectionDetailMocks(page, 1);
    await mockApi(page, 'PUT', '/api/v1/api-connections/1', rejection('그 밖의 잘못된 요청입니다.'), { status: 400 });
    await page.goto('/admin/api-connections/1');
    await saveAuthWithKey(page);

    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '그 밖의 잘못된 요청입니다.' })).toBeVisible();
    await expect(page.getByLabel(/키 값/)).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByLabel(/Base URL/)).not.toHaveAttribute('aria-invalid', 'true');
  });

  test('인증 저장 400 인증 칸 + baseUrl 함께 → 포커스는 인증 칸, Base URL 칸에도 문구 (WD-1333)', async ({
    authenticatedPage: page,
  }) => {
    await setupApiConnectionDetailMocks(page, 1);
    await mockApi(
      page,
      'PUT',
      '/api/v1/api-connections/1',
      rejection(KEY_MESSAGE, { apiKey: KEY_MESSAGE, baseUrl: USERINFO_MESSAGE }),
      { status: 400 },
    );
    await page.goto('/admin/api-connections/1');
    await saveAuthWithKey(page);

    await expect(page.getByLabel(/키 값/)).toBeFocused();
    await expect(page.getByLabel(/키 값/)).toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByLabel(/Base URL/)).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('p[id$="-error"]').filter({ hasText: USERINFO_MESSAGE })).toBeVisible();
  });

  test('보이지 않는 인증 칸 오류(API_KEY 연결에 token)는 칸 오류 없이 토스트 (WD-1333)', async ({
    authenticatedPage: page,
  }) => {
    await setupApiConnectionDetailMocks(page, 1);
    await mockApi(
      page,
      'PUT',
      '/api/v1/api-connections/1',
      rejection('토큰이 올바르지 않습니다.', { token: '토큰이 올바르지 않습니다.' }),
      { status: 400 },
    );
    await page.goto('/admin/api-connections/1');
    await saveAuthWithKey(page);

    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '토큰이 올바르지 않습니다.' })).toBeVisible();
    await expect(page.getByLabel(/키 값/)).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.getByLabel(/Base URL/)).not.toHaveAttribute('aria-invalid', 'true');
  });

  test('인증 저장이 단 Base URL 오류는 두 번째 인증 저장이 성공하면 지워진다 (WD-1333)', async ({
    authenticatedPage: page,
  }) => {
    await setupApiConnectionDetailMocks(page, 1);
    await mockApi(
      page,
      'PUT',
      '/api/v1/api-connections/1',
      rejection(USERINFO_MESSAGE, { baseUrl: USERINFO_MESSAGE }),
      { status: 400 },
    );
    await page.goto('/admin/api-connections/1');
    await saveAuthWithKey(page);

    const baseUrlInput = page.getByLabel(/Base URL/);
    await expect(baseUrlInput).toHaveAttribute('aria-invalid', 'true');

    // 원인을 고친 것으로 보고 이제 PUT 이 성공한다 (나중에 등록한 라우트가 먼저 처리)
    await mockApi(page, 'PUT', '/api/v1/api-connections/1', { id: 1 }, { status: 200 });
    await page.getByRole('button', { name: '인증 저장' }).click();

    await expect(page.getByRole('button', { name: '인증 정보 변경' })).toBeVisible();
    await expect(baseUrlInput).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('p[id$="-error"]').filter({ hasText: USERINFO_MESSAGE })).toHaveCount(0);
  });

  test('인증 저장이 단 Base URL 오류는 인증 편집을 취소하면 지워진다 (WD-1333)', async ({
    authenticatedPage: page,
  }) => {
    await setupApiConnectionDetailMocks(page, 1);
    await mockApi(
      page,
      'PUT',
      '/api/v1/api-connections/1',
      rejection(USERINFO_MESSAGE, { baseUrl: USERINFO_MESSAGE }),
      { status: 400 },
    );
    await page.goto('/admin/api-connections/1');
    await saveAuthWithKey(page);

    const baseUrlInput = page.getByLabel(/Base URL/);
    await expect(baseUrlInput).toHaveAttribute('aria-invalid', 'true');

    await page.getByRole('button', { name: '취소', exact: true }).click();
    await expect(page.getByRole('button', { name: '인증 정보 변경' })).toBeVisible();
    await expect(baseUrlInput).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('p[id$="-error"]').filter({ hasText: USERINFO_MESSAGE })).toHaveCount(0);
  });

  // 인증 저장은 baseUrl 을 보내지 않아 서버는 저장된 Base URL 을 거절한 것이다 — 칸에 저장 안 한 다른 값이 있으면
  // 그 값을 틀렸다고 보이지 않도록 칸 오류 대신 토스트로 알린다.
  test('Base URL 칸을 고쳐 두고 인증 저장이 errors.baseUrl 을 받으면 칸 오류 없이 토스트 (WD-1333)', async ({
    authenticatedPage: page,
  }) => {
    await setupApiConnectionDetailMocks(page, 1);
    await mockApi(
      page,
      'PUT',
      '/api/v1/api-connections/1',
      rejection(USERINFO_MESSAGE, { baseUrl: USERINFO_MESSAGE }),
      { status: 400 },
    );
    await page.goto('/admin/api-connections/1');
    const baseUrlInput = page.getByLabel(/Base URL/);
    await baseUrlInput.fill('https://api.example.org');
    await saveAuthWithKey(page);

    await expect(page.locator('[data-sonner-toast]').filter({ hasText: USERINFO_MESSAGE })).toBeVisible();
    await expect(baseUrlInput).not.toHaveAttribute('aria-invalid', 'true');
    await expect(baseUrlInput).toHaveValue('https://api.example.org');
  });

  // 리뷰 후속(PR #1664 지적 2): 이름을 비워 요청을 보내지 않은 저장은 서버 판정을 바꾸지 않으므로 인증 저장이 단 Base URL 오류를 남긴다.
  test('인증 저장이 단 Base URL 오류는 클라이언트 검증으로 막힌 기본 정보 저장에선 남는다 (WD-1333 리뷰 후속)', async ({
    authenticatedPage: page,
  }) => {
    const { baseUrlInput, capture } = await seedAuthSaveBaseUrlError(page);
    expect(capture.requests).toHaveLength(1);

    // 이름을 비우고 기본 정보 저장 → 클라이언트 검증에 막혀 PUT 을 보내지 않는다
    const nameInput = page.getByLabel(/연결 이름/);
    await nameInput.fill('');
    await clickSave(page);

    await expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    await expect(nameInput).toBeFocused();
    // 서버가 실제로 거절한 Base URL 오류는 그대로 남는다
    await expect(baseUrlInput).toHaveAttribute('aria-invalid', 'true');
    await expect(userinfoErrorText(page)).toBeVisible();
    expect(capture.requests).toHaveLength(1);
  });

  // 리뷰 후속(자체 리뷰): 요청이 실패하면(500 등) 서버가 Base URL 을 다시 판정하지 않았을 수 있어 오류를 남긴다.
  test('인증 저장이 단 Base URL 오류는 기본 정보 저장이 500 으로 실패하면 남는다 (WD-1333 리뷰 후속)', async ({
    authenticatedPage: page,
  }) => {
    const { baseUrlInput } = await seedAuthSaveBaseUrlError(page);

    // 이제 PUT 이 500 으로 실패한다 (나중에 등록한 라우트가 먼저 처리)
    const capture = await mockApi(
      page,
      'PUT',
      '/api/v1/api-connections/1',
      { status: 500, error: 'Internal Server Error', message: '서버 오류' },
      { status: 500, capture: true },
    );
    await page.getByLabel(/연결 이름/).fill('이름만 고침');
    await clickSave(page);
    await capture.waitForRequest();

    await expect(page.locator('[data-sonner-toast]').first()).toBeVisible();
    await expect(baseUrlInput).toHaveAttribute('aria-invalid', 'true');
    await expect(userinfoErrorText(page)).toBeVisible();
  });

  // 리뷰 후속(PR #1664 지적 1): 백그라운드 재조회로 Base URL 칸이 새 서버 값으로 바뀌면 옛 값에 단 거절 문구를 지운다.
  test('인증 저장이 단 Base URL 오류는 재조회로 Base URL 이 바뀌면 지워진다 (WD-1333 리뷰 후속)', async ({
    authenticatedPage: page,
  }) => {
    // 재조회는 staleTime(30초) 뒤 네트워크 재연결로 일으킨다 — 시계를 앞당기려 먼저 설치한다
    await page.clock.install();
    const { baseUrlInput } = await seedAuthSaveBaseUrlError(page);

    // 다른 곳에서 Base URL 이 바뀐 연결을 재조회가 받는다 (나중에 등록한 라우트가 먼저 처리)
    await mockApi(page, 'GET', '/api/v1/api-connections/1', { ...createApiConnections()[0], id: 1, baseUrl: CHANGED_URL });
    const refetched = page.waitForResponse(
      (res) => res.request().method() === 'GET' && new URL(res.url()).pathname === '/api/v1/api-connections/1',
    );
    await page.clock.fastForward(31_000);
    await page.evaluate(() => {
      window.dispatchEvent(new Event('offline'));
      window.dispatchEvent(new Event('online'));
    });
    await refetched;

    await expect(baseUrlInput).toHaveValue(CHANGED_URL);
    await expect(baseUrlInput).not.toHaveAttribute('aria-invalid', 'true');
    await expect(userinfoErrorText(page)).toHaveCount(0);
  });
});
