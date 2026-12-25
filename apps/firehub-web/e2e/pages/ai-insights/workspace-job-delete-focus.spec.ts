import type { Page } from '@playwright/test';

import { createAdminJobRow } from '../../factories/ai-insight.factory';
import { mockProactiveAdminPermissions, setupJobListMocks } from '../../fixtures/ai-insight.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectSingleHeldRequest, holdRequests } from '../../fixtures/hold-api';

/**
 * 「워크스페이스 전체」 표의 「삭제」 키보드 초점 (WD-1925 리뷰 후속).
 * 확인 창이 닫히면 초점은 「삭제」 버튼으로 돌아오는데, 진행 중 잠금이 disabled 면 받지 못하고 성공하면 행째로 사라진다 —
 * 실제 브라우저의 초점 이동은 happy-dom 이 믿을 만하게 재지 못해 E2E 로 본다.
 */

const DELETE_PATH = '/api/v1/proactive/admin/jobs/11';

/** 작업 둘(10·11)의 관리자 목록과 11 삭제를 모킹한다 — 삭제가 성공하면 재조회 목록에서 11 이 빠진다 */
async function mockWorkspaceDelete(page: Page, { status = 204 }: { status?: number } = {}) {
  const state = { deleted: false };
  await setupJobListMocks(page, 1);
  await mockProactiveAdminPermissions(page);
  await page.route(
    (url) => url.pathname === '/api/v1/proactive/admin/jobs',
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const rows = [createAdminJobRow({ id: 10, name: '남의 작업 A' })];
      if (!state.deleted) rows.push(createAdminJobRow({ id: 11, name: '남의 작업 B' }));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(rows) });
    },
  );
  await page.route(
    (url) => url.pathname === DELETE_PATH,
    (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      if (status === 204) state.deleted = true;
      return route.fulfill(status === 204 ? { status } : { status, contentType: 'application/json', body: '{}' });
    },
  );
}

/** 키보드만으로 「남의 작업 B」의 「삭제」를 눌러 확인 창에서 확정한다 */
async function deleteBByKeyboard(page: Page) {
  const button = page.getByRole('button', { name: '남의 작업 B 삭제' });
  await button.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).focus();
  await page.keyboard.press('Enter');
  return button;
}

const workspaceTable = (page: Page) => page.getByRole('table', { name: '워크스페이스 전체 스마트 작업' });

test.describe('워크스페이스 전체 — 「삭제」 키보드 초점 (WD-1925)', () => {
  test('요청 중에는 버튼에, 성공해 행이 사라지면 표에 초점이 있다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockWorkspaceDelete(page);
    const held = await holdRequests(page, DELETE_PATH, 'DELETE');
    await page.goto('/ai-insights/jobs?view=workspace');
    const button = await deleteBByKeyboard(page);

    // 요청 중: 창이 닫히고 초점은 잠긴(aria-disabled) 버튼으로 돌아온다. 다시 눌러도 창은 열리지 않는다
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(button).toHaveAttribute('aria-disabled', 'true');
    await expect(button).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expectSingleHeldRequest(held.count);
    held.release();

    await expect(button).toHaveCount(0);
    await expect(workspaceTable(page)).toBeFocused();
  });

  test('창이 닫히기 전에 응답이 와도 초점이 표에 있다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockWorkspaceDelete(page);
    await page.goto('/ai-insights/jobs?view=workspace');
    // 닫힘 애니메이션을 길게 늘여, 창이 스스로 닫히기 전에 행이 창째로 사라지는 순서를 늘 만든다
    await page.addStyleTag({ content: '[data-slot="alert-dialog-content"][data-state="closed"] { animation-duration: 60s !important; }' });
    const button = await deleteBByKeyboard(page);

    await expect(page.getByTestId('workspace-job-11')).toHaveCount(0);
    await expect(button).toHaveCount(0);
    await expect(workspaceTable(page)).toBeFocused();
  });

  test('삭제가 실패하면 초점이 버튼에 그대로 있다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockWorkspaceDelete(page, { status: 500 });
    const held = await holdRequests(page, DELETE_PATH, 'DELETE');
    await page.goto('/ai-insights/jobs?view=workspace');
    const button = await deleteBByKeyboard(page);
    await expect(button).toBeFocused();
    held.release();

    await expect(page.getByText('작업 삭제에 실패했습니다.')).toBeVisible();
    await expect(button).not.toHaveAttribute('aria-disabled', 'true');
    await expect(button).toBeFocused();
  });
});
