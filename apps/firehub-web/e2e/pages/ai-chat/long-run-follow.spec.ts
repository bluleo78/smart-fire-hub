/**
 * AI 챗의 긴 작업 이어 보기 (WD-1876) — 답변 스트림이 done 없이 닫혀도 화면이 결과를 받아 보인다.
 */
import type { AIMessage, AIRunStatus, AISession } from '../../../src/types/ai';
import { setupAdminAuth, setupOntologyMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

const SESSION_ID = 'long-run-session';
const QUESTION = '문서를 그래프에 적재해줘';
const SESSION: AISession = {
  id: 1,
  sessionId: SESSION_ID,
  title: QUESTION,
  createdAt: '2026-05-01T00:00:00',
  updatedAt: '2026-05-01T00:00:00',
};
/** 도구가 도는 중에 닫히는 스트림 — done 이 없다 */
const STREAM = [
  { type: 'init', sessionId: SESSION_ID },
  { type: 'text', content: '적재를 시작합니다.' },
  { type: 'tool_use', toolName: 'mcp__firehub__graphrag_ingest', toolUseId: 't1', input: {} },
]
  .map((event) => `data: ${JSON.stringify(event)}\n\n`)
  .join('');

test(
  '스트림이 끊겨도 서버 작업의 결과를 받아 보이고, 새로 고침 뒤에도 이어 본다',
  { tag: ['@platform', '@layout'] },
  async ({ authenticatedPage: page }) => {
    // page.route 대신 fetch 를 바꿔, 응답이 열린 뒤 서버가 닫는 스트림을 만든다
    await page.addInitScript((body) => {
      const original = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (new URL(url, location.origin).pathname !== '/api/v1/ai/chat') return original(input, init);
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(body));
            setTimeout(() => controller.close(), 200);
          },
        });
        return Promise.resolve(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }));
      };
    }, STREAM);

    await setupAdminAuth(page);
    await setupOntologyMocks(page);
    await mockApi(page, 'GET', '/api/v1/ai/sessions', [SESSION]);
    await mockApi(page, 'POST', '/api/v1/ai/sessions', SESSION);

    let status: AIRunStatus['status'] = 'running';
    const startedAt = new Date().toISOString();
    await page.route(
      (url) => url.pathname === `/api/v1/ai/chat/${SESSION_ID}/status`,
      (route) => {
        const response: AIRunStatus = { status, startedAt, elapsedMs: 1000, toolCalls: [] };
        if (status === 'succeeded') response.toolCalls = [{ name: 'graphrag_ingest', input: {} }];
        return route.fulfill({ json: response });
      },
    );
    await page.route(
      (url) => url.pathname === `/api/v1/ai/sessions/${SESSION_ID}/messages`,
      (route) => {
        const timestamp = new Date().toISOString();
        const history: AIMessage[] = [{ id: 'h1', role: 'user', content: QUESTION, timestamp }];
        if (status === 'succeeded') {
          history.push({
            id: 'h2',
            role: 'assistant',
            content: '적재를 마쳤습니다.',
            toolCalls: [{ name: 'mcp__firehub__graphrag_ingest', input: {}, result: '{}' }],
            timestamp,
          });
        }
        return route.fulfill({ json: history });
      },
    );
    let graphRequests = 0;
    page.on('request', (request) => {
      if (/\/api\/v1\/ontology\/\d+\/graph$/.test(new URL(request.url()).pathname)) graphRequests += 1;
    });

    await page.goto('/knowledge-graph/explore');
    await expect.poll(() => graphRequests).toBeGreaterThan(0);
    const url = page.url();
    await page.getByRole('button', { name: /AI 상태/ }).click();
    const input = page.getByPlaceholder('메시지를 입력하세요...');
    await input.fill(QUESTION);
    await input.press('Enter');

    // 끊김 — 도구는 아직 도는 것으로 보이고 중단할 수 있다
    const card = page.getByTestId('run-follow-card');
    await expect(card).toContainText('연결이 끊겼습니다');
    await expect(card).toContainText('작업은 서버에서 계속되고 있습니다. 끝나면 결과가 여기에 나옵니다.');
    await expect(page.getByTestId('tool-call')).toContainText('실행 중...');

    // 취소가 닿지 못하면 안내한다 — 안내가 「중단」을 덮지 않아 바로 다시 누를 수 있다
    let cancels = 0;
    await page.route(
      (url) => url.pathname === `/api/v1/ai/chat/${SESSION_ID}/cancel`,
      (route) => {
        cancels += 1;
        return route.fulfill({ status: 502, json: {} });
      },
    );
    const stop = page.getByRole('button', { name: /중단/ });
    await stop.click();
    const notice = page.locator('[data-sonner-toast]', { hasText: '연결되지 않아 작업을 중단하지 못했습니다.' });
    await notice.hover(); // 올라오는 움직임이 멈출 때까지 기다린다. 마우스가 위에 있는 동안은 사라지지 않는다
    const [noticeBox, stopBox] = [await notice.boundingBox(), await stop.boundingBox()];
    const apart =
      noticeBox!.y + noticeBox!.height <= stopBox!.y ||
      stopBox!.y + stopBox!.height <= noticeBox!.y ||
      noticeBox!.x + noticeBox!.width <= stopBox!.x ||
      stopBox!.x + stopBox!.width <= noticeBox!.x;
    expect(apart).toBe(true);
    await stop.click();
    await expect.poll(() => cancels).toBe(2);
    await expect(card).toBeVisible();

    // 서버 작업이 끝난다 — 다음 조회(5초)에 기록으로 바뀌고 그래프를 한 번 다시 읽는다
    const before = graphRequests;
    status = 'succeeded';
    // 상태 칩도 마지막 답변을 보이므로 패널 안에서 찾는다
    await expect(page.getByTestId('ai-side-panel').getByText('적재를 마쳤습니다.')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('tool-call')).toContainText('✓ 완료');
    await expect(card).toHaveCount(0);
    await expect.poll(() => graphRequests).toBe(before + 1);
    expect(page.url()).toBe(url);

    // 새로 고침 뒤 그 대화를 열면, 서버 작업이 도는 동안은 이어 본다
    status = 'running';
    await page.reload();
    await page.getByRole('button', { name: /AI 상태/ }).click();
    await page.getByRole('button', { name: /대화 선택/ }).click();
    await page.getByRole('dialog', { name: '대화 선택' }).getByRole('button', { name: new RegExp(QUESTION) }).first().click();
    await expect(page.getByTestId('run-follow-card')).toContainText('작업이 계속되고 있습니다');
  },
);
