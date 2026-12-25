import type { Locator, Page } from '@playwright/test';

import { createAccountPage, createAuditPage, createPlatformMe, createTenant } from './factories/platform.factory';
import { mockApi } from './fixtures/api-mock';
import { expect, loginAs, test } from './fixtures/auth.fixture';
import { expectInsideViewport, expectNoOverflow } from './fixtures/layout';

/**
 * 상단 바의 좁은 화면 배치(WD-1997) — 390px 에서 헤더가 446px 로 넘치고 메뉴가 세로로 쌓이던 결함의 회귀 시험.
 * 폭 경계는 Tailwind md(768px)다.
 */
const LONG_NAME = 'very.long.operator.account.name@fire-department.example.com';
const MENU_LABELS = ['테넌트', '계정', '감사 로그'];

async function mockLists(page: Page) {
  await mockApi(page, 'GET', '/api/platform/tenants', [createTenant()]);
  await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([]));
  await mockApi(page, 'GET', '/api/platform/audit-logs', createAuditPage([]));
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

/** 링크가 메뉴 영역 밖으로 나간 폭(px) — 0 이하면 다 보인다. */
async function overhang(nav: Locator, link: Locator) {
  const navBox = await boxOf(nav);
  const linkBox = await boxOf(link);
  return Math.max(navBox.x - linkBox.x, linkBox.x + linkBox.width - (navBox.x + navBox.width));
}

const mainNav = (page: Page) => page.getByRole('navigation', { name: '주요 메뉴' });

