import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * (WD-1691) 그래프 탐색 툴바의 기준 시각·[그래프 새로고침] 이 좁은 화면(390px)에서 화면 밖으로 넘치지 않고,
 * 넓은 화면에서는 「타입 묶기」 오른쪽에 놓이는지 본다. 툴바가 줄바꿈되며 컨트롤이 잘리는 회귀를 막는다.
 */
test.describe('그래프 탐색 새로고침 컨트롤 레이아웃 (WD-1691)', { tag: '@layout' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupOntologyMocks(page);
  });

  test('390px 에서 기준 시각과 [그래프 새로고침]이 화면 밖으로 넘치지 않는다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/knowledge-graph/explore');

    const refresh = page.getByRole('button', { name: '그래프 새로고침' });
    await expect(refresh).toBeVisible({ timeout: 20_000 });
    const stamp = page.getByText(/기준$/).first();
    await expect(stamp).toBeVisible();

    for (const target of [refresh, stamp]) {
      const box = await target.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    }
    const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(scrollWidth).toBeLessThanOrEqual(390);
  });

  test('1440px 에서 [그래프 새로고침]은 「타입 묶기」 오른쪽에 있다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/knowledge-graph/explore');

    const refresh = page.getByRole('button', { name: '그래프 새로고침' });
    await expect(refresh).toBeVisible({ timeout: 20_000 });
    const group = page.getByRole('button', { name: '타입 묶기' });
    await expect(group).toBeVisible();
    const g = await group.boundingBox();
    const r = await refresh.boundingBox();
    expect(g).not.toBeNull();
    expect(r).not.toBeNull();
    expect(r!.x).toBeGreaterThan(g!.x + g!.width - 1);
    // 같은 줄이다 — 줄바꿈으로 내려가지 않았다
    expect(Math.abs(r!.y + r!.height / 2 - (g!.y + g!.height / 2))).toBeLessThan(10);
  });

  test('1280px(사이드바 펼침)에서 툴바가 한 줄(높이 < 55)이고 컨트롤이 같은 줄에 있다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/knowledge-graph/explore');

    const refresh = page.getByRole('button', { name: '그래프 새로고침' });
    await expect(refresh).toBeVisible({ timeout: 20_000 });
    await expect(page.getByPlaceholder('이름 검색')).toBeVisible();
    const group = page.getByRole('button', { name: '타입 묶기' });
    const g = await group.boundingBox();
    const r = await refresh.boundingBox();
    const toolbarHeight = await page
      .locator('h1')
      .evaluate((h1) => Math.round(h1.closest('div')!.getBoundingClientRect().height));
    // 남은 여유 = 탭 목록 오른쪽 끝 ~ 오른쪽 묶음(ml-auto)의 첫 항목 왼쪽 끝. 글꼴 메트릭이 조금 달라도 한 줄이 유지되도록 여유가 남아야 한다.
    const slack = await page.locator('h1').evaluate((h1) => {
      const toolbar = h1.closest('div')!;
      const tabs = toolbar.querySelector('[role="tablist"]')!.getBoundingClientRect();
      const lefts = [...toolbar.lastElementChild!.children].map((c) => c.getBoundingClientRect()).filter((b) => b.width > 0).map((b) => b.left);
      return Math.round(Math.min(...lefts) - tabs.right);
    });
    expect(slack).toBeGreaterThanOrEqual(6);
    // WD-840 와 같은 판정 — 한 줄이면 높이가 55 미만이다
    expect(toolbarHeight).toBeLessThan(55);
    expect(Math.abs(r!.y + r!.height / 2 - (g!.y + g!.height / 2))).toBeLessThan(10);
  });
});
