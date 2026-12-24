/**
 * AI 의 화면 이동과 미저장 가드 E2E (WD-1776)
 *
 * 작성 중인 화면에서 AI 가 navigate_to 로 이동시키면 확인 창을 거쳐야 한다. AI 패널(앱 셸)과 쿼리 에디터를 넘나드는 흐름이라 E2E 다.
 */
import type { Page } from '@playwright/test';

import { chatInput, chip, fullscreenMarker, mockSessions } from '../../fixtures/ai-fullscreen';
import { setupChartListMocks, setupNewQueryEditorMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, MOCK_TOKEN_RESPONSE, MOCK_USER_DETAIL, test } from '../../fixtures/auth.fixture';
import { setupDatasetMocks } from '../../fixtures/dataset.fixture';

/** SSE 이벤트 직렬화 */
function sseEvent(data: Record<string, unknown>): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

/**
 * 새 쿼리의 SQL 을 고쳐 화면을 dirty 로 만든 뒤 AI 패널에서 메시지를 보낸다. 답변은 주어진 SSE 이벤트로 목킹한다.
 * 반환값은 편집 내용이 남았는지 확인할 SQL 편집기.
 */
async function askWhileEditing(page: Page, sql: string, events: Record<string, unknown>[]) {
  await setupNewQueryEditorMocks(page);
  await setupDatasetMocks(page);
  await page.route(
    (url) => url.pathname === '/api/v1/ai/chat',
    (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      return route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
        body: events.map(sseEvent).join(''),
      });
    },
  );

  await page.goto('/analytics/queries/new');
  const editor = page.getByRole('textbox', { name: 'SQL 쿼리 편집' });
  await editor.click();
  await page.keyboard.type(sql);
  await expect(editor).toContainText(sql);

  await page.getByText('AI 어시스턴트').first().click();
  await chatInput(page).fill('데이터셋 목록으로 이동해줘');
  await chatInput(page).press('Enter');
  return editor;
}

test.describe('AI 화면 이동의 이탈 확인 (WD-1776)', () => {
  test('작성 중인 쿼리에서 navigate_to — 취소하면 남고, 「이탈」하면 이동한다', { tag: '@flow' }, async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/ai/sessions', []);
    const editor = await askWhileEditing(page, 'SELECT 1776', [
      { type: 'init', sessionId: 'wd-1776' },
      { type: 'tool_use', toolName: 'navigate_to', input: { type: 'dataset', label: '데이터셋 목록' } },
      { type: 'text', content: '이동을 안내했습니다.' },
      { type: 'done', inputTokens: 10 },
    ]);

    const widgetButton = page.getByRole('button', { name: '데이터셋 목록' });
    const dialog = page.getByRole('alertdialog');
    await expect(page.getByText('이동을 안내했습니다.')).toBeVisible();
    // 목의 SSE 는 본문 전체가 한 번에 도착해 지연 위젯이 답변이 끝난 뒤에 뜬다. 그래도 이번 답변의 이동은 한 번 저절로
    // 일어나(WD-1809), 버튼을 누르지 않아도 이탈 확인 창이 뜬다. 취소한 뒤에는 버튼을 눌러야 다시 이동한다.
    await expect(dialog).toContainText('저장하지 않은 변경사항');
    await dialog.getByRole('button', { name: '취소' }).click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(/\/analytics\/queries\/new$/);
    await expect(editor).toContainText('SELECT 1776');

    await widgetButton.click();
    await dialog.getByRole('button', { name: '이탈' }).click();

    await expect(page).toHaveURL(/\/data\/datasets$/);
    await expect(page.getByRole('heading', { name: '데이터셋 관리' })).toBeVisible();
  });

  test(
    '작성 중인 쿼리에서 답변 링크를 Ctrl·Cmd 클릭하면 새 탭으로 열리고, 전체 화면과 편집이 그대로다 (WD-1840)',
    { tag: '@flow' },
    async ({ authenticatedPage: page }) => {
      await mockSessions(page);
      // 새 탭에는 page.route 목이 걸리지 않는다 — 링크가 가리키는 화면이 열리도록 인증 응답만 컨텍스트에 건다
      // (원래 탭은 page.route 가 먼저라 영향이 없다)
      await page.context().route(
        (url) => url.pathname === '/api/v1/auth/refresh',
        (route) => route.fulfill({ json: MOCK_TOKEN_RESPONSE }),
      );
      await page.context().route(
        (url) => url.pathname === '/api/v1/users/me',
        (route) => route.fulfill({ json: MOCK_USER_DETAIL }),
      );
      const editor = await askWhileEditing(page, 'SELECT 1840', [
        { type: 'init', sessionId: 'wd-1840' },
        { type: 'text', content: '[데이터셋 목록](/data/datasets) 에서 확인하세요.' },
        { type: 'done', inputTokens: 10 },
      ]);
      const link = page.getByRole('link', { name: '데이터셋 목록' });
      await expect(link).toBeVisible();
      await chip(page).click();
      await expect(fullscreenMarker(page)).toBeVisible();

      const opened = page.context().waitForEvent('page');
      await link.click({ modifiers: ['ControlOrMeta'] });
      const newTab = await opened;
      await expect(newTab).toHaveURL(/\/data\/datasets$/);
      await expect(newTab.getByRole('heading', { name: '데이터셋 관리' })).toBeVisible();
      await newTab.close();

      const dialog = page.getByRole('alertdialog');
      await expect(page).toHaveURL(/\/analytics\/queries\/new$/);
      await expect(dialog).toBeHidden();
      await expect(fullscreenMarker(page)).toBeVisible();

      // side 로 되돌리면 편집 내용이 남아 있고, 같은 링크를 그냥 클릭하면 이탈 확인을 거친다
      await page.keyboard.press('Escape');
      await expect(fullscreenMarker(page)).toBeHidden();
      await expect(editor).toContainText('SELECT 1840');
      await link.click();
      await expect(dialog).toContainText('저장하지 않은 변경사항');
    },
  );
});

