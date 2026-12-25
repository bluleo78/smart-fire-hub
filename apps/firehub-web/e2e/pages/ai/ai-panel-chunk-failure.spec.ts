/**
 * AI 화면 지연 청크를 못 받아도 보던 화면이 남는다 (WD-2007)
 *
 * 결함: AI 사이드 패널·전체 화면·네이티브 청크에 경계가 없어, 오프라인이나 배포 뒤에 AI 창을 열면 실패가
 * PageErrorBoundary 까지 올라가 메뉴·본문·미저장 편집이 모두 오류 화면으로 바뀌었다.
 * 실제 모듈 import 실패·오프라인 전환은 브라우저에서만 재현된다.
 */
import type { Page } from '@playwright/test';

import { isAIModule } from '../../fixtures/ai-chunks';
import { chip } from '../../fixtures/ai-fullscreen';
import { expect, test } from '../../fixtures/auth.fixture';
import { waitTwoFrames } from '../../fixtures/frames';
import { setBrowserOnline } from '../../fixtures/permissions-offline.fixture';

const isSidePanelModule = isAIModule('AISidePanel');
const isFullScreenModule = isAIModule('AIFullScreen');

const OFFLINE_TOAST = '인터넷 연결이 없어 AI 창을 열지 못했습니다. 연결된 뒤 다시 열어 주세요.';
const RELOAD_TOAST = 'AI 창을 열지 못했습니다. 페이지를 새로고침해 주세요.';

const toastsOf = (page: Page) => page.locator('[data-sonner-toast]');

/** 칩을 누르고 포인터를 치운다 — 칩 위에 3초 머물면 드롭다운이 떠 다음 클릭이 무시된다 */
async function clickChip(page: Page) {
  await chip(page).click();
  await waitTwoFrames(page); // 호버 타이머는 다음 프레임에 걸린다
  await page.mouse.move(5, 400);
}

/** 오류 화면으로 바뀌지 않고 본문이 그대로 보인다 */
async function expectPageKept(page: Page) {
  await expect(page.locator('main')).toBeVisible();
  await expect(page.getByText('페이지를 불러오는 중 문제가 발생했습니다')).toHaveCount(0);
}

/** 사이드 패널 청크를 끊은 채 홈에 들어가, 미리 받기 실패가 처리될 때까지 기다린다 */
async function openHomeWithoutSidePanel(page: Page) {
  await page.route(isSidePanelModule, (route) => route.abort());
  const handled = page.waitForEvent('console', (message) => message.text().includes('[AppLayout]'));
  await page.goto('/');
  await handled;
}

/** 사이드 패널 청크를 끊은 채 AI 를 전체 화면으로 연다. 사이드로 바꾸는 버튼을 돌려준다 */
async function openFullScreenWithoutSidePanel(page: Page) {
  await page.addInitScript(() => localStorage.setItem('ai-mode', 'fullscreen'));
  await page.route(isSidePanelModule, (route) => route.abort());
  await page.goto('/');
  await expect(page.locator('main')).toBeVisible();
  await page.keyboard.press('Control+k');
  const sideButton = page.getByTitle('사이드 패널');
  await expect(sideButton).toBeVisible();
  return sideButton;
}

