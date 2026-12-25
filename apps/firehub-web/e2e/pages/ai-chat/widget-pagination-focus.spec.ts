/**
 * AI 위젯·캔버스의 이전/다음 페이지 버튼 초점 유지 E2E (WD-2006)
 *
 * 첫·마지막 쪽에 닿는 순간 버튼이 네이티브 disabled 가 되면 그 버튼에 있던 키보드 초점이 body 로 떨어진다.
 * 실제 브라우저에서만 재현되므로(jsdom 은 blur 하지 않는다) 키보드만으로 끝 쪽까지 가며 초점을 확인한다.
 */

import type { Locator, Page } from '@playwright/test';

import type { DataQueryResponse } from '../../../src/types/dataset';
import { createAISession } from '../../factories/ai-session.factory';
import { createDatasetDetail } from '../../factories/dataset.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { holdRequests } from '../../fixtures/hold-api';

const SESSION_ID = 'widget-pagination-session-1';

/** SSE 이벤트 직렬화 — "data: {json}\n\n" 형태로 변환 */
function sseEvent(data: Record<string, unknown>): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

/** 도구 호출 하나의 tool_use + tool_result 이벤트. */
function toolEvents(toolName: string, input: Record<string, unknown>): string[] {
  return [
    sseEvent({ type: 'tool_use', toolName, input, status: 'started' }),
    sseEvent({ type: 'tool_result', toolName, result: JSON.stringify({ displayed: true }), status: 'completed' }),
  ];
}

/** AI 세션·채팅 SSE 모킹 — 어떤 질문이든 주어진 도구 호출들로 답한다. */
async function mockAi(page: Page, tools: string[]) {
  await page.route(
    (url) => url.pathname === '/api/v1/ai/sessions',
    (route) => {
      const session = createAISession({ sessionId: SESSION_ID });
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(route.request().method() === 'GET' ? [] : session),
      });
    },
  );
  const events = [
    sseEvent({ type: 'init', sessionId: SESSION_ID }),
    ...tools,
    sseEvent({ type: 'done', inputTokens: 120 }),
  ];
  await page.route(
    (url) => url.pathname === '/api/v1/ai/chat',
    async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      await route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' },
        body: events.join(''),
      });
    },
  );
  await mockApi(page, 'POST', '/api/v1/analytics/queries/export-check', { exportAllowed: false });
}

/** 사이드 패널을 열고 메시지를 보낸다. 위젯이 그려질 패널을 돌려준다. */
async function askInSidePanel(page: Page): Promise<Locator> {
  await page.goto('/', { waitUntil: 'commit' });
  await page.getByText('AI 어시스턴트').first().click();
  const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
  await chatInput.waitFor({ state: 'visible' });
  await chatInput.fill('보여줘');
  await chatInput.press('Enter');
  return page.getByTestId('ai-side-panel');
}

/** 초점이 있는 버튼에서 Enter — locator.press 와 달리 초점을 다시 주지 않아 초점 유실이 드러난다. */
async function pressEnterOn(page: Page, button: Locator) {
  await expect(button).toBeFocused();
  await page.keyboard.press('Enter');
}

/**
 * 키보드만으로 끝 쪽까지 간 뒤 초점이 버튼에 남고, 더 눌러도 쪽이 그대로인지 확인한다.
 * `states` 는 출발 쪽 다음부터 끝 쪽까지 Enter 마다 보여야 하는 것을 기다리는 함수들이다.
 */
async function walkToEnd(page: Page, button: Locator, states: Array<() => Promise<void>>) {
  await button.focus();
  for (const reached of states) {
    await pressEnterOn(page, button);
    await reached();
  }
  // 초점 유실이 이 이슈의 증상이므로 속성보다 초점을 먼저 본다
  await expect(button).toBeFocused();
  await expect(button).toHaveAttribute('aria-disabled', 'true');
  await pressEnterOn(page, button);
  await states[states.length - 1]();
  await expect(button).toBeFocused();
}