test.describe('차트 저장 알림 링크의 이탈 확인 (WD-1874)', () => {
  test(
    '작성 중인 쿼리에서 「Analytics에서 확인하기」 — 취소하면 남고, 「이탈」하면 문서를 새로 불러오지 않고 이동한다',
    { tag: '@flow' },
    async ({ authenticatedPage: page }) => {
      await mockSessions(page);
      await setupChartListMocks(page);
      await page.route(
        (url) => url.pathname === '/api/v1/analytics/queries',
        (route) =>
          route.request().method() === 'POST' ? route.fulfill({ status: 201, json: { id: 77 } }) : route.fallback(),
      );
      await page.route(
        (url) => url.pathname === '/api/v1/analytics/charts',
        (route) =>
          route.request().method() === 'POST' ? route.fulfill({ status: 201, json: { id: 9 } }) : route.fallback(),
      );
      const editor = await askWhileEditing(page, 'SELECT 1874', [
        { type: 'init', sessionId: 'wd-1874' },
        {
          type: 'tool_use',
          toolName: 'mcp__firehub__show_chart',
          input: {
            title: '지역별 합계',
            sql: 'SELECT area, sum FROM t',
            chartType: 'BAR',
            config: { xAxis: 'area', yAxis: ['sum'] },
            columns: ['area', 'sum'],
            rows: [{ area: '서울', sum: 120 }],
          },
        },
        { type: 'done', inputTokens: 10 },
      ]);

      await page.getByTestId('ai-side-panel').getByRole('button', { name: '차트로 저장' }).click();
      const saveDialog = page.getByRole('dialog');
      await saveDialog.getByLabel(/차트 이름/).fill('지역별 합계');
      await saveDialog.getByRole('button', { name: '저장', exact: true }).click();
      const link = page.getByRole('link', { name: 'Analytics에서 확인하기' });
      // 문서를 새로 불러오면 사라지는 표지
      await page.evaluate(() => document.documentElement.setAttribute('data-wd-1874', 'kept'));
      // 올려 둔 동안 알림은 사라지지 않는다
      await link.hover();
      await link.click();

      const dialog = page.getByRole('alertdialog');
      await expect(dialog).toContainText('저장하지 않은 변경사항');
      await dialog.getByRole('button', { name: '취소' }).click();
      await expect(dialog).toBeHidden();
      await expect(page).toHaveURL(/\/analytics\/queries\/new$/);
      await expect(editor).toContainText('SELECT 1874');

      await link.click();
      await dialog.getByRole('button', { name: '이탈' }).click();

      await expect(page).toHaveURL(/\/analytics\/charts$/);
      await expect(page.getByText('테스트 차트 1')).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('data-wd-1874', 'kept');
    },
  );
});