test.describe('운영자 콘솔 상단 바 — 좁은 화면 (WD-1997)', { tag: '@layout' }, () => {
  for (const path of ['/tenants', '/accounts', '/audit-logs']) {
    test(`390px ${path} — 한 줄로 읽히고 페이지가 늘어나지 않으며 계정 메뉴가 화면 안이다`, async ({
      authenticatedPage: page,
    }) => {
      await mockLists(page);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(path);

      const account = page.getByRole('button', { name: '김운영' });
      await expect(account).toBeVisible();
      await expectNoOverflow(page.locator('html'));
      for (const label of MENU_LABELS) {
        const link = mainNav(page).getByRole('link', { name: label });
        // 한 줄이면 링크 높이는 40px 미만이다 — 글자가 세로로 쌓이면 넘는다.
        expect((await boxOf(link)).height).toBeLessThan(40);
        await expectInsideViewport(link, 390);
        // 화면 안이어도 메뉴 영역이 링크를 자를 수 있다.
        expect(await overhang(mainNav(page), link)).toBeLessThanOrEqual(0);
      }
      await expectInsideViewport(account, 390);

      await account.click();
      await expect(page.getByRole('menuitem', { name: '로그아웃' })).toBeVisible();
      await expect(page.getByRole('menu').getByText('김운영')).toBeVisible();
    });
  }

  test('320px — 페이지는 늘어나지 않고 초점을 받은 메뉴 링크가 메뉴 영역 안에 보인다', async ({
    authenticatedPage: page,
  }) => {
    await mockLists(page);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/tenants');

    const account = page.getByRole('button', { name: '김운영' });
    await expect(account).toBeVisible();
    await expectNoOverflow(page.locator('html'));
    await expectInsideViewport(account, 320);

    // 키보드로 옮겨 다닌다 — 끝(감사 로그)까지 갔다가 처음(테넌트)으로 돌아와도 초점 링크가 다 보여야 한다.
    const nav = mainNav(page);
    const expectRevealed = async (name: string) => {
      const link = nav.getByRole('link', { name });
      await expect(link).toBeFocused();
      expect(await overhang(nav, link)).toBeLessThanOrEqual(0);
    };
    await nav.getByRole('link', { name: '테넌트' }).focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expectRevealed('감사 로그');
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await expectRevealed('테넌트');
  });

  test('390px 긴 계정 이름 — 헤더가 늘어나지 않고 펼친 메뉴의 이름이 화면 안에서 줄바꿈된다', async ({
    authenticatedPage: page,
  }) => {
    await mockLists(page);
    // 나중에 등록한 모의가 우선한다. /me 타입은 name 이 필수라 이메일을 name 에도 준다.
    await mockApi(page, 'GET', '/api/platform/auth/me', createPlatformMe({ name: LONG_NAME, username: LONG_NAME }));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/tenants');

    const account = page.getByRole('button', { name: LONG_NAME });
    await expect(account).toBeVisible();
    await expectNoOverflow(page.locator('html'));
    await expectInsideViewport(account, 390);

    await account.click();
    const menu = page.getByRole('menu');
    const name = menu.getByText(LONG_NAME);
    await expect(name).toBeVisible();
    await expectInsideViewport(menu, 390);
    await expectInsideViewport(name, 390);
    await expectNoOverflow(menu);
  });

  test('767px — 압축 모양에서도 페이지가 늘어나지 않는다', async ({ authenticatedPage: page }) => {
    await mockLists(page);
    await page.setViewportSize({ width: 767, height: 800 });
    await page.goto('/tenants');

    await expect(page.getByRole('button', { name: '김운영' })).toBeVisible();
    await expectNoOverflow(page.locator('html'));
    // sr-only 는 1px 상자다 — 767 까지는 서비스 이름과 계정 이름을 글자로 보이지 않는다.
    expect((await boxOf(page.getByText('Smart Fire Hub'))).width).toBeLessThanOrEqual(1);
    expect((await boxOf(page.getByRole('button', { name: '김운영' }).getByText('김운영'))).width).toBeLessThanOrEqual(1);
  });

  test('768px — 원래 모양(서비스 이름·계정 이름이 글자로 보인다)', async ({ authenticatedPage: page }) => {
    await mockLists(page);
    await page.setViewportSize({ width: 768, height: 800 });
    await page.goto('/tenants');

    const account = page.getByRole('button', { name: '김운영' });
    await expect(account).toBeVisible();
    await expectNoOverflow(page.locator('html'));
    expect((await boxOf(page.getByText('Smart Fire Hub'))).width).toBeGreaterThan(50);
    expect((await boxOf(account.getByText('김운영'))).width).toBeGreaterThan(20);
    // 데스크톱 모양은 그대로다 — 숨긴 아이콘 때문에 버튼 좌우 여백이 줄면 안 되고, 이름은 한 줄이어야 한다.
    await expect(account).toHaveCSS('padding-left', '12px');
    await expect(account).toHaveCSS('padding-right', '12px');
    await expect(account.getByText('김운영')).toHaveCSS('white-space', 'nowrap');
    await expect(mainNav(page).getByRole('link', { name: '테넌트' })).toHaveCSS('padding-left', '12px');
    await expect(page.getByRole('banner')).toHaveCSS('padding-left', '24px');
    await expect(mainNav(page)).toHaveCSS('column-gap', '4px');
  });

  test('768px 긴 계정 이름 — 메뉴 링크가 계정 버튼 밑에 깔리지 않는다', async ({ authenticatedPage: page }) => {
    await mockLists(page);
    await mockApi(page, 'GET', '/api/platform/auth/me', createPlatformMe({ name: LONG_NAME, username: LONG_NAME }));
    await page.setViewportSize({ width: 768, height: 800 });
    await page.goto('/tenants');

    const account = page.getByRole('button', { name: LONG_NAME });
    await expect(account).toBeVisible();
    const link = await boxOf(mainNav(page).getByRole('link', { name: '감사 로그' }));
    // 페이지 넘침 0 은 단언하지 않는다 — 원래 데스크톱 레이아웃도 이 이름에서는 2px 넘친다.
    expect(link.x + link.width).toBeLessThanOrEqual((await boxOf(account)).x);
  });

  test('320px 일부만 보이는 메뉴 링크를 마우스로 눌러도 그 화면으로 간다', async ({ authenticatedPage: page }) => {
    await mockLists(page);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/tenants');

    const nav = mainNav(page);
    const link = nav.getByRole('link', { name: '감사 로그' });
    const navBox = await boxOf(nav);
    const linkBox = await boxOf(link);
    // 전제: 링크가 메뉴 영역 오른쪽에 걸쳐 일부만 보인다.
    expect(linkBox.x).toBeLessThan(navBox.x + navBox.width);
    expect(linkBox.x + linkBox.width).toBeGreaterThan(navBox.x + navBox.width);
    // locator.click() 은 누르기 전에 스크롤해 버리므로, 보이는 부분의 좌표를 직접 누른다.
    await page.mouse.click((linkBox.x + navBox.x + navBox.width) / 2, linkBox.y + linkBox.height / 2);
    await expect(page).toHaveURL('/audit-logs');
    // 옮긴 뒤에는 지금 화면의 메뉴가 다 보인다.
    await expect.poll(async () => overhang(nav, link)).toBeLessThanOrEqual(0);
  });

  test('320px 가려진 메뉴의 화면을 바로 열어도 활성 메뉴가 다 보인다', async ({ authenticatedPage: page }) => {
    await mockLists(page);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/audit-logs');

    const nav = mainNav(page);
    const link = nav.getByRole('link', { name: '감사 로그' });
    await expect(link).toHaveAttribute('aria-current', 'page');
    await expect.poll(async () => overhang(nav, link)).toBeLessThanOrEqual(0);
  });

  test('넓은 화면에서 연 뒤 창을 320px 로 줄여도 활성 메뉴가 다 보인다', async ({ authenticatedPage: page }) => {
    await mockLists(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/audit-logs');
    const nav = mainNav(page);
    const link = nav.getByRole('link', { name: '감사 로그' });
    await expect(link).toHaveAttribute('aria-current', 'page');

    await page.setViewportSize({ width: 320, height: 800 });
    // 전제: 줄인 폭에서는 메뉴가 다 들어가지 않는다.
    await expect.poll(() => nav.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0);
    await expect.poll(async () => overhang(nav, link)).toBeLessThanOrEqual(0);
  });

  test('키보드로 옮겨 다니는 중에 창 폭이 바뀌어도 초점 링크가 메뉴 영역 안에 남는다', async ({
    authenticatedPage: page,
  }) => {
    await mockLists(page);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/tenants');
    const nav = mainNav(page);
    const link = nav.getByRole('link', { name: '감사 로그' });
    await nav.getByRole('link', { name: '계정' }).focus();
    await page.keyboard.press('Tab');
    await expect(link).toBeFocused();

    const width = await nav.evaluate((el) => el.clientWidth);
    await page.setViewportSize({ width: 310, height: 800 });
    await expect.poll(() => nav.evaluate((el) => el.clientWidth)).toBeLessThan(width);
    // 크기 알림은 다음 프레임에 온다 — 지난 뒤에도 초점 링크가 보여야 한다.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await overhang(nav, link)).toBeLessThanOrEqual(0);
  });

  test('320px 메뉴 영역 끝에 바짝 붙은 링크도 초점을 받으면 윤곽선 여유(4px)를 얻는다', async ({
    authenticatedPage: page,
  }) => {
    await mockLists(page);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto('/tenants');
    const nav = mainNav(page);
    const link = nav.getByRole('link', { name: '감사 로그' });
    await nav.getByRole('link', { name: '계정' }).focus();
    // 끝까지 민 자리에서 2px 되돌려, 링크는 다 보이지만 여유가 2px 뿐인 상태를 만든다.
    // 처음 맞춤(크기 관찰의 첫 알림)이 뒤늦게 돌면 자리가 되돌아가므로, 자리가 잡힐 때까지 다시 놓는다.
    await expect(async () => {
      await nav.evaluate(async (el) => {
        el.scrollLeft = el.scrollWidth - el.clientWidth - 2;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      const before = await overhang(nav, link);
      expect(before).toBeLessThanOrEqual(0);
      expect(before).toBeGreaterThan(-3);
    }).toPass();

    await page.keyboard.press('Tab');
    await expect(link).toBeFocused();
    await expect.poll(async () => overhang(nav, link)).toBeLessThanOrEqual(-3.5);
  });

  test('390px 메뉴 권한이 없어도 계정 버튼은 오른쪽 끝에 있다', async ({ page }) => {
    await loginAs(page, ['platform:tenant:create']);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/tenants');

    const account = page.getByRole('button', { name: '김운영' });
    await expect(account).toBeVisible();
    const box = await boxOf(account);
    expect(box.x + box.width).toBeGreaterThan(340);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  });
});
