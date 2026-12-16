import type { Locator, Page } from '@playwright/test';

import { expect, test } from '../../fixtures/auth.fixture';
import { readFocusStyle, tabUntilFocused } from '../../fixtures/keyboard-focus';

/**
 * 앱 셸·홈 커스텀 초점 요소의 3px 링 (WD-1588)
 * 브라우저 기본 1px 윤곽 대신 디자인 시스템 3px 링이 Tab 초점에만 그려지는지 실제 브라우저에서 잰다(happy-dom 은 계산 스타일을 못 잰다).
 * - 사이드바는 바깥 링이 잘리므로 inset, 홈·AI 알약·벨은 바깥 링.
 */
test.describe('앱 셸 초점 링 3px (WD-1588)', { tag: ['@input'] }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
  });

  /** Tab 으로 초점을 옮긴 뒤 box-shadow·outline 을 읽는다 */
  async function focusStyle(page: Page, el: Locator) {
    await tabUntilFocused(page, el, 80);
    // 알약은 inline transition: all 200ms 라 초점 직후엔 링이 전이 중이다 — 3px 가 그려질 때까지 기다린 뒤 읽는다
    await expect.poll(() => el.evaluate((n) => getComputedStyle(n).boxShadow)).toContain('3px');
    return readFocusStyle(el);
  }

  test('사이드바 링크·섹션 토글은 inset 3px 링', async ({ authenticatedPage: page }) => {
    const link = page.getByRole('link', { name: '데이터셋', exact: true }).first();
    const s = await focusStyle(page, link);
    expect(s.focusVisible).toBe(true);
    expect(s.outlineStyle).toBe('none');
    expect(s.boxShadow).toContain('3px');
    expect(s.boxShadow).toContain('inset');

    const toggle = page.getByRole('button', { name: /^분석/ }).first();
    const t = await focusStyle(page, toggle);
    expect(t.outlineStyle).toBe('none');
    expect(t.boxShadow).toContain('3px');
    expect(t.boxShadow).toContain('inset');
  });

  test('홈 전체 보기·AI 알약·알림 벨은 바깥 3px 링', async ({ authenticatedPage: page }) => {
    const targets = [
      page.getByRole('link', { name: /전체 보기/ }).first(),
      page.locator('[aria-label^="AI 상태"]'),
      page.getByRole('button', { name: 'AI 인사이트 알림' }),
    ];
    for (const el of targets) {
      const s = await focusStyle(page, el);
      expect(s.outlineStyle).toBe('none');
      expect(s.boxShadow).toContain('0px 0px 0px 3px');
      expect(s.boxShadow).not.toContain('inset');
    }
  });

  test('마우스 클릭에는 링이 없다', async ({ authenticatedPage: page }) => {
    // 키보드 입력 없이 마우스로 누른다(키보드 직후면 :focus-visible 이 유지된다).
    // 초점은 mousedown 에 옮겨지고 패널은 click(mouseup)에 열린다 — 패널이 초점을 가져가기 전에 벨 자신을 재야
    // 「초점이 벨에 있는데도 링이 없다」를 확인할 수 있다(패널로 초점이 빠져 거짓 통과하지 않게).
    const bell = page.getByRole('button', { name: 'AI 인사이트 알림' });
    await bell.hover();
    await page.mouse.down();
    await expect(bell).toBeFocused();
    const s = await readFocusStyle(bell);
    await page.mouse.up();
    // 마우스 초점이면 :focus-visible 이 아니어서 링이 없어야 한다
    expect(s.focusVisible).toBe(false);
    expect(s.boxShadow).not.toContain('3px');
  });

  test('사이드바 첫 항목부터 마지막 nav 항목까지 모든 정지점에 3px 링', async ({ authenticatedPage: page }) => {
    // 무엇: nav 안의 모든 Tab 정지점을 처음부터 끝까지 걷는다. 왜(WD-1588): 건너뛰기 링크·로고·접기 버튼이 Tab 을 먹어
    // 'count 번 Tab' 방식은 끝쪽 nav 항목을 못 재고, nav 밖이면 조용히 지나가 거짓 통과했다.
    const nav = page.locator('aside nav').first();
    await expect(nav.getByRole('link').first()).toBeVisible();
    // 기대 정지점 수 = 화면에 보이는 링크 + 섹션 토글 버튼(tabindex=-1·비활성 제외)
    const expected = await nav.evaluate((n) =>
      Array.from(n.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')).filter(
        (el) => el.tabIndex >= 0 && el.getClientRects().length > 0,
      ).length,
    );
    expect(expected).toBeGreaterThan(3);
    // 첫 nav 정지점까지 Tab 으로 이동
    await tabUntilFocused(page, nav.locator('a[href], button:not([disabled])').first(), 40);
    let checked = 0;
    for (let i = 0; i < expected + 5; i++) {
      // nav 안인지와 실패 메시지용 이름을 한 번에 읽는다
      const { inNav, label } = await page.evaluate(() => ({
        inNav: !!document.activeElement?.closest('aside nav'),
        label: document.activeElement?.textContent?.trim() ?? '',
      }));
      if (!inNav) break;
      // 링 전이(transition) 중일 수 있어 3px 가 그려질 때까지 기다린다
      await expect
        .poll(() => page.evaluate(() => getComputedStyle(document.activeElement as HTMLElement).boxShadow), { message: label })
        .toContain('3px');
      checked++;
      await page.keyboard.press('Tab');
    }
    expect(checked, '검사한 nav 정지점 수가 보이는 nav 정지점 수와 같아야 한다').toBe(expected);
  });
});
