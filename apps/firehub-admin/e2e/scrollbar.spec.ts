import { expect, test } from './fixtures/auth.fixture';

test.describe('스크롤바 전역 스타일', () => {
  test('강조는 스크롤한 컨테이너에만 걸리고 자손에게 상속되지 않는다 (WD-1303)', async ({
    authenticatedPage: page,
  }) => {
    // scrollbar-color 는 상속 속성이다. 색을 html 한 곳에만 두면 [data-scrolling] 강조가
    // 자손 전체로 상속돼 스크롤마다 하위 전체의 스타일 재계산이 일어난다.
    // * 에 직접 주면 각 요소가 자기 값을 가져 상속이 끊기므로 자손의 계산값이 변하지 않는다.
    await page.goto('/tenants');
    // 화면에 넘치는 컨테이너가 없어도 같은 전역 규칙을 검증하도록 스크롤 컨테이너를 직접 만든다.
    await page.evaluate(() => {
      const box = document.createElement('div');
      box.id = 'scroll-probe';
      box.style.cssText = 'overflow:auto;height:80px';
      for (let i = 0; i < 30; i++) {
        const a = document.createElement('a');
        a.textContent = '항목 ' + i;
        a.style.display = 'block';
        box.appendChild(a);
      }
      document.body.appendChild(box);
    });
    const box = page.locator('#scroll-probe');
    await expect
      .poll(async () => box.evaluate((el) => el.scrollHeight - el.clientHeight))
      .toBeGreaterThan(0);
    // 강조 여부·컨테이너 색·자손 색을 한 번에 읽는다 — 따로 읽으면 800ms 유휴 타이머가 그사이 속성을 뗀다.
    const snapshot = () =>
      box.evaluate((el) => ({
        scrolling: el.getAttribute('data-scrolling') === 'true',
        nav: getComputedStyle(el).scrollbarColor,
        child: getComputedStyle(el.querySelector('a') as Element).scrollbarColor,
      }));
    // 프로브가 붙는 순간 레이아웃 때문에 scroll 이벤트가 먼저 나면 유휴 기준이 강조 색이 되므로,
    // 속성이 떨어진(유휴) 뒤에 기준을 잡는다.
    await expect.poll(async () => (await snapshot()).scrolling).toBe(false);
    const idle = await snapshot();
    // 계산값은 색 두 개(thumb 트랙) 형태여야 한다(oklch/rgb 등 표기는 엔진이 정한다). 'auto' 면 규칙이 안 먹은 것.
    expect(idle.child).not.toBe('auto');
    expect(idle.child.split(/\s+(?![^(]*\))/)).toHaveLength(2);
    expect(idle.nav).toBe(idle.child);

    await box.evaluate((el) => {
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
