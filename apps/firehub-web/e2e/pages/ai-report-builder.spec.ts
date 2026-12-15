/**
 * AI 리포트 빌더 위젯 E2E 테스트
 *
 * generate_report 도구 결과가 ReportBuilderWidget으로 렌더링되는지,
 * 섹션 타입별 렌더링(cards 카드 그리드, list 목록 등)이 올바른지,
 * 미리보기 다이얼로그가 정상 동작하는지 검증한다.
 *
 * WD-1440: cards·미리보기 내용·빈 섹션·저장 인자 시험은 vitest 로 옮겼다(src/components/ai/widgets/ReportBuilderWidget.test.tsx). 저장 이동 URL 단언은 프리필 시험이 함께 지킨다.
 *
 * AI 챗은 SSE 스트리밍이므로 page.route()로 SSE 응답을 모킹하여 테스트한다.
 */

import { mockProactivePermissions } from '../fixtures/ai-insight.fixture';
import { expect,test } from '../fixtures/auth.fixture';
import { expectNoOuterScroll } from '../fixtures/dialog.fixture';

/** SSE 이벤트 직렬화 — 각 이벤트를 "data: {json}\n\n" 형태로 변환 */
function sseEvent(data: Record<string, unknown>): string {
  return `data: ${JSON.stringify(data)}\n\n`;
}

/** generate_report 도구 결과로 사용할 테스트 데이터 */
const REPORT_TOOL_INPUT = {
  title: '매출 분석 리포트',
  question: '이번 달 매출이 왜 떨어졌나요?',
  templateStructure: {
    sections: [
      { key: 'executive_summary', label: '핵심 요약', type: 'text', required: true },
      { key: 'key_metrics', label: '주요 지표', type: 'cards', required: true },
      { key: 'root_cause', label: '원인 분석', type: 'list', required: true },
      { key: 'action_items', label: '권장 조치', type: 'recommendation' },
      { key: 'period_comparison', label: '기간 비교', type: 'comparison' },
    ],
    output_format: 'markdown',
  },
  sectionContents: {
    executive_summary: '이번 달 매출은 전월 대비 **15% 감소**했습니다. 주요 원인은 계절적 수요 감소와 경쟁사 프로모션입니다.',
    key_metrics:
      '주요 지표 요약:\n\n```json\n[{"title":"총 매출","value":"₩4,250만","description":"전월 대비 -15%"},{"title":"주문 건수","value":"1,230건","description":"전월 대비 -8%"},{"title":"객단가","value":"₩34,500","description":"전월 대비 -7%"}]\n```',
    root_cause:
      '- **계절적 수요 감소**: 비수기 진입으로 전체 시장 수요 하락\n- **경쟁사 프로모션**: A사의 대규모 할인 행사로 고객 이탈\n- **신규 유입 감소**: 마케팅 예산 축소로 신규 고객 유입률 20% 하락',
    action_items:
      '1. **마케팅 예산 재배분** — SNS 광고 비중 확대 (기대 효과: 신규 유입 15% 증가, 우선순위: 높음)\n2. **멤버십 할인 이벤트** — 기존 고객 재구매 유도 (기대 효과: 객단가 10% 개선, 우선순위: 중간)',
    period_comparison: '이번 달 vs 지난 달: 매출 -15% (₩5,000만 → ₩4,250만)\n이번 달 vs 전년 동기: 매출 +3% (₩4,120만 → ₩4,250만)',
  },
};

/**
 * AI 챗 SSE 엔드포인트를 모킹하여 generate_report 도구 결과를 반환한다.
 * 실제 AI 응답과 동일한 SSE 이벤트 시퀀스를 생성:
 * init → text → tool_use → tool_result → done
 */
async function mockChatSSEWithReportWidget(page: import('@playwright/test').Page) {
  await page.route(
    (url) => url.pathname === '/api/v1/ai/chat',
    async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();

      // SSE 이벤트 시퀀스 생성
      const events = [
        sseEvent({ type: 'init', sessionId: 'test-session-1' }),
        sseEvent({ type: 'text', content: '매출 데이터를 분석했습니다. 리포트를 생성합니다.\n\n' }),
        sseEvent({
          type: 'tool_use',
          toolName: 'mcp__firehub__generate_report',
          input: REPORT_TOOL_INPUT,
          status: 'started',
        }),
        sseEvent({
          type: 'tool_result',
          toolName: 'mcp__firehub__generate_report',
          result: JSON.stringify({ widgetType: 'report_builder', ...REPORT_TOOL_INPUT }),
          status: 'completed',
        }),
        sseEvent({ type: 'done', inputTokens: 500 }),
      ];

      const body = events.join('');

      await route.fulfill({
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
        },
        body,
      });
    },
  );
}

/**
 * AI 챗 패널을 열고 메시지를 전송하는 헬퍼.
 * AI 어시스턴트 칩 클릭으로 사이드 패널을 열고, 입력란에 메시지를 전송한다.
 */
async function openChatAndSend(page: import('@playwright/test').Page, message: string) {
  // AI 세션 목록/생성 API 모킹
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
        body: JSON.stringify({ id: 1, sessionId: 'test-session-1', title: null, createdAt: '2026-04-07T00:00:00Z', updatedAt: '2026-04-07T00:00:00Z' }),
      });
    },
  );

  // AI 패널은 모든 인증 페이지에서 접근 가능 — 홈으로 이동 후 패널 열기
  await page.goto('/', { waitUntil: 'commit' });
  // AI 어시스턴트 칩 클릭으로 사이드 패널 열기 (칩 label과 sr-only 2개 매치되므로 first)
  await page.getByText('AI 어시스턴트').first().click();

  // 채팅 입력란이 보일 때까지 대기 후 메시지 전송
  const chatInput = page.getByPlaceholder('메시지를 입력하세요...');
  await chatInput.waitFor({ state: 'visible', timeout: 5000 });
  await chatInput.fill(message);
  await chatInput.press('Enter');
}