test.describe('AI 위젯 이전/다음 페이지 버튼 초점', () => {
  test('표 위젯은 첫·마지막 쪽에서도 초점을 잃지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const rows = Array.from({ length: 120 }, (_, i) => ({ v: `행 ${i + 1}` }));
    await mockAi(page, toolEvents('mcp__firehub__show_table', { title: '결과', sql: 'SELECT v FROM t', columns: ['v'], rows }));
    const panel = await askInSidePanel(page);
    const shows = (range: string) => () => expect(panel.getByText(`120건 중 ${range}건 표시`)).toBeVisible();
    await shows('1–50')();

    await walkToEnd(page, panel.getByRole('button', { name: '다음 페이지' }), [shows('51–100'), shows('101–120')]);
    await walkToEnd(page, panel.getByRole('button', { name: '이전 페이지' }), [shows('51–100'), shows('1–50')]);
  });

  test('데이터셋 위젯은 쪽을 불러오는 동안과 끝 쪽에서도 초점을 잃지 않는다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const datasetId = 77;
    const detail = createDatasetDetail({ id: datasetId, name: '인사_평가_2026', rowCount: 45 });
    await mockAi(page, toolEvents('mcp__firehub__show_dataset', { datasetId }));
    await mockApi(page, 'GET', `/api/v1/datasets/${datasetId}`, detail);
    const requestedPages: number[] = [];
    await page.route(
      (url) => url.pathname === `/api/v1/datasets/${datasetId}/data`,
      async (route) => {
        const pageNo = Number(new URL(route.request().url()).searchParams.get('page') ?? 0);
        requestedPages.push(pageNo);
        const data: DataQueryResponse = {
          columns: detail.columns,
          rows: [{ id: pageNo + 1, name: `${pageNo + 1}쪽 항목` }],
          page: pageNo,
          size: 20,
          totalElements: 45,
          totalPages: 3,
        };
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
      },
    );
    const panel = await askInSidePanel(page);
    const shows = (range: string, pageNo: number) => async () => {
      await expect(panel.getByText(`45건 중 ${range}건 표시`)).toBeVisible();
      await expect(panel.getByRole('cell', { name: `${pageNo}쪽 항목`, exact: true })).toBeVisible();
    };
    await shows('1–20', 1)();

    const next = panel.getByRole('button', { name: '다음 페이지' });
    // 응답을 붙잡아, 불러오는 동안에도 버튼과 초점이 남는지 본다
    const held = await holdRequests(page, `/api/v1/datasets/${datasetId}/data`, 'GET');
    await next.focus();
    await page.keyboard.press('Enter');
    // 응답 전(불러오는 중)에도 초점이 버튼에 남는다
    await expect(panel.getByRole('status').filter({ hasText: '데이터 불러오는 중' })).toBeVisible();
    await expect(next).toBeFocused();
    held.release();
    await shows('21–40', 2)();

    await walkToEnd(page, next, [shows('41–45', 3)]);
    expect(Math.max(...requestedPages)).toBe(2);
    await walkToEnd(page, panel.getByRole('button', { name: '이전 페이지' }), [shows('21–40', 2), shows('1–20', 1)]);
  });

  test('AI 캔버스의 쪽 표시 버튼은 첫·마지막 쪽에서도 초점을 잃지 않는다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const widgets = [1, 2, 3].flatMap((n) =>
      toolEvents('mcp__firehub__show_table', {
        title: `결과 ${n}`,
        sql: 'SELECT v FROM t',
        columns: ['v'],
        rows: [{ v: `값 ${n}` }],
        canvas: { page: 'new', pageLabel: `분석 ${n}`, width: 'full', height: 'full' },
      }),
    );
    await mockAi(page, widgets);
    await page.addInitScript(() => localStorage.setItem('ai-mode', 'native'));
    await page.goto('/', { waitUntil: 'commit' });
    // 캔버스를 여는 버튼이 따로 없어 상태 칩의 빠른 입력으로 연다
    await page.getByRole('button', { name: /^AI 상태/ }).focus();
    await page.keyboard.press('ArrowDown');
    const quickInput = page.getByPlaceholder('AI에게 질문하기...');
    await quickInput.fill('보여줘');
    await quickInput.press('Enter');

    // 쪽 표시 띠는 채팅 입력창에 가려 마우스로 누를 수 없으므로 focus 와 키보드로만 조작한다
    const shows = (n: number) => () => expect(page.getByText(`${n}/3`, { exact: true })).toBeVisible();
    await shows(3)();

    await walkToEnd(page, page.getByRole('button', { name: '이전 페이지' }), [shows(2), shows(1)]);
    await walkToEnd(page, page.getByRole('button', { name: '다음 페이지' }), [shows(2), shows(3)]);
  });
});
