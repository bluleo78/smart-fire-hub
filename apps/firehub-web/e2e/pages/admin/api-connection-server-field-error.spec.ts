import type { Page } from '@playwright/test';

import { API_BASE_URL_PLACEHOLDER } from '../../../src/lib/api-connection-form';
import { setupAdminAuth, setupApiConnectionListMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * WD-1249: 새 API 연결 대화상자에서 서버가 Base URL 을 거절(400 errors.baseUrl)하면
 * 토스트가 아니라 Base URL 칸 오류(인라인 문구·aria-invalid·포커스)로 보인다.
 */

const DNS_MESSAGE = '호스트 이름을 찾을 수 없습니다: api.example.com';
const LOOPBACK_MESSAGE = '내부망 주소는 호출할 수 없습니다(루프백): 127.0.0.1';
/** 서버 USERINFO_NEEDS_BASIC_MESSAGE 와 같은 문구 — API 키 인증인데 주소에 user:pw@ 가 들었을 때 */
const USERINFO_MESSAGE = 'baseUrl 에 사용자 정보(아이디:비밀번호@)를 넣으려면 인증 방식을 BASIC 으로 고르세요';

/** Task 1 이 서버에서 내려 주는 Base URL 거절 400 본문 모양 */
function baseUrlRejection(message: string) {
  return { status: 400, error: 'Bad Request', message, errors: { baseUrl: message } };
}

/** 새 연결 대화상자를 열고 클라이언트 검증을 통과하는 값으로 채운다 */
async function openAndFill(page: Page, baseUrl = 'https://api.example.com') {
  await page.goto('/admin/api-connections');
  await page.getByRole('button', { name: '새 연결' }).click();
  await page.getByPlaceholder('예: Make.com API').fill('새 API 연결');
  await page.getByPlaceholder(API_BASE_URL_PLACEHOLDER, { exact: true }).fill(baseUrl);
  await page.getByPlaceholder('Authorization').fill('X-API-Key');
  await page.getByPlaceholder('API 키를 입력하세요').fill('test-api-key-12345');
}

/** 칸 오류(인라인 문구·aria-invalid·포커스)가 Base URL 칸에 달렸고 토스트는 없음을 확인한다 */
async function expectBaseUrlFieldError(page: Page, message: string) {
  const baseUrlInput = page.getByPlaceholder(API_BASE_URL_PLACEHOLDER, { exact: true });
  await expect(baseUrlInput).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('p[id$="-error"]').filter({ hasText: message })).toBeVisible();
  await expect(baseUrlInput).toBeFocused();
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: message })).toHaveCount(0);
  await expect(page.getByRole('dialog')).toBeVisible();
}

