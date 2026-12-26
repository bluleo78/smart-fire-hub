/**
 * MessageBubble 컴포넌트 커버리지 확장 E2E 테스트
 *
 * 커버 대상 경로:
 * - AttachmentPreview: IMAGE(previewUrl 있음), IMAGE(previewUrl 없음), 파일(IMAGE 아님)
 * - AssistantContent: contentBlocks 없는 경로(history), tool_use → canvas native mode placeholder
 * - ToolCallDisplay: hasResult=false(실행 중), hasResult=true(완료), resultSummary 포맷별
 * - MessageBubble: system role, user + attachment, timestamp 렌더링
 * - ReportModal: 리포트 보기 모달 열기 / 마크다운 폴백 / 빈 상태
 */

import type { Page } from '@playwright/test';

import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { measureTextContrast } from '../../fixtures/contrast';
import { markReusedPageDirty } from '../../fixtures/reuse-app';

/** SSE 이벤트 직렬화 */
function sseEvent(data: Record<string, unknown>): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

/** AI 세션 API 모킹 */
async function mockAiSessions(page: Page, sessionId: string) {
  await page.route(
    (url) => url.pathname === '/api/v1/ai/sessions',
    (route) => {
      if (route.request().method() === 'GET') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify([]),
        });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 1,
          sessionId,
          title: null,
          createdAt: '2026-04-12T00:00:00Z',
          updatedAt: '2026-04-12T00:00:00Z',
        }),
      });
    },
  );
}

/** AI 패널 열기 헬퍼 */
async function openChatPanel(page: Page) {
  await page.goto('/', { waitUntil: 'commit' });
  await page.getByText('AI 어시스턴트').first().click();
  await page.getByPlaceholder('메시지를 입력하세요...').waitFor({ state: 'visible', timeout: 5000 });
}

/** html 의 테마 클래스를 바꾸고 색 전환이 끝나기를 기다린다 — MB-18·MB-19 공용 */
async function applyTheme(page: Page, mode: string, color: string) {
  await page.evaluate(
    async ({ mode, color }) => {
      // useThemeColor·next-themes 와 같은 클래스
      const root = document.documentElement;
      root.classList.remove('light', 'dark', 'theme-indigo', 'theme-ocean', 'theme-sunset');
      root.classList.add(mode, `theme-${color}`);
      // 전환 중에 재면 옛 값을 재므로 끝나는 애니메이션(색·투명도)이 모두 끝나기를 기다린다
      const finite = document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity);
      await Promise.all(finite.map((a) => a.finished.catch(() => undefined)));
    },
    { mode, color },
  );
}

/** 파일(report.csv)을 첨부해 메시지를 보내고 AI 답변까지 기다린다 — MB-01·MB-18 공용 */
async function sendMessageWithAttachment(page: Page, sessionId: string) {
  await mockAiSessions(page, sessionId);

  // 파일 업로드 API 모킹 — uploadFiles 응답
  await mockApi(page, 'POST', '/api/v1/files', [
    {
      id: 42,
      originalName: 'report.csv',
      mimeType: 'text/csv',
      fileSize: 2048,
      fileCategory: 'DATA',
    },
  ]);

  // SSE chat 응답 모킹
  await page.route(
    (url) => url.pathname === '/api/v1/ai/chat',
    async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      await route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
        body: [
          sseEvent({ type: 'init', sessionId }),
          sseEvent({ type: 'text', content: 'CSV 파일을 확인했습니다.' }),
          sseEvent({ type: 'done', inputTokens: 50 }),
        ].join(''),
      });
    },
  );

  await openChatPanel(page);

  // 파일 첨부
  const fileInput = page.locator('input[type="file"]');
  await fileInput.setInputFiles({
    name: 'report.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('col1,col2\n1,2\n3,4'),
  });

  // 파일 이름이 pending 상태로 표시된다
  await expect(page.getByText('report.csv').first()).toBeVisible({ timeout: 5000 });

  // 메시지 전송
  const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
  await chatInput.fill('이 파일 분석해줘');
  await chatInput.press('Enter');

  // AI 응답이 오면 파일 업로드가 처리됨
  await expect(page.getByText('CSV 파일을 확인했습니다.').first()).toBeVisible({ timeout: 15_000 });
}

