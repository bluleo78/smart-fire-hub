import type { Page } from '@playwright/test';

import { createAccountPage, createAuditPage, createTenant } from './factories/platform.factory';
import { mockApi } from './fixtures/api-mock';
import { expect, loginAs, test } from './fixtures/auth.fixture';

/**
 * 운영자 콘솔 「본문으로 건너뛰기」 링크 (WD-1390, WCAG 2.4.1 Bypass Blocks)
 *
 * 수정 전 결함: 셸 상단 바(로고·nav 3개·계정 메뉴)를 매 화면 Tab 으로 지나야 본문에 닿았다.
 * 셸의 첫 포커스 요소로 링크를 두고, 누르면 main#main-content 로 포커스를 옮긴다(URL 해시는 남기지 않는다).
 */

const skipLink = (page: Page) => page.getByRole('link', { name: '본문으로 건너뛰기' });

/** 셸(건너뛰기 링크)과 본문 첫 링크(테넌트 행)가 그려질 때까지 기다린다 — 그 전에 Tab 을 누르면 순서가 흔들린다 */
async function waitForShellWithRow(page: Page) {
  await expect(skipLink(page)).toHaveCount(1);
  await expect(page.getByRole('main').getByRole('link').first()).toBeVisible();
}

test.describe('본문으로 건너뛰기 링크 (WD-1390)', () => {
  test('첫 Tab 이 보이는 건너뛰기 링크이고 Enter 로 본문에 포커스가 간다', async ({
    authenticatedPage: page,
  }) => {
    // 본문 안에 Tab 으로 닿을 요소(테넌트 행)가 있어야 「다음 Tab 은 본문 안」을 볼 수 있다
    await mockApi(page, 'GET', '/api/platform/tenants', [createTenant()]);
    await page.goto('/tenants');

    // 포커스 전에는 시각적으로 숨겨져 있다(sr-only — 1px 상자). 접근성 트리에는 남는다.
    const link = skipLink(page);
    await waitForShellWithRow(page);
    const hiddenBox = await link.boundingBox();
    expect(hiddenBox === null || (hiddenBox.width <= 1 && hiddenBox.height <= 1)).toBe(true);

    // 첫 Tab — 상단 바보다 먼저 링크에 닿고, 왼쪽 위에 실제로 보인다
    await page.keyboard.press('Tab');
    await expect(link).toBeFocused();
    await expect(link).toBeVisible();
    const box = await link.boundingBox();
    expect(box!.x).toBeLessThan(100);
    expect(box!.y).toBeLessThan(100);
    expect(box!.width).toBeGreaterThan(20);

    // Enter — 본문에 포커스가 가고 URL 에 해시가 남지 않는다
    await page.keyboard.press('Enter');
    const main = page.locator('main#main-content');
    await expect(main).toBeFocused();
    await expect(main).toHaveAttribute('tabindex', '-1');
    await expect(page).toHaveURL(/\/tenants$/);
    expect(new URL(page.url()).hash).toBe('');

    // 다음 Tab 은 본문 안(main 자신 제외)이다
    await page.keyboard.press('Tab');
    const inMain = await page.evaluate(() => {
      const m = document.querySelector('main#main-content');
      return !!m && m.contains(document.activeElement) && document.activeElement !== m;
    });
    expect(inMain).toBe(true);
  });

  test('/accounts·/audit-logs 에서도 첫 Tab 이 건너뛰기 링크다', async ({
    authenticatedPage: page,
  }) => {
    // 목록 API 를 모킹해 셸·본문이 안정되게 그려진 뒤 Tab 을 누른다(모킹하지 않으면 오류·로딩 상태에 따라 첫 Tab 대상이 흔들린다)
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([]));
    await mockApi(page, 'GET', '/api/platform/audit-logs', createAuditPage([]));
    for (const path of ['/accounts', '/audit-logs']) {
      await page.goto(path);
      await expect(skipLink(page)).toHaveCount(1); // 셸이 그려진 뒤에 Tab 을 누른다
      await page.keyboard.press('Tab');
      await expect(skipLink(page)).toBeFocused();
    }
  });

  test('권한 없는 안내 화면에서도 Enter 로 본문에 포커스가 간다', async ({ page }) => {
    await loginAs(page, ['platform:tenant:create']);
    await page.goto('/tenants');
    await expect(skipLink(page)).toHaveCount(1); // 셸이 그려진 뒤에 Tab 을 누른다
    await page.keyboard.press('Tab');
    await expect(skipLink(page)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('main#main-content')).toBeFocused();
  });

  test('평소 main 에 tabindex 가 없고, 건너뛰기 뒤 포커스가 떠난 main 을 누르면 tabindex 를 뗀다', async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', [createTenant()]);
    await page.goto('/tenants');
    await waitForShellWithRow(page);

    const main = page.locator('main#main-content');
    // 처음엔 tabindex 가 없다 — 본문 빈 곳을 눌러도 main 이 포커스를 가져가지 않는다
    await expect(main).not.toHaveAttribute('tabindex', /.*/);
    const clickMainMargin = async () => {
      const box = (await main.boundingBox())!;
      await page.mouse.click(box.x + box.width - 5, box.y + box.height - 5);
    };
    // 시작 포커스가 body 면 변경 없이도 통과하므로, 본문 안 실제 요소(테넌트 행 링크)에 포커스를 둔 뒤 여백을 누른다
    await page.getByRole('main').getByRole('link').first().focus();
    await clickMainMargin();
    // 누름으로 포커스가 링크를 떠나 body 로 간다(main 이 가져가지 않는다)
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await expect(main).not.toHaveAttribute('tabindex', /.*/);

    // 건너뛰기로 tabindex=-1 이 붙고
    await page.reload();
    await waitForShellWithRow(page);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await expect(main).toHaveAttribute('tabindex', '-1');

    // 포커스가 main 안 요소로 떠난 뒤 main 여백을 누르면 tabindex 가 떨어진다
    await page.keyboard.press('Tab');
    await expect(main).not.toBeFocused();
    await clickMainMargin();
    await expect(main).not.toHaveAttribute('tabindex', /.*/);
  });
});
