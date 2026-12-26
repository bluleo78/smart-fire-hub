/**
 * 「차트 추가」 다이얼로그에서 고른 차트·마우스를 올린 차트의 작은 글자 대비 E2E 테스트 (WD-2080)
 *
 * 설명·쿼리명 줄의 투명도(70%·60%)가 고른 상태의 primary 배경 위에서도 남아 12px 글자가 4.5:1 에 못 미치던 결함의 회귀 방지.
 * 고르지 않은 차트에 마우스를 올린 상태(accent 배경)의 쿼리명도 같은 까닭으로 못 미쳤다.
 * 계산된 색·투명도는 happy-dom 이 재지 못해 E2E 로 둔다.
 */
import type { Locator } from '@playwright/test';

import { createChartListItem } from '../../factories/analytics.factory';
import { enterDashboardEditMode, setupDashboardEditorMocks } from '../../fixtures/analytics.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 글자의 WCAG 대비 — 공용 measureTextContrast 는 요소 opacity 를 반영하지 않아 고치기 전에도 통과하므로,
 * 조상까지의 opacity 를 곱해 글자색을 실제 배경에 합성한 뒤 잰다.
 */
function textContrast(locator: Locator): Promise<number> {
  return locator.evaluate((el) => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    // Tailwind v4 토큰은 oklch 로 계산되므로 canvas 에 칠해 rgba 로 바꿔 읽는다
    const toRgba = (css: string): number[] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    };
    const blend = ([r, g, b, a]: number[], base: number[]) =>
      [r, g, b].map((v, i) => v * a + base[i] * (1 - a));

    let opacity = 1;
    const layers: number[][] = [];
    let opaque = false;
    for (let cur: Element | null = el; cur; cur = cur.parentElement) {
      const style = getComputedStyle(cur);
      opacity *= Number(style.opacity);
      const bg = toRgba(style.backgroundColor);
      if (!opaque && bg[3] > 0) layers.push(bg);
      opaque ||= bg[3] >= 0.999;
    }
    const background = layers.reverse().reduce((base, layer) => blend(layer, base), [255, 255, 255]);
    const [r, g, b, a] = toRgba(getComputedStyle(el).color);
    const foreground = blend([r, g, b, a * opacity], background);

    const lin = (v: number) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const lum = ([x, y, z]: number[]) => 0.2126 * lin(x) + 0.7152 * lin(y) + 0.0722 * lin(z);
    const l1 = lum(foreground);
    const l2 = lum(background);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  });
}

for (const [theme, label] of [['light', '라이트'], ['dark', '다크']] as const) {
  test(`차트 추가 — 고른 차트·마우스를 올린 차트의 설명·쿼리 이름이 배경 대비 4.5:1 이상이다 (${label}, WD-2080)`, { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    // next-themes 는 localStorage 'theme' 을 읽는다 — 첫 문서가 뜨기 전에 넣는다
    await page.emulateMedia({ colorScheme: theme });
    await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
    await setupDashboardEditorMocks(page, 1, { widgets: [] });
    await mockApi(
      page,
      'GET',
      '/api/v1/analytics/charts',
      createPageResponse([
        createChartListItem({ id: 1, name: '알파 차트', description: '알파 설명', savedQueryName: '알파 쿼리' }),
        createChartListItem({ id: 2, name: '베타 차트', description: '베타 설명', savedQueryName: '베타 쿼리' }),
      ]),
    );

    await page.goto('/analytics/dashboards/1');
    await enterDashboardEditMode(page);
    await page.getByRole('button', { name: '차트 추가' }).click();
    const dialog = page.getByRole('dialog');
    await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${theme}\\b`));

    // 버튼에 색 전환(transition-colors)이 있다 — 전환 중에는 아직 옛 배경이라 대비가 높게 나와 거짓 통과하므로 끝난 뒤에 잰다
    const expectReadable = async (state: string) => {
      await dialog.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
      for (const text of ['알파 설명', '알파 쿼리']) {
        expect.soft(await textContrast(dialog.getByText(text, { exact: true })), `${state} ${text}`).toBeGreaterThanOrEqual(4.5);
      }
    };

    const alpha = dialog.getByRole('button', { name: /알파 차트/ });
    // 고르지 않은 차트에 마우스를 올리면 accent 배경이 깔린다 — 이때도 작은 글자가 읽혀야 한다(WD-2080 리뷰 후속)
    await alpha.hover();
    // 배경이 아직 투명하면 다이얼로그 배경 위의 값을 재게 되므로 accent 가 깔렸는지 먼저 본다
    await expect(alpha).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(alpha).toHaveAttribute('aria-pressed', 'false');
    await expectReadable('마우스 올림');

    await alpha.click();
    await expect(alpha).toHaveAttribute('aria-pressed', 'true');
    await expectReadable('고름');

    // 다른 차트로 바꿔 고르면 앞 차트의 위계(투명도)가 돌아온다
    await dialog.getByRole('button', { name: /베타 차트/ }).click();
    await expect(dialog.getByText('알파 쿼리', { exact: true })).toHaveCSS('opacity', '0.6');
    await expect(dialog.getByText('알파 설명', { exact: true })).toHaveCSS('opacity', '0.7');
    await expect(dialog.getByText('베타 설명', { exact: true })).toHaveCSS('opacity', '1');
    await expect(dialog.getByText('베타 쿼리', { exact: true })).toHaveCSS('opacity', '1');
  });
}
