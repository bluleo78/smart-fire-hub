import { expect, test } from '../../fixtures/auth.fixture';
import { readFocusStyle, tabUntilFocused } from '../../fixtures/keyboard-focus';

/**
 * 사이드바 링크의 고대비 초점 표시 (WD-1588)
 * 사이드바는 3px inset box-shadow 링을 쓰는데 고대비 모드에서는 box-shadow 가 그려지지 않는다.
 * index.css 의 forced-colors 전역 규칙(2px solid CanvasText outline)이 이겨서 초점이 보이는지 확인한다.
 */
test.describe('사이드바 고대비 초점 (WD-1588)', { tag: ['@input'] }, () => {
  test('고대비 모드: 사이드바 링크 Tab 초점에 2px solid outline', async ({ authenticatedPage: page }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    const link = page.getByRole('link', { name: '데이터셋', exact: true }).first();
    await tabUntilFocused(page, link, 80);
    const s = await readFocusStyle(link);
    expect(s.focusVisible).toBe(true);
    expect(s.outlineStyle, '고대비에서 outline 이 none 이면 초점이 안 보인다').toBe('solid');
    expect(s.outlineWidth).toBe('2px');
  });
});
