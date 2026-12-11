import type { Page } from '@playwright/test';

import { API_BASE_URL_PLACEHOLDER } from '../../../src/lib/api-connection-form';
import type { ApiConnectionResponse } from '../../../src/types/api-connection';
import { createApiConnection, createApiConnectionReferences } from '../../factories/admin.factory';
import { setupAdminAuth, setupApiConnectionListMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * WD-1296: API 연결 목록에서 「새 연결」 다이얼로그를 열거나 입력해도 기존 행이 다시 렌더되지 않아야 한다.
 * 페이지·행 컴포넌트가 커밋될 때마다 window.__wd1296Commits 의 page/row 를 올리는 카운터(useE2ERenderCount)로 센다.
 * 행 수 대신 렌더 횟수를 직접 단언하므로 기기 속도에 흔들리지 않는다.
 */

/** 목록 항목 n개(id 1..n) */
function makeConnections(n: number): ApiConnectionResponse[] {
  return Array.from({ length: n }, (_, k) => {
    const i = k + 1;
    return createApiConnection({ id: i, name: `연결 ${i}`, baseUrl: `https://api${i}.example.com` });
  });
}

/** 목록 모킹 후 주어진 연결 목록으로 덮어쓰고(나중 등록이 이긴다) 목록 화면을 열어 첫 행이 보일 때까지 기다린다 */
async function openListWith(page: Page, connections: ApiConnectionResponse[]): Promise<void> {
  await setupApiConnectionListMocks(page);
  await mockApi(page, 'GET', '/api/v1/api-connections', connections);
  await page.goto('/admin/api-connections');
  await expect(page.getByText(connections[0].name, { exact: true }).first()).toBeVisible();
}

/** 지금까지의 페이지·행 커밋 횟수 */
async function readCommits(page: Page): Promise<{ page: number; row: number }> {
  return page.evaluate(() => {
    const c = (window as unknown as { __wd1296Commits?: { page?: number; row?: number } }).__wd1296Commits ?? {};
    return { page: c.page ?? 0, row: c.row ?? 0 };
  });
}

/** quietMs 동안 page+row 커밋 합이 변하지 않을 때까지 기다린다 — 늦게 끝나는 렌더가 측정 구간에 섞이는 것을 막는다 */
async function waitForCommitsQuiet(page: Page, quietMs = 400) {
  // 카운터 읽기는 readCommits 하나로 — quietMs 사이 두 번 읽어 합이 같으면 가라앉은 것
  const sum = async () => {
    const c = await readCommits(page);
    return c.page + c.row;
  };
  await expect
    .poll(
      async () => {
        const start = await sum();
        await page.waitForTimeout(quietMs);
        return (await sum()) === start;
      },
      { message: '목록 렌더가 가라앉지 않았다', timeout: 15_000 },
    )
    .toBe(true);
}

test.describe('API 연결 목록 — 다이얼로그 열기가 행을 다시 그리지 않는다 (WD-1296)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  test('카운터가 켜져 있다 — 첫 로드에 행 120개가 커밋된다', async ({ authenticatedPage: page }) => {
    await openListWith(page, makeConnections(120));
    await waitForCommitsQuiet(page);
    // dev 서버 StrictMode 면 행이 두 번 마운트돼 약 240 이 되므로 하한만 건다
    expect((await readCommits(page)).row).toBeGreaterThanOrEqual(120);
  });

  test('「새 연결」로 다이얼로그를 열어도 기존 행은 다시 렌더되지 않는다', async ({ authenticatedPage: page }) => {
    await openListWith(page, makeConnections(120));
    await waitForCommitsQuiet(page);
    const before = await readCommits(page);
    await page.getByRole('button', { name: '새 연결' }).click();
    await expect(page.getByRole('dialog').getByText('새 API 연결')).toBeVisible();
    await waitForCommitsQuiet(page);
    const after = await readCommits(page);
    expect(after.page - before.page).toBeGreaterThanOrEqual(1); // 측정 유효성: 페이지는 다시 그려졌다
    expect(after.row - before.row).toBe(0); // 수정 전엔 120
  });

  test('다이얼로그에서 입력하고 닫아도 기존 행은 다시 렌더되지 않는다', async ({ authenticatedPage: page }) => {
    await openListWith(page, makeConnections(120));
    await waitForCommitsQuiet(page);
    await page.getByRole('button', { name: '새 연결' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('새 API 연결')).toBeVisible();
    await waitForCommitsQuiet(page);
    const before = await readCommits(page);
    await dialog.getByPlaceholder('예: Make.com API').pressSequentially('abc');
    await expect(dialog.getByPlaceholder('예: Make.com API')).toHaveValue('abc');
    await waitForCommitsQuiet(page);
    const typed = await readCommits(page);
    expect(typed.page - before.page).toBeGreaterThanOrEqual(1);
    expect(typed.row - before.row).toBe(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await waitForCommitsQuiet(page);
    const closed = await readCommits(page);
    expect(closed.row - before.row).toBe(0);
  });
});