test.describe('MessageBubble — 사용자 메시지 attachments', () => {
  /**
   * MB-01: 파일 첨부 후 전송 → user 메시지 버블에 첨부 파일 이름이 표시된다
   * AttachmentPreview: category !== 'IMAGE' 경로 (FileIcon + name + fileSize)
   * useAIChat.sendMessage: files 있을 때 uploadFiles 호출 경로
   */
  test('MB-01: 파일 첨부 전송 → 사용자 메시지에 파일명이 표시된다', async ({ authenticatedPage: page }) => {
    await sendMessageWithAttachment(page, 'mb-01-session');

    // 입력창의 대기 첨부가 아니라 보낸 말풍선 안에 파일명이 남는지 본다
    const fileName = page.locator('.bg-primary').getByText('report.csv');
    await expect(fileName).toBeVisible();
    // 긴 이름은 말줄임되므로 마우스를 올려 전체 이름을 볼 수 있어야 한다(WD-2083)
    await expect(fileName).toHaveAttribute('title', 'report.csv');
  });

  /**
   * MB-18 (WD-2083): 내 말풍선(bg-primary) 위의 12px 글자(시각·파일 크기)를 흐리게 두면 테마에 따라 4.5:1 에 못 미친다.
   * AI 답변의 시각은 bg-muted 위라 지금의 옅은 모양을 유지해야 한다.
   */
  test(
    'MB-18 (WD-2083): 내 말풍선의 시각·첨부 파일 크기가 여섯 테마에서 배경 대비 4.5:1 이상이다',
    { tag: '@layout' },
    async ({ authenticatedPage: page }) => {
      // evaluate 로 html 의 테마 클래스를 바꾸므로 이어 쓰던 문서를 쓰지 않는다
      markReusedPageDirty(page);
      await sendMessageWithAttachment(page, 'mb-18-session');

      const TIME = '^(오전|오후) \\d{1,2}:\\d{2}$';
      const SIZE = '^[\\d.]+(B|KB|MB)$';
      for (const mode of ['light', 'dark']) {
        for (const color of ['indigo', 'ocean', 'sunset']) {
          await applyTheme(page, mode, color);
          // 선택자에 아무것도 안 잡히면 빈 배열로 거짓 통과하므로 개수를 먼저 확인한다
          const time = await measureTextContrast(page, '.bg-primary p', TIME);
          expect(time).toHaveLength(1);
          expect.soft(time[0], `${color}-${mode} 시각`).toBeGreaterThanOrEqual(4.5);
          const size = await measureTextContrast(page, '.bg-primary span', SIZE);
          expect(size).toHaveLength(1);
          expect.soft(size[0], `${color}-${mode} 파일 크기`).toBeGreaterThanOrEqual(4.5);
        }
      }
      // AI 답변의 시각은 그대로 옅다
      const aiTime = page.locator('[data-ai-answer] p').filter({ hasText: new RegExp(TIME) });
      await expect(aiTime).toHaveCSS('opacity', '0.7');
    },
  );
});

