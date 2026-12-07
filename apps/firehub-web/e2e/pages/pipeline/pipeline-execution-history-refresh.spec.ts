import type { Page, Route } from '@playwright/test';

import { createExecution, createExecutionDetail } from '../../factories/pipeline.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { setupPipelineEditorMocks } from '../../fixtures/pipeline.fixture';

/**
 * 파이프라인 실행 이력 탭 — 보는 동안의 한가한 주기 재조회 (WD-1194)
 * - 예전에는 PENDING/RUNNING 이 없으면 재조회가 없어, 외부 트리거로 생긴 실행이 F5 전까지 안 보였다.
 * - 이제 실행 목록을 보는 동안(실행 이력 탭·실행 상세가 아님)에는 활성 실행이 없어도 30초마다 다시 읽는다.
 *   다른 탭·실행 상세 보기·목록 없이 조회가 실패한 상태에서는 읽지 않는다.
 * - 모든 실행을 COMPLETED 로 두어 활성 실행용 5초 주기가 끼지 않게 한다. 30초는 page.clock 으로 건너뛴다.
 */

/**
 * 실행 목록 라우트를 덮어 요청 수(전체·page 파라미터별)를 센다.
 * showNew 가 꺼져 있으면 실행 3 하나, 켜면 새 실행 7 이 늘어난 목록을 돌려준다 — 탭 진입 재조회로 요청 횟수가 달라지므로 횟수 대신 플래그로 바꾼다.
 */
async function mockExecutions(page: Page, pageResponder?: (p: number) => unknown) {
  const counts = { total: 0, byPage: {} as Record<string, number>, showNew: false, notFound: false, notFoundCalls: 0 };
  await page.route(
    (url) => url.pathname === '/api/v1/pipelines/1/executions',
    (route: Route) => {
      const p = new URL(route.request().url()).searchParams.get('page') ?? '0';
      counts.total += 1;
      counts.byPage[p] = (counts.byPage[p] ?? 0) + 1;
      // 보는 중 파이프라인이 지워진 경우(WD-1194 리뷰 후속) — 목록을 받은 뒤 404 로 바꾼다
      if (counts.notFound) {
        counts.notFoundCalls += 1;
        return route.fulfill({
          status: 404,
          contentType: 'application/json',
          body: JSON.stringify({ status: 404, error: 'Not Found', message: '파이프라인을 찾을 수 없습니다.' }),
        });
      }
      const body = pageResponder
        ? pageResponder(Number(p))
        : createPageResponse(
            !counts.showNew
              ? [createExecution({ id: 3, pipelineId: 1, status: 'COMPLETED' })]
              : [
                  createExecution({ id: 7, pipelineId: 1, status: 'COMPLETED' }),
                  createExecution({ id: 3, pipelineId: 1, status: 'COMPLETED' }),
                ],
          );
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    },
  );
  return counts;
}

/**
 * 편집 화면을 열고 첫 실행 목록 응답까지 기다린다(WD-1194 리뷰 후속) — 첫 요청이 진행 중일 때 탭을 누르면 탭 진입 재조회가
 * 그 요청에 합쳐져(cancelRefetch:false) 요청 수 단언이 흔들린다.
 */
async function gotoAfterFirstList(page: Page) {
  const first = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/pipelines/1/executions');
  await page.goto('/pipelines/1');
  await first;
}

/** 실행 목록 라우트가 돌려줄 500 응답(전역 retry 까지 실패시키는 용도) — 본문 message 는 오류 화면에 그대로 보인다. */
function fulfill500(route: Route) {
  return route.fulfill({
    status: 500,
    contentType: 'application/json',
    body: JSON.stringify({ status: 500, error: 'Internal Server Error', message: '서버 오류' }),
  });
}

/**
 * 30초 주기를 넉넉히 넘겨도 요청 수가 그대로인지 본다 — 이미 나간 요청이 라우트에 닿을 시간을 실제 시간으로 잠깐 준 뒤 센다
 * (바로 세면 늦게 닿은 요청을 놓쳐 거짓 통과한다).
 */
async function expectNoRefetch(page: Page, count: () => number) {
  await page.waitForTimeout(300);
  const before = count();
  await page.clock.fastForward(65_000);
  await page.waitForTimeout(300);
  expect(count()).toBe(before);
}

