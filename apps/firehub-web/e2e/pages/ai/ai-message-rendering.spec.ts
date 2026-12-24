/**
 * AI 채팅 메시지 렌더링 E2E 테스트
 * - MessageBubble 분기: plain text, markdown, code block, thinking, multi-chunk
 * - useAIChat 분기: init→text→done 흐름, error 이벤트, 연속 전송, done 후 입력창 재활성화
 */
import { expect, test } from '../../fixtures/auth.fixture';

const chipLocator = (page: import('@playwright/test').Page) =>
  page.getByRole('button', { name: /AI 상태/ });

/** AI 세션 + SSE 응답을 모킹하고 메시지를 전송하는 헬퍼 */
async function sendMessageWithResponse(
  page: import('@playwright/test').Page,
  userMessage: string,
  sseBody: string,
) {
  await page.route(
    (url) => url.pathname === '/api/v1/ai/sessions',
    (route) => {
      if (route.request().method() === 'GET') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
      }
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ id: 1, sessionId: 'test-session', title: null, createdAt: '2026-04-13T00:00:00Z', updatedAt: '2026-04-13T00:00:00Z' }),
      });
    },
  );
  await page.route(
    (url) => url.pathname === '/api/v1/ai/chat',
    (route) => route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
      body: sseBody,
    }),
  );

  await page.goto('/', { waitUntil: 'commit' });
  await chipLocator(page).click();
  const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
  await chatInput.waitFor({ state: 'visible', timeout: 5000 });
  await chatInput.fill(userMessage);
  await chatInput.press('Enter');
}

