import { expect, test } from '../fixtures/auth.fixture';

/**
 * 접근성 회귀 가드 — 포커스 링 불투명도(#368)와 테마 모드 버튼의 이름·선택 상태(#369).
 *
 * - #368 (WCAG SC 1.4.11): 포커스 링에 알파 수식자(`ring-ring/50`)가 붙어 있어
 *   실효 대비가 2.0:1까지 떨어졌다. 대비 수치를 E2E에서 계산하기보다,
 *   "링 색에 알파가 다시 들어오면 실패"하는 형태가 회귀를 정확히 잡는다.
 *   (토큰 값 자체의 대비는 src/styles/design-tokens.contrast.test.ts가 담당)
 * - #369 (WCAG SC 4.1.2) 테마 모드 버튼의 이름·aria-pressed 는 DOM 속성만 보므로 vitest 로 옮겼다(WD-1440, src/components/layout/UserNav.test.tsx).
 *   이 파일에 남은 것은 실제 CSS 계산(링 색·대비)이 필요해 happy-dom 이 잴 수 없는 시험이다.
 */

/**
 * 색 문자열이 반투명한지 판정한다.
 * - 계산된 색: `rgba(r,g,b,a)` / `oklab(l a b / a)`
 * - 커스텀 프로퍼티 원문: Tailwind v4의 알파 수식자는 `color-mix(in oklab, <색> 50%, transparent)`로
 *   남으므로(`--tw-ring-color`는 `@property syntax:'*'`라 해석되지 않는다) 이 형태도 잡아야 한다.
 */
function isTranslucent(color: string): boolean {
  if (/color-mix\(.*transparent/.test(color)) return true;
  const m = color.match(/rgba?\([^)]*?,\s*([\d.]+)\s*\)/) ?? color.match(/\/\s*([\d.]+)\s*\)/);
  return m ? Number(m[1]) < 1 : false;
}

/**
 * 포커스된 상태에서 Tailwind가 실제로 해석한 링 색·두께를 읽는다.
 * `--tw-ring-color`는 `focus-visible:ring-*` 규칙이 걸릴 때만 세팅되므로,
 * 이 값이 곧 "화면에 그려질 링의 색"이다. 알파 수식자가 다시 붙으면 여기에 알파가 나타난다.
 */
async function focusRing(page: import('@playwright/test').Page, selector: string) {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const cs = getComputedStyle(el);
    return {
      focusVisible: el.matches(':focus-visible'),
      color: cs.getPropertyValue('--tw-ring-color').trim(),
      shadow: cs.getPropertyValue('--tw-ring-shadow').trim(),
    };
  }, selector);
}

test.describe('포커스 링 불투명도 (#368)', { tag: ['@layout', '@input'] }, () => {
  test('포커스 링 색이 반투명하지 않다', async ({ authenticatedPage: page }) => {
    await page.goto('/data/datasets');

    // 텍스트 입력은 마우스 포커스에도 :focus-visible이 걸리므로 결정적으로 링 규칙이 적용된다.
    const search = page.getByPlaceholder('데이터셋 검색...');
    await expect(search).toBeVisible();
    await search.click();

    const ring = await focusRing(page, 'input[placeholder="데이터셋 검색..."]');
    expect(ring, '검색 입력을 찾지 못했다').not.toBeNull();
    expect(ring!.focusVisible, ':focus-visible이 걸리지 않아 링 규칙이 적용되지 않았다').toBe(true);
    // 링이 실제로 두께를 갖는지(=규칙이 살아 있는지) 먼저 확인한다 — 공허한 통과 방지.
    expect(ring!.shadow, `링 두께가 0이다: ${ring!.shadow}`).toMatch(/[1-9][\d.]*px/);
    expect(
      isTranslucent(ring!.color),
      `포커스 링 색에 알파가 남아 있다: ${ring!.color}`
    ).toBe(false);
  });

  test('전역 outline 유틸에 알파 수식자가 없다', async ({ authenticatedPage: page }) => {
    await page.goto('/data/datasets');
    // `* { outline-color: ... }` 전역 기본값 — 알파가 붙어 있으면 `oklab(... / 0.5)` 형태로 계산된다.
    const outline = await page.evaluate(() => getComputedStyle(document.body).outlineColor);
    expect(isTranslucent(outline), `전역 outline 색에 알파가 붙어 있다: ${outline}`).toBe(false);
  });
});

