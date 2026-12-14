import { expect, test } from '../fixtures/auth.fixture';
import { setupDatasetDetailMocks, setupDatasetMocks } from '../fixtures/dataset.fixture';

/**
 * 화면 이동 뒤 포커스 이동 회귀 가드(WD-1542).
 *
 * 앱 셸에서 라우트가 바뀌면 포커스가 body 로 떨어져 키보드·스크린리더 사용자가 새 화면의 시작점을 잃었다.
 * 이제 새 화면의 제목(h1)으로 포커스를 옮긴다. 이 동작은 실제 브라우저의 포커스·Tab 순서·스크롤로만
 * 재 볼 수 있다 — jsdom/happy-dom 은 Tab 순서와 스크롤을 갖지 않으므로 E2E(@input)로 둔다.
 */

/** setupDatasetDetailMocks 가 내려 주는 상세 데이터셋 이름 */
const DETAIL_NAME = '테스트 데이터셋';
const SHORT_VIEWPORT = { width: 1280, height: 400 };

/** 목록의 첫 행 이름 링크를 Enter 로 열고 상세 제목(h1)에 포커스가 갈 때까지 기다린다. */
async function openFirstDatasetByKeyboard(page: import('@playwright/test').Page): Promise<void> {
  await page.goto('/data/datasets');
  const link = page.locator('main a[href^="/data/datasets/"]').filter({ hasText: /\S/ }).first();
  await expect(link).toBeVisible();
  const href = await link.getAttribute('href');
  await link.focus();
  await expect(link).toBeFocused();
  await page.keyboard.press('Enter');
  // href 의 정규식 특수문자를 이스케이프해 끝 일치로 비교한다
  await expect(page).toHaveURL(new RegExp(`${href!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
}

test.describe('화면 이동 뒤 포커스', { tag: '@input' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupDatasetMocks(page);
    // 상세 조회 모킹이 없으면 404 로 목록에 되돌아가 제목 포커스를 잴 수 없다
    await setupDatasetDetailMocks(page, 1);
  });

  test('목록 행 링크를 Enter 로 열면 상세 제목에 포커스가 가고 다음 Tab 은 본문 안이다', async ({
    authenticatedPage: page,
  }) => {
    await openFirstDatasetByKeyboard(page);

    // 포커스는 lazy 청크·데이터 로딩 뒤 제목이 그려지면 옮겨지므로 폴링한다.
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('H1');
    // 상세 모킹(setupDatasetDetailMocks)의 데이터셋 이름 — 목록 모킹의 이름과 다르다
    await expect(page.locator(':focus')).toHaveText(DETAIL_NAME);
    expect(
      await page.evaluate(() => !!document.querySelector('main#main-content')?.contains(document.activeElement)),
    ).toBe(true);

    // 제목에서 한 번 Tab 하면 사이드바가 아니라 본문 안의 다음 대상으로 간다.
    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(() => !!document.querySelector('main#main-content')?.contains(document.activeElement)),
    ).toBe(true);
  });

  test('제목 포커스는 윤곽선을 그리지 않는다', async ({ authenticatedPage: page }) => {
    await openFirstDatasetByKeyboard(page);
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('H1');
    expect(await page.evaluate(() => getComputedStyle(document.activeElement as Element).outlineStyle)).toBe('none');
  });

  test(
    '뒤로 가기 뒤 복원된 스크롤이 포커스로 움직이지 않는다',
    { tag: '@layout' },
    async ({ authenticatedPage: page }) => {
      await page.setViewportSize(SHORT_VIEWPORT);
      await page.goto('/data/datasets');
      const main = page.locator('main');
      await expect(page.getByText('데이터셋 1', { exact: true }).first()).toBeVisible();
      await expect
        .poll(() => main.evaluate((el) => el.scrollHeight - el.clientHeight))
        .toBeGreaterThan(0);
      const max = await main.evaluate((el) => el.scrollHeight - el.clientHeight);
      await main.evaluate((el, y) => {
        el.scrollTop = y;
      }, Math.floor(max / 2));
      const target = await main.evaluate((el) => el.scrollTop);
      expect(target).toBeGreaterThan(0);

      // 본문 행 링크로 이동한다 — 사이드바 링크는 이동 뒤에도 남아 포커스를 잃지 않으므로 제목 이동이 일어나지 않는다.
      // click() 은 링크를 화면에 맞추려 스크롤을 바꾸므로 DOM click 으로 보낸다.
      await page.getByRole('link', { name: '데이터셋 1', exact: true }).evaluate((el) => (el as HTMLElement).click());
      await expect(page).toHaveURL(/\/data\/datasets\/1$/);
      await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('H1');

      await page.goBack();
      await expect(page).toHaveURL(/\/data\/datasets/);
      await expect.poll(() => main.evaluate((el) => el.scrollTop), { timeout: 5000 }).toBe(target);
    },
  );
});