test.describe('MessageBubble — ToolCallDisplay 결과 포맷', () => {
  /**
   * MB-02: tool_use → tool_result(affectedRows) → "N건 처리" 결과 표시
   * formatToolResult: affectedRows 경로
   */
  test('MB-02: affectedRows 결과 → "N건 처리" 표시', async ({ authenticatedPage: page }) => {
    await mockAiSessions(page, 'mb-02-session');

    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: [
            sseEvent({ type: 'init', sessionId: 'mb-02-session' }),
            sseEvent({ type: 'tool_use', toolName: 'mcp__firehub__delete_rows', input: { datasetId: 1, rowIds: [10, 20, 30] } }),
            sseEvent({ type: 'tool_result', toolName: 'mcp__firehub__delete_rows', result: JSON.stringify({ affectedRows: 3 }) }),
            sseEvent({ type: 'text', content: '3건이 삭제되었습니다.' }),
            sseEvent({ type: 'done', inputTokens: 80 }),
          ].join(''),
        });
      },
    );

    await openChatPanel(page);
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.fill('데이터 삭제');
    await chatInput.press('Enter');

    // ToolCallDisplay: label='데이터 삭제', result 있음 → "N건 처리" or "✓ 완료"
    await expect(page.getByText('데이터 삭제').first()).toBeVisible({ timeout: 10_000 });
    // formatToolResult: affectedRows → "3건 처리"
    await expect(page.getByText('3건 처리').first()).toBeVisible({ timeout: 10_000 });
  });

  /**
   * MB-03: tool_use → tool_result(rows 배열) → "N건 조회" 결과 표시
   * formatToolResult: rows Array 경로
   */
  test('MB-03: rows 배열 결과 → "N건 조회" 표시', async ({ authenticatedPage: page }) => {
    await mockAiSessions(page, 'mb-03-session');

    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: [
            sseEvent({ type: 'init', sessionId: 'mb-03-session' }),
            sseEvent({ type: 'tool_use', toolName: 'mcp__firehub__query_dataset_data', input: { datasetId: 5 } }),
            sseEvent({ type: 'tool_result', toolName: 'mcp__firehub__query_dataset_data', result: JSON.stringify({ rows: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }] }) }),
            sseEvent({ type: 'text', content: '5건의 데이터가 조회되었습니다.' }),
            sseEvent({ type: 'done', inputTokens: 60 }),
          ].join(''),
        });
      },
    );

    await openChatPanel(page);
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.fill('데이터 조회');
    await chatInput.press('Enter');

    // '데이터 조회' 라벨이 나타나야 한다
    await expect(page.getByText('데이터 조회').first()).toBeVisible({ timeout: 10_000 });
    // formatToolResult: rows.length → "5건 조회"
    await expect(page.getByText('5건 조회').first()).toBeVisible({ timeout: 10_000 });
  });

  /**
   * MB-04: tool_use → tool_result(insertedCount) → "N건 추가" 결과 표시
   * formatToolResult: insertedCount 경로
   */
  test('MB-04: insertedCount 결과 → "N건 추가" 표시', async ({ authenticatedPage: page }) => {
    await mockAiSessions(page, 'mb-04-session');

    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: [
            sseEvent({ type: 'init', sessionId: 'mb-04-session' }),
            sseEvent({ type: 'tool_use', toolName: 'mcp__firehub__add_rows', input: { datasetId: 1, rows: [{ name: 'test' }] } }),
            sseEvent({ type: 'tool_result', toolName: 'mcp__firehub__add_rows', result: JSON.stringify({ insertedCount: 7 }) }),
            sseEvent({ type: 'text', content: '7건의 데이터가 추가되었습니다.' }),
            sseEvent({ type: 'done', inputTokens: 70 }),
          ].join(''),
        });
      },
    );

    await openChatPanel(page);
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.fill('데이터 일괄 추가');
    await chatInput.press('Enter');

    await expect(page.getByText('데이터 일괄 추가').first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('7건 추가').first()).toBeVisible({ timeout: 10_000 });
  });

  /**
   * MB-05: tool_use → tool_result(rowCount) → "N건" 결과 표시
   * formatToolResult: rowCount 경로
   */
  test('MB-05: rowCount 결과 → "N건" 표시', async ({ authenticatedPage: page }) => {
    await mockAiSessions(page, 'mb-05-session');

    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: [
            sseEvent({ type: 'init', sessionId: 'mb-05-session' }),
            sseEvent({ type: 'tool_use', toolName: 'mcp__firehub__execute_sql_query', input: { datasetId: 1, sql: 'SELECT * FROM t' } }),
            sseEvent({ type: 'tool_result', toolName: 'mcp__firehub__execute_sql_query', result: JSON.stringify({ rowCount: 42 }) }),
            sseEvent({ type: 'text', content: 'SQL 쿼리가 실행되었습니다.' }),
            sseEvent({ type: 'done', inputTokens: 55 }),
          ].join(''),
        });
      },
    );

    await openChatPanel(page);
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.fill('SQL 실행');
    await chatInput.press('Enter');

    await expect(page.getByText('SQL 쿼리 실행').first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('42건').first()).toBeVisible({ timeout: 10_000 });
  });

  /**
   * MB-06: tool_use → tool_result(deletedCount) → "N건 삭제" 결과 표시
   * formatToolResult: deletedCount 경로
   */
  test('MB-06: deletedCount 결과 → "N건 삭제" 표시', async ({ authenticatedPage: page }) => {
    await mockAiSessions(page, 'mb-06-session');

    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: [
            sseEvent({ type: 'init', sessionId: 'mb-06-session' }),
            sseEvent({ type: 'tool_use', toolName: 'mcp__firehub__truncate_dataset', input: { datasetId: 1 } }),
            sseEvent({ type: 'tool_result', toolName: 'mcp__firehub__truncate_dataset', result: JSON.stringify({ deletedCount: 100 }) }),
            sseEvent({ type: 'text', content: '전체 데이터가 삭제되었습니다.' }),
            sseEvent({ type: 'done', inputTokens: 45 }),
          ].join(''),
        });
      },
    );

    await openChatPanel(page);
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.fill('전체 삭제');
    await chatInput.press('Enter');

    await expect(page.getByText('전체 데이터 삭제').first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('100건 삭제').first()).toBeVisible({ timeout: 10_000 });
  });
});

