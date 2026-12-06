/**
 * 새 대시보드·대시보드 설정 다이얼로그 빈 이름 안내 E2E (WD-1213)
 *
 * 결함: 이름이 비면 「만들기」·「저장」 버튼이 꺼지는데 이유가 화면에 없었다.
 * 이제 이름 칸 아래에 안내를 보이고 aria-describedby 로 칸에 잇는다.
 * 중복 이름 409(WD-824) 오류가 있으면 안내 대신 오류만 보인다.
 */

import type { Route } from '@playwright/test';

import { setupDashboardListMocks } from '../../fixtures/analytics.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

test.describe('대시보드 목록 다이얼로그 — 이름 안내 (WD-1213)', () => {
  test('새 대시보드 — 이름이 비면 안내가 보이고 칸에 이어진다', async ({ authenticatedPage: page }) => {
    await setupDashboardListMocks(page, 1);
    await page.goto('/analytics/dashboards');
    await page.getByRole('button', { name: '새 대시보드' }).click();
    const dialog = page.getByRole('dialog');
    const input = dialog.locator('#dash-name');
    const hint = dialog.locator('#dash-name-hint');
    const createBtn = dialog.getByRole('button', { name: '만들기' });

    await expect(hint).toHaveText('이름을 입력하면 만들 수 있습니다.');
    await expect(input).toHaveAttribute('aria-describedby', /dash-name-hint/);
    await expect(createBtn).toBeDisabled();

    await input.fill('\u200B');
    await expect(hint).toHaveText('이름을 입력하면 만들 수 있습니다.');
    await expect(createBtn).toBeDisabled();

    await input.fill('새 이름');
    await expect(hint).toHaveCount(0);
    await expect(input).not.toHaveAttribute('aria-describedby', /.*/);
    await expect(createBtn).toBeEnabled();
  });

  test('새 대시보드 — 409 뒤 오류만, 이름을 지우면 다시 안내', async ({ authenticatedPage: page }) => {
    await setupDashboardListMocks(page, 1);
    await page.route(
      (url) => url.pathname === '/api/v1/analytics/dashboards',
      (route: Route) => {
        if (route.request().method() === 'GET') return route.fallback();
        return route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 409,
            error: 'Conflict',
            code: 'DUPLICATE_NAME',
            message: '이미 있는 대시보드 이름입니다. 다른 이름을 입력하세요.',
          }),
        });
      },
    );
    await page.goto('/analytics/dashboards');
    await page.getByRole('button', { name: '새 대시보드' }).click();
    const dialog = page.getByRole('dialog');
    const input = dialog.locator('#dash-name');

    await input.fill('겹치는 이름');
    await dialog.getByRole('button', { name: '만들기' }).click();
    await expect(dialog.locator('#dash-name-error')).toBeVisible();
    await expect(dialog.locator('#dash-name-hint')).toHaveCount(0);
    await expect(input).toHaveAttribute('aria-describedby', 'dash-name-error');

    await input.fill('');
    await expect(dialog.locator('#dash-name-error')).toHaveCount(0);
    await expect(dialog.locator('#dash-name-hint')).toBeVisible();
  });

  test('대시보드 설정 — 이름을 비우면 저장 안내', async ({ authenticatedPage: page }) => {
    await setupDashboardListMocks(page, 1);
    await page.goto('/analytics/dashboards');
    await page.getByRole('row').nth(1).getByLabel('설정').click();
    const dialog = page.getByRole('dialog', { name: '대시보드 설정' });
    await expect(dialog).toBeVisible();

    await dialog.locator('#edit-dash-name').fill('');
    await expect(dialog.locator('#edit-dash-name-hint')).toHaveText('이름을 입력하면 저장할 수 있습니다.');
    await expect(dialog.locator('#edit-dash-name')).toHaveAttribute('aria-describedby', /edit-dash-name-hint/);
    await expect(dialog.getByRole('button', { name: '저장' })).toBeDisabled();

    // 이름을 다시 넣으면 안내와 연결이 풀리고 저장이 켜진다
    await dialog.locator('#edit-dash-name').fill('다시 쓴 이름');
    await expect(dialog.locator('#edit-dash-name-hint')).toHaveCount(0);
    await expect(dialog.locator('#edit-dash-name')).not.toHaveAttribute('aria-describedby', /edit-dash-name-hint/);
    await expect(dialog.getByRole('button', { name: '저장' })).toBeEnabled();
  });
});