/**
 * #372 (WCAG SC 1.4.3): 라이트 테마 변형(ocean/sunset)의 `--primary`가 배경 밝기 기준으로
 * 정해져 있어, 같은 토큰을 `bg-primary/10` 틴트 위 전경(`text-primary`)으로 재사용하는
 * 아바타 이니셜·AI 상태 칩·`원본` 배지가 3.75~4.29:1로 AA에 미달했다.
 *
 * 토큰 값 자체의 대비는 단위 테스트(src/styles/design-tokens.contrast.test.ts)가 고정하지만,
 * 그 계산은 틴트 기준면을 가정한다. 여기서는 **실제로 그려진 픽셀**을 캔버스로 합성해
 * 브라우저가 최종 렌더한 색으로 대비를 재므로, 기준면 가정이 틀려도 회귀를 잡는다.
 */
test.describe('틴트 위 text-primary 대비 (#372)', { tag: '@layout' }, () => {
  /** 요소의 전경색과 부모 체인을 합성한 실제 배경색으로 WCAG 대비를 계산한다(브라우저 안에서 실행). */
  const measure = (sel: string) => {
    {
      const el = document.querySelector(sel);
      if (!el) return null;
      const cv = document.createElement('canvas');
      cv.width = cv.height = 4;
      const ctx = cv.getContext('2d', { willReadFrequently: true })!;
      // 알파를 다시 나누지 않고(un-premultiply 금지) 캔버스가 합성한 픽셀을 그대로 읽는다.
      const px = (layers: string[]) => {
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, 4, 4);
        for (const c of layers) {
          ctx.fillStyle = c;
          ctx.fillRect(0, 0, 4, 4);
        }
        const d = ctx.getImageData(2, 2, 1, 1).data;
        return [d[0], d[1], d[2]] as const;
      };
      const lum = ([r, g, b]: readonly number[]) => {
        const f = (v: number) => {
          const c = v / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const layers: string[] = [];
      for (let n: Element | null = el; n; n = n.parentElement) {
        const bg = getComputedStyle(n).backgroundColor;
        if (bg && bg !== 'transparent' && !/rgba\(0, 0, 0, 0\)/.test(bg)) layers.unshift(bg);
      }
      const l1 = lum(px([getComputedStyle(el).color]));
      const l2 = lum(px(layers));
      const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
      return Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100;
    }
  };

  for (const mode of ['light', 'dark']) {
    for (const color of ['indigo', 'ocean', 'sunset']) {
      test(`${mode}/${color}: 아바타 이니셜이 primary 틴트 위에서 4.5:1 이상`, async ({
        authenticatedPage: page,
      }) => {
        await page.goto('/data/datasets');
        const avatar = page.locator('[class*="bg-primary/10"]').first();
        await expect(avatar).toBeVisible();

        await page.evaluate(
          ([m, c]) => {
            const root = document.documentElement;
            root.classList.remove('dark', 'light', 'theme-ocean', 'theme-sunset');
            root.classList.add(m);
            if (c !== 'indigo') root.classList.add(`theme-${c}`);
          },
          [mode, color]
        );
        // 새 테마가 다 그려진 뒤 한 번만 잰다 — 통과할 때까지 되풀이해 재면 바뀌기 전(기본 테마) 값으로
        // 통과해 버린다. 두 프레임을 넘기고 색 전환(CSS transition)만 끝나기를 기다린다 — 스피너 같은
        // 무한 애니메이션은 끝나지 않으므로 기다리지 않는다.
        await page.evaluate(async () => {
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          await Promise.all(
            document
              .getAnimations()
              .filter((a) => a instanceof CSSTransition)
              .map((a) => a.finished.catch(() => undefined))
          );
        });
        const ratio = await page.evaluate(measure, '[class*="bg-primary/10"]');
        expect(ratio, `${mode}/${color} 아바타 이니셜 대비(4.5:1 이상이어야 한다)`).toBeGreaterThanOrEqual(4.5);
      });
    }
  }
});