test.describe('MessageBubble — 알 수 없는 tool + Claude Code tools', () => {
  /**
   * MB-07: 알 수 없는 toolName → fallback label이 표시된다
   * getToolDisplay: TOOL_LABELS에 없는 이름 → { label: cleanName, icon: '🔧' }
   */
  test('MB-07: 알 수 없는 tool → cleanName이 라벨로 표시된다', async ({ authenticatedPage: page }) => {
    await mockAiSessions(page, 'mb-07-session');

    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: [
            sseEvent({ type: 'init', sessionId: 'mb-07-session' }),
            sseEvent({ type: 'tool_use', toolName: 'mcp__firehub__some_unknown_tool', input: {} }),
            sseEvent({ type: 'tool_result', toolName: 'mcp__firehub__some_unknown_tool', result: JSON.stringify({}) }),
            sseEvent({ type: 'text', content: '완료되었습니다.' }),
            sseEvent({ type: 'done', inputTokens: 30 }),
          ].join(''),
        });
      },
    );

    await openChatPanel(page);
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.fill('알 수 없는 도구 실행');
    await chatInput.press('Enter');

    // cleanName = 'some_unknown_tool' → fallback label
    await expect(page.getByText('some_unknown_tool').first()).toBeVisible({ timeout: 10_000 });
  });

  /**
   * MB-08: Claude Code 도구(Bash) 실행 → formatToolDetail의 command 경로
   * formatToolDetail: input.command 경로
   */
  test('MB-08: Bash 도구 → command 내용이 detail로 표시된다', async ({ authenticatedPage: page }) => {
    await mockAiSessions(page, 'mb-08-session');

    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: [
            sseEvent({ type: 'init', sessionId: 'mb-08-session' }),
            sseEvent({ type: 'tool_use', toolName: 'Bash', input: { command: 'ls -la /tmp', description: '파일 목록 확인' } }),
            sseEvent({ type: 'tool_result', toolName: 'Bash', result: JSON.stringify({ output: 'total 0' }) }),
            sseEvent({ type: 'text', content: '명령어가 실행되었습니다.' }),
            sseEvent({ type: 'done', inputTokens: 40 }),
          ].join(''),
        });
      },
    );

    await openChatPanel(page);
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.fill('명령어 실행해');
    await chatInput.press('Enter');

    // '명령어 실행' 라벨이 표시된다 (TOOL_LABELS['Bash'] = '명령어 실행')
    await expect(page.getByText('명령어 실행').first()).toBeVisible({ timeout: 10_000 });
  });
});

test.describe('MessageBubble — navigate_to tool (navigate 경로)', () => {
  /**
   * MB-09: navigate_to tool → '페이지 이동' 라벨 표시
   * TOOL_LABELS['navigate_to'], formatToolDetail: input.prompt 경로
   */
  test('MB-09: navigate_to tool → 페이지 이동 라벨 표시', async ({ authenticatedPage: page }) => {
    // 「페이지 이동」 은 지연 위젯(NavigateToWidget) 청크가 오는 동안의 Suspense 자리표시(WidgetSkeleton) 라벨이다 — 문서가 그 청크를
    // 이미 받아 두었으면 자리표시 없이 위젯이 바로 그려진다. 이어 쓰는 문서는 앞 테스트(같은 테스트의 반복 포함)가 받은 청크를 모듈
    // 캐시에 들고 있어 되돌릴 수 없으므로 새 문서에서 연다(WD-1431).
    markReusedPageDirty(page);
    await mockAiSessions(page, 'mb-09-session');

    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: [
            sseEvent({ type: 'init', sessionId: 'mb-09-session' }),
            sseEvent({ type: 'tool_use', toolName: 'navigate_to', input: { path: '/data/datasets', prompt: '데이터셋 목록으로 이동' } }),
            sseEvent({ type: 'tool_result', toolName: 'navigate_to', result: JSON.stringify({ success: true }) }),
            sseEvent({ type: 'text', content: '데이터셋 목록 페이지로 이동했습니다.' }),
            sseEvent({ type: 'done', inputTokens: 35 }),
          ].join(''),
        });
      },
    );

    await openChatPanel(page);
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.fill('데이터셋 목록으로 이동해줘');
    await chatInput.press('Enter');

    await expect(page.getByText('페이지 이동').first()).toBeVisible({ timeout: 10_000 });
  });
});

