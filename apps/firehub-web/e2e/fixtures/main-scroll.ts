import type { Page } from '@playwright/test';

import { waitTwoFrames } from './frames';

/** 앱의 스크롤 상자 — window 가 아니라 AppLayout 의 <main> 이다 */
export const mainScroller = (page: Page) => page.locator('main#main-content');

/**
 * 스크롤 상자를 `top` 으로 옮기고 두 프레임 쉰다(가상 행이 다시 그려질 때까지)
 * @param page - 대상 페이지
 * @param top - scrollTop 값, 'bottom' 이면 맨 아래
 */
export async function scrollMainTo(page: Page, top: number | 'bottom'): Promise<void> {
  await mainScroller(page).evaluate((el, t) => { el.scrollTop = t === 'bottom' ? el.scrollHeight : t; }, top);
  await waitTwoFrames(page);
}
