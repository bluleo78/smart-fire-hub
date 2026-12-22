import type { Locator, Page } from '@playwright/test';

import { expect, test } from '../../fixtures/auth.fixture';
import { hasShadowSpread, readFocusStyle, tabUntilFocused } from '../../fixtures/keyboard-focus';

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
  async function focusStyle(page: Page, el: Locator, inset: boolean) {
    await tabUntilFocused(page, el, 80);
    // 알약은 inline transition: all 200ms 라 초점 직후엔 링이 전이 중이다 — 퍼짐이 정확히 3px 인 층이 그려질 때까지 기다린 뒤 읽는다.
    // toContain('3px') 는 2.93px 같은 중간값에도 맞아 flaky 였다 (WD-1713)
    await expect
      .poll(() => el.evaluate((n) => getComputedStyle(n).boxShadow).then((s) => hasShadowSpread(s, '3px', { inset })))
      .toBe(true);
    return readFocusStyle(el);
  }

  test('사이드바 링크·섹션 토글은 inset 3px 링', async ({ authenticatedPage: page }) => {
    const link = page.getByRole('link', { name: '데이터셋', exact: true }).first();
    const s = await focusStyle(page, link, true);
    expect(s.focusVisible).toBe(true);
    expect(s.outlineStyle).toBe('none');
    expect(s.boxShadow).toContain('3px');
    expect(s.boxShadow).toContain('inset');

    const toggle = page.getByRole('button', { name: /^분석/ }).first();
    const t = await focusStyle(page, toggle, true);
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
      const s = await focusStyle(page, el, false);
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
      // 링 전이(transition) 중일 수 있어 inset 3px 끝값 층이 그려질 때까지 기다린다 (사이드바 nav 는 inset 링, WD-1713)
      await expect
        .poll(
          () =>
            page
              .evaluate(() => getComputedStyle(document.activeElement as HTMLElement).boxShadow)
              .then((s) => hasShadowSpread(s, '3px', { inset: true })),
          { message: label },
        )
        .toBe(true);
      checked++;
      await page.keyboard.press('Tab');
    }
    expect(checked, '검사한 nav 정지점 수가 보이는 nav 정지점 수와 같아야 한다').toBe(expected);
  });
});

/**
 * hasShadowSpread 순수 시험 (WD-1713)
 * 왜: toContain('3px') 는 2.93px 같은 전이 중간값에도 맞아, 링이 다 그려지기 전에 읽는 flaky 가 생겼다.
 * 페이지 없이 계산값 문자열만으로 끝값 판정이 정확한지 잰다.
 */
test.describe('hasShadowSpread — 전이 중간값을 끝값으로 보지 않는다 (WD-1713)', { tag: ['@input'] }, () => {
  test('퍼짐이 정확히 일치하는 층만 true', () => {
    expect(hasShadowSpread('oklab(0.7 0 0 / 0.5) 0px 0px 0px 3px', '3px')).toBe(true);
    expect(hasShadowSpread('oklab(0.7 0 0 / 0.5) 0px 0px 0px 2.93px', '3px')).toBe(false);
    expect(hasShadowSpread('oklab(0.7 0 0 / 0.5) 0px 0px 0px 2.61917px', '3px')).toBe(false);
    expect(hasShadowSpread('rgb(0, 0, 0) 0px 0px 0px 13px', '3px')).toBe(false);
    expect(hasShadowSpread('rgb(0, 0, 0) 0px 0px 0px 30px', '3px')).toBe(false);
    // 괄호 안 쉼표로 층을 잘못 나누지 않고, 여러 층 중 하나만 맞아도 true
    expect(hasShadowSpread('rgba(0, 0, 0, 0) 0px 0px 0px 0px, oklab(0.7 0.01 0.02) 0px 0px 0px 3px', '3px')).toBe(true);
    expect(hasShadowSpread('none', '3px')).toBe(false);
  });

  test('inset 여부가 기대와 같을 때만 true', () => {
    expect(hasShadowSpread('oklab(0.7 0 0) 0px 0px 0px 3px inset', '3px')).toBe(false);
    expect(hasShadowSpread('oklab(0.7 0 0) 0px 0px 0px 3px inset', '3px', { inset: true })).toBe(true);
    expect(hasShadowSpread('oklab(0.7 0 0) 0px 0px 0px 3px', '3px', { inset: true })).toBe(false);
    // 색이 뒤인 꼴은 Chrome 계산값이 아니라 지원하지 않는다
    expect(hasShadowSpread('inset 0px 0px 0px 3px oklab(0.7 0 0)', '3px', { inset: true })).toBe(false);
  });
});