test.describe('MessageBubble — result 없는 tool call 완료 상태 (#3)', () => {
  /**
   * MB-10: 스트리밍 완료 후 result가 없는 tool call은 "실행 중..."이 아닌 "✓ 완료"를 표시한다.
   * 이슈 #3: list_datasets / 서브에이전트 래퍼처럼 SSE에서 tool_result를 전송하지 않는 도구가
   * 스트리밍 종료 후에도 "실행 중..." pulsing 상태로 고착되는 버그 수정 검증.
   */
  test('MB-10: result 없는 tool call — 스트리밍 완료 후 "✓ 완료" 표시', async ({ authenticatedPage: page }) => {
    await mockAiSessions(page, 'mb-10-session');

    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: [
            sseEvent({ type: 'init', sessionId: 'mb-10-session' }),
            // tool_use만 있고 tool_result 없음 — 서브에이전트/list_datasets 패턴
            sseEvent({ type: 'tool_use', toolName: 'mcp__firehub__list_datasets', input: {} }),
            sseEvent({ type: 'text', content: '데이터셋 목록을 확인했습니다.' }),
            sseEvent({ type: 'done', inputTokens: 30 }),
          ].join(''),
        });
      },
    );

    await openChatPanel(page);
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.fill('데이터셋 목록 보여줘');
    await chatInput.press('Enter');

    // 응답 텍스트가 도착하면 스트리밍이 완료된 것
    await expect(page.getByText('데이터셋 목록을 확인했습니다.').first()).toBeVisible({ timeout: 10_000 });

    // 스트리밍 완료 후 result 없는 tool call은 "✓ 완료"를 표시해야 한다
    await expect(page.getByText('✓ 완료').first()).toBeVisible({ timeout: 5_000 });
    // "실행 중..." 이 남아있으면 안 된다
    await expect(page.getByText('실행 중...').first()).not.toBeVisible();
  });
});

