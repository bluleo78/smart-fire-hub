import type { Page } from '@playwright/test';

import { createTemplate } from '../../factories/ai-insight.factory';
import { mockProactivePermissions } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 리포트 양식 50건 초과 목록 E2E (WD-1321)
 * - 서버 기본 size=50 에서 잘리면 51번째 이후 양식이 목록·선택 상자에서 사라진다.
 *   빌트인 3 + 커스텀 260(zzcap00~zzcap259) = 263건을 page·size 쿼리대로 잘라 주는 모킹으로, 모든 페이지를 읽는지 검증한다.
 */
test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
  await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
});

/** id ASC 로 정렬된 263건(빌트인 3 + 커스텀 260) */
function buildAll() {
  const builtins = [1, 2, 3].map((id) => createTemplate({ id, name: `기본 양식 ${id}`, builtin: true }));
  const customs = Array.from({ length: 260 }, (_, i) =>
    createTemplate({ id: 100 + i, name: `zzcap${String(i).padStart(2, '0')}`, builtin: false }),
  );
  return [...builtins, ...customs];
}

/** 템플릿 목록 GET 을 page·size 대로 잘라 응답한다. 요청의 page·size 를 requests 에 남기고, failPage 면 그 page 만 500, hangPage 면 그 page 는 응답하지 않는다. */
async function routeTemplates(page: Page, options: { failPage?: number; hangPage?: number } = {}) {
  const all = buildAll();
  const requests: { page: number; size: number }[] = [];
  await page.route(
    (url) => url.pathname === '/api/v1/proactive/templates',
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const params = new URL(route.request().url()).searchParams;
      const p = Number(params.get('page') ?? 0);
      const size = Math.min(Number(params.get('size') ?? 50), 200);
      requests.push({ page: p, size });
      // 응답하지 않아 목록 조회가 끝나지 않은 상태를 만든다(상세 화면이 목록을 기다리지 않는지 보는 용도)
      if (options.hangPage === p) return;
      if (options.failPage === p) {
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ status: 500, message: '양식 조회 실패' }),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(all.slice(p * size, (p + 1) * size)),
      });
    },
  );
  return requests;
}

test.describe('리포트 양식 50건 초과 (WD-1321)', () => {
  test('리포트 양식 탭에 마지막 양식까지 보이고 검색으로 찾는다', async ({ authenticatedPage: page }) => {
    const requests = await routeTemplates(page);
    await page.goto('/ai-insights/templates');

    // 51번째 이후(서버 기본 50건 밖) 양식이 카드로 보인다
    await expect(page.getByRole('link', { name: 'zzcap259' })).toBeVisible();

    await page.getByPlaceholder('템플릿 이름으로 검색...').fill('zzcap259');
    await expect(page.getByRole('link', { name: 'zzcap259' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'zzcap258' })).toHaveCount(0);

    // size=200 으로 page 0·1 두 번 나갔다(263건 → 200 + 63)
    expect(requests).toEqual([
      { page: 0, size: 200 },
      { page: 1, size: 200 },
    ]);
  });

  test('새 작업의 「리포트 템플릿 (선택)」에서 51번째 이후 양식을 고를 수 있다', async ({ authenticatedPage: page }) => {
    await routeTemplates(page);
    await page.goto('/ai-insights/jobs/new');

    await page.locator('#job-template').click();
    const option = page.getByRole('option', { name: 'zzcap259' });
    await option.scrollIntoViewIfNeeded();
    await expect(option).toBeVisible();
    await option.click();
    await expect(page.locator('#job-template')).toContainText('zzcap259');
  });

  test('page 1 요청만 500 이면 부분 목록 대신 기존 오류 표시와 「다시 시도」를 보인다', async ({
    authenticatedPage: page,
  }) => {
    await routeTemplates(page, { failPage: 1 });
    await page.goto('/ai-insights/templates');

    const box = page.getByTestId('templates-error');
    await expect(box).toBeVisible({ timeout: 15000 });
    await expect(box.getByRole('button', { name: '다시 시도' })).toBeVisible();
    // 읽은 page 0 의 일부 양식으로 목록을 그리지 않는다
    await expect(page.getByRole('link', { name: 'zzcap00' })).toHaveCount(0);
  });

  test('양식 상세는 단건 조회가 오면 전체 목록(여러 페이지)이 끝나기 전에도 그린다', async ({ authenticatedPage: page }) => {
    // 목록 page 1 이 끝나지 않아도 단건 조회 결과로 화면을 그려야 한다 — 양식이 많을수록 목록 읽기가 길어진다
    await routeTemplates(page, { hangPage: 1 });
    await mockApi(page, 'GET', '/api/v1/proactive/templates/250', createTemplate({ id: 250, name: 'zzcap150', builtin: false }));
    await mockApi(page, 'GET', '/api/v1/proactive/jobs', []);
    await page.goto('/ai-insights/templates/250');

    await expect(page.getByRole('heading', { name: 'zzcap150' })).toBeVisible();
  });
});
