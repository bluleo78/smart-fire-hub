import { createJob, createJobExecution } from '../../factories/ai-insight.factory';
import { setupExecutionDetailMocks } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 실행 상세(ExecutionDetail) 페이지 E2E 테스트
 * - 상태별 카드·오류 문구·제목 위계·본문 상태 등 화면 판정은 vitest(ExecutionDetailPage.test.tsx)로 옮겼다(WD-1438).
 * - 여기에는 라우트 → 페이지 → API → 화면 대표 흐름(@wiring)과 실제 레이아웃이 필요한 넘침 검사(@layout)만 남긴다.
 */
test.describe('실행 상세 페이지', () => {
  test('완료된 실행의 메타 정보가 올바르게 표시된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    // COMPLETED 상태 실행 모킹
    // 팩토리 기본값: deliveredChannels:['email'], startedAt:'2024-01-01T09:00:00Z'
    await setupExecutionDetailMocks(page, 1, 1, 'COMPLETED');

    await page.goto('/ai-insights/jobs/1/executions/1');

    // 실행 번호 헤더 확인
    await expect(page.getByRole('heading', { name: '실행 #1' })).toBeVisible();

    // 메타 카드의 "상태" 레이블 확인
    await expect(page.getByText('상태')).toBeVisible();

    // "완료" 뱃지 확인 (COMPLETED → 완료)
    await expect(page.locator('[data-slot="badge"]').filter({ hasText: '완료' })).toBeVisible();

    // 실행 시각 카드 확인
    await expect(page.getByText('실행 시각')).toBeVisible();

    // 실행 시각 값이 렌더링되는지 확인 — startedAt '2024-01-01T09:00:00Z' 기반으로 날짜 텍스트가 표시되어야 한다
    // UI에서 날짜 포맷이 다양할 수 있으므로 연도 '2024' 또는 '01' 등 날짜 관련 텍스트 존재 여부로 검증
    const timeText = page.getByText(/2024|1월|Jan/);
    await expect(timeText.first()).toBeVisible();

    // deliveredChannels 'email' 채널 정보가 어딘가에 표시되는지 확인
    // UI에 따라 'email', '이메일', 또는 관련 아이콘 레이블로 표시될 수 있다
    const emailChannel = page.getByText(/email|이메일/i);
    const hasEmailInfo = (await emailChannel.count()) > 0;
    expect(hasEmailInfo).toBe(true);
  });

  // WD-1775: 내용 높이 iframe(autoHeight)은 자체 스크롤이 없어, 목차 이동이 바깥 화면을 스크롤해야 보인다
  test('긴 HTML 리포트의 목차 링크를 누르면 바깥 화면이 그 자리로 스크롤한다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await setupExecutionDetailMocks(page, 1, 1, 'COMPLETED');
    // 뒤에 등록한 모킹이 우선한다 — 픽스처의 HTML 404 를 긴 리포트로 덮는다
    await mockApi(
      page,
      'GET',
      '/api/v1/proactive/jobs/1/executions/1/html',
      '<html><body><a href="#detail">상세로</a><div style="height:3000px"></div>' +
        '<h2 id="detail">상세 내역</h2><div style="height:1000px"></div></body></html>',
    );
    await page.goto('/ai-insights/jobs/1/executions/1');
    const frame = page.frameLocator('iframe[title="리포트"]');
    const detail = frame.getByRole('heading', { name: '상세 내역' });
    await expect(frame.getByRole('link', { name: '상세로' })).toBeVisible();
    await expect(detail).not.toBeInViewport();

    await frame.getByRole('link', { name: '상세로' }).click();

    await expect(detail).toBeInViewport();
  });

  test('에러 메시지에 긴 URL이 포함되어도 카드 너비를 초과하지 않는다 (break-words 회귀)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 긴 URL이 포함된 에러 메시지로 overflow 발생 여부를 검증한다
    // break-words 클래스가 없으면 p 요소의 scrollWidth > clientWidth 가 되어 수평 오버플로가 발생한다
    const longErrorMessage =
      'Connection error: https://very-long-url.example.com/api/v1/endpoint?param=value&another=longlonglonglonglonglonglonglongvalue&yet=another_very_long_parameter_that_exceeds_card_width';

    const failedExecution = createJobExecution({
      id: 4,
      jobId: 1,
      status: 'FAILED',
      errorMessage: longErrorMessage,
      completedAt: null,
    });
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/1/executions/4', failedExecution);
    await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });

    // 실행 상세가 시각 시간대 때문에 작업도 읽는다 (WD-1175)
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/1', createJob({ id: 1 }));
    await page.goto('/ai-insights/jobs/1/executions/4');

    // 에러 메시지 요소가 렌더링되었는지 확인
    const errorParagraph = page.locator('.font-mono.whitespace-pre-wrap');
    await expect(errorParagraph).toBeVisible();

    // overflow 검증: scrollWidth <= clientWidth 이면 텍스트가 카드 내에서 줄바꿈됨
    const isOverflowing = await errorParagraph.evaluate(
      (el) => el.scrollWidth > el.clientWidth,
    );
    expect(isOverflowing).toBe(false);
  });
});