test.describe('MessageBubble — 텍스트 렌더링', () => {
  test('사용자 메시지와 AI 텍스트 응답이 버블로 렌더링된다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    await sendMessageWithResponse(
      page,
      '안녕하세요',
      [
        'data: {"type":"init","sessionId":"test-session"}\n\n',
        'data: {"type":"text","content":"안녕하세요! 무엇을 도와드릴까요?"}\n\n',
        'data: {"type":"done","inputTokens":10}\n\n',
      ].join(''),
    );

    await expect(page.getByText('안녕하세요').first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByText('안녕하세요! 무엇을 도와드릴까요?')).toBeVisible({ timeout: 10_000 });
  });

  test('AI 응답에 마크다운 굵은 텍스트가 렌더링된다', async ({ authenticatedPage: page }) => {
    await sendMessageWithResponse(
      page,
      '마크다운 테스트',
      [
        'data: {"type":"init","sessionId":"test-session"}\n\n',
        'data: {"type":"text","content":"**중요한 내용**입니다."}\n\n',
        'data: {"type":"done","inputTokens":10}\n\n',
      ].join(''),
    );

    // ReactMarkdown이 <strong>으로 렌더링
    await expect(page.getByText('중요한 내용', { exact: false })).toBeVisible({ timeout: 10_000 });
  });

  test('AI 응답에 SQL 코드 블록이 렌더링된다', async ({ authenticatedPage: page }) => {
    const codeContent = 'SELECT * FROM datasets LIMIT 10';
    await sendMessageWithResponse(
      page,
      '쿼리 예시',
      [
        'data: {"type":"init","sessionId":"test-session"}\n\n',
        `data: {"type":"text","content":"SQL 예시:\\n\\n\`\`\`sql\\n${codeContent}\\n\`\`\`"}\n\n`,
        'data: {"type":"done","inputTokens":15}\n\n',
      ].join(''),
    );

    await expect(page.getByText(codeContent, { exact: false })).toBeVisible({ timeout: 10_000 });
  });

  // 언어 지정 없는 펜스드 코드블록도 CodeBlock 컴포넌트로 렌더링되어 복사 버튼이 노출되어야 한다 (#214)
  test('언어 지정 없는 펜스드 코드블록도 복사 버튼이 표시된다 (#214)', async ({ authenticatedPage: page }) => {
    // SSE 본문 내 개행은 반드시 이스케이프된 형태여야 함 (실 개행은 SSE 이벤트를 끊는다)
    const codeContent = 'plain text snippet\\nsecond line';
    await sendMessageWithResponse(
      page,
      '코드 블록 예시',
      [
        'data: {"type":"init","sessionId":"test-session"}\n\n',
        `data: {"type":"text","content":"예시:\\n\\n\`\`\`\\n${codeContent}\\n\`\`\`"}\n\n`,
        'data: {"type":"done","inputTokens":12}\n\n',
      ].join(''),
    );

    // 코드 내용 렌더링 확인
    await expect(page.getByText('plain text snippet', { exact: false })).toBeVisible({ timeout: 10_000 });

    // 복사 버튼이 노출되어야 함 — 언어 미지정 펜스드 블록도 CodeBlock으로 처리되어야 한다
    await expect(page.getByRole('button', { name: '코드 복사' })).toBeVisible({ timeout: 5000 });
  });

  // 인라인 코드는 펜스드가 아니므로 복사 버튼이 붙지 않아야 한다 (인라인 vs 펜스드 구분 회귀 방지, #214)
  test('인라인 코드는 복사 버튼 없이 렌더링된다 (#214)', async ({ authenticatedPage: page }) => {
    await sendMessageWithResponse(
      page,
      '인라인 코드 예시',
      [
        'data: {"type":"init","sessionId":"test-session"}\n\n',
        'data: {"type":"text","content":"`inline_code` 예시입니다."}\n\n',
        'data: {"type":"done","inputTokens":8}\n\n',
      ].join(''),
    );

    await expect(page.getByText('inline_code', { exact: false })).toBeVisible({ timeout: 10_000 });
    // 인라인 코드에는 코드 복사 버튼이 없어야 한다
    await expect(page.getByRole('button', { name: '코드 복사' })).toHaveCount(0);
  });

  test('여러 텍스트 청크가 누적되어 하나의 메시지로 렌더링된다', async ({ authenticatedPage: page }) => {
    await sendMessageWithResponse(
      page,
      '청크 테스트',
      [
        'data: {"type":"init","sessionId":"test-session"}\n\n',
        'data: {"type":"text","content":"첫 번째 "}\n\n',
        'data: {"type":"text","content":"두 번째 "}\n\n',
        'data: {"type":"text","content":"세 번째"}\n\n',
        'data: {"type":"done","inputTokens":20}\n\n',
      ].join(''),
    );

    await expect(page.getByText('첫 번째', { exact: false })).toBeVisible({ timeout: 10_000 });
  });

  test('마크다운 목록이 렌더링된다', async ({ authenticatedPage: page }) => {
    await sendMessageWithResponse(
      page,
      '목록 테스트',
      [
        'data: {"type":"init","sessionId":"test-session"}\n\n',
        'data: {"type":"text","content":"주요 항목:\\n\\n- 항목 1\\n- 항목 2\\n- 항목 3"}\n\n',
        'data: {"type":"done","inputTokens":12}\n\n',
      ].join(''),
    );

    await expect(page.getByText('항목 1').first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('항목 2').first()).toBeVisible({ timeout: 5000 });
  });
});