test.describe('파이프라인 실행 이력 주기 재조회 (WD-1194)', () => {
  test('실행 이력 탭을 보는 동안 활성 실행이 없어도 30초마다 다시 읽어 새 실행을 보인다 (WD-1194)', async ({
    authenticatedPage: page,
  }) => {
    await page.clock.install();
    await setupPipelineEditorMocks(page, 1);
    const counts = await mockExecutions(page);

    await gotoAfterFirstList(page);
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await expect(page.getByRole('link', { name: '3', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: '7', exact: true })).toHaveCount(0);

    // 탭 진입 재조회까지 끝난 뒤에 새 실행이 생긴 것으로 한다
    await expect.poll(() => counts.total).toBeGreaterThanOrEqual(2);
    counts.showNew = true;
    await page.clock.fastForward(30_000);
    await expect(page.getByRole('link', { name: '7', exact: true })).toBeVisible();
  });

  test('다른 탭을 보는 동안에는 주기 재조회를 하지 않는다 (WD-1194)', async ({ authenticatedPage: page }) => {
    await page.clock.install();
    await setupPipelineEditorMocks(page, 1);
    const counts = await mockExecutions(page);

    await page.goto('/pipelines/1');
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await expect(page.getByRole('link', { name: '3', exact: true })).toBeVisible();

    await page.getByRole('tab', { name: '개요' }).click();
    await expectNoRefetch(page, () => counts.total);
  });

  test('2페이지를 보는 중의 주기 재조회는 그 페이지를 다시 읽는다 (WD-1194)', async ({
    authenticatedPage: page,
  }) => {
    await page.clock.install();
    await setupPipelineEditorMocks(page, 1);
    const counts = await mockExecutions(page, (p) =>
      createPageResponse(
        Array.from({ length: 20 }, (_, i) => createExecution({ id: 45 - p * 20 - i, pipelineId: 1, status: 'COMPLETED' })),
        { page: p, size: 20, totalElements: 45 },
      ),
    );

    await page.goto('/pipelines/1');
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await page.getByRole('button', { name: '2 페이지' }).click();
    await expect(page.getByRole('link', { name: '25', exact: true })).toBeVisible();
    const before = counts.byPage['1'] ?? 0;

    await page.clock.fastForward(30_000);
    await expect.poll(() => counts.byPage['1'] ?? 0).toBeGreaterThan(before);
  });

  test('다른 탭에 갔다 실행 이력 탭으로 돌아오면 바로 다시 읽는다 (WD-1194)', async ({
    authenticatedPage: page,
  }) => {
    await page.clock.install();
    await setupPipelineEditorMocks(page, 1);
    const counts = await mockExecutions(page);

    await gotoAfterFirstList(page);
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await expect(page.getByRole('link', { name: '3', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: '7', exact: true })).toHaveCount(0);

    await expect.poll(() => counts.total).toBeGreaterThanOrEqual(2);
    counts.showNew = true;
    await page.getByRole('tab', { name: '개요' }).click();
    // clock 을 앞당기지 않아도 탭 진입만으로 새 실행이 보여야 한다
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await expect(page.getByRole('link', { name: '7', exact: true })).toBeVisible();
  });

  test('실행 상세 주소로 바로 들어오면 실행 목록을 한 번만 받는다 (WD-1194)', async ({
    authenticatedPage: page,
  }) => {
    await page.clock.install();
    await setupPipelineEditorMocks(page, 1);
    await mockApi(
      page,
      'GET',
      '/api/v1/pipelines/1/executions/3',
      createExecutionDetail({ id: 3, pipelineId: 1, status: 'COMPLETED' }),
    );
    const counts = await mockExecutions(page);

    await page.goto('/pipelines/1/executions/3');
    await expect(page.getByText('실행 정보')).toBeVisible();
    await expect.poll(() => counts.total).toBeGreaterThanOrEqual(1);
    // 실행 상세(DAG·스텝 패널)를 보는 동안에는 목록이 화면에 없으므로 30초가 지나도 다시 읽지 않는다
    await expectNoRefetch(page, () => counts.total);
    expect(counts.total).toBe(1);
  });

  test('목록 없이 조회가 실패하면 주기 재조회를 멈춘다 (WD-1194)', async ({ authenticatedPage: page }) => {
    await page.clock.install();
    await setupPipelineEditorMocks(page, 1);
    let calls = 0;
    await page.route(
      (url) => url.pathname === '/api/v1/pipelines/1/executions',
      (route: Route) => {
        calls += 1;
        return route.fulfill({
          status: 404,
          contentType: 'application/json',
          body: JSON.stringify({ status: 404, error: 'Not Found', message: '파이프라인을 찾을 수 없습니다.' }),
        });
      },
    );

    await page.goto('/pipelines/1');
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await expect(page.getByRole('alert').filter({ hasText: '파이프라인을 찾을 수 없습니다' })).toBeVisible();
    await expectNoRefetch(page, () => calls);
  });

  test('목록을 받은 뒤 파이프라인이 지워져 404 가 되면 주기 재조회를 멈춘다 (WD-1194 리뷰 후속)', async ({
    authenticatedPage: page,
  }) => {
    await page.clock.install();
    await setupPipelineEditorMocks(page, 1);
    const counts = await mockExecutions(page);

    await gotoAfterFirstList(page);
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await expect(page.getByRole('link', { name: '3', exact: true })).toBeVisible();
    await expect.poll(() => counts.total).toBeGreaterThanOrEqual(2);

    counts.notFound = true;
    await page.clock.fastForward(30_000);
    // 404 는 한 번 재시도한다(전역 retry) — 재시도 타이머가 걸린 뒤 앞당겨야 하므로 재시도 요청이 닿을 때까지 조금씩 흘린다
    await expect
      .poll(async () => {
        await page.clock.fastForward(1_000);
        return counts.notFoundCalls;
      })
      .toBeGreaterThanOrEqual(2);
    // 받은 목록이 있어도 옛 행 대신 「찾을 수 없음」 안내를 보인다
    await expect(page.getByRole('alert').filter({ hasText: '파이프라인을 찾을 수 없습니다' })).toBeVisible();
    await expect(page.getByRole('link', { name: '3', exact: true })).toHaveCount(0);
    // 그 뒤로는 30초가 몇 번 지나도 다시 읽지 않아야 한다
    await expectNoRefetch(page, () => counts.total);
  });

  test('404 가 된 뒤 다른 탭에 갔다 돌아와도 탭 진입 재조회를 하지 않는다 (WD-1194 리뷰 후속)', async ({
    authenticatedPage: page,
  }) => {
    await page.clock.install();
    await setupPipelineEditorMocks(page, 1);
    const counts = await mockExecutions(page);

    await gotoAfterFirstList(page);
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await expect(page.getByRole('link', { name: '3', exact: true })).toBeVisible();
    await expect.poll(() => counts.total).toBeGreaterThanOrEqual(2);

    counts.notFound = true;
    await page.clock.fastForward(30_000);
    await expect
      .poll(async () => {
        await page.clock.fastForward(1_000);
        return counts.notFoundCalls;
      })
      .toBeGreaterThanOrEqual(2);
    await page.waitForTimeout(300);
    const before = counts.total;

    await page.getByRole('tab', { name: '개요' }).click();
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await page.waitForTimeout(300);
    expect(counts.total).toBe(before);
  });

  /**
   * 첫 목록(RUNNING 행)은 200, fail 이 켜지면 500 으로 바꾸는 라우트 (WD-1203).
   * total=전체 요청 수, okCalls=200 응답 수, failCalls=500 응답 수.
   * 500 은 전역 retry 로 몇 번 더 나가므로, 실패 응답이 쌓여 오류 상태가 될 때까지 시계를 조금씩 흘린다.
   */
  async function setupStaleList(page: Page, { empty = false }: { empty?: boolean } = {}) {
    await page.clock.install();
    await setupPipelineEditorMocks(page, 1);
    // hold: 응답을 붙들어 두는 약속 — 재조회가 진행 중인 상태를 만들 때 쓴다(release 로 풀어 준다)
    const state = {
      fail: false,
      total: 0,
      okCalls: 0,
      failCalls: 0,
      hold: null as Promise<void> | null,
    };
    await page.route(
      (url) => url.pathname === '/api/v1/pipelines/1/executions',
      async (route: Route) => {
        state.total += 1;
        if (state.hold) await state.hold;
        if (state.fail) {
          state.failCalls += 1;
          return fulfill500(route);
        }
        state.okCalls += 1;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(
            createPageResponse(empty ? [] : [createExecution({ id: 3, pipelineId: 1, status: 'RUNNING' })]),
          ),
        });
      },
    );
    await gotoAfterFirstList(page);
    await page.getByRole('tab', { name: '실행 이력' }).click();
    if (empty) await expect(page.getByText('실행 기록이 없습니다.')).toBeVisible();
    else await expect(page.getByRole('link', { name: '3', exact: true })).toBeVisible();
    return state;
  }

  /** 이후 응답을 붙든다(재조회가 진행 중인 상태를 만든다). 돌려준 함수를 부르면 붙듦을 끝내고 응답을 보낸다. */
  function holdResponses(state: { hold: Promise<void> | null }) {
    let release = () => {};
    state.hold = new Promise<void>((resolve) => {
      release = () => {
        state.hold = null;
        resolve();
      };
    });
    return release;
  }

  const STALE_TEXT = '목록을 새로 받지 못했습니다. 표시된 실행 상태가 최신이 아닐 수 있습니다.';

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

  test('목록 갱신이 500 이면 5초 주기는 멈추고 30초 늦춘 주기로 계속 시도한다 (WD-1203)', async ({ authenticatedPage: page }) => {
    const state = await setupStaleList(page);

    state.fail = true;
    // 전역 retry 까지 소진돼 오류 상태(배너)가 되면 진행 중인 요청이 없다 — 이때의 요청 수가 기준이다(고정 대기·실패 횟수에 기대지 않음)
    await waitForStaleBanner(page);
    const before = state.total;

    // 5초 x 3(15초)을 건너뛰어도 5초 주기로 읽으면 안 된다
    for (let i = 0; i < 3; i += 1) {
      await page.clock.fastForward(5_000);
    }
    // 부정 단언이라 요청이 닿을 시간을 실제로 잠깐 준다
    await page.waitForTimeout(300);
    expect(state.total).toBe(before);

    // 그래도 완전히 멈추지는 않는다 — 30초 주기로 다시 시도한다(404·데이터 없는 오류만 멈춤)
    await expect
      .poll(async () => {
        await page.clock.fastForward(1_000);
        return state.total;
      })
      .toBeGreaterThan(before);
  });

  test('받은 목록이 빈 채 갱신이 500 이면 빈 상태와 함께 배너·다시 시도를 보인다 (WD-1203)', async ({
    authenticatedPage: page,
  }) => {
    const state = await setupStaleList(page, { empty: true });
    // 빈 목록은 탭 진입 뒤 30초 주기로 읽는다 — 그 주기 요청이 500 을 받게 한다
    state.fail = true;
    const banner = await waitForStaleBanner(page, 5_000);
    await expect(page.getByText('실행 기록이 없습니다.')).toBeVisible();
    await expect(banner.getByRole('button', { name: '다시 시도' })).toBeVisible();
  });

  test('페이지 이동 중 새 페이지 요청이 500 이면 옛 페이지 행 대신 전체 오류 화면을 보인다 (WD-1203)', async ({
    authenticatedPage: page,
  }) => {
    await page.clock.install();
    await setupPipelineEditorMocks(page, 1);
    await page.route(
      (url) => url.pathname === '/api/v1/pipelines/1/executions',
      (route: Route) => {
        const pageParam = new URL(route.request().url()).searchParams.get('page') ?? '0';
        if (pageParam !== '0') {
          return fulfill500(route);
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(
            createPageResponse([createExecution({ id: 3, pipelineId: 1, status: 'COMPLETED' })], { totalPages: 2, totalElements: 11 }),
          ),
        });
      },
    );
    await gotoAfterFirstList(page);
    await page.getByRole('tab', { name: '실행 이력' }).click();
    await expect(page.getByRole('link', { name: '3', exact: true })).toBeVisible();

    await page.getByRole('button', { name: '다음 페이지' }).click();
    // 새 페이지 요청이 전역 retry 까지 실패해 오류 상태가 될 때까지 시계를 흘린다
    await expect
      .poll(async () => {
        await page.clock.fastForward(1_000);
        return page.getByText('서버 오류').isVisible();
      })
      .toBe(true);
    // 옛 페이지 행·「최신이 아닐 수 있음」 배너는 없다
    await expect(page.getByRole('link', { name: '3', exact: true })).toHaveCount(0);
    await expect(page.getByText(STALE_TEXT)).toHaveCount(0);
    await expect(page.getByRole('button', { name: '첫 페이지로' })).toBeVisible();
  });

  test('오류가 없으면 표 스크롤 영역이 탭 패널 높이를 그대로 채운다 (WD-1203)', async ({ authenticatedPage: page }) => {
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

  test('배너는 ScrollArea 밖에 있고 role=status 다 (WD-1203)', async ({ authenticatedPage: page }) => {
    const state = await setupStaleList(page);
    state.fail = true;
    const banner = await waitForStaleBanner(page);
    // 기본 role=status(polite) — role=alert 로 덮어쓰지 않는다
    await expect(page.getByRole('alert').filter({ hasText: STALE_TEXT })).toHaveCount(0);
    // 스크롤 영역(Radix viewport) 안에 들어 있지 않다
    expect(await banner.evaluate((el) => !!el.closest('[data-radix-scroll-area-viewport]'))).toBe(false);
    // 표는 스크롤 영역 안에 있다 — 배너가 표보다 위에 있다
    const bannerBox = await banner.boundingBox();
    const tableBox = await page.getByRole('table').boundingBox();
    expect(bannerBox!.y).toBeLessThan(tableBox!.y);
  });

  test('갱신이 500 이면 옛 RUNNING 행 위에 「최신이 아닐 수 있음」 배너를 함께 보인다 (WD-1203)', async ({
    authenticatedPage: page,
  }) => {
    const state = await setupStaleList(page);
    state.fail = true;
    await waitForStaleBanner(page);
    await expect(page.getByRole('link', { name: '3', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeVisible();
  });

  test('배너의 「다시 시도」는 백그라운드 재조회 중에는 눌리고, 사용자가 누른 재시도 중에만 꺼진다 (WD-1203)', async ({
    authenticatedPage: page,
  }) => {
    const state = await setupStaleList(page);
    state.fail = true;
    await waitForStaleBanner(page);
    const retry = page.getByRole('button', { name: '다시 시도' });

    // 30초 주기 백그라운드 재조회가 응답을 기다리는 중 — 버튼은 눌려야 한다
    const releaseBackground = holdResponses(state);
    const before = state.total;
    await page.clock.fastForward(31_000);
    await expect.poll(() => state.total).toBeGreaterThan(before);
    await expect(retry).toBeEnabled();
    // 붙들어 둔 백그라운드 응답이 실제로 끝난 뒤에 다음 단계로 간다(고정 대기에 기대지 않음)
    const settled = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/v1/pipelines/1/executions');
    releaseBackground();
    await settled;

    // 사용자가 누른 재시도가 응답을 기다리는 동안에만 꺼진다
    const releaseRetry = holdResponses(state);
    await retry.click();
    await expect(retry).toBeDisabled();
    releaseRetry();
    await expect(retry).toBeEnabled();
  });

  test('배너의 「다시 시도」가 200 을 받으면 배너가 사라지고 행이 갱신된다 (WD-1203)', async ({
    authenticatedPage: page,
  }) => {
    const state = await setupStaleList(page);
    state.fail = true;
    const banner = await waitForStaleBanner(page);

    // 서버가 회복됐고 여전히 RUNNING 목록을 준다고 가정한다 — 복구 뒤 5초 주기 재조회가 다시 도는지도 함께 본다
    state.fail = false;
    const okBefore = state.okCalls;
    await page.getByRole('button', { name: '다시 시도' }).click();
    await expect(banner).toHaveCount(0);
    await expect(page.getByRole('link', { name: '3', exact: true })).toBeVisible();

    // 폴링 재개: 복구 응답이 닿은 뒤 기준을 잡고, 조금씩 흘려 요청이 늘어나는지 확인한다
    await expect.poll(() => state.okCalls).toBeGreaterThan(okBefore);
    await page.waitForTimeout(300);
    const resumedBefore = state.okCalls;
    await expect
      .poll(async () => {
        await page.clock.fastForward(1_000);
        return state.okCalls;
      })
      .toBeGreaterThan(resumedBefore);
  });
});
