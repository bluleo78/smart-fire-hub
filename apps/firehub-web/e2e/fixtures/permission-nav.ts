import type { Page } from '@playwright/test';

/**
 * 권한 코드로 메뉴·화면이 갈리는 테스트의 공용 도우미 (WD-1307).
 *
 * 메뉴·버튼은 /auth/me/permissions 응답이 오기 전에는 원래 없으므로, 응답을 기다리지 않고 「없다」를 단언하면
 * 가드가 없어도 통과하는 공허한 테스트가 된다. 응답 대기 + 한 프레임 쉬기를 한곳에 두어 같은 기다림을 복사하지 않게 한다.
 */

/** 권한 응답이 도착한 뒤에 판정하도록 이동한다. */
export async function gotoWithPermissions(page: Page, path: string) {
  const permissions = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/auth/me/permissions');
  await page.goto(path);
  await permissions;
}

/** 응답 처리 후 한 프레임 뒤(리렌더 반영) — 「없다」 단언 직전에 둔다. */
export async function nextFrame(page: Page) {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
}

/** 사이드바(navigation) 안의 메뉴 링크 — 본문에 같은 이름의 링크가 있어도 메뉴만 찾는다. */
export const sidebarLink = (page: Page, name: string) =>
  page.getByRole('navigation').getByRole('link', { name, exact: true });
