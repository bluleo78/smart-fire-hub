import type { Locator, Page } from '@playwright/test';

import { createJob, createJobExecution, createReport } from '../../factories/ai-insight.factory';
import { chatInput, chip, fullscreenMarker, mockSessions } from '../../fixtures/ai-fullscreen';
import {
  mockProactivePermissions,
  setupExecutionDetailMocks,
  setupJobDetailMocks,
  setupReportViewerMocks,
} from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 리포트 목록·실행 이력의 「더 보기」 자리 되살리기 E2E (WD-2060)
 * - 상세를 보고 「뒤로」 오면 불러온 건수와 표 안 스크롤 위치가 남아야 하고, 메뉴로 새로 들어오면 처음부터여야 한다.
 * - 스크롤 기하는 happy-dom 이 재지 못해 E2E 로 둔다.
 */

const TOTAL = 120;

/** limit·offset 을 따라 120건 가운데 잘라 주는 목록 모킹 — useReports 는 100건씩 offset 으로 나눠 요청한다 */
async function mockPagedList(page: Page, pathname: string, all: unknown[]) {
  await page.route(
    (url) => url.pathname === pathname,
    (route) => {
      const params = new URL(route.request().url()).searchParams;
      const limit = Number(params.get('limit') ?? '20');
      const offset = Number(params.get('offset') ?? '0');
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(all.slice(offset, offset + limit)),
      });
    },
  );
}

/** 리포트 120건 목록과 그 밖의 리포트 화면 API 를 모킹한다 */
async function mockReportList(page: Page) {
  await mockApi(page, 'GET', '/api/v1/proactive/jobs', [createJob({ id: 3 })]);
  await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
  await mockPagedList(
    page,
    '/api/v1/proactive/reports',
    Array.from({ length: TOTAL }, (_, i) => createReport({ executionId: i + 1, title: `리포트 ${i + 1}` })),
  );
}

/** 「더 보기」를 눌러 target 건까지 20건씩 불러온다 */
async function loadUpTo(page: Page, rows: Locator, target: number) {
  await expect(rows).toHaveCount(20);
  for (let count = 40; count <= target; count += 20) {
    await page.getByRole('button', { name: '더 보기' }).click();
    await expect(rows).toHaveCount(count);
  }
}

/** 표에서 실제로 세로 스크롤하는 가장 가까운 조상의 scrollTop — 스크롤하는 조상이 없으면 0 */
function tableScrollTop(page: Page) {
  // 숨은 모니터링 탭의 표는 접근성 트리에 없어 getByRole 로는 보이는 목록 표만 잡힌다
  return page.getByRole('table').evaluate((table) => {
    for (let el = table.parentElement; el; el = el.parentElement) {
      const { overflowY } = getComputedStyle(el);
      if ((overflowY === 'auto' || overflowY === 'scroll') && el.scrollHeight > el.clientHeight) return el.scrollTop;
    }
    return 0;
  });
}

/** 행 링크를 화면 안으로 스크롤하고, 그때의 표 스크롤 위치를 돌려준다 */
async function scrollToRow(page: Page, link: Locator) {
  await link.scrollIntoViewIfNeeded();
  const top = await tableScrollTop(page);
  expect(top).toBeGreaterThan(0);
  return top;
}

/** 사이드 패널이 열린 채 AI 칩을 눌러 전체 화면(본문 숨김)으로 바꾼다 */
async function sideToFullscreen(page: Page) {
  // 칩에 마우스가 머물면 드롭다운이 떠 칩 클릭이 무시된다 — 비켰다가 닫힌 뒤 누른다
  await page.mouse.move(0, 0);
  await expect(page.getByRole('dialog', { name: 'AI 상태 및 제어' })).toBeHidden();
  await chip(page).click();
  await fullscreenMarker(page).waitFor({ state: 'visible' });
}

/** AI 를 열고 전체 화면으로 바꾼다 */
async function openFullscreen(page: Page) {
  await chip(page).click();
  await chatInput(page).waitFor({ state: 'visible' });
  await sideToFullscreen(page);
}

