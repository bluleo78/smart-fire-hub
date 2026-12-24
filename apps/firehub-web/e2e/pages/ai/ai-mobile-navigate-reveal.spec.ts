/**
 * 좁은 화면(1024px 미만)에서 AI 로 다른 화면을 열면 AI 를 닫고 옮겨 간 화면을 보인다 (WD-1875).
 *
 * happy-dom 이 잴 수 없는 것만 둔다 — 실제로 맨 위에 그려지는지, 실제 초점 이동(display:contents·inert 포함),
 * 가만히 있는 마우스 밑에 칩이 드러날 때의 호버, 답변을 흘려받는 중의 화면. 호출처별 분기는 vitest(ai-reveal-page.test.tsx) 가 본다.
 */

import type { Locator, Page } from '@playwright/test';

import { createJobExecution, createMessage } from '../../factories/ai-insight.factory';
import { chatInput, chip, fullscreenMarker, mockSessions } from '../../fixtures/ai-fullscreen';
import { setupJobListMocks, setupNotificationPanelMocks } from '../../fixtures/ai-insight.fixture';
import { setupNewQueryEditorMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { setupDatasetMocks } from '../../fixtures/dataset.fixture';
import { waitFrames } from '../../fixtures/frames';

const MOBILE = { width: 390, height: 844 };
const DATASETS = '데이터셋 관리';

const aiDialog = (page: Page) => page.getByRole('dialog', { name: 'AI 어시스턴트' });
/** 좁은 화면에서 본문을 덮는 AI 창 */
const overlay = (page: Page) => page.locator('.fixed.inset-0.z-50.bg-background');
/** AI 창에 가려(inert) 있어도 잡히는 칩 */
const chipElement = (page: Page) => page.locator('[aria-label^="AI 상태:"]');
const h1 = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });
const sse = (events: object[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');

/** 답변 한 번을 통째로 돌려준다 */
async function mockReply(page: Page, content: string) {
  await page.route(
    (url) => url.pathname === '/api/v1/ai/chat',
    (route) =>
      route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
        body: sse([{ type: 'init', sessionId: 'wd-1875' }, { type: 'text', content }, { type: 'done', inputTokens: 10 }]),
      }),
  );
}

/** 답변을 시험이 원하는 때에 조각내 흘려보낸다 — route.fulfill 은 본문을 한 번에 주므로 fetch 를 바꾼다 */
async function mockStreamingReply(page: Page) {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.endsWith('/api/v1/ai/chat') || init?.method !== 'POST') return original(input, init);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          Object.assign(window, { __aiStream: controller });
        },
      });
      return Promise.resolve(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }));
    };
  });
  const push = async (...events: object[]) => {
    await page.waitForFunction(() => '__aiStream' in window);
    await page.evaluate((chunk) => {
      const controller = (window as unknown as { __aiStream: ReadableStreamDefaultController<Uint8Array> }).__aiStream;
      controller.enqueue(new TextEncoder().encode(chunk));
    }, sse(events));
  };
  const close = () =>
    page.evaluate(() =>
      (window as unknown as { __aiStream: ReadableStreamDefaultController<Uint8Array> }).__aiStream.close(),
    );
  return { push, close };
}

/** 모바일에서 데이터셋 목록(또는 주어진 화면)을 연다 */
async function openScreen(page: Page, path = '/') {
  await page.setViewportSize(MOBILE);
  await setupDatasetMocks(page);
  await mockSessions(page);
  await page.goto(path);
}

async function openAI(page: Page) {
  await chip(page).click();
  await chatInput(page).waitFor({ state: 'visible' });
}

async function openFullscreen(page: Page) {
  await openAI(page);
  await page.getByRole('button', { name: '전체 화면' }).click();
  await fullscreenMarker(page).waitFor({ state: 'visible' });
}

async function send(page: Page, text = '어디로 가면 돼?') {
  await chatInput(page).fill(text);
  await chatInput(page).press('Enter');
}

/** 키보드로 칩 드롭다운을 열어 빠른 질문을 보낸다 — 초점을 쥔 입력칸이 드롭다운과 함께 사라지고 AI 창이 열린다 */
async function sendQuickQuestion(page: Page) {
  await chip(page).press('ArrowDown');
  const input = page.getByPlaceholder('AI에게 질문하기...');
  await input.fill('데이터셋 목록 열어 줘');
  await input.press('Enter');
}