test.describe('AI 화면 청크 실패 격리 (WD-2007)', { tag: '@platform' }, () => {
  test('오프라인에서 전체 화면으로 바꾸면 사이드 대화와 본문이 남고, 연결되면 다시 열린다', async ({
    authenticatedPage: page,
    context,
  }) => {
    await page.goto('/');
    const panel = page.getByTestId('ai-side-panel');
    await clickChip(page);
    await expect(panel.getByPlaceholder('메시지를 입력하세요...')).toBeVisible();

    await context.setOffline(true);
    await clickChip(page);
    await expect(toastsOf(page).filter({ hasText: OFFLINE_TOAST })).toBeVisible();
    await expectPageKept(page);
    await expect(panel).toBeVisible();

    await context.setOffline(false);
    await clickChip(page);
    await expect(page.locator('main')).toBeHidden();
    await expect(panel).toHaveCount(0);
    await expect(page.getByTitle('사이드 패널')).toBeVisible();
  });

  test('받던 도중 끊겨 전체 화면을 못 받으면 사이드 대화로 돌아가고, 다시 열어도 새로고침을 안내한다', async ({
    authenticatedPage: page,
  }) => {
    await page.route(isFullScreenModule, (route) => route.abort());
    await page.goto('/');
    const panel = page.getByTestId('ai-side-panel');
    await clickChip(page);
    await expect(panel.getByPlaceholder('메시지를 입력하세요...')).toBeVisible();

    const reloadToast = toastsOf(page).filter({ hasText: RELOAD_TOAST });
    await clickChip(page);
    await expect(reloadToast).toHaveCount(1);
    await expect(panel).toBeVisible();
    await expectPageKept(page);

    await clickChip(page);
    await expect(reloadToast).toHaveCount(2);
    await expect(panel).toBeVisible();
    await expectPageKept(page);
  });

  test('닫힌 사이드 패널 코드를 못 받아도 안내 없이 화면이 남고, 열면 새로고침을 안내한다', async ({
    authenticatedPage: page,
  }) => {
    await openHomeWithoutSidePanel(page);
    await expectPageKept(page);
    await expect(toastsOf(page)).toHaveCount(0);

    await clickChip(page);
    await expect(toastsOf(page).filter({ hasText: RELOAD_TOAST })).toBeVisible();
    await expectPageKept(page);
    await expect(page.locator('main')).not.toHaveAttribute('inert', /.*/);
    await expect(chip(page)).toBeFocused();
  });

  test('오프라인이라 미리 받지 않은 사이드 패널은 연결 뒤 열면 뜨고, 닫아도 언마운트하지 않는다', async ({
    authenticatedPage: page,
  }) => {
    // 첫 진입부터 오프라인으로 보이게 한다 — navigator.onLine 만 바꿔 실제 네트워크는 끊지 않는다(뒤의 setBrowserOnline 이 덮어쓴다)
    await page.addInitScript(() =>
      Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false }),
    );
    const handled = page.waitForEvent('console', (message) => message.text().includes('[AppLayout]'));
    await page.goto('/');
    await handled;
    await expectPageKept(page);
    await expect(toastsOf(page)).toHaveCount(0);

    await setBrowserOnline(page, true);
    await clickChip(page);
    const panel = page.getByTestId('ai-side-panel');
    await expect(panel.getByPlaceholder('메시지를 입력하세요...')).toBeFocused();

    await panel.getByRole('button', { name: 'AI 어시스턴트 닫기' }).click();
    await expect(panel).toHaveAttribute('inert', /.*/);
    await expect(panel).toHaveCount(1);
    await expectPageKept(page);
  });

  test('좁은 화면에서도 실패하면 본문을 계속 쓸 수 있다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openHomeWithoutSidePanel(page);

    await clickChip(page);
    await expect(toastsOf(page).filter({ hasText: RELOAD_TOAST })).toBeVisible();
    await expectPageKept(page);
    await expect(page.locator('main')).not.toHaveAttribute('inert', /.*/);
  });

  test('전체 화면에서 사이드로 바꾸다 못 받으면 보던 전체 화면 대화로 돌아간다', async ({ authenticatedPage: page }) => {
    const sideButton = await openFullScreenWithoutSidePanel(page);

    // 두 번째는 브라우저가 기억한 실패다 — 그때도 닫히지 않는다
    const reloadToast = toastsOf(page).filter({ hasText: RELOAD_TOAST });
    for (const count of [1, 2]) {
      await sideButton.click();
      await expect(reloadToast).toHaveCount(count);
      await expect(sideButton).toBeVisible();
      await expect(page.getByText('페이지를 불러오는 중 문제가 발생했습니다')).toHaveCount(0);
    }
    expect(await page.evaluate(() => localStorage.getItem('ai-mode'))).toBe('fullscreen');
  });

  test('전체 화면에서 메뉴로 화면을 옮기다 사이드를 못 받으면 AI 가 닫히고 옮겨 간 화면이 보인다', async ({
    authenticatedPage: page,
  }) => {
    const sideButton = await openFullScreenWithoutSidePanel(page);

    await page.getByRole('link', { name: '데이터셋', exact: true }).click();
    await expect(toastsOf(page).filter({ hasText: RELOAD_TOAST })).toBeVisible();
    await expect(page).toHaveURL(/\/data\/datasets$/);
    await expect(page.locator('main').getByRole('heading', { level: 1 })).toBeVisible();
    await expect(sideButton).toHaveCount(0);
    await expectPageKept(page);

    // 다시 열면 못 받은 사이드가 아니라 받아 둔 전체 화면이 뜬다
    await page.keyboard.press('Control+k');
    await expect(sideButton).toBeVisible();
  });

  test('보내지 못한 빠른 질문은 전체 화면을 못 받아 닫혀도 다음에 연 입력창에 남는다', async ({
    authenticatedPage: page,
  }) => {
    await page.addInitScript(() => localStorage.setItem('ai-mode', 'fullscreen'));
    // 전송이 먼저 실패해 글이 돌아온 뒤에 코드 받기가 실패하게 붙잡아 둔다
    let failChunk: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (failChunk = resolve));
    await page.route(isFullScreenModule, async (route) => {
      await gate;
      await route.abort();
    });
    const busy = '이전 응답을 처리 중입니다. 잠시 후 다시 시도해 주세요.';
    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      (route) =>
        route.fulfill({
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          body: `data: ${JSON.stringify({ type: 'error', code: 'session_busy', message: busy })}\n\n`,
        }),
    );
    await page.goto('/');
    await chip(page).focus();
    await page.keyboard.press('ArrowDown');
    const quick = page.getByPlaceholder('AI에게 질문하기...');
    await quick.fill('빠른 질문');
    await quick.press('Enter');
    await expect(toastsOf(page).filter({ hasText: busy })).toBeVisible();

    failChunk();
    await expect(toastsOf(page).filter({ hasText: RELOAD_TOAST })).toBeVisible();
    await expectPageKept(page);

    // 칩은 사이드로 연다 — 사이드 코드는 이미 받아 두었다
    await clickChip(page);
    await expect(page.getByTestId('ai-side-panel').getByPlaceholder('메시지를 입력하세요...')).toHaveValue('빠른 질문');
  });

  test('AI 가 닫힌 채 저장된 전체 화면을 열다 실패하면 닫힌다', async ({ authenticatedPage: page }) => {
    await page.addInitScript(() => localStorage.setItem('ai-mode', 'fullscreen'));
    await page.route(isFullScreenModule, (route) => route.abort());
    await page.goto('/');
    await expect(page.locator('main')).toBeVisible();

    await page.keyboard.press('Control+k');
    await expect(toastsOf(page).filter({ hasText: RELOAD_TOAST })).toBeVisible();
    await expectPageKept(page);
    // 닫혔는지 — 사이드로 물렸다면 모드가 side 로 저장되고 사이드 패널이 뜬다(칩 이름에는 모드가 없어 쓰지 못한다)
    await expect(page.getByTestId('ai-side-panel')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('ai-mode'))).toBe('fullscreen');
  });
});
