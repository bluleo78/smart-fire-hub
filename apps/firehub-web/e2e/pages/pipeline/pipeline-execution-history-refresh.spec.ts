import type { Page, Route } from '@playwright/test';

import { createExecution } from '../../factories/pipeline.factory';
import { createPageResponse } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { setupPipelineEditorMocks } from '../../fixtures/pipeline.fixture';

/**
 * 파이프라인 실행 이력 탭 — 갱신 실패 배너의 위치·높이 (WD-1203)
 * - 주기 재조회(WD-1194)·500/404 에서의 멈춤·「최신이 아닐 수 있음」 배너의 동작과 role·DOM 위치는 vitest 로 옮겼다(WD-1439 —
 *   src/pages/pipeline/PipelineEditorPage.executions.test.tsx, 가짜 타이머로 5·30초 주기를 앞당김).
 * - 여기에는 happy-dom 이 재지 못하는 기하만 남는다: 오류가 없으면 표 스크롤 영역이 탭 패널 높이를 채우고, 배너는 표보다 위에 놓인다.
 */

/** 갱신 실패 배너 문구 */
const STALE_TEXT = '목록을 새로 받지 못했습니다. 표시된 실행 상태가 최신이 아닐 수 있습니다.';

/** 실행 목록 라우트가 돌려줄 500 응답 — 본문 message 는 오류 화면에 그대로 보인다. */
function fulfill500(route: Route) {
  return route.fulfill({
    status: 500,
    contentType: 'application/json',
    body: JSON.stringify({ status: 500, error: 'Internal Server Error', message: '서버 오류' }),
  });
}

/**
 * 편집 화면을 열고 첫 실행 목록 응답까지 기다린다 — 첫 요청이 진행 중일 때 탭을 누르면 탭 진입 재조회가
 * 그 요청에 합쳐져(cancelRefetch:false) 요청 수가 흔들린다.
 */
async function gotoAfterFirstList(page: Page) {
  const first = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/pipelines/1/executions');
  await page.goto('/pipelines/1');
  await first;
}

/**
 * 첫 목록(RUNNING 행)은 200, fail 이 켜지면 500 으로 바꾸는 라우트.
 * 500 은 전역 retry 로 몇 번 더 나가므로, 실패 응답이 쌓여 오류 상태가 될 때까지 시계를 조금씩 흘린다.
 */
async function setupStaleList(page: Page) {
  await page.clock.install();
  await setupPipelineEditorMocks(page, 1);
  const state = { fail: false };
  await page.route(
    (url) => url.pathname === '/api/v1/pipelines/1/executions',
    async (route: Route) => {
      if (state.fail) return fulfill500(route);
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(createPageResponse([createExecution({ id: 3, pipelineId: 1, status: 'RUNNING' })])),
      });
    },
  );
  await gotoAfterFirstList(page);
  await page.getByRole('tab', { name: '실행 이력' }).click();
  await expect(page.getByRole('link', { name: '3', exact: true })).toBeVisible();
  return state;
}

/** 재시도까지 실패해 오류 상태가 되어 「최신이 아닐 수 있음」 배너가 뜰 때까지 시계를 조금씩 흘린다. 배너 locator 를 돌려준다. */
async function waitForStaleBanner(page: Page, stepMs = 1_000) {
  const banner = page.getByRole('status').filter({ hasText: STALE_TEXT });
  await expect
    .poll(async () => {
      await page.clock.fastForward(stepMs);
      return banner.isVisible();
    })
    .toBe(true);
  return banner;
}

test.describe('파이프라인 실행 이력 갱신 실패 배너 기하 (WD-1203)', () => {
  test('오류가 없으면 표 스크롤 영역이 탭 패널 높이를 그대로 채운다 (WD-1203)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupStaleList(page);
    const scroll = page.locator('[data-radix-scroll-area-viewport]').first().locator('xpath=..');
    const box = await scroll.boundingBox();
    // 래퍼가 아니라 탭 패널(실제 가용 높이)과 비교해야 높이 회귀(스크롤 영역이 줄어듦)를 잡는다
    const panelBox = await page.getByRole('tabpanel').boundingBox();
    // 탭 패널 테두리(위·아래 1px)만큼은 차이가 난다 — 배너·여백이 끼어드는 회귀(수십 px)는 이 허용 오차로 잡힌다
    expect(Math.abs(box!.height - panelBox!.height)).toBeLessThanOrEqual(2);
    // 배너가 없으므로 표가 맨 위에서 시작한다
    await expect(page.getByRole('status').filter({ hasText: STALE_TEXT })).toHaveCount(0);
  });

  test('배너는 표보다 위에 그려진다 (WD-1203)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const state = await setupStaleList(page);
    state.fail = true;
    const banner = await waitForStaleBanner(page);
    const bannerBox = await banner.boundingBox();
    const tableBox = await page.getByRole('table').boundingBox();
    expect(bannerBox!.y).toBeLessThan(tableBox!.y);
  });
});
