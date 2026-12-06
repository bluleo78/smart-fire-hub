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
  const counts = { total: 0, byPage: {} as Record<string, number>, showNew: false };
  await page.route(
    (url) => url.pathname === '/api/v1/pipelines/1/executions',
    (route: Route) => {
      const p = new URL(route.request().url()).searchParams.get('page') ?? '0';
      counts.total += 1;
      counts.byPage[p] = (counts.byPage[p] ?? 0) + 1;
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

    await page.goto('/pipelines/1');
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

    await page.goto('/pipelines/1');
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
});