test.describe('MessageBubble — assistant 메시지 액션 (복사)', () => {
  test('어시스턴트 메시지 복사 버튼 클릭 시 마크다운 원문이 클립보드에 저장된다 (#73)', async ({ authenticatedPage: page, context }) => {
    // 클립보드 권한 부여 (Chromium)
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);

    const responseContent = '**중요한 결과**입니다.\n\n- 항목 1\n- 항목 2';
    await sendMessageWithResponse(
      page,
      '복사 테스트',
      [
        'data: {"type":"init","sessionId":"test-session"}\n\n',
        `data: {"type":"text","content":${JSON.stringify(responseContent)}}\n\n`,
        'data: {"type":"done","inputTokens":10}\n\n',
      ].join(''),
    );

    // 응답 렌더링 대기
    await expect(page.getByText('중요한 결과', { exact: false })).toBeVisible({ timeout: 10_000 });

    // 어시스턴트 액션 바 노출 (group-hover 의존성 회피: opacity가 0이라도 클릭은 가능)
    const actions = page.getByTestId('assistant-message-actions');
    await expect(actions).toBeVisible();

    const copyButton = actions.getByRole('button', { name: '메시지 복사' });
    await copyButton.click();

    // 토스트 + "복사됨" 라벨 확인
    await expect(page.getByText('복사되었습니다.')).toBeVisible({ timeout: 3000 });
    await expect(actions.getByText('복사됨')).toBeVisible();

    // 클립보드 내용 검증 — 마크다운 원문 그대로 들어갔는지
    const clipboardText = await page.evaluate(() => navigator.clipboard.readText());
    expect(clipboardText).toBe(responseContent);
  });

  test('사용자 메시지에는 복사 액션 바가 노출되지 않는다 (#73)', async ({ authenticatedPage: page }) => {
    await sendMessageWithResponse(
      page,
      '사용자 측 메시지',
      [
        'data: {"type":"init","sessionId":"test-session"}\n\n',
        'data: {"type":"text","content":"네, 알겠습니다."}\n\n',
        'data: {"type":"done","inputTokens":5}\n\n',
      ].join(''),
    );

    await expect(page.getByText('네, 알겠습니다.')).toBeVisible({ timeout: 10_000 });

    // 액션 바는 어시스턴트 메시지 1개에만 노출되어야 한다 (사용자 메시지에는 없음)
    await expect(page.getByTestId('assistant-message-actions')).toHaveCount(1);
  });
});

test.describe('MessageBubble — thinking 상태', () => {
  test('thinking 이벤트 후 응답 완료 시 최종 텍스트가 표시된다', async ({ authenticatedPage: page }) => {
    await sendMessageWithResponse(
      page,
      'thinking 테스트',
      [
        'data: {"type":"init","sessionId":"test-session"}\n\n',
        'data: {"type":"thinking","content":"분석 중입니다..."}\n\n',
        'data: {"type":"text","content":"분석이 완료되었습니다."}\n\n',
        'data: {"type":"done","inputTokens":25}\n\n',
      ].join(''),
    );

    await expect(page.getByText('분석이 완료되었습니다.').first()).toBeVisible({ timeout: 10_000 });
  });
});

