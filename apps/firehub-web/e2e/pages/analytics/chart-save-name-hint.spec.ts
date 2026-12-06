/**
 * 차트 저장 다이얼로그·대시보드에 추가(빈 상태) 이름 안내 E2E (WD-1213)
 *
 * 결함: 이름이 비면 「만들기」·「만들고 추가」 버튼이 꺼지는데 이유가 화면에 없었다.
 * 이제 이름 칸 아래에 안내를 보이고 aria-describedby 로 칸에 잇는다.
 * 중복 이름 409(WD-824) 오류가 있으면 안내 대신 오류만 보인다.
 */

import type { Page, Route } from '@playwright/test';

import { createChart, createQueryResult, createSavedQueryList } from '../../factories/analytics.factory';
import { setupChartBuilderMocks, setupNewChartBuilderMocks } from '../../fixtures/analytics.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/** 새 차트 빌더에서 쿼리를 실행해 저장 다이얼로그를 연다 */
async function openNewSaveDialog(page: Page) {
  await setupNewChartBuilderMocks(page);
  await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', createQueryResult());
  await page.goto('/analytics/charts/new');
  await page.getByRole('combobox').click();
  await page.getByRole('option', { name: '저장 쿼리 1' }).click();
  await page.getByRole('button', { name: '쿼리 실행' }).click();
  await expect(page.getByText(/행 로드됨/).first()).toBeVisible();
  await page.getByRole('button', { name: '저장', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '차트 저장' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test.describe('차트 저장·대시보드에 추가 — 이름 안내 (WD-1213)', () => {
  test('새 차트 저장 — 이름을 비우면 안내가 보이고 칸에 이어진다', async ({ authenticatedPage: page }) => {
    const dialog = await openNewSaveDialog(page);
    const input = dialog.locator('#chart-name');
    const hint = dialog.locator('#chart-name-hint');
    const createBtn = dialog.getByRole('button', { name: '만들기' });

    await input.fill('');
    await expect(hint).toHaveText('이름을 입력하면 만들 수 있습니다.');
    await expect(input).toHaveAttribute('aria-describedby', /chart-name-hint/);
    await expect(createBtn).toBeDisabled();

    await input.fill('   ');
    await expect(hint).toHaveText('이름을 입력하면 만들 수 있습니다.');
    await expect(createBtn).toBeDisabled();

    await input.fill('\u200B');
    await expect(hint).toHaveText('이름을 입력하면 만들 수 있습니다.');
    await expect(createBtn).toBeDisabled();

    await input.fill('새 이름');
    await expect(hint).toHaveCount(0);
    await expect(input).not.toHaveAttribute('aria-describedby', /.*/);
    await expect(createBtn).toBeEnabled();
  });

  test('기존 차트 수정 — 이름을 비우면 저장 안내', async ({ authenticatedPage: page }) => {
    await setupChartBuilderMocks(page, 1);
    await page.goto('/analytics/charts/1');
    await expect(page.getByText('테스트 차트').first()).toBeVisible();

    await page.getByRole('button', { name: '저장', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '차트 수정' });
    await dialog.locator('#chart-name').fill('');
    await expect(dialog.locator('#chart-name-hint')).toHaveText('이름을 입력하면 저장할 수 있습니다.');
    await expect(dialog.locator('#chart-name')).toHaveAttribute('aria-describedby', /chart-name-hint/);
    await expect(dialog.getByRole('button', { name: '저장', exact: true })).toBeDisabled();
  });

  test('중복 이름 409 — 안내 대신 오류만', async ({ authenticatedPage: page }) => {
    await setupChartBuilderMocks(page, 1);
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/charts/1',
      (route: Route) => {
        if (route.request().method() === 'GET') return route.fallback();
        return route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 409,
            error: 'Conflict',
            code: 'DUPLICATE_NAME',
            message: '이미 있는 차트 이름입니다. 다른 이름을 입력하세요.',
          }),
        });
      },
    );
    await page.goto('/analytics/charts/1');
    await expect(page.getByText('테스트 차트').first()).toBeVisible();

    await page.getByRole('button', { name: '저장', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '차트 수정' });
    await dialog.getByRole('button', { name: '저장' }).click();

    await expect(dialog.locator('#chart-name-error')).toBeVisible();
    await expect(dialog.locator('#chart-name-hint')).toHaveCount(0);
    await expect(dialog.locator('#chart-name')).toHaveAttribute('aria-describedby', 'chart-name-error');
  });

  test('대시보드에 추가(대시보드 0건) — 새 이름을 비우면 안내', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/analytics/charts/1', createChart({ id: 1, chartType: 'BAR' }));
    await mockApi(page, 'GET', '/api/v1/analytics/queries', createPageResponse(createSavedQueryList(2)));
    await mockApi(page, 'GET', '/api/v1/analytics/dashboards', createPageResponse([]));
    await page.goto('/analytics/charts/1');
    await page.getByRole('button', { name: '대시보드에 추가' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('아직 대시보드가 없습니다.')).toBeVisible();

    const input = dialog.locator('#add-dash-new-name');
    const hint = dialog.locator('#add-dash-new-name-hint');
    const btn = dialog.getByRole('button', { name: '만들고 추가' });

    await input.fill('');
    await expect(hint).toHaveText('이름을 입력하면 만들고 추가할 수 있습니다.');
    await expect(input).toHaveAttribute('aria-describedby', /add-dash-new-name-hint/);
    await expect(input).toHaveAttribute('aria-required', 'true');
    await expect(btn).toBeDisabled();

    await input.fill('첫 대시보드');
    await expect(hint).toHaveCount(0);
    await expect(btn).toBeEnabled();
  });
});