/** 옆 패널이 화면을 덮는 폭에서 빠른 질문을 보내고 덮일 때까지 기다린다 */
async function askFromDropdown(page: Page) {
  await sendQuickQuestion(page);
  await expect(overlay(page)).toHaveCount(1);
}

/** 요소 한가운데에 실제로 그려진 것이 그 요소인지 — 덮고 있는 것이 없음을 잰다 */
async function expectOnTop(target: Locator) {
  await expect
    .poll(() =>
      target.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return !!top && el.contains(top);
      }),
    )
    .toBe(true);
}

test.describe('좁은 화면 AI 이동 — 옮겨 간 화면 (WD-1875)', () => {
  test('답변의 링크를 누르면 옮겨 간 화면이 보인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockReply(page, '[데이터셋 목록](/data/datasets) 에서 확인하세요.');
    await openScreen(page);
    await openAI(page);
    await send(page);
    await expect(overlay(page)).toHaveCount(1);

    await page.getByRole('link', { name: '데이터셋 목록' }).click();

    await expect(overlay(page)).toHaveCount(0);
    await expect(aiDialog(page)).toHaveCount(0);
    await expectOnTop(h1(page, DATASETS));
  });

  test('답변 중 저절로 이동해도 보이고 칩에 「응답 생성 중」, 다시 열면 이어진 답변이 있다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const stream = await mockStreamingReply(page);
    await openScreen(page);
    await openAI(page);
    await send(page);
    await stream.push(
      { type: 'init', sessionId: 'wd-1875' },
      { type: 'text', content: '이동합니다.' },
      { type: 'tool_use', toolName: 'navigate_to', input: { type: 'dataset', label: '데이터셋 목록' } },
    );

    await expect(page).toHaveURL(/\/data\/datasets$/);
    await expect(overlay(page)).toHaveCount(0);
    await expectOnTop(h1(page, DATASETS));
    await expect(chip(page)).toHaveAccessibleName('AI 상태: 응답 생성 중');

    await stream.push({ type: 'text', content: ' 이어진 답변입니다.' }, { type: 'done', inputTokens: 10 });
    await stream.close();
    await chip(page).click();
    await expect(aiDialog(page).getByText('이어진 답변입니다.')).toBeVisible();
  });

  test('1280px 에서는 옆 패널이 이동 뒤에도 열려 있다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockReply(page, '[데이터셋 목록](/data/datasets) 에서 확인하세요.');
    await openScreen(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await openAI(page);
    await send(page);

    await page.getByRole('link', { name: '데이터셋 목록' }).click();

    await expectOnTop(h1(page, DATASETS));
    await expect(chatInput(page)).toBeVisible();
    await expectOnTop(chatInput(page));
  });
});

