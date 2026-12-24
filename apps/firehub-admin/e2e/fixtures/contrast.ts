// 출처: apps/firehub-web/e2e/fixtures/contrast.ts 에서 필요한 만큼 옮김(WD-1907). 공유 패키지를 만들지 않으므로 복사한다.
import type { Locator } from '@playwright/test';

/**
 * 요소의 글자색과 실제로 보이는 배경의 WCAG 대비를 브라우저 계산 색으로 잰다.
 * - 색은 canvas 로 읽어 rgb·oklch·hsl 등 어떤 CSS 색 형식이든 rgba 로 바꾼다(Tailwind v4 토큰은 oklch 로 계산된다).
 * - 배경은 요소부터 위로 불투명 층을 만날 때까지 모은 반투명 층을 알파 합성해 잰다.
 */
export async function measureContrast(locator: Locator): Promise<number> {
  return locator.evaluate((el) => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
    const toRgba = (css: string): number[] => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000';
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    };
    const effectiveBackground = (start: Element): number[] => {
      const layers: number[][] = [];
      let cur: Element | null = start;
      while (cur) {
        const bg = toRgba(getComputedStyle(cur).backgroundColor);
        if (bg[3] > 0) layers.push(bg);
        if (bg[3] >= 0.999) break;
        cur = cur.parentElement;
      }
      let base = [255, 255, 255];
      for (const [r, g, b, a] of layers.reverse()) {
        base = [r * a + base[0] * (1 - a), g * a + base[1] * (1 - a), b * a + base[2] * (1 - a)];
      }
      return base;
    };
    const lin = (v: number) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const lum = ([r, g, b]: number[]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    const l1 = lum(toRgba(getComputedStyle(el).color));
    const l2 = lum(effectiveBackground(el));
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  });
}
