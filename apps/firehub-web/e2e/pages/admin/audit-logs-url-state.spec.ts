import type { Page } from '@playwright/test';

import { createAuditLogs } from '../../factories/admin.factory';
import { setupAdminAuth, setupAuditLogMocks } from '../../fixtures/admin.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 감사 로그 필터·페이지를 주소(쿼리)에 담는 동작 검증 (WD-1252)
 * - 필터가 주소에 담기고 기본값은 빠지는지, 주소로 들어오면(새로고침) 칸과 API 파라미터가 복원되는지,
 *   잘못된 값은 기본으로 읽는지, 필터 변경 시 page 가 지워지는지, 초기화가 필터 키만 지우고 size 는 남기는지.
 */

/** 감사 로그 GET 요청의 쿼리를 모은다 — 마지막 요소가 가장 최근 요청 */
async function captureAuditQueries(page: Page): Promise<URLSearchParams[]> {
  const queries: URLSearchParams[] = [];
  await page.route(
    (url) => url.pathname === '/api/v1/admin/audit-logs',
    (route) => {
      queries.push(new URL(route.request().url()).searchParams);
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        // 여러 쪽(총 200건/크기 50 → 4쪽)으로 응답해 page=1 이 범위 밖으로 되돌려지지 않게 한다
        body: JSON.stringify(createPageResponse(createAuditLogs(5), { totalElements: 200, totalPages: 4 })),
      });
    },
  );
  return queries;
}

