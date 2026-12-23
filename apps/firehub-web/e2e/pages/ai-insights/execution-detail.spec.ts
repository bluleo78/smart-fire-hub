import type { FrameLocator, Page } from '@playwright/test';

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

  // WD-1807: 펼치고 접으면 내용 높이가 바뀌므로 내용 높이 iframe 도 다시 재야 안쪽 스크롤이 생기지 않는다
  const foldedReport =
    '<html><body style="margin:0;box-sizing:border-box;min-height:100vh">' +
    '<div style="height:600px"></div><a href="#deep">깊은 절로</a>' +
    '<details><summary>상세 표</summary><div style="height:1500px"></div>' +
    '<h2 id="deep">깊은 절</h2><div style="height:600px"></div></details><p>리포트 끝</p></body></html>';

  /** 리포트의 실행 상세를 열고, 첫 높이 맞추기가 끝난 뒤의 iframe 을 돌려준다 */
  async function openReport(page: Page, html = foldedReport) {
    await setupExecutionDetailMocks(page, 1, 1, 'COMPLETED');
    // 뒤에 등록한 모킹이 우선한다 — 픽스처의 HTML 404 를 덮는다
    await mockApi(page, 'GET', '/api/v1/proactive/jobs/1/executions/1/html', html);
    await page.goto('/ai-insights/jobs/1/executions/1');
    const iframe = page.locator('iframe[title="리포트"]');
    await expect(iframe).toHaveAttribute('style', /height: \d+px/);
    return { iframe, frame: page.frameLocator('iframe[title="리포트"]') };
  }

  /** 리포트 문서 안쪽에 남은 세로 스크롤 길이 */
  const innerOverflow = (frame: FrameLocator) =>
    frame.locator('html').evaluate((el) => el.scrollHeight - el.clientHeight);

  // WD-1775: 내용 높이 iframe(autoHeight)은 자체 스크롤이 없어, 목차 이동이 바깥 화면을 스크롤해야 보인다
  test('긴 HTML 리포트의 목차 링크를 누르면 바깥 화면이 그 자리로 스크롤한다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const { frame } = await openReport(
      page,
      '<html><body><a href="#detail">상세로</a><div style="height:3000px"></div>' +
        '<h2 id="detail">상세 내역</h2><div style="height:1000px"></div></body></html>',
    );
    const detail = frame.getByRole('heading', { name: '상세 내역' });
    await expect(frame.getByRole('link', { name: '상세로' })).toBeVisible();
    await expect(detail).not.toBeInViewport();

    await frame.getByRole('link', { name: '상세로' }).click();

    await expect(detail).toBeInViewport();
  });

  test('리포트의 접힌 부분을 펼치고 접으면 iframe 높이가 따라 바뀐다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const { iframe, frame } = await openReport(page);
    const height = async () => (await iframe.boundingBox())!.height;
    const summary = frame.getByText('상세 표');
    const summaryY = async () => (await summary.boundingBox())!.y;
    const h0 = await height();
    // 바깥 화면을 아래로 스크롤한 채 누른다 — 재는 동안 스크롤 위치가 잘리면 누른 자리가 튄다
    await summary.evaluate((el) => el.scrollIntoView());
    const y0 = await summaryY();

    await summary.click();
    await expect.poll(height).toBeGreaterThan(h0 + 2000);
    await expect.poll(() => innerOverflow(frame)).toBe(0);
    expect(Math.abs((await summaryY()) - y0)).toBeLessThanOrEqual(1);

    await summary.click();
    await expect.poll(height).toBe(h0);
    expect(Math.abs((await summaryY()) - y0)).toBeLessThanOrEqual(1);

    // 100vh 리포트가 잴 때마다 자라지 않는지 두 번 더 펼치고 접는다
    for (let i = 0; i < 2; i += 1) {
      await summary.click();
      await expect.poll(height).toBeGreaterThan(h0 + 2000);
      await summary.click();
      await expect.poll(height).toBe(h0);
    }
  });

  // 리포트마다 스크롤을 맡는 상자와 높이 기준이 달라, 한쪽만 재면 내용이 가려지거나 빈 자리가 남는다
  for (const { name, html, min, max } of [
    {
      name: '100vh 상자 안에서 스크롤하는 리포트는 iframe 기본 높이를 지킨다',
      html: '<body style="margin:0"><div style="height:100vh;overflow:auto"><p>본문</p><div style="height:900px"></div></div></body>',
      min: 150,
      max: 200,
    },
    {
      name: 'body 가 스크롤 상자인 리포트도 내용 전체 높이가 된다',
      html: '<style>html,body{height:100%;margin:0;overflow-x:hidden}</style><body><p>본문</p><div style="height:900px"></div></body>',
      min: 900,
      max: 1000,
    },
    {
      name: '한 줄짜리 리포트에는 빈 자리를 남기지 않는다',
      html: '<body>본문</body>',
      min: 40,
      max: 100,
    },
  ]) {
    test(name, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      const { iframe, frame } = await openReport(page, html);

      const { height } = (await iframe.boundingBox())!;
      expect(height).toBeGreaterThanOrEqual(min);
      expect(height).toBeLessThanOrEqual(max);
      await expect(frame.getByText('본문')).toBeInViewport();
    });
  }

  test('접힌 부분을 가리키는 목차 링크도 안쪽 스크롤 없이 그 자리로 간다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const { frame } = await openReport(page);

    await frame.getByRole('link', { name: '깊은 절로' }).click();

    await expect(frame.getByRole('heading', { name: '깊은 절' })).toBeInViewport();
    await expect.poll(() => innerOverflow(frame)).toBe(0);
    expect(await frame.locator('html').evaluate((el) => el.scrollTop)).toBe(0);
  });

  // 안쪽 스크롤을 html 이 맡는 리포트와 body 가 맡는 리포트를 모두 본다
  for (const { scroller, html } of [
    { scroller: 'html', html: foldedReport },
    { scroller: 'body', html: `<style>html,body{height:100%;overflow-x:hidden}</style>${foldedReport}` },
  ]) {
    test(`브라우저 찾기가 접힌 부분을 펼쳐도 찾은 자리가 화면에 남는다 (${scroller} 스크롤)`, { tag: '@layout' }, async ({
      authenticatedPage: page,
    }) => {
      const { iframe, frame } = await openReport(page, html);
      const deep = frame.getByRole('heading', { name: '깊은 절' });
      const h0 = (await iframe.boundingBox())!.height;

      // Ctrl+F 의 「다음 찾기」는 시험에서 누를 수 없어 브라우저가 하는 순서를 그대로 한다 —
      // 접힌 곳을 펼치고, 높이를 맞추기(toggle) 전에 안쪽을 찾은 자리로 스크롤한다
      const innerTop = await frame.locator('details').evaluate((el: HTMLDetailsElement) => {
        el.open = true;
        el.querySelector('#deep')!.scrollIntoView({ block: 'center' });
        const root = el.ownerDocument.documentElement;
        return { html: root.scrollTop, body: el.ownerDocument.body.scrollTop };
      });
      expect(innerTop[scroller as 'html' | 'body']).toBeGreaterThan(1000);

      await expect.poll(async () => (await iframe.boundingBox())!.height).toBeGreaterThan(h0 + 2000);
      await expect(deep).toBeInViewport();
      expect(await innerOverflow(frame)).toBe(0);
    });
  }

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
