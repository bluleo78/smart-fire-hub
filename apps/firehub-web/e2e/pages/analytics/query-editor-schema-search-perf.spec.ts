import { setupNewQueryEditorMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 쿼리 편집기 왼쪽 테이블 목록 — 검색 자동 펼침 테이블을 키보드로 접기 (WD-1299)
 * 자동 펼침 상한(WD-1284)·마우스로 접기·검색 지움 뒤 상태는 SchemaExplorer.test.tsx·SchemaExplorer.toggle.test.tsx 로 옮겼다(WD-1437).
 * 여기에는 키보드 Enter 로 접는 장면(포커스 이동)만 남긴다.
 */
const SEARCH_PLACEHOLDER = '테이블 · 컬럼 검색...';

// 앞의 2개만 zzcol 컬럼을 가진다(자동 펼침 대상). 이름에는 zzcol 이 없어 컬럼으로만 걸린다.
const tables = Array.from({ length: 5 }, (_, i) => ({
  tableName: `small_ds_${i + 1}`,
  datasetName: `작은 데이터셋 ${i + 1}`,
  datasetId: i + 1,
  columns:
    i < 2
      ? [
          { columnName: 'id', dataType: 'BIGINT', displayName: '아이디' },
          { columnName: 'zzcol', dataType: 'VARCHAR', displayName: '특수컬럼' },
        ]
      : [{ columnName: 'id', dataType: 'BIGINT', displayName: '아이디' }],
}));

test.describe('쿼리 편집기 테이블 검색 — 자동 펼침 테이블 접기 (WD-1299)', { tag: '@input' }, () => {
  test('키보드 Enter 로도 자동 펼침 테이블을 접는다', async ({ authenticatedPage: page }) => {
    await setupNewQueryEditorMocks(page);
    await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', { tables });
    await page.goto('/analytics/queries/new');
    await expect(page.getByRole('button', { name: tables[0].tableName, exact: true })).toBeVisible();
    await page.getByPlaceholder(SEARCH_PLACEHOLDER).fill('zzcol');

    const second = page.getByRole('button', { name: 'small_ds_2', exact: true });
    await expect(second).toHaveAttribute('aria-expanded', 'true');
    await second.focus();
    await page.keyboard.press('Enter');
    await expect(second).toHaveAttribute('aria-expanded', 'false');
  });
});
