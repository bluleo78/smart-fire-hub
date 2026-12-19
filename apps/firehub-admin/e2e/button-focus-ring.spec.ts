import { mockApi } from './fixtures/api-mock';
import { expect, test } from './fixtures/auth.fixture';
import { expectVisibleRingGap, shadowLayerColor } from './fixtures/focus-ring';

/** html class 로 만드는 테마 조합 — 라이트·다크 × 기본·ocean·sunset. */
const THEME_CLASSES = ['', 'dark', 'dark theme-ocean', 'dark theme-sunset', 'theme-ocean', 'theme-sunset'];

test.describe('운영자 콘솔 기본형 버튼 포커스 링 (WD-1648)', () => {
  test('기본형 버튼 키보드 포커스 링이 테마마다 배경색 간격으로 떨어져 보인다 (WD-1648)', async ({
    authMockedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/platform/auth/bootstrap-status', { available: false });
    await page.goto('/login');
    const btn = page.getByRole('button', { name: '로그인' });
    await expect(btn).toBeVisible();

    for (const cls of THEME_CLASSES) {
      const label = cls || 'light';
      // next-themes 가 다시 쓰지 않도록 페이지가 뜬 뒤에 class 를 바꾼다.
      await page.evaluate((c) => {
        document.documentElement.className = c;
      }, cls);
      await page.getByLabel('아이디').focus();
      // 비밀번호 칸·보기 버튼을 지나 로그인 버튼까지 Tab (최대 5번)
      for (let i = 0; i < 5; i++) {
        if (await btn.evaluate((el) => el === document.activeElement)) break;
        await page.keyboard.press('Tab');
      }
      await expect(btn).toBeFocused();

      // 두 층이 그려질 때까지 기다린 뒤 간격이 보이는지 본다. 링이 차지하는 바깥 공간은 3px 을 넘지 않는다.
      const shadow = await expectVisibleRingGap(btn, '1px', '3px', `[${label}] 기본형 버튼`);
      expect(shadowLayerColor(shadow, '5px'), `[${label}] 링이 3px 보다 바깥으로 퍼진다`).toBeNull();
    }
  });

  test('마우스로 누른 기본형 버튼에는 포커스 링 층이 생기지 않는다 (WD-1648)', async ({
    authMockedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/platform/auth/bootstrap-status', { available: false });
    await page.goto('/login');
    const btn = page.getByRole('button', { name: '로그인' });
    await expect(btn).toBeVisible();

    // 누르기(mousedown)만으로 포커스를 준다 — 떼지 않아 제출(isSubmitting 으로 비활성)이 일어나지 않는다.
    const box = (await btn.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect(btn).toBeFocused();
    expect(await btn.evaluate((el) => el.matches(':focus-visible')), '마우스 포커스가 :focus-visible 로 잡힌다').toBe(false);

    // transition-all 이 끝난 뒤(중간값이 아닌 최종값)를 읽는다.
    await page.waitForTimeout(500);
    const shadow = await btn.evaluate((el) => getComputedStyle(el).boxShadow);
    expect(shadow, '마우스 포커스에 3px 링 층이 생긴다').not.toContain('0px 0px 0px 3px');
    expect(shadowLayerColor(shadow, '1px'), '마우스 포커스에 1px 간격 층이 생긴다').toBeNull();
    await page.mouse.up();
  });
});
