import type { Page } from '@playwright/test';

import { createQueryResult } from '../../factories/analytics.factory';
import {
  setupNewChartBuilderMocks,
  setupNewQueryEditorMocks,
  setupQueryEditorMocks,
} from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * WD-1330 — 새 쿼리 결과의 「차트로 만들기」는 비활성인 이유(저장 전)를 hover·키보드 포커스로 알려야 한다.
 * disabled 버튼은 pointer-events:none 이라 title 툴팁이 뜨지 않아, 내보내기와 같은 ExportBlockedTooltip 으로 감싼다.
 */
const REASON = '쿼리를 저장한 후 차트를 만들 수 있습니다.';
const GROUP_NAME = `차트로 만들기 — ${REASON}`;

/** SELECT 1행 실행 결과 모킹 */
async function mockExecute(page: Page) {
  await mockApi(
    page,
    'POST',
    '/api/v1/analytics/queries/execute',
    createQueryResult({ queryType: 'SELECT', columns: ['id'], rows: [{ id: 1 }], totalRows: 1 }),
  );
}

/** 새 쿼리 편집기에서 SQL 을 채워 실행하고 결과 표를 기다린다. */
async function runNewQuery(page: Page) {
  await setupNewQueryEditorMocks(page);
  await mockExecute(page);
  await page.goto('/analytics/queries/new?sql=SELECT%201');
  await expect(page.locator('.cm-content')).toContainText('SELECT 1');
  await page.getByRole('button', { name: '실행' }).click();
  await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();
}

test.describe('쿼리 에디터 — 차트로 만들기 비활성 이유 (WD-1330)', () => {
  test('새 쿼리 결과에서 비활성 이유를 hover 로 보인다', async ({ authenticatedPage: page }) => {
    await runNewQuery(page);
    const button = page.getByRole('button', { name: '차트로 만들기' });
    await expect(button).toBeDisabled();
    // title 은 disabled 버튼에서 뜨지 않으므로 달지 않는다
    await expect(button).not.toHaveAttribute('title');
    await page.getByRole('group', { name: GROUP_NAME, exact: true }).hover();
    await expect(page.getByRole('tooltip')).toHaveText(REASON);
  });

  test('키보드 포커스로도 이유가 보인다', async ({ authenticatedPage: page }) => {
    await runNewQuery(page);
    const group = page.getByRole('group', { name: GROUP_NAME, exact: true });
    await group.focus();
    await expect(group).toBeFocused();
    await expect(page.getByRole('tooltip')).toHaveText(REASON);
  });

  test('저장된 쿼리는 활성이고 차트 빌더로 이동한다', async ({ authenticatedPage: page }) => {
    await setupQueryEditorMocks(page, 1);
    await setupNewChartBuilderMocks(page);
    await mockExecute(page);
    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();
    await page.getByRole('button', { name: '실행' }).click();
    await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();
    const button = page.getByRole('button', { name: '차트로 만들기' });
    await expect(button).toBeEnabled();
    await expect(page.getByRole('group', { name: GROUP_NAME, exact: true })).toHaveCount(0);
    await button.click();
    await expect(page).toHaveURL(/\/analytics\/charts\/new\?queryId=1/);
  });
});