test.describe('API 연결 만들기 — 서버 Base URL 거절 칸 오류 (WD-1249)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupApiConnectionListMocks(page);
  });

  test('만들기 400 errors.baseUrl → Base URL 칸 인라인 오류·포커스, 토스트 없음, 고쳐 입력하면 오류 사라짐', async ({
    authenticatedPage: page,
  }) => {
    const capture = await mockApi(page, 'POST', '/api/v1/api-connections', baseUrlRejection(DNS_MESSAGE), {
      status: 400,
      capture: true,
    });
    await openAndFill(page);
    await page.getByRole('button', { name: '만들기' }).click();

    await expectBaseUrlFieldError(page, DNS_MESSAGE);
    // 입력한 값이 그대로 서버로 갔고(서버가 거절한 그 주소), 그 응답이 칸 오류가 됐다
    expect(capture.requests).toHaveLength(1);
    expect(capture.requests[0].payload).toMatchObject({ name: '새 API 연결', baseUrl: 'https://api.example.com' });

    // Base URL 을 고쳐 입력하면 칸 오류가 사라진다
    await page.getByPlaceholder(API_BASE_URL_PLACEHOLDER, { exact: true }).fill('https://api.example.org');
    await expect(page.locator('p[id$="-error"]').filter({ hasText: DNS_MESSAGE })).toHaveCount(0);
    await expect(page.getByPlaceholder(API_BASE_URL_PLACEHOLDER, { exact: true })).not.toHaveAttribute(
      'aria-invalid',
      'true',
    );
  });

  test('루프백 차단 문구도 같은 칸 오류로 보인다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'POST', '/api/v1/api-connections', baseUrlRejection(LOOPBACK_MESSAGE), { status: 400 });
    await openAndFill(page);
    await page.getByRole('button', { name: '만들기' }).click();

    await expectBaseUrlFieldError(page, LOOPBACK_MESSAGE);
  });

  // 리뷰 후속: 주소 안 사용자 정보(user:pw@) 규칙 거절도 서버가 errors.baseUrl 로 보내므로 같은 칸 오류로 보인다
  test('사용자 정보 규칙 거절 문구도 같은 칸 오류로 보인다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'POST', '/api/v1/api-connections', baseUrlRejection(USERINFO_MESSAGE), {
      status: 400,
      capture: true,
    });
    await openAndFill(page, 'https://user:pw@api.example.com');
    await page.getByRole('button', { name: '만들기' }).click();

    await expectBaseUrlFieldError(page, USERINFO_MESSAGE);
    expect(capture.requests[0].payload).toMatchObject({ baseUrl: 'https://user:pw@api.example.com' });
  });

  test('테스트 400 errors.baseUrl → 같은 칸 오류·포커스, 토스트 없음', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'POST', '/api/v1/api-connections/test', baseUrlRejection(DNS_MESSAGE), {
      status: 400,
      capture: true,
    });
    await openAndFill(page);
    await page.getByRole('button', { name: '연결 테스트' }).click();

    await expectBaseUrlFieldError(page, DNS_MESSAGE);
    expect(capture.requests).toHaveLength(1);
    expect(capture.requests[0].payload).toMatchObject({ baseUrl: 'https://api.example.com' });
  });

  // 코드 리뷰 후속: 응답 전에 대화상자를 닫으면 칸 오류를 닫힌 폼에 달지 않고 토스트로 알린다 —
  // 칸에 달면 실패가 보이지 않고, 다시 열 때 빈 Base URL 칸에 옛 오류가 남는다.
  test('응답 전에 대화상자를 닫으면 토스트로 알리고, 다시 열면 빈 칸에 옛 오류가 없다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'POST', '/api/v1/api-connections', baseUrlRejection(DNS_MESSAGE), {
      status: 400,
      delayMs: 1500,
    });
    await openAndFill(page);
    await page.getByRole('button', { name: '만들기' }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await expect(page.locator('[data-sonner-toast]').filter({ hasText: DNS_MESSAGE })).toBeVisible();

    await page.getByRole('button', { name: '새 연결' }).click();
    const baseUrlInput = page.getByPlaceholder(API_BASE_URL_PLACEHOLDER, { exact: true });
    await expect(baseUrlInput).toHaveValue('');
    await expect(baseUrlInput).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('p[id$="-error"]').filter({ hasText: DNS_MESSAGE })).toHaveCount(0);
  });

  // /simplify 후속(공용 닫힘 세대 훅): 닫았다가 응답 전에 다시 열어도, 옛 요청의 칸 오류를 새 폼에 달지 않고 토스트로 알린다.
  test('응답 전에 닫았다가 다시 열어도 옛 요청의 칸 오류는 새 폼에 붙지 않고 토스트로 알린다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'POST', '/api/v1/api-connections', baseUrlRejection(DNS_MESSAGE), {
      status: 400,
      delayMs: 1500,
    });
    await openAndFill(page);
    await page.getByRole('button', { name: '만들기' }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: '새 연결' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();

    await expect(page.locator('[data-sonner-toast]').filter({ hasText: DNS_MESSAGE })).toBeVisible();
    const baseUrlInput = page.getByPlaceholder(API_BASE_URL_PLACEHOLDER, { exact: true });
    await expect(baseUrlInput).not.toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('p[id$="-error"]').filter({ hasText: DNS_MESSAGE })).toHaveCount(0);
  });

  test('errors 없는 400 은 여전히 토스트, 칸 오류 없음', async ({ authenticatedPage: page }) => {
    await mockApi(
      page,
      'POST',
      '/api/v1/api-connections',
      { status: 400, error: 'Bad Request', message: '그 밖의 잘못된 요청입니다.' },
      { status: 400 },
    );
    await openAndFill(page);
    await page.getByRole('button', { name: '만들기' }).click();

    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '그 밖의 잘못된 요청입니다.' })).toBeVisible();
    await expect(page.getByPlaceholder(API_BASE_URL_PLACEHOLDER, { exact: true })).not.toHaveAttribute(
      'aria-invalid',
      'true',
    );
  });

  // 최종 리뷰 후속: 아는 칸(baseUrl)과 화면이 모르는 칸(description) 문구가 함께 오면 모르는 칸 문구가 사라지지 않게
  // 칸 오류로 옮기지 않고 토스트로 모두 알린다(pickBestMessage 의 「(외 n건)」).
  test('화면이 모르는 칸 오류가 섞인 400 은 칸 오류 없이 토스트로 모두 알린다', async ({ authenticatedPage: page }) => {
    await mockApi(
      page,
      'POST',
      '/api/v1/api-connections',
      {
        status: 400,
        error: 'Bad Request',
        message: '입력값 검증에 실패했습니다.',
        errors: { baseUrl: DNS_MESSAGE, description: '설명은 500자 이하여야 합니다.' },
      },
      { status: 400 },
    );
    await openAndFill(page);
    await page.getByRole('button', { name: '만들기' }).click();

    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '(외 1건)' })).toBeVisible();
    await expect(page.getByPlaceholder(API_BASE_URL_PLACEHOLDER, { exact: true })).not.toHaveAttribute(
      'aria-invalid',
      'true',
    );
  });

  test('중복 이름 409 는 여전히 토스트, 칸 오류 없음', async ({ authenticatedPage: page }) => {
    await mockApi(
      page,
      'POST',
      '/api/v1/api-connections',
      { status: 409, error: 'Conflict', message: '이미 있는 연결 이름입니다.' },
      { status: 409 },
    );
    await openAndFill(page);
    await page.getByRole('button', { name: '만들기' }).click();

    await expect(page.locator('[data-sonner-toast]').filter({ hasText: '이미 있는 연결 이름입니다.' })).toBeVisible();
    await expect(page.getByPlaceholder(API_BASE_URL_PLACEHOLDER, { exact: true })).not.toHaveAttribute(
      'aria-invalid',
      'true',
    );
  });
});
