import type { Page } from '@playwright/test';

import { setupQueryEditorMocks } from '../../fixtures/analytics.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { readFocusRing } from '../../fixtures/focus-ring';

/**
 * 쿼리 편집기 SQL 칸 초점 링 E2E (WD-1591)
 * - CodeMirror 기본 초점 표시(1px 점선 #212121)는 어두운 칸(#282C34) 위 1.15:1 이라 보이지 않았다.
 * - 초점이 오면 디자인 시스템 3px --ring 링이, 빠지면 링이 사라져야 한다.
 * - 계산 스타일은 happy-dom 이 재지 못해 E2E(@input, 키보드 초점 이동)로 잰다.
 */

/** Tab 으로 SQL 칸(.cm-content)에 닿을 때까지 이동한다(최대 40번). */
async function tabIntoEditor(page: Page) {
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    const hit = await page.evaluate(() => document.activeElement?.classList.contains('cm-content') ?? false);
    if (hit) return;
  }
  throw new Error('Tab 으로 SQL 칸에 닿지 못했다');
}

test.describe('쿼리 편집기 SQL 칸 초점 링 (WD-1591)', { tag: '@input' }, () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`${theme} 모드에서 초점이 오면 3px --ring 링이 보이고 빠지면 사라진다`, async ({ authenticatedPage: page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
      await setupQueryEditorMocks(page, 1);
      await page.goto('/analytics/queries/1');
      await expect(page.getByText('테스트 쿼리').first()).toBeVisible();
      if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/);
      else await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);

      await tabIntoEditor(page);
      // cm-focused 는 초점 뒤 수백 ms 늦게 붙으므로 재시도 단언으로 기다린다.
      await expect(page.locator('.cm-editor')).toHaveClass(/cm-focused/);
      const focused = await readFocusRing(page, 'editor');
      expect(focused.outlineStyle).toBe('none');
      expect(focused.boxShadow).toContain('3px');
      expect(focused.boxShadow).toContain(focused.ring);

      await page.keyboard.press('Shift+Tab');
      await expect(page.locator('.cm-editor')).not.toHaveClass(/cm-focused/);
      expect((await readFocusRing(page, 'editor')).boxShadow).toBe('none');
    });
  }
});
