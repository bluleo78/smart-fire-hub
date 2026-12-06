import type { Locator } from '@playwright/test';
import { expect } from '@playwright/test';

/**
 * 긴 이름 폭 시험(WD-1199 대화상자·WD-1204 테넌트 상세)이 함께 쓰는 배치 단언.
 * 두 spec 이 같은 뷰포트 경계·넘침 판정을 각자 들고 있으면 한쪽만 고쳐져 어긋나기 쉬워 한곳에 둔다.
 */
export const VIEWPORT_WIDTH = 1440;

/** 요소가 가로로 뷰포트 안에 완전히 들어와 있어 마우스로 누를 수 있는지 단언하고, 이어 쓸 수 있게 상자를 돌려준다. */
export async function expectInsideViewport(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(VIEWPORT_WIDTH);
  return box!;
}

/** 요소 안쪽 내용이 요소 밖으로 가로 넘침 없이 들어 있는지 단언한다(페이지 전체는 `page.locator('html')`). */
export async function expectNoOverflow(locator: Locator) {
  expect(await locator.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
}
