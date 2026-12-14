import type { Page } from "@playwright/test";

import { setupDashboardEditorMocks } from "../../fixtures/analytics.fixture";
import { expect, test } from "../../fixtures/auth.fixture";

/**
 * 편집 모드에서 첫 위젯의 우하단 크기 조절 핸들 로케이터를 돌려준다(WD-1222 시험 공통 준비).
 */
async function openEditAndGetHandle(page: Page) {
  await setupDashboardEditorMocks(page, 1);
  await page.goto("/analytics/dashboards/1");
  await expect(page.getByText("테스트 차트", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "편집" }).click();
  const item = page.locator(".react-grid-item", { hasText: "테스트 차트" });
  return { item, handle: item.locator(".react-resizable-handle-se") };
}

/**
 * 대시보드 편집 — 크기 조절 핸들(WD-1222).
 * 20x20 핸들은 너무 작아 잡기 어려웠다 — 32x32 로 키우고 title 로 용도를 알리며,
 * 핸들이 덮는 우하단 새로고침 버튼은 편집 중 비켜서 가려지지 않아야 한다.
 */
test.describe("대시보드 편집 — 크기 조절 핸들 (WD-1222)", { tag: '@layout' }, () => {
  test("편집 모드의 크기 조절 핸들은 32x32 이고 title 이 있다 (WD-1222)", async ({
    authenticatedPage: page,
  }) => {
    const { handle } = await openEditAndGetHandle(page);
    await expect
      .poll(async () => {
        const box = await handle.boundingBox();
        return box && { w: Math.round(box.width), h: Math.round(box.height) };
      })
      .toEqual({ w: 32, h: 32 });
    await expect(handle).toHaveAttribute("title", "드래그: 크기 조절");
  });

  test("편집 모드에서 위젯 새로고침 버튼이 크기 조절 핸들에 가려지지 않는다 (WD-1222)", async ({
    authenticatedPage: page,
  }) => {
    const { item, handle } = await openEditAndGetHandle(page);
    // 카드 수준 아래 여백(WD-1222 후속): 본문(CardContent)도 핸들에 덮이지 않아야 한다
    const content = item.locator('[data-slot="card-content"]');
    await expect
      .poll(async () => {
        const c = await content.boundingBox();
        const h = await handle.boundingBox();
        if (!c || !h) return 'missing';
        return c.y + c.height <= h.y + 0.5 ? 'clear' : 'overlap';
      })
      .toBe('clear');
    const refresh = item.getByRole("button", { name: /새로고침/ });
    await expect
      .poll(async () => {
        const a = await refresh.boundingBox();
        const b = await handle.boundingBox();
        if (!a || !b) return "missing";
        const overlap =
          a.x < b.x + b.width &&
          b.x < a.x + a.width &&
          a.y < b.y + b.height &&
          b.y < a.y + a.height;
        return overlap ? "overlap" : "clear";
      })
      .toBe("clear");
  });
});
