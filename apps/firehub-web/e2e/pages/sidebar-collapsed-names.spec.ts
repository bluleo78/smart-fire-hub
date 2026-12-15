import type { Page } from '@playwright/test';

import { expect, test } from '../fixtures/auth.fixture';

/**
 * 접힌 사이드바의 접근 가능한 이름 (WD-533, WCAG 4.1.2 Name, Role, Value)
 *
 * 수정 전 결함: 사이드바를 접으면 메뉴 링크가 아이콘만 남고 라벨 텍스트가 없어 이름이 빈 문자열이었고,
 * 「메뉴 펼치기」 버튼도 로고 이미지만 있어 이름이 없었다. 이름은 툴팁에만 있었는데 툴팁은 열리기 전엔 DOM 에 없다.
 *
 * WD-1440: 이름·aria-label 속성 시험은 AppLayout.test.tsx 로 옮겼다. 남은 둘은 키보드 포커스·토글 뒤 초점이라 @input.
 */

/** 접힌 상태로 시작하도록 localStorage 를 미리 심고 홈을 연다 */
async function openCollapsed(page: Page) {
  await page.addInitScript(() => localStorage.setItem('sidebar-collapsed', 'true'));
  await page.goto('/');
  await expect(page.getByRole('button', { name: '메뉴 펼치기' })).toBeVisible();
}

test.describe('접힌 사이드바 접근 가능한 이름 (WD-533)', { tag: '@input' }, () => {
  test('접힌 상태: Tab 키보드 포커스로 링크에 닿으면 툴팁이 열린다', async ({ authenticatedPage: page }) => {
    await openCollapsed(page);

    // 건너뛰기 링크 → 펼치기 버튼 → 첫 메뉴 링크 순으로 Tab. 첫 메뉴 링크가 포커스될 때까지 이동한다.
    const first = page.locator('aside nav a').first();
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press('Tab');
      if (await first.evaluate((el) => el === document.activeElement)) break;
    }
    await expect(first).toBeFocused();

    const label = await first.getAttribute('aria-label');
    // 직전에 지나온 「메뉴 펼치기」 툴팁이 함께 남아 있을 수 있어 이름으로 좁힌다
    await expect(page.getByRole('tooltip', { name: label!, exact: true })).toHaveCount(1);
  });

  test('토글 후 초점이 새 상태의 토글 버튼에 남는다 — 접기·펼치기 양쪽 (WD-1541)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    // 펼친 상태에서 시작: 「사이드바 접기」 에 키보드 포커스 → Enter
    await page.addInitScript(() => localStorage.setItem('sidebar-collapsed', 'false'));
    await page.goto('/');
    const collapseBtn = page.getByRole('button', { name: '사이드바 접기' });
    await expect(collapseBtn).toBeVisible();
    await collapseBtn.focus();
    await page.keyboard.press('Enter');

    // 접힌 상태가 되고, 포커스는 새 「메뉴 펼치기」 버튼에 남아 있어야 한다(body 로 떨어지면 실패)
    const expandBtn = page.getByRole('button', { name: '메뉴 펼치기' });
    await expect(expandBtn).toBeVisible();
    await expect(expandBtn).toBeFocused();

    // 반대 방향도 같다: 「메뉴 펼치기」 에 포커스 → Enter → 새 「사이드바 접기」 에 포커스
    await page.keyboard.press('Enter');
    await expect(collapseBtn).toBeVisible();
    await expect(collapseBtn).toBeFocused();

    // 마우스 클릭 토글도 같은 복원을 탄다(플래그가 입력 방식에 무관하게 켜진다)
    await collapseBtn.click();
    await expect(expandBtn).toBeVisible();
    await expect(expandBtn).toBeFocused();
  });
});
