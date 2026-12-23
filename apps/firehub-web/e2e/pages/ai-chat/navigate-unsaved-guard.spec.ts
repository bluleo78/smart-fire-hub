/**
 * AI 의 화면 이동과 미저장 가드 E2E (WD-1776)
 *
 * 작성 중인 화면에서 AI 가 navigate_to 로 이동시키면 확인 창을 거쳐야 한다. AI 패널(앱 셸)과 쿼리 에디터를 넘나드는 흐름이라 E2E 다.
 */
import { setupNewQueryEditorMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { setupDatasetMocks } from '../../fixtures/dataset.fixture';

/** SSE 이벤트 직렬화 */
function sseEvent(data: Record<string, unknown>): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

test.describe('AI 화면 이동의 이탈 확인 (WD-1776)', () => {
  test('작성 중인 쿼리에서 navigate_to — 취소하면 남고, 「이탈」하면 이동한다', { tag: '@flow' }, async ({
    authenticatedPage: page,
  }) => {
    await setupNewQueryEditorMocks(page);
    await setupDatasetMocks(page);
    await mockApi(page, 'GET', '/api/v1/ai/sessions', []);
    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        return route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: [
            sseEvent({ type: 'init', sessionId: 'wd-1776' }),
            sseEvent({ type: 'tool_use', toolName: 'navigate_to', input: { type: 'dataset', label: '데이터셋 목록' } }),
            sseEvent({ type: 'text', content: '이동을 안내했습니다.' }),
            sseEvent({ type: 'done', inputTokens: 10 }),
          ].join(''),
        });
      },
    );

    // SQL 을 고쳐 화면을 dirty 로 만든다
    await page.goto('/analytics/queries/new');
    const editor = page.getByRole('textbox', { name: 'SQL 쿼리 편집' });
    await editor.click();
    await page.keyboard.type('SELECT 1776');
    await expect(editor).toContainText('SELECT 1776');

    await page.getByText('AI 어시스턴트').first().click();
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.fill('데이터셋 목록으로 이동해줘');
    await chatInput.press('Enter');

    const widgetButton = page.getByRole('button', { name: '데이터셋 목록' });
    const dialog = page.getByRole('alertdialog');
    await expect(page.getByText('이동을 안내했습니다.')).toBeVisible();
    // 목의 SSE 는 본문 전체가 한 번에 도착해 지연 위젯이 스트리밍이 끝난 뒤에 뜬다 — 자동 이동은 일어나지 않으므로
    // 버튼으로 이동시킨다. 스트리밍 중 자동 이동은 vitest(ai-navigate-guard.test.tsx)가 본다.
    await widgetButton.click();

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
});
