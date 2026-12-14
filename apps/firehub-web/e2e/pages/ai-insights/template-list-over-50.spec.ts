import type { Page } from '@playwright/test';

import { createTemplate } from '../../factories/ai-insight.factory';
import { mockProactivePermissions } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 리포트 양식 50건 초과 — 작업 화면 양식 고르기의 조회 실패·다시 시도 (WD-1321)
 * - 목록 탭이 마지막 양식까지 읽는 것·page 1 실패·상세가 목록을 기다리지 않는 것·51번째 이후 양식 고르기는
 *   ReportTemplatesTab.test.tsx·ReportTemplateDetailPage.more.test.tsx·ProactiveJobDetailPage.more.test.tsx 로 옮겼다(WD-1438).
 * - 여기에는 「다시 시도」를 누른 뒤에도 버튼 초점이 남는지(@input)만 남긴다. 263건(빌트인 3 + 커스텀 260)을 page·size 쿼리대로 잘라 준다.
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

/**
 * 템플릿 목록 GET 을 page·size 대로 잘라 응답한다. failPage 면 그 page 만 500, gate 가 있으면 그 약속이 풀릴 때까지 응답을 미룬다(재조회 중 화면을 보는 용도).
 */
async function routeTemplates(page: Page, options: { failPage?: number; gate?: Promise<void> } = {}) {
  const all = buildAll();
  await page.route(
    (url) => url.pathname === '/api/v1/proactive/templates',
    async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const params = new URL(route.request().url()).searchParams;
      const p = Number(params.get('page') ?? 0);
      const size = Math.min(Number(params.get('size') ?? 50), 200);
      if (options.gate) await options.gate;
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
}

test.describe('리포트 양식 50건 초과 (WD-1321)', () => {
  test('작업 화면 양식 고르기 — 목록 조회가 실패하면 비활성·서버 사유·「다시 시도」를 보이고, 다시 시도로 목록을 채운다 (WD-1321 리뷰 후속)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    // options 를 나중에 바꿔 「다시 시도」 때는 성공하게 한다
    const options: { failPage?: number; gate?: Promise<void> } = { failPage: 1 };
    await routeTemplates(page, options);
    await page.goto('/ai-insights/jobs/new');

    const errorRow = page.getByTestId('job-template-error');
    // 쿼리 1회 자동 재시도(1초 뒤)까지 실패한 뒤 보인다
    await expect(errorRow).toBeVisible({ timeout: 15000 });
    await expect(errorRow).toContainText('리포트 양식을 불러오지 못했습니다 — 양식 조회 실패');
    // 「기본」 하나뿐인 목록을 양식이 없는 것처럼 고르지 못하게 비활성
    await expect(page.locator('#job-template')).toBeDisabled();

    // 다시 시도 응답을 붙잡아 재조회 중 화면을 본다 — 쿼리가 pending 으로 돌아가도 실패 줄·버튼이 남고 고르기는 비활성이어야 한다
    let release!: () => void;
    options.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    delete options.failPage;
    const retryButton = errorRow.getByRole('button', { name: '다시 시도' });
    await retryButton.click();
    await expect(retryButton).toHaveAttribute('aria-disabled', 'true');
    await expect(retryButton).toBeFocused();
    await expect(errorRow).toBeVisible();
    await expect(page.locator('#job-template')).toBeDisabled();
    release();

    await expect(errorRow).toHaveCount(0);
    await expect(page.locator('#job-template')).toBeEnabled();
    await page.locator('#job-template').click();
    const option = page.getByRole('option', { name: 'zzcap259' });
    await option.scrollIntoViewIfNeeded();
    await expect(option).toBeVisible();
  });
});
