import type { Page } from '@playwright/test';

import { createQueryResult } from '../../factories/analytics.factory';
import { setupQueryEditorMocks } from '../../fixtures/analytics.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions } from '../../fixtures/dataset.fixture';

test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

type Reply = { status: number; body: unknown };

/** 실행 API 를 모킹하고, 테스트가 응답을 바꿀 수 있게 setter 를 돌려준다. */
async function mockExecute(page: Page, first: Reply) {
  let current = first;
  await page.route('**/api/v1/analytics/queries/execute', (route) =>
    route.fulfill({ status: current.status, contentType: 'application/json', body: JSON.stringify(current.body) }),
  );
  return (next: Reply) => {
    current = next;
  };
}

async function openAndRun(page: Page) {
  await page.goto('/analytics/queries/1');
  await expect(page.getByText('테스트 쿼리')).toBeVisible();
  await runQuery(page);
}

async function runQuery(page: Page) {
  await page.getByRole('button', { name: '실행', exact: true }).click();
}

/** 성공 안내 문장이 든 status 영역 */
const statusRegion = (page: Page) => page.getByRole('status').filter({ hasText: '쿼리 실행 완료' });

/** 쿼리 편집기 실행 결과·오류 스크린리더 안내 E2E (WD-1264) */
test.describe('쿼리 편집기 실행 결과 안내 (WD-1264)', () => {
  test('성공 — status 에 요약 문장, 결과 region, 포커스 이동 없음', async ({ authenticatedPage: page }) => {
    await setupQueryEditorMocks(page, 1);
    await mockExecute(page, { status: 200, body: createQueryResult() });
    await openAndRun(page);

    await expect(statusRegion(page)).toHaveText('쿼리 실행 완료 — 2행, 42ms');
    const region = page.getByRole('region', { name: '쿼리 결과' });
    await expect(region).toBeVisible();
    await expect(region.getByRole('columnheader', { name: 'id' })).toBeVisible();
    const inside = await page.evaluate(() =>
      !!document.activeElement?.closest('[role="region"][aria-label="쿼리 결과"]'),
    );
    expect(inside).toBe(false);
  });

  test('0행 — 결과가 없다고 안내한다', async ({ authenticatedPage: page }) => {
    await setupQueryEditorMocks(page, 1);
    await mockExecute(page, { status: 200, body: createQueryResult({ rows: [], totalRows: 0 }) });
    await openAndRun(page);
    await expect(statusRegion(page)).toHaveText(
      '쿼리 실행 완료 — 결과가 없습니다. (42ms)',
    );
  });

  test('DML — 처리 행 수를 안내한다', async ({ authenticatedPage: page }) => {
    await setupQueryEditorMocks(page, 1);
    await mockExecute(page, {
      status: 200,
      body: createQueryResult({ queryType: 'INSERT', columns: [], rows: [], affectedRows: 3 }),
    });
    await openAndRun(page);
    await expect(page.getByRole('status').filter({ hasText: '3개 행이 처리되었습니다' })).toHaveText(
      '3개 행이 처리되었습니다. (42ms)',
    );
  });

  test('오류 응답(200 + error) — alert 에 제목과 사유가 담긴다', async ({ authenticatedPage: page }) => {
    await setupQueryEditorMocks(page, 1);
    await mockExecute(page, {
      status: 200,
      body: createQueryResult({ error: '쿼리가 참조하는 테이블 중 접근할 수 없는 테이블이 있습니다.', rows: [], columns: [] }),
    });
    await openAndRun(page);
    const alert = page.getByRole('alert').filter({ hasText: '쿼리 오류' });
    await expect(alert).toContainText('쿼리 오류');
    await expect(alert).toContainText('쿼리가 참조하는 테이블 중');
  });

  test('500 응답 — alert 로 쿼리 오류가 보인다', async ({ authenticatedPage: page }) => {
    await setupQueryEditorMocks(page, 1);
    await mockExecute(page, { status: 500, body: { message: '서버 오류' } });
    await openAndRun(page);
    const alert = page.getByRole('alert').filter({ hasText: '쿼리 오류' });
    await expect(alert).toBeVisible();
    // 서버가 준 사유가 alert 안에 함께 읽혀야 한다(제목만 남으면 실패 이유를 알 수 없다).
    await expect(alert).toContainText('서버 오류');
  });

  test('같은 오류로 재실행 — alert 패널이 새로 붙어 다시 안내된다', async ({ authenticatedPage: page }) => {
    await setupQueryEditorMocks(page, 1);
    await mockExecute(page, {
      status: 200,
      body: createQueryResult({ error: '문법 오류', rows: [], columns: [] }),
    });
    await openAndRun(page);
    const alert = page.getByRole('alert').filter({ hasText: '쿼리 오류' });
    await expect(alert).toContainText('문법 오류');
    const handle = await alert.elementHandle();
    expect(handle).not.toBeNull();

    await runQuery(page);
    // 같은 문장이라도 DOM 노드가 바뀌어야 스크린리더가 새 알림으로 읽는다.
    await expect.poll(() => handle!.evaluate((el) => el.isConnected)).toBe(false);
    await expect(alert).toContainText('문법 오류');
  });

  test('성공 뒤 오류 — status 에서 성공 문장이 사라진다', async ({ authenticatedPage: page }) => {
    await setupQueryEditorMocks(page, 1);
    const set = await mockExecute(page, { status: 200, body: createQueryResult() });
    await openAndRun(page);
    await expect(statusRegion(page)).toHaveText('쿼리 실행 완료 — 2행, 42ms');

    set({ status: 200, body: createQueryResult({ error: '문법 오류', rows: [], columns: [] }) });
    await runQuery(page);
    await expect(page.getByRole('alert').filter({ hasText: '쿼리 오류' })).toBeVisible();
    await expect(statusRegion(page)).toHaveCount(0);
  });

  test('같은 결과로 재실행 — 안내 span 이 새로 만들어진다', async ({ authenticatedPage: page }) => {
    await setupQueryEditorMocks(page, 1);
    await mockExecute(page, { status: 200, body: createQueryResult() });
    await openAndRun(page);
    const span = page.getByRole('status').locator('span', { hasText: '쿼리 실행 완료' });
    await expect(span).toHaveText('쿼리 실행 완료 — 2행, 42ms');
    const handle = await span.elementHandle();
    expect(handle).not.toBeNull();

    await runQuery(page);
    await expect.poll(() => handle!.evaluate((el) => el.isConnected)).toBe(false);
    await expect(span).toHaveText('쿼리 실행 완료 — 2행, 42ms');
  });
});