test.describe('목록 「더 보기」 자리 되살리기 (WD-2060)', { tag: '@layout' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await mockProactivePermissions(page);
  });

  test('리포트를 열었다 뒤로 오면 불러온 건수와 표 스크롤이 남는다 (WD-2060)', async ({ authenticatedPage: page }) => {
    await mockReportList(page);
    await setupReportViewerMocks(page, 3, 105);
    await page.goto('/ai-insights/reports');
    const rows = page.getByRole('link', { name: /^리포트 \d+$/ });
    await loadUpTo(page, rows, TOTAL);
    const target = page.getByRole('link', { name: '리포트 105', exact: true });
    const before = await scrollToRow(page, target);

    await target.click();
    await page.getByRole('button', { name: '뒤로' }).click();

    await expect(rows).toHaveCount(TOTAL);
    await expect(target).toBeInViewport();
    expect(Math.abs((await tableScrollTop(page)) - before)).toBeLessThanOrEqual(1);
  });

  test('메뉴로 다시 들어오면 처음 20건 맨 위다 (WD-2060)', async ({ authenticatedPage: page }) => {
    await mockReportList(page);
    await setupReportViewerMocks(page, 3, 35);
    await page.goto('/ai-insights/reports');
    const rows = page.getByRole('link', { name: /^리포트 \d+$/ });
    await loadUpTo(page, rows, 40);
    const target = page.getByRole('link', { name: '리포트 35', exact: true });
    await scrollToRow(page, target);
    await target.click();
    await expect(page.getByRole('button', { name: '뒤로' })).toBeVisible();

    await page.getByRole('link', { name: '리포트', exact: true }).click();

    await expect(rows).toHaveCount(20);
    expect(await tableScrollTop(page)).toBe(0);
  });

  test('실행 이력도 실행 상세를 보고 뒤로 오면 자리가 남는다 (WD-2060)', async ({ authenticatedPage: page }) => {
    await setupJobDetailMocks(page, 1);
    await setupExecutionDetailMocks(page, 1, 50);
    // setupJobDetailMocks 의 빈 실행 목록 모킹보다 나중에 등록해 이 모킹이 우선한다
    await mockPagedList(
      page,
      '/api/v1/proactive/jobs/1/executions',
      Array.from({ length: TOTAL }, (_, i) => createJobExecution({ id: i + 1, jobId: 1 })),
    );
    await page.goto('/ai-insights/jobs/1?tab=executions');
    const rows = page.getByRole('link', { name: /\(.*\)$/ });
    await loadUpTo(page, rows, 60);
    const target = rows.nth(49);
    const before = await scrollToRow(page, target);

    await target.click();
    await expect(page.getByRole('heading', { name: '실행 #50' })).toBeVisible();
    await page.getByRole('button', { name: '뒤로' }).click();

    await expect(rows).toHaveCount(60);
    await expect(target).toBeInViewport();
    expect(Math.abs((await tableScrollTop(page)) - before)).toBeLessThanOrEqual(1);
  });

  test('AI 전체 화면인 채 뒤로 와도 본문이 다시 보이면 자리가 남고, 전체 화면을 다녀와도 그대로다 (WD-2060)', async ({
    authenticatedPage: page,
  }) => {
    await mockReportList(page);
    await mockSessions(page);
    await setupReportViewerMocks(page, 3, 55);
    await page.goto('/ai-insights/reports');
    const rows = page.getByRole('link', { name: /^리포트 \d+$/ });
    await loadUpTo(page, rows, 60);
    const target = page.getByRole('link', { name: '리포트 55', exact: true });
    const before = await scrollToRow(page, target);
    await target.click();
    await expect(page.getByRole('button', { name: '뒤로' })).toBeVisible();

    await openFullscreen(page);
    await page.goBack();
    await expect(page).toHaveURL(/\/ai-insights\/reports$/);
    // 숨은 채 60행이 그려진 뒤에 돌아와야 「숨은 동안 되살림」을 본다
    await expect(page.locator('main').getByRole('link', { name: /^리포트 \d+$/, includeHidden: true })).toHaveCount(60);
    await expect(fullscreenMarker(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(rows).toHaveCount(60);
    await expect.poll(async () => Math.abs((await tableScrollTop(page)) - before)).toBeLessThanOrEqual(1);

    // 되살린 뒤 전체 화면을 한 번 더 다녀온다
    await sideToFullscreen(page);
    await page.keyboard.press('Escape');
    await expect(rows).toHaveCount(60);
    await expect.poll(async () => Math.abs((await tableScrollTop(page)) - before)).toBeLessThanOrEqual(1);
  });
});
