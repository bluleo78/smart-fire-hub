import { expect, test } from '../fixtures/auth.fixture';

/**
 * 스크롤바 전역 스타일 회귀 가드.
 *
 * 배경: 앱 전역 스크롤바 규칙이 없어 OS 기본 스크롤바가 그대로 노출됐다. macOS는 마우스가
 * 연결되면 15px 클래식 스크롤바를 상시 표시하는데, 데이터 테이블처럼 내부 스크롤러가 있는
 * 화면에서 콘텐츠 옆에 두꺼운 밝은 바가 붙어 보였다.
 *
 * 여기서 검증하는 것은 **브라우저가 실제로 해석한 결과**다 —
 * 토큰 값 자체의 대비(SC 1.4.11 3:1)는 `src/styles/design-tokens.contrast.test.ts`가 담당하고,
 * 이 spec은 규칙이 살아서 적용되는지와 `data-scrolling` 상태 전이만 본다.
 *
 * 주의: Playwright headless 는 기본으로 --hide-scrollbars 를 줘 렌더 폭이 0 이 된다. 그래서 아래
 * test.use 로 그 플래그를 풀고 클래식 스크롤바에서 실제 렌더 폭(8px)을 잰다(WD-1304).
 */

// Playwright headless 는 기본으로 --hide-scrollbars 를 줘 렌더 폭이 항상 0 이다(WD-977 과 같은 처리).
// 실제 렌더 폭(8px)을 재려면 클래식 스크롤바 환경이어야 한다.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } });

