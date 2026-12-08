import type { Page } from '@playwright/test';

import { createQueryResult } from '../../factories/analytics.factory';
import { setupQueryEditorMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * WD-1283: 쿼리 편집기 결과 표 가상화 E2E
 * - 1000행 결과도 보이는 행(+overscan)만 DOM 에 그리고, 스크롤·열 폭·exactValues·재실행 동작이 유지되는지 검증한다.
 */

/** 1000행 결과 — 마지막 행 note 만 길고, 마지막 행 id 칸은 서버 원문(exactValues)이 있다. */
function bigResult() {
  return createQueryResult({
    columns: ['id', 'name', 'note'],
    rows: Array.from({ length: 1000 }, (_, i) => ({
      id: i + 1,
      name: `행${i + 1}`,
      note: i === 999 ? 'X'.repeat(40) : 'a',
    })),
    totalRows: 1000,
    exactValues: { '999': { id: '1000.000' } },
  });
}

/** JSON.stringify 감시 — 이 길이를 넘는 직렬화 결과를 만든 횟수를 window.__bigStringify 에 센다(JSON 칸 열 폭 테스트) */
const BIG_STRINGIFY_CHARS = 20000;
type SpyWindow = Window & { __bigStringify?: number };

/** 쿼리 편집기를 열고 「실행」을 눌러 결과(기본 bigResult)를 띄운다. */
async function openAndRun(page: Page, result = bigResult()) {
  await setupQueryEditorMocks(page, 1);
  await mockApi(page, 'POST', '/api/v1/analytics/queries/execute', result);
  await page.goto('/analytics/queries/1');
  await expect(page.getByText('테스트 쿼리')).toBeVisible();
  await page.getByRole('button', { name: '실행' }).click();
}

/** 결과 표의 칸 — 이름이 정확히 같은 cell */
function cell(page: Page, name: string) {
  return page.getByRole('table').getByRole('cell', { name, exact: true });
}

/** 결과 표의 스크롤 상자(표의 부모) */
function scrollBox(page: Page) {
  return page.getByRole('table').locator('xpath=..');
}

/** 스크롤 상자를 맨 아래로 내린다 */
async function scrollToBottom(page: Page) {
  await scrollBox(page).evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
}

/** 열 머리 폭(px) */
async function headerWidth(page: Page, name: string) {
  return (await page.getByRole('columnheader', { name }).boundingBox())!.width;
}

/** 큰 결과를 맨 아래까지 내린 뒤 실행 응답을 next 로 바꿔 다시 실행한다(나중에 등록한 라우트가 우선한다). */
async function rerunAfterScroll(page: Page, next: ReturnType<typeof createQueryResult>) {
  await openAndRun(page);
  await expect(cell(page, '행1')).toBeVisible();
  await scrollToBottom(page);
  await expect(cell(page, '행1000')).toBeVisible();
  await mockApi(page, 'POST', '/api/v1/analytics/queries/execute', next);
  await page.getByRole('button', { name: '실행' }).click();
}

test.describe('쿼리 결과 표 가상화 (WD-1283)', () => {
  test('1000행 결과는 보이는 행만 그린다 (WD-1283)', async ({ authenticatedPage: page }) => {
    await openAndRun(page);
    await expect(cell(page, '행1')).toBeVisible();
    const count = await page.getByRole('table').locator('tbody tr[data-index]').count();
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(100);
    await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();
  });

  test('맨 아래로 스크롤하면 마지막 행과 그 원문이 보인다 (WD-1283)', async ({
    authenticatedPage: page,
  }) => {
    await openAndRun(page);
    await expect(cell(page, '행1')).toBeVisible();
    await scrollToBottom(page);
    await expect(cell(page, '행1000')).toBeVisible();
    await expect(cell(page, '1000.000')).toBeVisible();
    await expect(cell(page, '1000.000')).toHaveAttribute('title', '1000.000');
    await expect(cell(page, '행1')).toHaveCount(0);
    // sticky 머리는 스크롤해도 스크롤 상자 안에 남아 있다
    await expect(page.getByRole('columnheader', { name: 'name' })).toBeInViewport();
  });

  test('스크롤해도 열 폭이 바뀌지 않는다 (WD-1283)', async ({ authenticatedPage: page }) => {
    // 마지막 행에만 값이 있는 열: note(200px 상한에 걸리는 긴 값), mid(상한 아래 중간 길이), wide(숫자 0 보다 넓은 라틴 대문자 W)
    const cols = ['note', 'mid', 'wide'];
    await openAndRun(
      page,
      createQueryResult({
        columns: ['id', ...cols],
        rows: Array.from({ length: 1000 }, (_, i) => {
          const last = i === 999;
          return {
            id: i + 1,
            note: last ? 'X'.repeat(40) : 'a',
            mid: last ? 'abcdefghij12345' : 'a',
            wide: last ? 'W'.repeat(12) : 'a',
          };
        }),
        totalRows: 1000,
      }),
    );
    await expect(page.getByRole('columnheader', { name: 'wide' })).toBeVisible();
    const top = await Promise.all(cols.map((c) => headerWidth(page, c)));
    await scrollToBottom(page);
    await expect(cell(page, 'abcdefghij12345')).toBeVisible();
    await expect(cell(page, 'W'.repeat(12))).toBeVisible();
    const bottom = await Promise.all(cols.map((c) => headerWidth(page, c)));
    cols.forEach((_, i) => expect(Math.abs(top[i] - bottom[i])).toBeLessThanOrEqual(2));
  });

  test('JSON 칸 열 폭은 큰 값을 끝까지 직렬화하지 않고 잡고, 짧은 JSON 열은 좁게 남는다 (WD-1283 리뷰 후속)', async ({
    authenticatedPage: page,
  }) => {
    // 페이지의 JSON.stringify 가 아주 긴 문자열(큰 payload 전체)을 만든 횟수를 센다 — 열 폭 계산이 큰 값을 통째로 직렬화하지 않는지 본다
    await page.addInitScript((threshold) => {
      const original = JSON.stringify;
      const w = window as SpyWindow;
      w.__bigStringify = 0;
      JSON.stringify = ((...args: Parameters<typeof JSON.stringify>) => {
        const out = original(...args);
        if (typeof out === 'string' && out.length > threshold) w.__bigStringify = (w.__bigStringify ?? 0) + 1;
        return out;
      }) as typeof JSON.stringify;
    }, BIG_STRINGIFY_CHARS);
    // payload: 마지막 행에만 큰 객체(직렬화하면 수만 자) / small: 모든 행이 짧은 배열 [1,2]
    await openAndRun(
      page,
      createQueryResult({
        columns: ['id', 'payload', 'small'],
        rows: Array.from({ length: 1000 }, (_, i) => ({
          id: i + 1,
          payload: i === 999 ? { tags: Array.from({ length: 3000 }, (_, k) => `tag-${k}`) } : null,
          small: [1, 2],
        })),
        totalRows: 1000,
      }),
    );
    await expect(page.getByRole('columnheader', { name: 'payload' })).toBeVisible();
    // 맨 위에서는 큰 payload 행이 그려지지 않으므로, 열 폭 계산도 그것을 통째로 직렬화하지 않아야 한다
    expect(await page.evaluate(() => (window as SpyWindow).__bigStringify)).toBe(0);
    const top = await headerWidth(page, 'payload');
    expect(top).toBeGreaterThanOrEqual(195);
    expect(await headerWidth(page, 'small')).toBeLessThan(top);
    await scrollToBottom(page);
    await expect(page.getByRole('table').getByRole('cell', { name: /tag-0/ })).toBeVisible();
    expect(Math.abs((await headerWidth(page, 'payload')) - top)).toBeLessThanOrEqual(2);
  });

  test('큰 결과 뒤 작은 결과는 3행만 맨 위부터 (WD-1283)', async ({ authenticatedPage: page }) => {
    await rerunAfterScroll(
      page,
      createQueryResult({
        columns: ['id', 'name', 'note'],
        rows: [1, 2, 3].map((n) => ({ id: n, name: `행${n}`, note: 'a' })),
        totalRows: 3,
      }),
    );
    const table = page.getByRole('table');
    await expect(table.locator('tbody tr[data-index]')).toHaveCount(3);
    await expect(table.locator('tbody tr[aria-hidden="true"]')).toHaveCount(0);
    await expect(cell(page, '행1')).toBeVisible();
  });

  test('큰 결과 뒤 다른 큰 결과는 맨 위부터 보인다 (WD-1283)', async ({ authenticatedPage: page }) => {
    await rerunAfterScroll(
      page,
      createQueryResult({
        columns: ['id', 'name', 'note'],
        rows: Array.from({ length: 1000 }, (_, i) => ({ id: i + 1, name: `새${i + 1}`, note: 'a' })),
        totalRows: 1000,
      }),
    );
    await expect(cell(page, '새1')).toBeVisible();
    expect(await scrollBox(page).evaluate((el) => el.scrollTop)).toBe(0);
  });
});