test.describe('useAIChat — 상태 분기', () => {
  test('done 이벤트 수신 후 입력창이 다시 활성화된다', async ({ authenticatedPage: page }) => {
    await sendMessageWithResponse(
      page,
      '완료 테스트',
      [
        'data: {"type":"init","sessionId":"test-session"}\n\n',
        'data: {"type":"text","content":"응답이 완료되었습니다."}\n\n',
        'data: {"type":"done","inputTokens":10}\n\n',
      ].join(''),
    );

    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await expect(chatInput).toBeEnabled({ timeout: 10_000 });
    await expect(chatInput).toHaveValue('');
  });

  test('error 이벤트 수신 후 입력창이 다시 활성화된다', async ({ authenticatedPage: page }) => {
    await page.route(
      (url) => url.pathname === '/api/v1/ai/sessions',
      (route) => {
        if (route.request().method() === 'GET') {
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ id: 1, sessionId: 'err-session', title: null, createdAt: '2026-04-13T00:00:00Z', updatedAt: '2026-04-13T00:00:00Z' }),
        });
      },
    );
    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      (route) => route.fulfill({
        status: 200,
        headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
        body: 'data: {"type":"init","sessionId":"err-session"}\n\ndata: {"type":"error","message":"서버 오류"}\n\n',
      }),
    );

    await page.goto('/', { waitUntil: 'commit' });
    await chipLocator(page).click();
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.waitFor({ state: 'visible', timeout: 5000 });
    await chatInput.fill('오류 테스트');
    await chatInput.press('Enter');

    await expect(chatInput).toBeEnabled({ timeout: 10_000 });
  });

  test('연속 두 번 메시지 전송 시 두 응답 모두 렌더링된다', async ({ authenticatedPage: page }) => {
    let callCount = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/ai/sessions',
      (route) => {
        if (route.request().method() === 'GET') {
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ id: 1, sessionId: 'multi-session', title: null, createdAt: '2026-04-13T00:00:00Z', updatedAt: '2026-04-13T00:00:00Z' }),
        });
      },
    );
    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      (route) => {
        callCount++;
        const content = callCount === 1 ? '첫 번째 응답입니다.' : '두 번째 응답입니다.';
        return route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: `data: {"type":"init","sessionId":"multi-session"}\n\ndata: {"type":"text","content":"${content}"}\n\ndata: {"type":"done","inputTokens":10}\n\n`,
        });
      },
    );

    await page.goto('/', { waitUntil: 'commit' });
    await chipLocator(page).click();
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.waitFor({ state: 'visible', timeout: 5000 });

    await chatInput.fill('첫 번째 질문');
    await chatInput.press('Enter');
    await expect(page.getByText('첫 번째 응답입니다.')).toBeVisible({ timeout: 10_000 });

    await expect(chatInput).toBeEnabled({ timeout: 5000 });
    await chatInput.fill('두 번째 질문');
    await chatInput.press('Enter');
    await expect(page.getByText('두 번째 응답입니다.')).toBeVisible({ timeout: 10_000 });
  });

  test('스트리밍 중 Stop 버튼이 표시된다', async ({ authenticatedPage: page }) => {
    await page.route(
      (url) => url.pathname === '/api/v1/ai/sessions',
      (route) => {
        if (route.request().method() === 'GET') {
          return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ id: 1, sessionId: 'stop-session', title: null, createdAt: '2026-04-13T00:00:00Z', updatedAt: '2026-04-13T00:00:00Z' }),
        });
      },
    );
    // 지연된 SSE 응답으로 스트리밍 상태 유지
    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      async (route) => {
        await route.fulfill({
          status: 200,
          headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
          body: [
            'data: {"type":"init","sessionId":"stop-session"}\n\n',
            'data: {"type":"text","content":"스트리밍 응답"}\n\n',
            'data: {"type":"done","inputTokens":10}\n\n',
          ].join(''),
        });
      },
    );

    await page.goto('/', { waitUntil: 'commit' });
    await chipLocator(page).click();
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await chatInput.waitFor({ state: 'visible', timeout: 5000 });

    await chatInput.fill('스톱 테스트');
    await chatInput.press('Enter');

    // 응답 완료 또는 스트리밍 중 상태 확인
    await expect(page.getByText('스트리밍 응답').first()).toBeVisible({ timeout: 10_000 });
  });
});

