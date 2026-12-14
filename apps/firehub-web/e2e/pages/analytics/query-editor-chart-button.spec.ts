import type { Page } from '@playwright/test';

import { createQueryResult } from '../../factories/analytics.factory';
import { setupNewQueryEditorMocks, setupQueryEditorMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 쿼리 에디터 「차트로 만들기」 막기 — 실제 키보드·키 입력이 필요한 장면만 남긴 E2E (WD-1437)
 * 막는 규칙(저장 전·미저장 변경·실행 SQL ≠ 저장본)과 이유 문구·hover 툴팁은 QueryEditorPage.test.tsx 로 옮겼다.
 * 여기에는 (1) 키보드 포커스로 이유가 보이는지(포커스 이동), (2) 편집기에 실제로 키를 쳐서 미저장 상태가 되는 흐름만 둔다.
 */
const REASON = '쿼리를 저장한 후 차트를 만들 수 있습니다.';
const GROUP_NAME = `차트로 만들기 — ${REASON}`;
const DIRTY_REASON = '저장하지 않은 변경이 있습니다. 저장한 후 차트를 만들 수 있습니다.';
const DIRTY_GROUP_NAME = `차트로 만들기 — ${DIRTY_REASON}`;

/** SELECT 1행 실행 결과 모킹 */
async function mockExecute(page: Page) {
  await mockApi(
    page,
    'POST',
    '/api/v1/analytics/queries/execute',
    createQueryResult({ queryType: 'SELECT', columns: ['id'], rows: [{ id: 1 }], totalRows: 1 }),
  );
}

test.describe('쿼리 에디터 — 차트로 만들기 막기 (WD-1330·WD-1331)', { tag: '@input' }, () => {
  test('키보드 포커스로도 이유가 보인다 (WD-1330)', async ({ authenticatedPage: page }) => {
    await setupNewQueryEditorMocks(page);
    await mockExecute(page);
    await page.goto('/analytics/queries/new?sql=SELECT%201');
    await expect(page.locator('.cm-content')).toContainText('SELECT 1');
    await page.getByRole('button', { name: '실행' }).click();
    await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();
    const group = page.getByRole('group', { name: GROUP_NAME, exact: true });
    await group.focus();
    await expect(group).toBeFocused();
    await expect(page.getByRole('tooltip')).toHaveText(REASON);
  });

  test('저장된 쿼리를 편집기에서 직접 고쳐 실행하면 비활성이고 이유가 hover 로 보인다 (WD-1331)', async ({
    authenticatedPage: page,
  }) => {
    await setupQueryEditorMocks(page, 1);
    await mockExecute(page);
    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();
    // SQL 편집 → isDirty
    await page.locator('.cm-content').click();
    await page.keyboard.type(' ');
    await expect(page.getByText('미저장 변경사항')).toBeVisible();
    await page.getByRole('button', { name: '실행' }).click();
    await expect(page.getByRole('columnheader', { name: 'id' })).toBeVisible();
    const button = page.getByRole('button', { name: '차트로 만들기' });
    await expect(button).toBeDisabled();
    await expect(button).not.toHaveAttribute('title');
    await page.getByRole('group', { name: DIRTY_GROUP_NAME, exact: true }).hover();
    await expect(page.getByRole('tooltip')).toHaveText(DIRTY_REASON);
  });
});