test.describe('좁은 화면 AI 이동 — 초점 (WD-1875)', () => {
  test('답변 링크로 이동하면 초점이 새 화면 제목', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockReply(page, '[데이터셋 목록](/data/datasets) 에서 확인하세요.');
    await openScreen(page);
    await openAI(page);
    await send(page);

    await page.getByRole('link', { name: '데이터셋 목록' }).click();

    await expect(h1(page, DATASETS)).toBeFocused();
  });

  test('칩 드롭다운의 빠른 질문으로 연 뒤 답변 링크로 이동하면 초점이 새 화면 제목', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await mockReply(page, '[데이터셋 목록](/data/datasets) 에서 확인하세요.');
    await openScreen(page);
    await askFromDropdown(page);

    await page.getByRole('link', { name: '데이터셋 목록' }).click();

    await expect(overlay(page)).toHaveCount(0);
    await expect(h1(page, DATASETS)).toBeFocused();
  });

  test('칩 드롭다운의 빠른 질문에 AI 가 저절로 이동해도 초점이 새 화면 제목', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const stream = await mockStreamingReply(page);
    await openScreen(page);
    await askFromDropdown(page);
    await stream.push(
      { type: 'init', sessionId: 'wd-1875' },
      { type: 'text', content: '이동합니다.' },
      { type: 'tool_use', toolName: 'navigate_to', input: { type: 'dataset', label: '데이터셋 목록' } },
    );

    await expect(overlay(page)).toHaveCount(0);
    await expect(h1(page, DATASETS)).toBeFocused();
  });

  test('답변 중 드롭다운의 빠른 질문 칸에서 Ctrl+K 로 연 뒤 저절로 이동해도 초점이 새 화면 제목', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const stream = await mockStreamingReply(page);
    await openScreen(page);
    await openAI(page);
    await send(page);
    await stream.push({ type: 'init', sessionId: 'wd-1875' }, { type: 'text', content: '찾는 중입니다.' });
    await expect(aiDialog(page).getByText('찾는 중입니다.')).toBeVisible();
    await page.getByRole('button', { name: 'AI 어시스턴트 닫기' }).click();
    await expect(overlay(page)).toHaveCount(0);
    // 답변 중에는 채팅 입력칸이 잠겨, 사라진 빠른 질문 칸의 초점을 받을 곳이 없다
    await chip(page).press('ArrowDown');
    await page.getByPlaceholder('AI에게 질문하기...').focus();
    await page.keyboard.press('Control+k');
    await expect(overlay(page)).toHaveCount(1);

    await stream.push({ type: 'tool_use', toolName: 'navigate_to', input: { type: 'dataset', label: '데이터셋 목록' } });

    await expect(overlay(page)).toHaveCount(0);
    await expect(h1(page, DATASETS)).toBeFocused();
  });

  // 칩이 가려지지(inert) 않는 배치 — 칩이 초점을 쥐고 있으면 새 화면 제목이 받지 못한다
  for (const { name, width, mode } of [
    { name: '1280px 옆 패널', width: 1280, mode: 'side' },
    { name: '1280px 전체 화면 모드', width: 1280, mode: 'fullscreen' },
    { name: '390px 전체 화면 모드', width: 390, mode: 'fullscreen' },
  ]) {
    test(`${name} — 빠른 질문에 AI 가 저절로 이동하면 초점이 새 화면 제목`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
      await page.addInitScript((m) => localStorage.setItem('ai-mode', m), mode);
      const stream = await mockStreamingReply(page);
      await openScreen(page);
      await page.setViewportSize({ width, height: 800 });
      await sendQuickQuestion(page);
      await stream.push(
        { type: 'init', sessionId: 'wd-1875' },
        { type: 'text', content: '이동합니다.' },
        { type: 'tool_use', toolName: 'navigate_to', input: { type: 'dataset', label: '데이터셋 목록' } },
      );

      await expect(page).toHaveURL(/\/data\/datasets$/);
      await expect(h1(page, DATASETS)).toBeFocused();
    });
  }

  test('1280px — 빠른 질문의 Enter 가 두 번 들어와도 AI 는 옆 패널 그대로다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockStreamingReply(page);
    await openScreen(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await sendQuickQuestion(page);
    await expect(chatInput(page)).toBeVisible();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');

    await waitFrames(page, 2);
    await expect(fullscreenMarker(page)).toHaveCount(0);
    await expect(chatInput(page)).toBeVisible();
    await expect(chip(page)).toHaveAttribute('aria-expanded', 'false');
  });

  test('1280px — 빠른 질문으로 연 옆 패널을 X 로 닫으면 초점이 AI 칩', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockReply(page, '안녕하세요.');
    await openScreen(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await sendQuickQuestion(page);
    await expect(page.getByText('안녕하세요.')).toBeVisible();

    await page.getByRole('button', { name: 'AI 어시스턴트 닫기' }).click();

    await expect(chip(page)).toBeFocused();
  });

  for (const mode of ['side', 'fullscreen']) {
    test(`1280px — 드롭다운에서 Ctrl+K 로 연 AI(${mode})를 Ctrl+K 로 닫으면 초점이 AI 칩이고 드롭다운은 없다`, { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      await page.addInitScript((m) => localStorage.setItem('ai-mode', m), mode);
      await openScreen(page);
      await page.setViewportSize({ width: 1280, height: 800 });
      await chip(page).press('ArrowDown');
      await page.keyboard.press('Control+k');
      await expect(chatInput(page)).toBeFocused();
      await expect(chip(page)).toHaveAttribute('aria-expanded', 'false');

      await page.keyboard.press('Control+k');

      await expect(chip(page)).toBeFocused();
    });
  }

  for (const where of ['빠른 질문 칸', '드롭다운']) {
    test(`${where}에서 Ctrl+K 로 연 뒤 지금 화면의 링크를 누르면 초점이 AI 칩`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
      await mockReply(page, '[지금 화면](/data/datasets) 에 있습니다.');
      await openScreen(page, '/data/datasets');
      await openAI(page);
      await send(page);
      await expect(page.getByRole('link', { name: '지금 화면' })).toBeVisible();
      await page.getByRole('button', { name: 'AI 어시스턴트 닫기' }).click();
      await expect(overlay(page)).toHaveCount(0);

      // 키보드로 열면 드롭다운 자체가 초점을 받는다
      await chip(page).press('ArrowDown');
      if (where === '빠른 질문 칸') await page.getByPlaceholder('AI에게 질문하기...').focus();
      await page.keyboard.press('Control+k');
      await expect(chatInput(page)).toBeFocused();
      await page.getByRole('link', { name: '지금 화면' }).click();

      await expect(overlay(page)).toHaveCount(0);
      await expect(chip(page)).toBeFocused();
    });
  }

  for (const how of ['X', 'Esc']) {
    test(`칩 드롭다운의 빠른 질문으로 연 뒤 ${how} 로 닫으면 초점이 AI 칩`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
      await mockReply(page, '안녕하세요.');
      await openScreen(page);
      await askFromDropdown(page);
      await expect(aiDialog(page).getByText('안녕하세요.')).toBeVisible();

      if (how === 'X') await page.getByRole('button', { name: 'AI 어시스턴트 닫기' }).click();
      else await page.keyboard.press('Escape');

      await expect(overlay(page)).toHaveCount(0);
      await expect(chip(page)).toBeFocused();
    });
  }

  test('전체 화면에서 메뉴로 이동하면 초점이 새 화면 제목', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openScreen(page, '/data/datasets');
    await openFullscreen(page);

    await page.getByRole('button', { name: '메뉴 열기' }).click();
    await page.getByRole('link', { name: '홈', exact: true }).click();

    await expect(fullscreenMarker(page)).toBeHidden();
    await expect(overlay(page)).toHaveCount(0);
    await expect(h1(page, '홈')).toBeFocused();
  });

  /** 새 쿼리를 열어 고쳐 dirty 로 만든다 — beforeEdit 는 화면이 뜬 뒤, 고치기 전에 할 일 */
  async function editNewQuery(page: Page, beforeEdit?: () => Promise<void>) {
    await setupNewQueryEditorMocks(page);
    await openScreen(page, '/analytics/queries/new');
    await h1(page, '새 쿼리').waitFor();
    await beforeEdit?.();
    const editor = page.getByRole('textbox', { name: 'SQL 쿼리 편집' });
    await editor.click();
    await page.keyboard.type('SELECT 1875');
    await expect(editor).toContainText('SELECT 1875');
  }

  /** 새 쿼리를 고친 뒤, 옆 패널에서 답변 링크를 눌러 이탈 확인을 띄운다 */
  async function clickLinkWhileEditing(page: Page, href: string) {
    await mockReply(page, `[여기로 이동](${href}) 하세요.`);
    await editNewQuery(page);
    await openAI(page);
    await send(page);
    await page.getByRole('link', { name: '여기로 이동' }).click();
    return page.getByRole('alertdialog');
  }

  test('옆 패널에서 이탈 확인 「이탈」 뒤 초점이 새 화면 제목', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const dialog = await clickLinkWhileEditing(page, '/data/datasets');

    await dialog.getByRole('button', { name: '이탈' }).click();

    await expect(overlay(page)).toHaveCount(0);
    await expect(h1(page, DATASETS)).toBeFocused();
  });

  test('목적지가 지금 화면과 같은 경로인 「이탈」은 AI 를 닫고 초점이 AI 칩', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    // 쿼리 화면은 검색만 바뀌는 링크도 이탈로 본다
    const dialog = await clickLinkWhileEditing(page, '/analytics/queries/new?from=ai');

    await dialog.getByRole('button', { name: '이탈' }).click();

    await expect(page).toHaveURL(/\?from=ai$/);
    await expect(overlay(page)).toHaveCount(0);
    await expect(chip(page)).toBeFocused();
  });

  test('뒤로 가기로 「이탈」했는데 경로가 그대로면 초점이 AI 칩', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    // 검색만 다른 기록을 하나 쌓아, 뒤로 가도 같은 화면에 남게 한다
    await editNewQuery(page, () =>
      page.evaluate(() => {
        window.history.pushState({}, '', '/analytics/queries/new?from=ai');
        window.dispatchEvent(new PopStateEvent('popstate'));
      }),
    );
    await openAI(page);
    await page.evaluate(() => window.history.back());

    await page.getByRole('alertdialog').getByRole('button', { name: '이탈' }).click();

    await expect(page).toHaveURL(/\/analytics\/queries\/new$/);
    await expect(overlay(page)).toHaveCount(0);
    await expect(chip(page)).toBeFocused();
  });

  test('전체 화면 답변 링크 「이탈」 뒤 새 화면이 늦게 와도 초점이 제목', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    // 새 화면 청크를 붙잡아, 확인 창이 먼저 닫히는 순서를 만든다
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\/DatasetListPage[^/]*\.(tsx|js)/, async (route) => {
      await held;
      await route.continue();
    });
    await mockReply(page, '[여기로 이동](/data/datasets) 하세요.');
    await editNewQuery(page);
    await openFullscreen(page);
    await send(page);
    await page.getByRole('link', { name: '여기로 이동' }).click();
    const dialog = page.getByRole('alertdialog');

    await dialog.getByRole('button', { name: '이탈' }).click();

    await expect(dialog).toHaveCount(0);
    await expect(fullscreenMarker(page)).toBeHidden();
    // 확인 창의 초점 복귀(닫힌 다음 프레임)가 지나간 뒤에 청크를 보낸다
    await waitFrames(page, 20);
    release();
    await expect(h1(page, DATASETS)).toBeFocused();
  });

  for (const ai of ['전체 화면', '닫힘']) {
    test(`메뉴 서랍에서 「이탈」하면 서랍이 닫히고 초점이 새 화면 제목 (AI ${ai})`, { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      await editNewQuery(page);
      if (ai === '전체 화면') await openFullscreen(page);
      await page.getByRole('button', { name: '메뉴 열기' }).click();
      const drawer = page.getByRole('dialog', { name: '메뉴' });
      await drawer.getByRole('link', { name: '홈', exact: true }).click();

      await page.getByRole('alertdialog').getByRole('button', { name: '이탈' }).click();

      // 확인 창이 떠 있는 동안은 뒤가 접근성 트리에서 빠지므로, 서랍이 닫혔는지는 그려진 것으로 잰다
      await expectOnTop(h1(page, '홈'));
      await expect(page.getByRole('button', { name: '메뉴 열기' })).toBeVisible();
      await expect(h1(page, '홈')).toBeFocused();
    });

    test(`메뉴 서랍의 「프로필」로 옮기면 새 화면이 보이고 초점이 제목 (AI ${ai})`, { tag: '@input' }, async ({
      authenticatedPage: page,
    }) => {
      await openScreen(page, '/data/datasets');
      if (ai === '전체 화면') await openFullscreen(page);
      const goToProfile = async () => {
        await page.getByRole('button', { name: '메뉴 열기' }).click();
        await page.getByRole('dialog', { name: '메뉴' }).getByRole('button', { name: /테스트 사용자/ }).click();
        await page.getByRole('menuitem', { name: '프로필' }).click();
      };
      await goToProfile();

      await expect(page).toHaveURL(/\/profile$/);
      await expect(fullscreenMarker(page)).toBeHidden();
      await expectOnTop(h1(page, '내 프로필'));
      await expect(page.getByRole('button', { name: '메뉴 열기' })).toBeVisible();
      await expect(h1(page, '내 프로필')).toBeFocused();
      // 닫히는 메뉴가 뒤늦게 초점을 가져가지 않는다
      await expect(page.getByRole('menu')).toHaveCount(0);
      await waitFrames(page, 20);
      await expect(h1(page, '내 프로필')).toBeFocused();

      // 이미 그 화면이면 서랍만 닫고 메뉴 버튼으로 돌아온다
      await goToProfile();
      await expect(page.getByRole('menu')).toHaveCount(0);
      await expect(page.getByRole('button', { name: '메뉴 열기' })).toBeFocused();
    });
  }

  /** 전체 화면 AI 의 알림 벨 → 리포트 보기 → 「실행 상세 보기」 */
  async function goToDetailFromReport(page: Page) {
    await openFullscreen(page);
    await page.getByRole('button', { name: /AI 인사이트 알림|안 읽은 AI 인사이트/ }).click();
    await page.getByRole('button', { name: /주간 리포트/ }).click();
    await page.getByRole('button', { name: '리포트 보기' }).click();
    await page.getByRole('dialog', { name: /리포트 #3/ }).getByRole('button', { name: '실행 상세 보기' }).click();
  }

  async function mockReport(page: Page) {
    await setupNotificationPanelMocks(page, [createMessage({ jobId: 1, executionId: 3, title: '주간 리포트', read: false })]);
    await setupJobListMocks(page);
    await mockApi(
      page,
      'GET',
      '/api/v1/proactive/jobs/1/executions/3',
      createJobExecution({ id: 3, jobId: 1, status: 'COMPLETED', result: { summary: '이번 주 화재 출동 12건' } }),
    );
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/1/executions/3/html', null);
  }

  test('리포트 창의 「실행 상세 보기」 뒤 초점이 새 화면 제목', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockReport(page);
    await openScreen(page, '/ai-insights/jobs');

    // 좁은 화면의 옆 패널은 벨을 덮으므로 전체 화면에서 연다
    await goToDetailFromReport(page);

    await expect(page).toHaveURL(/\/ai-insights\/jobs\/1\/executions\/3$/);
    await expect(fullscreenMarker(page)).toBeHidden();
    await expect(overlay(page)).toHaveCount(0);
    await expect(h1(page, '실행 #3')).toBeFocused();
  });

  test('「실행 상세 보기」가 이탈 확인에 걸려 「이탈」해도 초점이 새 화면 제목', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await mockReport(page);
    await editNewQuery(page);
    await goToDetailFromReport(page);

    await page.getByRole('alertdialog').getByRole('button', { name: '이탈' }).click();

    await expect(page).toHaveURL(/\/ai-insights\/jobs\/1\/executions\/3$/);
    await expect(overlay(page)).toHaveCount(0);
    await expect(h1(page, '실행 #3')).toBeFocused();
  });

  test('같은 화면 링크·X·Esc 로 닫으면 초점이 AI 칩', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockReply(page, '[지금 화면](/data/datasets) 에 있습니다.');
    await openScreen(page, '/data/datasets');

    await openAI(page);
    await send(page);
    await page.getByRole('link', { name: '지금 화면' }).click();
    await expect(overlay(page)).toHaveCount(0);
    await expect(chip(page)).toBeFocused();

    await openAI(page);
    await page.getByRole('button', { name: 'AI 어시스턴트 닫기' }).click();
    await expect(overlay(page)).toHaveCount(0);
    await expect(chip(page)).toBeFocused();

    await openAI(page);
    await expect(chatInput(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(overlay(page)).toHaveCount(0);
    await expect(chip(page)).toBeFocused();

    // 전체 화면에서 누른 같은 화면 링크도 같다
    await openFullscreen(page);
    await page.getByRole('link', { name: '지금 화면' }).first().click();
    await expect(fullscreenMarker(page)).toBeHidden();
    await expect(overlay(page)).toHaveCount(0);
    await expect(chip(page)).toBeFocused();
  });

  test('쓰던 글과 첨부가 이동·X 뒤에도 남는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockReply(page, '[데이터셋 목록](/data/datasets) 에서 확인하세요.');
    await openScreen(page);
    await openAI(page);
    await send(page);
    const link = page.getByRole('link', { name: '데이터셋 목록' });
    await expect(link).toBeVisible();
    await chatInput(page).fill('쓰던 글');
    await page.locator('[data-ai-chat-panel] input[type="file"]').setInputFiles({
      name: '메모.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('1875'),
    });

    const expectDraftKept = async () => {
      await openAI(page);
      await expect(chatInput(page)).toHaveValue('쓰던 글');
      await expect(aiDialog(page).getByText('메모.txt')).toBeVisible();
    };

    await link.click();
    await expect(overlay(page)).toHaveCount(0);
    await expectDraftKept();

    await page.getByRole('button', { name: 'AI 어시스턴트 닫기' }).click();
    await expect(overlay(page)).toHaveCount(0);
    await expectDraftKept();
  });

  test('AI 를 열고 3초 넘게 있다 이동해도 드롭다운이 없다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await page.clock.install();
    await mockReply(page, '[데이터셋 목록](/data/datasets) 에서 확인하세요.');
    await openScreen(page);
    // 키보드로 열어 마우스는 칩 밖에 둔다 — 칩 클릭 처리가 건 3초 타이머는 그대로 돈다
    await chip(page).press('Enter');
    await send(page);
    await expect(page.getByRole('link', { name: '데이터셋 목록' })).toBeVisible();
    await page.clock.runFor(3_500);
    await expect(chipElement(page)).toHaveAttribute('aria-expanded', 'true');

    await page.getByRole('link', { name: '데이터셋 목록' }).click();

    await expect(overlay(page)).toHaveCount(0);
    await expect(chipElement(page)).toHaveAttribute('aria-expanded', 'false');
    await page.clock.runFor(5_000);
    await expect(chipElement(page)).toHaveAttribute('aria-expanded', 'false');
    await expectOnTop(h1(page, DATASETS));
  });

  for (const how of ['X', 'Esc']) {
    test(`터치로 AI 를 열고 3초가 지나 ${how} 로 닫으면 드롭다운이 없다`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
      await page.clock.install();
      await openScreen(page, '/data/datasets');
      await expect(h1(page, DATASETS)).toBeVisible();
      // 터치에는 칩을 벗어나는 마우스 이벤트가 없다 — 키보드로 열어 마우스를 칩 밖에 두면 같은 조건이다
      await chip(page).press('Enter');
      await expect(chatInput(page)).toBeFocused();
      await page.clock.runFor(3_500);
      await expect(chipElement(page)).toHaveAttribute('aria-expanded', 'true');

      if (how === 'X') await page.getByRole('button', { name: 'AI 어시스턴트 닫기' }).click();
      else await page.keyboard.press('Escape');

      await expect(overlay(page)).toHaveCount(0);
      await expect(chipElement(page)).toHaveAttribute('aria-expanded', 'false');
      await page.clock.runFor(5_000);
      await expect(chipElement(page)).toHaveAttribute('aria-expanded', 'false');
    });
  }

  test('마우스를 칩 자리에 둔 채 저절로 이동하면 드롭다운이 뜨지 않고, 움직이면 뜬다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await page.clock.install();
    const stream = await mockStreamingReply(page);
    await openScreen(page);
    // 마우스로 눌러 열면 포인터가 칩 자리에 남고, 그 위를 AI 창이 덮는다
    const box = (await chip(page).boundingBox())!;
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await openAI(page);
    await send(page);
    await stream.push(
      { type: 'init', sessionId: 'wd-1875' },
      { type: 'text', content: '이동합니다.' },
      { type: 'tool_use', toolName: 'navigate_to', input: { type: 'dataset', label: '데이터셋 목록' } },
    );
    await expect(overlay(page)).toHaveCount(0);
    // Chromium 은 덮던 창이 사라지면 칩에 mouseover 를 보낸다. 떼어진 노드에서 온 것이라 React mouseenter 는 안 불릴 수 있어
    // 「무시」 분기 자체는 vitest(AIStatusChip.test.tsx) 가 보고, 여기서는 결과(안 뜸·움직이면 뜸)를 잰다
    // 전제 고정 — 드러난 칩이 실제로 포인터 밑에 있다
    await expect.poll(() => chipElement(page).evaluate((el) => el.matches(':hover'))).toBe(true);

    await page.clock.runFor(5_000);
    await expect(chipElement(page)).toHaveAttribute('aria-expanded', 'false');

    await page.mouse.move(point.x + 2, point.y);
    await page.clock.runFor(3_500);
    await expect(chipElement(page)).toHaveAttribute('aria-expanded', 'true');
  });
});