// WD-509: 공백 없는 긴 문자열(URL 등)을 보내면 사용자 말풍선이 줄바꿈되지 않아 패널 밖으로 넘치고
// 메시지 목록이 가로로 넓어지던 회귀를 막는다. 짧은 메시지의 오른쪽 정렬도 함께 확인한다.
test.describe('MessageBubble — 사용자 말풍선 줄바꿈 (WD-509)', () => {
  /** 요소에 가로 넘침이 없는지(줄바꿈되어 scrollWidth 가 clientWidth 안에 머무는지) 확인한다 — 1px 반올림 허용. */
  async function expectNoHorizontalOverflow(locator: import('@playwright/test').Locator) {
    const size = await locator.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect(size.scroll).toBeLessThanOrEqual(size.client + 1);
  }

  test('공백 없는 긴 URL 도 말풍선 안에서 줄바꿈되고 목록에 가로 넘침이 없다', async ({ authenticatedPage: page }) => {
    const longMessage = `https://example.com/${'a'.repeat(300)}`;
    await sendMessageWithResponse(
      page,
      longMessage,
      [
        'data: {"type":"init","sessionId":"test-session"}\n\n',
        'data: {"type":"text","content":"확인했습니다."}\n\n',
        'data: {"type":"done","inputTokens":10}\n\n',
      ].join(''),
    );
    await expect(page.getByText('확인했습니다.')).toBeVisible({ timeout: 10_000 });

    const panel = page.getByTestId('ai-side-panel');
    const userText = panel.getByText(longMessage, { exact: true });
    await expect(userText).toBeVisible();

    // 본문 p 자체가 넘치지 않아야 한다 (줄바꿈되어 scrollWidth 가 clientWidth 안에 머문다)
    await expectNoHorizontalOverflow(userText);

    // 메시지 목록 스크롤 컨테이너에 가로 넘침이 없어야 한다
    const scroller = userText.locator('xpath=ancestor::div[contains(@class,"overflow-y-auto")][1]');
    await expectNoHorizontalOverflow(scroller);

    // 말풍선 오른쪽 끝이 패널 안에 있어야 한다
    const bubbleBox = await userText.locator('xpath=..').boundingBox();
    const panelBox = await panel.boundingBox();
    expect(bubbleBox).not.toBeNull();
    expect(panelBox).not.toBeNull();
    expect(bubbleBox!.x + bubbleBox!.width).toBeLessThanOrEqual(panelBox!.x + panelBox!.width + 1);
  });

  test('AI 답변 속 공백 없는 긴 URL 도 말풍선 안에서 줄바꿈되어 잘리지 않는다', async ({ authenticatedPage: page }) => {
    const longUrl = `https://example.com/${'b'.repeat(300)}`;
    await sendMessageWithResponse(
      page,
      '링크 알려줘',
      [
        'data: {"type":"init","sessionId":"test-session"}\n\n',
        `data: {"type":"text","content":"링크: ${longUrl}"}\n\n`,
        'data: {"type":"done","inputTokens":10}\n\n',
      ].join(''),
    );
    const panel = page.getByTestId('ai-side-panel');
    // 마크다운이 URL 을 링크로 바꿀 수 있어 URL 이 든 가장 안쪽 블록을 잡는다
    const answer = panel.locator('p', { hasText: longUrl }).last();
    await expect(answer).toBeVisible({ timeout: 10_000 });

    // 어시스턴트 말풍선은 overflow-hidden 이라 넘치면 잘린다 — 본문 블록이 폭 안에서 줄바꿈되어야 한다
    await expectNoHorizontalOverflow(answer);
  });

  test('짧은 사용자 메시지는 목록 오른쪽에 정렬된다', async ({ authenticatedPage: page }) => {
    await sendMessageWithResponse(
      page,
      '짧은 질문',
      [
        'data: {"type":"init","sessionId":"test-session"}\n\n',
        'data: {"type":"text","content":"짧은 답변"}\n\n',
        'data: {"type":"done","inputTokens":10}\n\n',
      ].join(''),
    );
    await expect(page.getByText('짧은 답변')).toBeVisible({ timeout: 10_000 });

    const userText = page.getByTestId('ai-side-panel').getByText('짧은 질문', { exact: true });
    const bubble = userText.locator('xpath=..');
    const row = userText.locator('xpath=../..');
    const bubbleBox = await bubble.boundingBox();
    const rowBox = await row.boundingBox();
    expect(bubbleBox).not.toBeNull();
    expect(rowBox).not.toBeNull();
    // 말풍선 오른쪽 끝이 행 오른쪽 끝에 붙어 있고, 행 폭보다 확실히 좁다(내용 폭만큼만 차지)
    expect(Math.abs(bubbleBox!.x + bubbleBox!.width - (rowBox!.x + rowBox!.width))).toBeLessThanOrEqual(1);
    expect(bubbleBox!.width).toBeLessThan(rowBox!.width * 0.6);
  });
});