test.describe('MessageBubble — 코드블록 언어 레이블 및 복사 버튼 (#10)', () => {
  /**
   * MB-11: Python 코드블록 응답 → 언어 레이블과 복사 버튼이 표시된다
   * 이슈 #10: SyntaxHighlighter에 언어 레이블과 복사 버튼 래퍼가 없어
   * 사용자가 코드를 복사하려면 드래그 선택해야 했던 버그 수정 검증
   */
  test('MB-11: 코드블록 응답 → 언어 레이블과 복사 버튼이 표시된다', async ({ authenticatedPage: page }) => {
    await mockAiSessions(page, 'mb-11-session');

    // Python 코드블록이 포함된 SSE 응답 모킹
    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: [
            sseEvent({ type: 'init', sessionId: 'mb-11-session' }),
            sseEvent({ type: 'text', content: '다음은 Python Hello World 코드입니다:\n\n```python\nprint("Hello, World!")\n```\n' }),
            sseEvent({ type: 'done', inputTokens: 30 }),
          ].join(''),
        });
      },
    );

    await openChatPanel(page);
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.fill('파이썬으로 Hello World 코드를 보여주세요');
    await chatInput.press('Enter');

    // AI 응답 대기
    await expect(page.getByText('다음은 Python Hello World 코드입니다').first()).toBeVisible({ timeout: 10_000 });

    // 언어 레이블 'python'이 표시된다
    await expect(page.getByText('python').first()).toBeVisible({ timeout: 5_000 });

    // 복사 버튼이 표시된다
    await expect(page.getByRole('button', { name: '코드 복사' }).first()).toBeVisible({ timeout: 5_000 });
  });

  /**
   * MB-12: 복사 버튼 클릭 → 클립보드에 코드가 복사되고 '복사됨' 상태로 전환된다
   * clipboard permission 없이는 navigator.clipboard.writeText가 실패하므로
   * grantPermissions로 clipboard-write 권한을 부여한다
   */
  test('MB-12: 복사 버튼 클릭 → 클립보드에 코드가 저장된다', async ({ authenticatedPage: page }) => {
    // 클립보드 권한 부여 — headless Chromium에서 clipboard-write가 기본 차단됨
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);

    await mockAiSessions(page, 'mb-12-session');

    const expectedCode = 'print("Hello, World!")';

    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: [
            sseEvent({ type: 'init', sessionId: 'mb-12-session' }),
            sseEvent({ type: 'text', content: `코드입니다:\n\n\`\`\`python\n${expectedCode}\n\`\`\`\n` }),
            sseEvent({ type: 'done', inputTokens: 25 }),
          ].join(''),
        });
      },
    );

    await openChatPanel(page);
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.fill('Hello World 코드');
    await chatInput.press('Enter');

    // 복사 버튼 대기 후 클릭
    const copyButton = page.getByRole('button', { name: '코드 복사' }).first();
    await copyButton.waitFor({ state: 'visible', timeout: 10_000 });
    await copyButton.click();

    // 복사 완료 후 '복사됨' 상태로 전환된다
    await expect(page.getByText('복사됨').first()).toBeVisible({ timeout: 3_000 });

    // 클립보드에 올바른 코드가 저장된다 (trailing newline 없음)
    const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboardText).toBe(expectedCode);
  });

  /**
   * MB-19 (WD-2083): 복사 직후의 「복사됨」도 12px 글자라 4.5:1 이상이어야 한다.
   * 누른 직후라 마우스가 올라가 있으므로 hover 배경까지 얹힌 실제 상태로 잰다.
   */
  test(
    'MB-19 (WD-2083): 코드·메시지 복사 뒤 「복사됨」이 여섯 테마에서 배경 대비 4.5:1 이상이다',
    { tag: '@layout' },
    async ({ authenticatedPage: page }) => {
      // html 의 테마 클래스와 시계를 바꾸므로 이어 쓰던 문서를 쓰지 않는다
      markReusedPageDirty(page);
      await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
      await mockAiSessions(page, 'mb-19-session');
      await page.route(
        (url) => url.pathname === '/api/v1/ai/chat',
        async (route) => {
          if (route.request().method() !== 'POST') return route.fallback();
          await route.fulfill({
            status: 200,
            headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
            body: [
              sseEvent({ type: 'init', sessionId: 'mb-19-session' }),
              sseEvent({ type: 'text', content: '코드입니다:\n\n```python\nprint(1)\n```\n' }),
              sseEvent({ type: 'done', inputTokens: 10 }),
            ].join(''),
          });
        },
      );
      await openChatPanel(page);
      const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
      await chatInput.fill('코드 보여줘');
      await chatInput.press('Enter');
      await expect(page.getByRole('button', { name: '메시지 복사' })).toBeAttached({ timeout: 10_000 });

      // 「복사됨」은 2초 뒤 「복사」로 돌아간다 — 여섯 테마를 재는 동안 그대로 두려고 시계를 멈춘다
      await page.clock.install();
      await page.clock.pauseAt(Date.now() + 60_000);
      for (const name of ['코드 복사', '메시지 복사']) {
        const button = page.getByRole('button', { name });
        await button.click();
        await expect(button.getByText('복사됨')).toBeVisible();
        for (const mode of ['light', 'dark']) {
          for (const color of ['indigo', 'ocean', 'sunset']) {
            await applyTheme(page, mode, color);
            const copied = await measureTextContrast(page, `button[aria-label="${name}"] span`, '^복사됨$');
            expect(copied).toHaveLength(1);
            expect.soft(copied[0], `${color}-${mode} ${name}`).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    },
  );

  /**
   * MB-13: SQL 코드블록 → 'sql' 언어 레이블이 표시된다
   * 여러 언어 지원 확인
   */
  test('MB-13: SQL 코드블록 → sql 언어 레이블이 표시된다', async ({ authenticatedPage: page }) => {
    await mockAiSessions(page, 'mb-13-session');

    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: [
            sseEvent({ type: 'init', sessionId: 'mb-13-session' }),
            sseEvent({ type: 'text', content: 'SQL 쿼리입니다:\n\n```sql\nSELECT * FROM users;\n```\n' }),
            sseEvent({ type: 'done', inputTokens: 20 }),
          ].join(''),
        });
      },
    );

    await openChatPanel(page);
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.fill('SQL 쿼리 예시');
    await chatInput.press('Enter');

    // 응답 대기
    await expect(page.getByText('SQL 쿼리입니다').first()).toBeVisible({ timeout: 10_000 });

    // sql 언어 레이블이 표시된다
    await expect(page.getByText('sql').first()).toBeVisible({ timeout: 5_000 });
  });
});

