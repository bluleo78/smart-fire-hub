import type { Page } from '@playwright/test';

/**
 * 화면 글자의 WCAG 대비를 실제 브라우저 계산 색으로 재는 E2E 도우미 (WD-1558)
 * - happy-dom 은 계산 색·배경을 재지 못해 대비 시험은 E2E(@layout)로 한다.
 * - 색은 canvas 로 읽어 rgb·oklch 등 어떤 CSS 색 형식이든 rgba 로 바꾼다(Tailwind v4 토큰은 oklch 로 계산된다).
 * - 배경은 요소부터 위로 불투명 층을 만날 때까지 모은 반투명 층을 알파 합성해 실제로 보이는 색으로 잰다(활성 줄 덧칠 등).
 */

/**
 * selector 에 맞고 textContent 가 textPattern 에 맞는 요소마다 글자색 대비를 돌려준다.
 *
 * 글자색 알파와 요소부터 html 까지의 opacity 를 곱해 배경에 합성한 색으로 잰다 — 계산 색(color)만 보면
 * `opacity-70` 같은 흐림을 놓쳐 실제보다 높게 나온다(WD-2083). 나타나는 중(opacity 전환)인 글자는 전환이 끝난 뒤 잰다.
 * 흐려진 요소가 배경색도 함께 가진 경우(요소 자신이나 조상이 배경까지 흐릴 때)는 다루지 않는다.
 *
 * @param textPattern 정규식 원문 — 직렬화를 위해 문자열로 받는다
 */
export async function measureTextContrast(page: Page, selector: string, textPattern: string): Promise<number[]> {
  return page.evaluate(
    ({ selector, textPattern }) => {
      const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
      const toRgba = (css: string): number[] => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = '#000';
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        const d = ctx.getImageData(0, 0, 1, 1).data;
        return [d[0], d[1], d[2], d[3] / 255];
      };
      const effectiveBackground = (el: Element): number[] => {
        const layers: number[][] = [];
        let cur: Element | null = el;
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
      /** 요소 자신부터 html 까지의 opacity 곱 */
      const effectiveOpacity = (el: Element): number => {
        let opacity = 1;
        for (let cur: Element | null = el; cur; cur = cur.parentElement) {
          opacity *= Number(getComputedStyle(cur).opacity);
        }
        return opacity;
      };
      const lin = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      const lum = ([r, g, b]: number[]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
      const re = new RegExp(textPattern);
      return Array.from(document.querySelectorAll(selector))
        .filter((el) => re.test((el.textContent ?? '').trim()))
        .map((el) => {
          const color = toRgba(getComputedStyle(el).color);
          const bg = effectiveBackground(el);
          // 흐려진 글자는 배경이 비쳐 보이므로 실제 보이는 색으로 합성한다(불투명하면 글자색 그대로다)
          const a = color[3] * effectiveOpacity(el);
          const l1 = lum(bg.map((b, i) => color[i] * a + b * (1 - a)));
          const l2 = lum(bg);
          return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
        });
    },
    { selector, textPattern },
  );
}