// 생성·편집·삭제·복제·실행 버튼은 proactive:write 가 있어야 보인다(WD-133) — 이 spec 은 쓰기 권한 사용자를 전제로 한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
});

test.describe('AI 리포트 빌더 위젯', () => {
  test('generate_report 도구 결과가 위젯으로 렌더링된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    await mockChatSSEWithReportWidget(page);
    await openChatAndSend(page, '이번 달 매출이 왜 떨어졌나요?');

    // 위젯 제목 확인
    await expect(page.getByText('매출 분석 리포트')).toBeVisible({ timeout: 10000 });

    // 원본 질문 표시 확인
    await expect(page.getByText('"이번 달 매출이 왜 떨어졌나요?"')).toBeVisible();

    // 섹션 레이블 표시 확인 (exact: true로 콘텐츠 텍스트와 구분)
    await expect(page.getByText('핵심 요약', { exact: true })).toBeVisible();
    await expect(page.getByText('주요 지표', { exact: true })).toBeVisible();
    await expect(page.getByText('원인 분석', { exact: true })).toBeVisible();

    // 섹션 타입 뱃지 표시 확인
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: 'text' }).first()).toBeVisible();
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: 'cards' })).toBeVisible();
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: 'list' })).toBeVisible();

    // 텍스트 섹션 마크다운 렌더링 확인 — 볼드 텍스트가 렌더링됨
    await expect(page.getByText('15% 감소')).toBeVisible();
  });

  // 미리보기 다이얼로그의 섹션·카드·닫기 내용은 vitest 로 옮겼다(ReportBuilderWidget.test.tsx). 여기는 실제 CSS 가 필요한 스크롤 구조만 잰다.
  test('미리보기 ScrollArea 루트는 스크롤하지 않는다(이중 스크롤 방지)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockChatSSEWithReportWidget(page);
    await openChatAndSend(page, '이번 달 매출이 왜 떨어졌나요?');
    await expect(page.getByText('매출 분석 리포트')).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '미리보기' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('핵심 요약')).toBeVisible();

    // ScrollArea 루트는 overflow-hidden이고 실제 스크롤은 내부 Viewport가 담당한다. 루트에 `overflow-auto`를 주면
    // tailwind-merge가 이를 덮어써서 루트와 Viewport가 각각 스크롤하는 이중 스크롤이 된다.
    const scrollAreaRootOverflow = await dialog
      .locator('[data-radix-scroll-area-viewport]')
      .first()
      .evaluate((el) => {
        const root = el.parentElement;
        return root ? getComputedStyle(root).overflowY : 'no-root';
      });
    expect(scrollAreaRootOverflow).toBe('hidden');
  });

  test('저장 버튼 클릭 시 리포트 title·question이 스마트 작업 폼에 프리필된다 (이슈 #213)', { tag: '@flow' }, async ({ authenticatedPage: page }) => {
    /**
     * 이 테스트는 이슈 #213 수정 회귀 테스트이다.
     * ReportBuilderWidget 저장 버튼 클릭 시 리포트 데이터(title, question)가
     * React Router location.state로 전달되어 스마트 작업 생성 폼에 프리필되는지 검증한다.
     */
    await mockChatSSEWithReportWidget(page);

    await openChatAndSend(page, '이번 달 매출이 왜 떨어졌나요?');

    // 위젯이 렌더링될 때까지 대기
    await expect(page.getByText('매출 분석 리포트')).toBeVisible({ timeout: 10000 });

    // 스마트 작업 생성 페이지 API 모킹
    await page.route(
      (url) => url.pathname === '/api/v1/proactive/templates',
      (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) }),
    );
    await page.route(
      (url) => url.pathname === '/api/v1/proactive/messages/unread-count',
      (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0 }) }),
    );

    // "저장" 버튼 클릭 → 스마트 작업 생성 페이지로 이동
    await page.getByRole('button', { name: '저장' }).click();
    await expect(page).toHaveURL(/ai-insights\/jobs\/new/, { timeout: 5000 });

    // 핵심 검증 — 리포트 데이터가 폼에 프리필되어 있는지 확인 (이슈 #213)
    // title → 작업 이름 필드
    await expect(page.getByRole('textbox', { name: '작업 이름', exact: true })).toHaveValue('매출 분석 리포트', { timeout: 5000 });
    // question → 분석 프롬프트 필드 (수동 모드에서 표시됨)
    await expect(page.getByRole('textbox', { name: '분석 프롬프트', exact: true })).toHaveValue('이번 달 매출이 왜 떨어졌나요?', { timeout: 5000 });
  });

  // WD-1140: 바깥 overflow-hidden 을 걷은 뒤에도 보통 높이에서는 미리보기 대화상자 바깥이 스크롤하지 않는다.
  test('미리보기 대화상자는 보통 높이(1440×900)에서 바깥이 스크롤하지 않는다 (WD-1140)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockChatSSEWithReportWidget(page);
    await openChatAndSend(page, '이번 달 매출이 왜 떨어졌나요?');
    await expect(page.getByText('매출 분석 리포트')).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: '미리보기' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('핵심 요약')).toBeVisible();
    await expectNoOuterScroll(dialog);
  });
});