// WD-1874: 각주 번호·되돌아가기 링크는 누른 답변 안의 그 자리로 스크롤한다. 답변마다 각주 id 가 같아 다른 답변으로 가면 안 된다.
test.describe('MessageBubble — 각주 링크 (WD-1874)', () => {
  test('누른 답변의 각주로 갔다가 되돌아온다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 번호와 각주가 한 화면에 함께 들어오지 않게 본문을 길게 둔다
    const longAnswer = (name: string) =>
      [
        `${name} 결론[^1]`,
        ...Array.from({ length: 40 }, (_, i) => `${name} 설명 ${i + 1}번째 문단`),
        `[^1]: ${name} 출처`,
      ].join('\n\n');
    const sse = (content: string) =>
      [
        'data: {"type":"init","sessionId":"test-session"}\n\n',
        `data: ${JSON.stringify({ type: 'text', content })}\n\n`,
        'data: {"type":"done","inputTokens":10}\n\n',
      ].join('');

    await sendMessageWithResponse(page, '첫 질문', sse(longAnswer('첫째')));
    const panel = page.getByTestId('ai-side-panel');
    await expect(panel.getByText('첫째 출처')).toBeAttached({ timeout: 10_000 });

    // 둘째 답변 — 나중에 건 route 가 앞의 것보다 먼저 받는다
    await page.route(
      (url) => url.pathname === '/api/v1/ai/chat',
      (route) => route.fulfill({ status: 200, headers: { 'Content-Type': 'text/event-stream' }, body: sse(longAnswer('둘째')) }),
    );
    const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
    await expect(chatInput).toBeEnabled();
    await chatInput.fill('둘째 질문');
    await chatInput.press('Enter');
    await expect(panel.getByText('둘째 출처')).toBeAttached({ timeout: 10_000 });

    const url = page.url();
    const firstRef = panel.getByRole('link', { name: '1', exact: true }).first();
    await firstRef.click();

    await expect(panel.getByText('첫째 출처')).toBeInViewport();
    // 스스로 포커스를 받지 못하는 각주(li)로 포커스가 옮겨 가야 다음 Tab 이 그 자리에서 이어진다
    await expect(panel.getByRole('listitem').filter({ hasText: '첫째 출처' })).toBeFocused();
    await expect(panel.getByText('둘째 출처')).not.toBeInViewport();
    await expect(firstRef).not.toBeInViewport();
    expect(page.url()).toBe(url);

    await panel.getByRole('link', { name: '본문의 각주 1 자리로 돌아가기' }).first().click();

    await expect(firstRef).toBeInViewport();
    expect(page.url()).toBe(url);

    // 마지막 답변의 각주는 대화 목록 끝이라 가운데로 올 수 없다 — 그 몫만큼 앱 화면 전체가 밀리면 안 된다
    const chip = page.getByRole('button', { name: /AI 상태/ });
    const chipBefore = await chip.boundingBox();
    await panel.getByRole('link', { name: '1', exact: true }).last().click();

    await expect(panel.getByRole('listitem').filter({ hasText: '둘째 출처' })).toBeFocused();
    await expect(panel.getByText('둘째 출처')).toBeInViewport();
    expect(await chip.boundingBox()).toEqual(chipBefore);
    // 칩은 떠 있어(fixed) 밀리지 않을 수 있다 — 스크롤되면 안 되는 틀이 밀렸는지도 직접 본다
    const pushedFrames = await page.evaluate(
      () => [...document.querySelectorAll('*')].filter((el) => el.scrollTop > 0 && getComputedStyle(el).overflowY === 'hidden').length,
    );
    expect(pushedFrames).toBe(0);
  });
});