test.describe('감사 로그 주소 상태 (WD-1252)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupAuditLogMocks(page);
  });

  test('필터를 걸면 주소에 담기고 기본값은 빠진다', async ({ authenticatedPage: page }) => {
    await captureAuditQueries(page);
    await page.goto('/admin/audit-logs');

    const search = page.getByPlaceholder('설명으로 검색...');
    // 한 글자씩 입력해 연속 주소 쓰기에서도 값·포커스가 유지되는지 본다(fill 은 한 번에 넣어 이를 검증하지 못한다)
    await search.pressSequentially('로그인abc', { delay: 20 });
    await expect(search).toHaveValue('로그인abc');
    await expect(search).toBeFocused();
    await expect(page).toHaveURL(/[?&]q=%EB%A1%9C%EA%B7%B8%EC%9D%B8abc(&|$)/);

    await page.getByRole('combobox', { name: '결과 필터' }).click();
    await page.getByRole('option', { name: '실패' }).click();
    await expect(page).toHaveURL(/[?&]result=FAILURE(&|$)/);

    await page.getByRole('combobox', { name: '결과 필터' }).click();
    await page.getByRole('option', { name: '전체 결과' }).click();
    await expect(page).not.toHaveURL(/[?&]result=/);
  });

  test('주소로 들어오면(새로고침) 필터 칸과 API 파라미터가 살아 있다', async ({ authenticatedPage: page }) => {
    const queries = await captureAuditQueries(page);
    await page.goto('/admin/audit-logs?q=abc&result=FAILURE&from=2026-04-01&to=2026-04-30&page=1&size=50');

    const verify = async () => {
      await expect(page.getByPlaceholder('설명으로 검색...')).toHaveValue('abc');
      await expect(page.getByLabel('시작 날짜')).toHaveValue('2026-04-01');
      await expect(page.getByLabel('종료 날짜')).toHaveValue('2026-04-30');
      await expect.poll(() => queries.at(-1)?.get('search')).toBe('abc');
      const last = queries.at(-1)!;
      expect(last.get('result')).toBe('FAILURE');
      expect(last.get('page')).toBe('1');
      expect(last.get('size')).toBe('50');
      expect(last.get('startDate')).toMatch(/^2026-0(3-31|4-01)T/);
    };
    await verify();
    await page.reload();
    await verify();
  });

  // 자체 리뷰: 다시 그려지기 전에 서로 다른 키를 연달아 써도(종료일 → 시작일) 앞선 쓰기를 잃지 않는다
  test('서로 다른 필터를 연달아 바꿔도 둘 다 주소에 남는다', async ({ authenticatedPage: page }) => {
    await captureAuditQueries(page);
    await page.goto('/admin/audit-logs');

    await page.getByLabel('종료 날짜').fill('2026-04-30');
    await page.getByLabel('시작 날짜').fill('2026-04-01');

    await expect(page).toHaveURL(/[?&]to=2026-04-30(&|$)/);
    await expect(page).toHaveURL(/[?&]from=2026-04-01(&|$)/);
  });

  // 자체 리뷰: 불러온 사용자 목록(최대 100명) 밖의 userId 는 빈 칸 대신 「사용자 #<id>」로 보여 걸린 필터를 알 수 있다
  test('목록에 없는 사용자 userId 는 「사용자 #id」로 보인다', async ({ authenticatedPage: page }) => {
    const queries = await captureAuditQueries(page);
    await page.goto('/admin/audit-logs?userId=250');

    await expect(page.getByRole('combobox', { name: '사용자 필터' })).toHaveText('사용자 #250');
    await expect.poll(() => queries.at(-1)?.get('userId')).toBe('250');
  });

  test('필터를 바꾸면 page 가 지워진다', async ({ authenticatedPage: page }) => {
    await captureAuditQueries(page);
    await page.goto('/admin/audit-logs?page=1');
    await expect(page).toHaveURL(/[?&]page=1/);

    await page.getByRole('combobox', { name: '결과 필터' }).click();
    await page.getByRole('option', { name: '성공' }).click();
    await expect(page).toHaveURL(/[?&]result=SUCCESS(&|$)/);
    await expect(page).not.toHaveURL(/[?&]page=/);
  });

  test('잘못된 주소 값은 기본으로 읽는다', async ({ authenticatedPage: page }) => {
    const queries = await captureAuditQueries(page);
    await page.goto('/admin/audit-logs?action=NOPE&userId=abc&from=2026-13-40&size=7&page=x');

    await expect(page.getByRole('table', { name: '감사 로그' })).toBeVisible();
    await expect.poll(() => queries.length).toBeGreaterThan(0);
    const last = queries.at(-1)!;
    expect(last.has('actionType')).toBe(false);
    expect(last.has('userId')).toBe(false);
    expect(last.has('startDate')).toBe(false);
    expect(last.get('size')).toBe('20');
    expect(last.get('page')).toBe('0');
    await expect(page.locator('[data-sonner-toast][data-type="error"]')).toHaveCount(0);
  });

  test('필터 초기화는 필터 키만 지우고 size 는 남긴다', async ({ authenticatedPage: page }) => {
    // 필터가 걸린 빈 결과여야 「필터 초기화」 버튼이 나온다. 페이지 크기(size)는 필터가 아니라 초기화 대상이 아니다
    await page.route(
      (url) => url.pathname === '/api/v1/admin/audit-logs',
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(createPageResponse([])),
        }),
    );
    await page.goto('/admin/audit-logs?q=abc&result=FAILURE&from=2026-04-01&to=2026-04-30&page=2&size=50');
    await page.getByRole('button', { name: '필터 초기화' }).click();
    // 초기화 뒤 남는 키는 size 하나뿐이어야 한다
    await expect(page).toHaveURL(/\/admin\/audit-logs\?size=50$/);
  });

  test('사용자 조회 권한이 없으면 주소의 userId 필터를 API 에 걸지 않는다', async ({ authenticatedPage: page }) => {
    // 드롭다운이 숨겨져 풀 수 없는 필터가 걸리지 않아야 한다 — user:read 없이 audit:read 만 부여
    await mockApi(page, 'GET', '/api/v1/auth/me/permissions', ['audit:read']);
    const queries = await captureAuditQueries(page);
    await page.goto('/admin/audit-logs?userId=5');

    await expect(page.getByRole('table', { name: '감사 로그' })).toBeVisible();
    await expect.poll(() => queries.length).toBeGreaterThan(0);
    await expect(page.getByRole('combobox', { name: '사용자 필터' })).toHaveCount(0);
    for (const q of queries) {
      expect(q.has('userId')).toBe(false);
    }
  });
});
