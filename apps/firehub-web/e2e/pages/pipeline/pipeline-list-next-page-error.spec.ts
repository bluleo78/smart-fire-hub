import type { Page } from '@playwright/test';

import { createPipelines } from '../../factories/pipeline.factory';
import { createPageResponse } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantPipelinePermissions } from '../../fixtures/pipeline.fixture';
import { expectTableErrorAlert } from '../../fixtures/table-error-alert';

/**
 * 파이프라인 목록 — 다음 쪽 조회 실패 복구 (WD-956)
 * - 둘째 쪽 이상 조회가 실패해도 쪽 이동이 남아 이전 쪽으로 돌아가거나 「다시 시도」할 수 있어야 한다.
 * - WD-1439: 오류 문구·요청 수·aria 상태는 src/pages/pipeline/PipelineListPage.test.tsx 로 옮겼고, 키보드로 누른 뒤의 초점 유지(@input)만 남겼다.
 */

const PAGE_FAIL_MESSAGE = '이 쪽을 불러오지 못했습니다. 다시 시도하거나 다른 쪽으로 이동하세요.';

/** 30건 중 쪽별 응답을 만든다 — page 쿼리 값으로 첫 쪽(1~10)·둘째 쪽(11~20)을 나눈다. */
function pageBody(pageIndex: number) {
  const all = createPipelines(30);
  return createPageResponse(all.slice(pageIndex * 10, pageIndex * 10 + 10), {
    page: pageIndex,
    totalElements: 30,
  });
}

/**
 * 목록 API 를 쪽별로 모킹하고 쪽(page 쿼리)별 요청 수를 돌려준다.
 * - failUntil[page]: 그 쪽의 요청 수가 이 값에 못 미치는 동안 500 을 준다(전역 재시도 1회도 요청으로 센다).
 */
async function mockPagedList(
  page: Page,
  failUntil: Record<number, number>,
  // 쪽별 응답 붙잡기 — 시험이 gates[쪽] 에 deferred promise 를 넣으면 풀릴 때까지 그 쪽 요청에 응답하지 않는다(실패 응답도 붙잡은 뒤).
  gates: Record<number, Promise<void> | undefined> = {},
) {
  const counts: Record<number, number> = { 0: 0, 1: 0, 2: 0 };
  await page.route(
    (url) => url.pathname === '/api/v1/pipelines',
    async (route) => {
      const idx = Number(new URL(route.request().url()).searchParams.get('page') ?? '0');
      counts[idx] = (counts[idx] ?? 0) + 1;
      // 재요청 중 상태를 관찰할 수 있게 시험이 건 gate 가 풀릴 때까지 기다린다.
      await gates[idx];
      if (counts[idx] <= (failUntil[idx] ?? 0)) {
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ status: 500, error: 'Internal Server Error' }),
        });
      }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(pageBody(idx)) });
    },
  );
  return counts;
}

/** 시험이 직접 푸는 deferred — promise 를 gates 에 넣고 resolve 로 응답을 푼다. */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

test.describe('파이프라인 목록 다음 쪽 조회 실패 (WD-956)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  test('「다시 시도」를 키보드로 눌러 재요청 중에도 오류 행·초점이 남고 또 실패해도 유지된다 (WD-956)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // 둘째 쪽: 처음 2개(요청+재시도)는 즉시 실패, 재시도부터는 gate 를 풀 때까지 붙잡은 뒤 실패
    const gates: Record<number, Promise<void> | undefined> = {};
    const counts = await mockPagedList(page, { 1: 99 }, gates);
    await page.goto('/pipelines');
    await expect(page.getByRole('cell', { name: '파이프라인 1', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '다음 페이지' }).click();
    await expectTableErrorAlert(page, PAGE_FAIL_MESSAGE, { action: '다시 시도' });
    expect(counts[1]).toBe(2);

    const gate = deferred();
    gates[1] = gate.promise;
    const retry = page.getByRole('button', { name: '다시 시도' });
    await retry.focus();
    await page.keyboard.press('Enter');

    // 재요청 중 스켈레톤이 오류 행을 대신하지 않고 버튼은 잠기되 초점을 유지한다
    await expect(retry).toHaveAttribute('aria-disabled', 'true');
    await expect(retry).toBeFocused();
    await expect(page.getByRole('table', { name: '파이프라인 목록' }).getByRole('alert')).toHaveText(PAGE_FAIL_MESSAGE);
    await page.keyboard.press('Enter');
    // gate 를 풀면 또 실패하는데 오류 행과 초점이 그대로다 (요청 수 4 = 다시 시도 1회 + 전역 재시도 1회, 겹침 없음)
    gate.resolve();
    await expect.poll(() => counts[1]).toBe(4);
    await expect(retry).not.toHaveAttribute('aria-disabled', 'true'); // PendingButton 은 잠금 해제 시 속성을 뺀다
    await expect(retry).toBeFocused();
    await expect(page.getByRole('table', { name: '파이프라인 목록' }).getByRole('alert')).toHaveText(PAGE_FAIL_MESSAGE);
    // 잠금 해제 뒤 추가 요청이 없는지(늦은 요청 포함)는 PipelineListPage.test.tsx 가 본다
  });

  test('「다시 시도」 재요청이 지연된 뒤 성공하면 행이 보이고 초점이 남는다 (WD-956)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // 둘째 쪽 처음 2개 실패, 3번째는 gate 를 풀 때까지 붙잡은 뒤 성공
    const gates: Record<number, Promise<void> | undefined> = {};
    const counts = await mockPagedList(page, { 1: 2 }, gates);
    await page.goto('/pipelines');
    await expect(page.getByRole('cell', { name: '파이프라인 1', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '다음 페이지' }).click();
    await expectTableErrorAlert(page, PAGE_FAIL_MESSAGE, { action: '다시 시도' });

    const gate = deferred();
    gates[1] = gate.promise;
    const retry = page.getByRole('button', { name: '다시 시도' });
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(retry).toBeFocused();
    gate.resolve();
    await expect(page.getByRole('cell', { name: '파이프라인 11', exact: true })).toBeVisible();
    expect(counts[1]).toBe(3);
  });
});