test.describe('ToolCallDisplay — isError 실패 표시', () => {
  /**
   * MB-13: tool_result에 isError: true가 있으면 "✗ 실패" 표시
   * 회귀 방지: MCP 도구 호출 실패 시 "✓ 완료"가 아닌 "✗ 실패"로 사용자에게 알린다 (refs #206)
   */
  test('MB-13: isError:true tool_result → "✗ 실패" 표시', async ({ authenticatedPage: page }) => {
    await mockAiSessions(page, 'mb-13-session');

    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        // safeTool()이 403 에러를 받아 isError: true를 반환하는 시나리오 모킹
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: [
            sseEvent({ type: 'init', sessionId: 'mb-13-session' }),
            sseEvent({ type: 'tool_use', toolName: 'mcp__firehub__list_datasets', input: {} }),
            sseEvent({
              type: 'tool_result',
              toolName: 'mcp__firehub__list_datasets',
              result: 'Error: API 요청 실패: 403 Forbidden',
              isError: true,
            }),
            sseEvent({ type: 'text', content: '데이터셋 조회 중 오류가 발생했습니다.' }),
            sseEvent({ type: 'done', inputTokens: 50 }),
          ].join(''),
        });
      },
    );

    await openChatPanel(page);
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.fill('데이터셋 목록 조회');
    await chatInput.press('Enter');

    // 도구 이름이 표시된다
    await expect(page.getByText('데이터셋 목록').first()).toBeVisible({ timeout: 10_000 });
    // isError: true → "✗ 실패" 표시 (기존 "✓ 완료" 대신)
    await expect(page.getByText('✗ 실패').first()).toBeVisible({ timeout: 10_000 });
    // "✓ 완료"가 보이지 않아야 한다
    await expect(page.getByText('✓ 완료')).not.toBeVisible();
  });

  /**
   * MB-14: tool_result에 isError 없거나 false이면 "✓ 완료" 표시 (정상 경로 회귀 방지)
   */
  test('MB-14: isError 없는 tool_result → "✓ 완료" 표시 (정상 경로)', async ({ authenticatedPage: page }) => {
    await mockAiSessions(page, 'mb-14-session');

    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: [
            sseEvent({ type: 'init', sessionId: 'mb-14-session' }),
            sseEvent({ type: 'tool_use', toolName: 'mcp__firehub__list_datasets', input: {} }),
            sseEvent({
              type: 'tool_result',
              toolName: 'mcp__firehub__list_datasets',
              result: JSON.stringify([{ id: 1, name: 'test' }]),
              // isError 없음 (정상 성공)
            }),
            sseEvent({ type: 'text', content: '데이터셋 1건이 조회되었습니다.' }),
            sseEvent({ type: 'done', inputTokens: 50 }),
          ].join(''),
        });
      },
    );

    await openChatPanel(page);
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.fill('데이터셋 목록');
    await chatInput.press('Enter');

    // 도구 이름이 표시된다
    await expect(page.getByText('데이터셋 목록').first()).toBeVisible({ timeout: 10_000 });
    // isError 없음 → "✓ 완료" 또는 결과 요약 표시
    await expect(page.getByText('✓ 완료').or(page.getByText('1건 조회')).first()).toBeVisible({ timeout: 10_000 });
    // "✗ 실패"가 보이지 않아야 한다
    await expect(page.getByText('✗ 실패')).not.toBeVisible();
  });

  /**
   * MB-15 (#202): 데이터셋 ID가 포함된 tool_use 표시 시 ID(`#7`) 대신 데이터셋 이름을 노출.
   * useDataset(id)로 캐시/API 조회한 결과를 detail 영역에 표시한다. API 응답이 도착할 때까지는
   * fallback `#id`가 잠시 보일 수 있어, 최종적으로 이름이 표시되는지만 검증한다.
   */
  test('MB-15 (#202): datasetId 포함 tool_use → "#id" 대신 데이터셋 이름 표시', async ({ authenticatedPage: page }) => {
    await mockAiSessions(page, 'mb-15-session');

    // useDataset(7) 응답 — 사람이 읽는 데이터셋 이름.
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/7',
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            id: 7,
            name: '2024년 화재 통계',
            tableName: 'fire_stats_2024',
            description: null,
            category: null,
            storageType: 'TABLE',
            originType: 'SOURCE',
            createdBy: 'tester',
            columns: [],
            rowCount: 0,
            createdAt: '2026-04-12T00:00:00Z',
            updatedAt: null,
            updatedBy: null,
            isFavorite: false,
            tags: [],
            status: 'NONE',
            statusNote: null,
            statusUpdatedBy: null,
            statusUpdatedAt: null,
            linkedPipelines: [],
          }),
        }),
    );

    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: [
            sseEvent({ type: 'init', sessionId: 'mb-15-session' }),
            sseEvent({
              type: 'tool_use',
              toolName: 'mcp__firehub__execute_sql_query',
              input: { datasetId: 7, sql: 'SELECT * FROM fire_stats_2024' },
            }),
            sseEvent({
              type: 'tool_result',
              toolName: 'mcp__firehub__execute_sql_query',
              result: JSON.stringify({ rowCount: 3 }),
            }),
            sseEvent({ type: 'text', content: '실행 완료.' }),
            sseEvent({ type: 'done', inputTokens: 30 }),
          ].join(''),
        });
      },
    );

    await openChatPanel(page);
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.fill('화재 통계 조회');
    await chatInput.press('Enter');

    // 데이터셋 이름이 detail 영역에 표시되어야 한다 (#id 표기 제거).
    await expect(page.getByText('2024년 화재 통계').first()).toBeVisible({ timeout: 10_000 });
    // 명시적 회귀 가드: 더 이상 '#7' 형태의 ID는 표시되지 않는다.
    await expect(page.getByText(/#7\b/)).not.toBeVisible();
  });
});