/**
 * 행을 memo 컴포넌트로 떼어 낸 뒤에도 만들기·삭제·행 이동·빈 목록 열기가 그대로 동작해야 한다.
 * 렌더 횟수가 아니라 실제 요청 payload·URL·화면 이동을 검증해, 행이 낡은 props(클로저)를 쥐는 회귀를 잡는다.
 */
test.describe('API 연결 목록 120행 — 동작 가드 (WD-1296)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  test('120행에서 만들기 — POST payload 가 입력값과 같다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(
      page,
      'POST',
      '/api/v1/api-connections',
      createApiConnection({ id: 999, name: '새 연결 A' }),
      { capture: true },
    );
    await openListWith(page, makeConnections(120));
    await page.getByRole('button', { name: '새 연결' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByPlaceholder('예: Make.com API').fill('새 연결 A');
    await dialog.getByPlaceholder(API_BASE_URL_PLACEHOLDER, { exact: true }).fill('https://new.example.com');
    await dialog.getByPlaceholder('Authorization').fill('X-API-Key');
    await dialog.getByPlaceholder('API 키를 입력하세요').fill('k-123');
    await dialog.getByRole('button', { name: '만들기' }).click();

    const req = await capture.waitForRequest();
    expect(req.payload).toMatchObject({
      name: '새 연결 A',
      baseUrl: 'https://new.example.com',
      authType: 'API_KEY',
      authConfig: { authType: 'API_KEY', placement: 'header', headerName: 'X-API-Key', apiKey: 'k-123' },
    });
  });

  test('120행 중 id 57 삭제 — 확인 창을 거쳐 DELETE /api/v1/api-connections/57 이 한 번 나간다', async ({
    authenticatedPage: page,
  }) => {
    // 기본 fixture 는 id 1·2 의 참조 조회만 모킹하므로 57 번을 따로 둔다
    await mockApi(page, 'GET', '/api/v1/api-connections/57/references', createApiConnectionReferences([], { apiConnectionId: 57 }));
    const capture = await mockApi(page, 'DELETE', '/api/v1/api-connections/57', {}, { capture: true });
    await openListWith(page, makeConnections(120));

    await page.getByRole('button', { name: '연결 57 삭제', exact: true }).click();
    const alert = page.getByRole('alertdialog');
    await expect(alert).toBeVisible();
    // 확인 창이 다른 행이 아니라 57 번 연결을 가리킨다
    await expect(alert).toContainText('ID: 57');
    await alert.getByRole('button', { name: '삭제', exact: true }).click();

    const req = await capture.waitForRequest();
    expect(req.url.pathname).toBe('/api/v1/api-connections/57');
    await expect(alert).toBeHidden();
    expect(capture.requests).toHaveLength(1);
  });

  test('행의 이름 아닌 칸(생성일 칸)을 누르면 상세로 이동한다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/api-connections/7', createApiConnection({ id: 7, name: '연결 7', baseUrl: 'https://api7.example.com' }));
    await openListWith(page, makeConnections(120));

    // 행 전체 onClick 으로 이동하는지 보려고 링크(이름)가 아닌 마지막 데이터 칸(생성일)을 누른다
    const row = page.getByRole('row').filter({ hasText: 'https://api7.example.com' });
    await row.getByRole('cell').nth(5).click();
    await expect(page).toHaveURL(/\/admin\/api-connections\/7$/);
  });

  test('빈 목록의 「새 API 연결 만들기」가 같은 만들기 다이얼로그를 연다', async ({ authenticatedPage: page }) => {
    await setupApiConnectionListMocks(page);
    await mockApi(page, 'GET', '/api/v1/api-connections', []);
    await page.goto('/admin/api-connections');

    await page.getByRole('button', { name: '새 API 연결 만들기' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('새 API 연결')).toBeVisible();
    await expect(dialog.getByPlaceholder('예: Make.com API')).toBeVisible();
  });
});
