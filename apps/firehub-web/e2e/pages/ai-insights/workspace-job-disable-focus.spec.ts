import type { Page } from '@playwright/test';

import { createAdminJobRow } from '../../factories/ai-insight.factory';
import { mockProactiveAdminPermissions, setupJobListMocks } from '../../fixtures/ai-insight.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectSingleHeldRequest, holdRequests } from '../../fixtures/hold-api';

/**
 * 「워크스페이스 전체」 표의 「끄기」 키보드 초점 (WD-1925).
 * 진행 중 잠금이 disabled 면 누른 버튼의 초점이 body 로 떨어지고, 성공하면 버튼 자체가 사라진다 —
 * 실제 브라우저의 초점 이동은 happy-dom 이 믿을 만하게 재지 못해 E2E 로 본다.
 */

/**
 * 작업 둘(10·11)의 관리자 목록과 11 끄기를 모킹한다 — 서버 상태(enabled)를 들고 있어 성공 뒤 재조회가 꺼진 값을 준다.
 * 끄기 요청은 release() 까지 붙잡아 진행 중 상태를 시간에 기대지 않고 본다.
 */
async function mockWorkspaceDisable(page: Page, { status = 200 }: { status?: number } = {}) {
  const state = { enabled: true };
  await setupJobListMocks(page, 1);
  await mockProactiveAdminPermissions(page);
  await page.route(
    (url) => url.pathname === '/api/v1/proactive/admin/jobs',
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          createAdminJobRow({ id: 10, name: '남의 작업 A' }),
          createAdminJobRow({ id: 11, name: '남의 작업 B', enabled: state.enabled }),
        ]),
      });
    },
  );
  await page.route(
    (url) => url.pathname === '/api/v1/proactive/admin/jobs/11/disable',
    (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      if (status === 200) state.enabled = false;
      return route.fulfill({ status, contentType: 'application/json', body: '{}' });
    },
  );
  const held = await holdRequests(page, '/api/v1/proactive/admin/jobs/11/disable', 'POST');
  await page.goto('/ai-insights/jobs?view=workspace');
  return held;
}

/** 「남의 작업 B」의 「끄기」에 초점을 두고 Enter 로 누른다 */
async function pressDisableB(page: Page) {
  const button = page.getByRole('button', { name: '남의 작업 B 끄기' });
  await button.focus();
  await page.keyboard.press('Enter');
  return button;
}

test.describe('워크스페이스 전체 — 「끄기」 키보드 초점 (WD-1925)', () => {
  test('키보드로 끄면 요청 중에는 버튼에, 성공하면 표에 초점이 있다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const held = await mockWorkspaceDisable(page);
    const button = await pressDisableB(page);

    // 요청 중: 잠겼지만(aria-disabled) 초점은 그대로, 한 번 더 눌러도 요청은 1회
    await expect(button).toHaveAttribute('aria-disabled', 'true');
    await expect(button).toBeFocused();
    await page.keyboard.press('Enter');
    await expectSingleHeldRequest(held.count);
    held.release();

    await expect(button).toHaveCount(0);
    await expect(page.getByRole('table', { name: '워크스페이스 전체 스마트 작업' })).toBeFocused();
  });

  test('끄기가 실패하면 초점이 버튼에 그대로 있다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const held = await mockWorkspaceDisable(page, { status: 500 });
    const button = await pressDisableB(page);
    await expect(button).toHaveAttribute('aria-disabled', 'true');
    held.release();

    await expect(page.getByText('작업을 끄지 못했습니다.')).toBeVisible();
    await expect(button).not.toHaveAttribute('aria-disabled', 'true');
    await expect(button).toBeFocused();
  });

  test('기다리는 동안 옮긴 초점은 빼앗지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const held = await mockWorkspaceDisable(page);
    const button = await pressDisableB(page);
    const other = page.getByRole('button', { name: '남의 작업 A 삭제' });
    await other.focus();
    await expect(button).toHaveAttribute('aria-disabled', 'true');
    held.release();

    await expect(button).toHaveCount(0);
    await expect(other).toBeFocused();
  });
});