test.describe('MessageBubble — 마크다운 링크 클라이언트 사이드 전환 (#470)', () => {
  /**
   * MB-16 (#470): 어시스턴트 응답의 마크다운 내부 링크는 풀 페이지 리로드가 아니라
   * React Router의 SPA 네비게이션으로 전환되어야 한다.
   * 검증 방법: 클릭 전 window에 마커를 심어두고, 클릭 후에도 마커가 남아있으면
   * document가 리로드되지 않았다는(=SPA 전환) 증거가 된다.
   */
  test('MB-16 (#470): 내부 경로 마크다운 링크 클릭 → SPA 전환(풀 리로드 없음)', async ({ authenticatedPage: page }) => {
    await mockAiSessions(page, 'mb-16-session');

    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: [
            sseEvent({ type: 'init', sessionId: 'mb-16-session' }),
            sseEvent({
              type: 'text',
              content: '온톨로지 초안이 생성되었습니다. [지식 모델 화면](/knowledge-graph/model)에서 검토해주세요.',
            }),
            sseEvent({ type: 'done', inputTokens: 10 }),
          ].join(''),
        });
      },
    );

    await openChatPanel(page);
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.fill('온톨로지 초안 알려줘');
    await chatInput.press('Enter');

    const link = page.getByRole('link', { name: '지식 모델 화면' });
    await link.waitFor({ state: 'visible', timeout: 10_000 });

    // 리로드 여부 판별용 마커 — document가 새로 로드되면 사라진다.
    await page.evaluate(() => {
      (window as unknown as { __noReloadMarker__?: boolean }).__noReloadMarker__ = true;
    });

    await link.click();

    // SPA 네비게이션 확인: URL은 이동했지만 window 마커는 유지되어야 한다 (풀 리로드 없음).
    await expect(page).toHaveURL(/\/knowledge-graph\/model(\?.*)?$/);
    const markerSurvived = await page.evaluate(
      () => (window as unknown as { __noReloadMarker__?: boolean }).__noReloadMarker__ === true,
    );
    expect(markerSurvived).toBe(true);
  });

  /**
   * MB-17 (#470): 외부 URL 마크다운 링크는 새 탭(target="_blank")으로 열리도록 렌더링되어야 한다.
   */
  test('MB-17 (#470): 외부 URL 마크다운 링크 → target=_blank로 렌더링', async ({ authenticatedPage: page }) => {
    await mockAiSessions(page, 'mb-17-session');

    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      async (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: [
            sseEvent({ type: 'init', sessionId: 'mb-17-session' }),
            sseEvent({
              type: 'text',
              content: '참고 자료는 [공식 문서](https://example.com/docs)를 확인해주세요.',
            }),
            sseEvent({ type: 'done', inputTokens: 10 }),
          ].join(''),
        });
      },
    );

    await openChatPanel(page);
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.fill('참고 자료 알려줘');
    await chatInput.press('Enter');

    const link = page.getByRole('link', { name: '공식 문서' });
    await link.waitFor({ state: 'visible', timeout: 10_000 });
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noreferrer');
  });
});
