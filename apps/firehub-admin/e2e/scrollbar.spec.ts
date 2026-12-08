import { expect, test } from './fixtures/auth.fixture';

/**
 * 스크롤바 전역 스타일 회귀 가드 (WD-1304).
 *
 * 배경: Chrome 121+ 는 `scrollbar-width`/`scrollbar-color` 표준 속성이 걸린 요소에서
 * `::-webkit-scrollbar*` 를 무시한다. 그래서 디자인한 8px·둥근 thumb·전환이 사라졌다.
 * 표준 속성은 `@supports not selector(::-webkit-scrollbar)` 안(Firefox)에만 둔다.
 *
 * 여기서 검증하는 것은 **브라우저가 실제로 해석한 결과**다 — 앱 요소에 기대지 않고
 * body 에 붙인 오프스크린 프로브(overflow-y:scroll)로 잰다.
 */

// Playwright headless 는 기본으로 --hide-scrollbars 를 줘 렌더 폭이 항상 0 이다.
// 실제 렌더 폭(8px)을 재려면 클래식 스크롤바 환경이어야 하므로 그 플래그를 푼다.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

test.describe('스크롤바 전역 스타일', () => {
  test('Chromium 에서 스크롤바가 디자인한 8px 로 그려진다 (WD-1304)', async ({
    authenticatedPage: page,
  }) => {
    await page.goto('/');
    await expect(page.locator('main')).toBeVisible();

    const r = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.cssText =
        'width:100px;height:100px;overflow-y:scroll;position:absolute;top:-9999px';
      probe.innerHTML = '<a style="display:block;height:500px"></a>';
      document.body.appendChild(probe);
      // 계산 스타일은 규칙이 무시돼도 8px 로 읽힌다 — 실제 렌더 폭을 잰다.
      const rendered = probe.offsetWidth - probe.clientWidth;
      const thumb = getComputedStyle(probe, '::-webkit-scrollbar-thumb').backgroundColor;
      // 가로·세로 모두 넘치는 프로브의 모서리 — 흰 사각형이 보이지 않아야 한다.
      const corner = document.createElement('div');
      corner.style.cssText =
        'width:100px;height:100px;overflow:scroll;position:absolute;top:-9999px';
      corner.innerHTML = '<div style="width:500px;height:500px"></div>';
      document.body.appendChild(corner);
      const cornerBg = getComputedStyle(corner, '::-webkit-scrollbar-corner').backgroundColor;
      corner.remove();
      probe.remove();
      return { rendered, thumb, cornerBg };
    });

    expect(r.rendered).toBe(8);
    // thumb 이 투명하면 "스크롤 가능" 어포던스가 사라진다.
    expect(r.thumb).not.toBe('rgba(0, 0, 0, 0)');
    expect(r.thumb).not.toBe('transparent');
    expect(r.cornerBg).toBe('rgba(0, 0, 0, 0)');
  });

  test('표준 속성은 webkit 의사요소를 모르는 엔진에만 준다 (WD-1304)', async ({
    authenticatedPage: page,
  }) => {
    await page.goto('/');
    await expect(page.locator('main')).toBeVisible();

    const r = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.cssText =
        'width:100px;height:100px;overflow-y:scroll;position:absolute;top:-9999px';
      probe.innerHTML = '<a style="display:block;height:500px"></a>';
      document.body.appendChild(probe);
      const probeWidth = getComputedStyle(probe).scrollbarWidth;
      probe.remove();

      let supportsBlock = false;
      let reducedMotion = false;
      for (const sheet of Array.from(document.styleSheets)) {
        let rules: CSSRuleList;
        try {
          rules = sheet.cssRules;
        } catch {
          continue; // 교차 출처 시트
        }
        for (const rule of Array.from(rules)) {
          if (
            rule instanceof CSSSupportsRule &&
            rule.conditionText === 'not selector(::-webkit-scrollbar)' &&
            rule.cssText.includes('scrollbar-width: thin') &&
            rule.cssText.includes('scrollbar-color')
          ) {
            supportsBlock = true;
          }
          if (
            rule instanceof CSSMediaRule &&
            rule.conditionText.includes('prefers-reduced-motion: reduce')
          ) {
            reducedMotion = true;
          }
        }
      }
      return { probeWidth, supportsBlock, reducedMotion };
    });

    expect(r.probeWidth).toBe('auto');
    expect(r.supportsBlock).toBe(true);
    expect(r.reducedMotion).toBe(true);
  });

  test('스크롤 강조는 컨테이너에만 걸리고 자손에게 번지지 않는다 (WD-1280·WD-1303·WD-1304)', async ({
    authenticatedPage: page,
  }) => {
    await page.goto('/');
    await expect(page.locator('main')).toBeVisible();

    await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.id = 'scrollbar-probe';
      probe.style.cssText =
        'width:100px;height:100px;overflow-y:scroll;position:absolute;top:-9999px';
      probe.innerHTML = '<a style="display:block;height:500px"></a>';
      document.body.appendChild(probe);
    });
    const probe = page.locator('#scrollbar-probe');

    // 강조 여부·컨테이너 thumb 색·자손 색을 한 번에 읽는다 — 따로 읽으면 유휴 타이머가 그사이 속성을 뗀다.
    const snapshot = () =>
      probe.evaluate((el) => ({
        scrolling: el.getAttribute('data-scrolling') === 'true',
        thumb: getComputedStyle(el, '::-webkit-scrollbar-thumb').backgroundColor,
        child: getComputedStyle(el.querySelector('a') as Element).scrollbarColor,
      }));
    const idle = await snapshot();

    await probe.evaluate((el) => {
      el.scrollTop = 30;
    });
    await expect(probe).toHaveAttribute('data-scrolling', 'true');

    await expect
      .poll(async () => {
        const now = await snapshot();
        return {
          scrolling: now.scrolling,
          highlighted: now.thumb !== idle.thumb, // 컨테이너 자신은 강조
          child: now.child, // 자손은 그대로 = 상속 없음
        };
      })
      .toEqual({ scrolling: true, highlighted: true, child: idle.child });

    await page.evaluate(() => document.getElementById('scrollbar-probe')?.remove());
  });
});
