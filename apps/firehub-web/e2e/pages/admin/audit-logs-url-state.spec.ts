import type { Page } from '@playwright/test';

import { createAuditLogs } from '../../factories/admin.factory';
import { setupAdminAuth, setupAuditLogMocks } from '../../fixtures/admin.fixture';
import { createPageResponse } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 감사 로그 필터·페이지를 주소(쿼리)에 담는 동작 검증 (WD-1252, WD-1434 이후)
 * - 주소 → 칸·API 파라미터 복원, 잘못된 값, 필터 변경 시 page 삭제, 초기화, 날짜 역전, 디바운스 중 쪽 처리 등
 *   주소 상태의 대부분은 src/pages/admin/AuditLogListPage.test.tsx 가 renderScreen 의 location() 으로 맡는다.
 * - 여기에는 실제 새로고침(page.reload) 뒤에도 같은 주소에서 같은 상태가 복원되는지만 남긴다(@platform).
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

  test('주소로 들어오면(새로고침) 필터 칸과 API 파라미터가 살아 있다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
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
});