test.describe('스크롤바 전역 스타일', { tag: '@layout' }, () => {
  test('스크롤 컨테이너의 스크롤바가 OS 기본보다 얇다', { tag: '@smoke' }, async ({
    authenticatedPage: page,
  }) => {
    await page.goto('/');
    await expect(page.locator('main')).toBeVisible();

    // 의사요소 계산값과 실제 렌더 폭을 함께 읽는다. 계산값만으로는 규칙이 무시돼도 8px 로 읽힌다.
    // 실제 렌더 폭(offsetWidth - clientWidth)은 --hide-scrollbars 를 푼 위 test.use 환경에서만 의미가 있다.
    const pseudo = await page.evaluate(() => {
      const probe = document.createElement('div');
      probe.style.cssText =
        'width:100px;height:100px;overflow-y:scroll;position:absolute;top:-9999px';
      probe.innerHTML = '<div style="height:500px"></div>';
      document.body.appendChild(probe);
      const bar = getComputedStyle(probe, '::-webkit-scrollbar').width;
      const thumb = getComputedStyle(probe, '::-webkit-scrollbar-thumb').backgroundColor;
      // 계산 스타일은 규칙이 무시돼도 8px 로 읽혀 WD-1304 를 못 잡았다 — 실제 렌더 폭을 잰다.
      const rendered = probe.offsetWidth - probe.clientWidth;
      // 가로·세로 모두 넘치는 프로브의 모서리 — 흰 사각형이 보이지 않아야 한다.
      const corner = document.createElement('div');
      corner.style.cssText =
        'width:100px;height:100px;overflow:scroll;position:absolute;top:-9999px';
      corner.innerHTML = '<div style="width:500px;height:500px"></div>';
      document.body.appendChild(corner);
      const cornerBg = getComputedStyle(corner, '::-webkit-scrollbar-corner').backgroundColor;
      corner.remove();
      probe.remove();
      return { bar, thumb, rendered, cornerBg };
    });

    // 규칙이 죽으면 OS 기본(macOS 15px / Windows 17px)이 나온다.
    expect(pseudo.bar).toBe('8px');
    expect(pseudo.rendered).toBe(8);
    // thumb이 투명하면 "스크롤 가능" 어포던스가 사라진다 — 유휴 상태에서도 색이 있어야 한다.
    expect(pseudo.thumb).not.toBe('rgba(0, 0, 0, 0)');
    expect(pseudo.thumb).not.toBe('transparent');
    expect(pseudo.cornerBg).toBe('rgba(0, 0, 0, 0)');
  });

  test('표준 속성은 webkit 의사요소를 모르는 엔진에만 준다 (WD-1304)', async ({
    authenticatedPage: page,
  }) => {
    await page.goto('/');
    // Chrome 121+ 는 표준 속성(scrollbar-width/color)이 걸린 요소에서 ::-webkit-scrollbar* 를
    // 무시한다. 그래서 표준 속성은 `@supports not selector(::-webkit-scrollbar)` 안(Firefox)에만 둔다.
    await expect(page.locator('aside nav')).toBeVisible();
    const r = await page.evaluate(() => {
      const nested = document.querySelector('aside nav');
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
      return {
        root: getComputedStyle(document.documentElement).scrollbarWidth,
        nested: nested ? getComputedStyle(nested).scrollbarWidth : null,
        supportsBlock,
        reducedMotion,
      };
    });
    expect(r.root).toBe('auto');
    expect(r.nested).toBe('auto');
    expect(r.supportsBlock).toBe(true);
    expect(r.reducedMotion).toBe(true);

    // thumb 색은 시맨틱 토큰이어야 한다 — 하드코딩 회색이 들어오면 테마 전환을 못 따라간다.
    const thumb = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue('--scrollbar-thumb').trim()
    );
    expect(thumb).not.toBe('');
  });

  test('스크롤하면 data-scrolling이 붙고 멎으면 사라진다', async ({
    authenticatedPage: page,
  }) => {
    await page.goto('/');
    // 사이드바 nav는 항목 수가 뷰포트를 넘어 어떤 화면에서도 스크롤 가능하다
    // (main은 모킹 데이터 양에 따라 스크롤이 안 생길 수 있어 기준으로 쓰지 않는다).
    const nav = page.locator('aside nav');
    await expect(nav).toBeVisible();
    await expect
      .poll(async () => nav.evaluate((el) => el.scrollHeight - el.clientHeight))
      .toBeGreaterThan(0);

    await nav.evaluate((el) => {
      el.scrollTop = 30;
    });

    // scroll 이벤트는 버블링하지 않는다 — 캡처 단계 전역 리스너가 죽으면 여기서 실패한다.
    await expect(nav).toHaveAttribute('data-scrolling', 'true');

    // 유휴 800ms 뒤 해제 (여유를 두고 폴링)
    await expect
      .poll(async () => nav.evaluate((el) => el.hasAttribute('data-scrolling')), {
        timeout: 3000,
      })
      .toBe(false);
  });

  test('한 컨테이너를 스크롤해도 다른 컨테이너는 강조되지 않는다', async ({
    authenticatedPage: page,
  }) => {
    // 엘리먼트별 타이머가 아니라 전역 단일 타이머로 구현하면 중첩 스크롤러끼리
    // 서로의 상태를 지운다(데이터 탭의 main + 내부 테이블이 실제 사례).
    await page.goto('/');
    const nav = page.locator('aside nav');
    await expect(nav).toBeVisible();

    await nav.evaluate((el) => {
      el.scrollTop = 30;
    });
    await expect(nav).toHaveAttribute('data-scrolling', 'true');
    await expect(page.locator('main')).not.toHaveAttribute('data-scrolling', 'true');
  });

  test('강조는 스크롤한 컨테이너에만 걸리고 자손에게 상속되지 않는다 (WD-1280)', async ({
    authenticatedPage: page,
  }) => {
    // scrollbar-color 는 상속 속성이다. 색을 html 한 곳에만 두면 `[data-scrolling]` 강조가
    // 자손 전체로 상속돼 스크롤마다 컨테이너 하위 전체의 스타일 재계산이 일어난다.
    // `*` 에 직접 주면 각 요소가 자기 값을 가져 상속이 끊기므로 자손의 계산값이 변하지 않는다.
    await page.goto('/');
    const nav = page.locator('aside nav');
    await expect(nav).toBeVisible();
    // 항목이 다 그려져 nav 가 넘쳐야 scrollTop 이 먹는다(위 상태 전이 테스트와 같은 가드).
    await expect
      .poll(async () => nav.evaluate((el) => el.scrollHeight - el.clientHeight))
      .toBeGreaterThan(0);
    // 강조 중인지·컨테이너 색·자손 색을 한 번에 읽는다 — 따로 읽으면 800ms 유휴 타이머가
    // 그사이 속성을 떼어 컨테이너가 평소 색으로 돌아갈 수 있다.
    const snapshot = () =>
      nav.evaluate((el) => ({
        scrolling: el.getAttribute('data-scrolling') === 'true',
        nav: getComputedStyle(el, '::-webkit-scrollbar-thumb').backgroundColor,
        child: getComputedStyle(el.querySelector('a') as Element).scrollbarColor,
      }));
    const idle = await snapshot();

    await nav.evaluate((el) => {
      el.scrollTop = 30;
    });

    await expect
      .poll(async () => {
        const now = await snapshot();
        return {
          scrolling: now.scrolling,
          navHighlighted: now.nav !== idle.nav, // 컨테이너 자신은 강조
          child: now.child, // 자손은 그대로 = 상속(전체 재계산) 없음
        };
      })
      .toEqual({ scrolling: true, navHighlighted: true, child: idle.child });
  });
});
