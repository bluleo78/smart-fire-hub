// 이어 쓰는 page 의 문서가 앞 테스트에서 덮였을 때 다음 테스트가 앱을 제대로 여는지(WD-1431, 원본 WP-1516 0b5cf2647 이식).
// 왜: fixture(e2e/fixtures/reuse-app.ts)는 같은 워커의 다음 테스트에서 문서를 그대로 두고 앱만 다시 띄운다(__e2eRemount).
// 앞 테스트가 setContent·document.write 로 문서를 덮거나 data: 주소로 떠나면 옛 root 는 문서에서 떨어지고 head 에 앱 CSS 가 없어,
// 그대로 다시 띄우면 화면에 아무것도 보이지 않는다 — 다시 띄우기가 이를 알아채고 문서를 실제로 새로 여는지 본다.
// 순서가 곧 시나리오라 serial 로 한 워커·한 page 에서 차례로 돈다. 이어 쓰기를 끈 실행에서도 통과해야 한다.
// 판정 태그 @platform — 실제 문서 교체(setContent·document.write·data: 이동)와 그 뒤 새로 열기는 happy-dom 이 흉내 낼 수 없다(WD-1429).
import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures/auth.fixture';

test.describe.configure({ mode: 'serial' });

/** 앱 셸이 그려지는 가장 단순한 화면 — 목 없이 404 화면이 사이드바와 함께 뜬다. */
const APP_PATH = '/no-such-page';

/** 앞 테스트가 저장소에 남기는 표식 키 — 다음 테스트에서 보이면 저장소가 샜다. */
const LEAK_KEY = 'e2e-reuse-leak-marker';

/** 앱이 실제 문서에 붙어 그려졌는지 — 화면 요소가 보이고, root 가 문서에 붙어 있고, 앱 CSS 가 적용됐다. */
async function expectAppRendered(page: Page) {
  await expect(page.getByRole('heading', { name: '404' })).toBeVisible();
  await expect(page.locator('aside')).toBeVisible();
  const doc = await page.evaluate(() => ({
    rootConnected: document.getElementById('root')?.isConnected ?? false,
    styleSheets: document.styleSheets.length,
  }));
  expect(doc.rootConnected, '#root 가 지금 문서에 붙어 있다').toBe(true);
  expect(doc.styleSheets, '앱 CSS 가 문서에 있다').toBeGreaterThan(0);
}

test.describe('이어 쓰는 page 의 문서가 덮인 뒤', { tag: '@platform' }, () => {
  test('앱을 띄운 뒤 setContent 로 문서를 덮는다', async ({ authenticatedPage: page }) => {
    await page.goto(APP_PATH);
    await expectAppRendered(page);
    await page.setContent('<p>replaced</p>');
    await expect(page.getByText('replaced')).toBeVisible();
  });

  test('setContent 다음 테스트는 앱을 CSS 와 함께 실제 문서에 그린다', async ({ authenticatedPage: page }) => {
    await page.goto(APP_PATH);
    await expectAppRendered(page);
    // 다음 테스트를 위해 document.write 로 문서를 덮는다(setContent 와 다른 경로).
    await page.evaluate(() => {
      document.open();
      document.write('<p>x</p>');
      document.close();
    });
    await expect(page.getByText('x', { exact: true })).toBeVisible();
  });

  test('document.write 다음 테스트도 앱을 CSS 와 함께 실제 문서에 그린다', async ({ authenticatedPage: page }) => {
    await page.goto(APP_PATH);
    await expectAppRendered(page);
    // 앱 출처 저장소에 표식을 남긴다 — data: 에서 끝난 테스트 뒤 다음 테스트가 이 저장소를 이어받지 않는지 본다(WD-1431 리뷰 3).
    await page.evaluate(([key]) => {
      window.localStorage.setItem(key, 'left-by-previous-test');
      window.sessionStorage.setItem(key, 'left-by-previous-test');
    }, [LEAK_KEY] as const);
    // 다음 테스트를 위해 data: 주소로 떠난다 — 그 문서에는 다시 띄우기 함수(__e2eRemount)가 없고, 저장소를 비울 수도 없다.
    await page.goto('data:text/html,<p>data</p>');
    await expect(page.getByText('data', { exact: true })).toBeVisible();
  });

  test('data: 주소 다음 테스트도 앱을 CSS 와 함께 실제 문서에 그린다', async ({ authenticatedPage: page }) => {
    await page.goto(APP_PATH);
    await expectAppRendered(page);
    // 앞 테스트가 앱 출처에 남긴 저장소를 이어받지 않는다 — 새 탭처럼 비어 있어야 한다(WD-1431 리뷰 3).
    const leaked = await page.evaluate(([key]) => ({
      local: window.localStorage.getItem(key),
      session: window.sessionStorage.getItem(key),
    }), [LEAK_KEY] as const);
    expect(leaked, 'data: 에서 끝난 앞 테스트의 localStorage·sessionStorage 가 새었다').toEqual({ local: null, session: null });
  });
});

// WD-1431 리뷰 2: 첫 이동이 앱 밖 주소(about:blank·data:)인 인증 테스트 — 씨앗 쿠키를 그 주소의 출처('null')에 넣다 던지거나, 다른 출처에
// 붙은 채 「첫 이동」이 끝나 다음 앱 이동이 로그아웃 상태로 뜨면 안 된다. 쿠키 씨앗은 앱 출처로 가는 첫 이동까지 미뤄진다.
test.describe('첫 이동이 앱 밖 주소인 인증 테스트', { tag: '@platform' }, () => {
  test('about:blank 로 먼저 간 뒤 앱을 열어도 로그인된 화면이 그려진다', async ({ authenticatedPage: page }) => {
    await page.goto('about:blank');
    await page.goto(APP_PATH);
    await expectAppRendered(page);
  });

  test('data: 로 먼저 간 뒤 앱을 열어도 로그인된 화면이 그려진다', async ({ authenticatedPage: page }) => {
    await page.goto('data:text/html,<p>first</p>');
    await page.goto(APP_PATH);
    await expectAppRendered(page);
  });
});
