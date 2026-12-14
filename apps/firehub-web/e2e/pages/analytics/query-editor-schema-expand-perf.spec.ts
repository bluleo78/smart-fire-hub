import type { SchemaTable } from '../../../src/types/analytics';
import { createSchemaColumn, createSchemaTableList } from '../../factories/analytics.factory';
import { setupNewQueryEditorMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 쿼리 편집기 왼쪽 테이블 목록 — 검색으로 목록이 바뀐 뒤의 키보드 이동 (WD-1395)
 * 펼침·접기·검색어 변경 때 줄을 다시 그리지 않는 시험은 SchemaExplorer.memo.test.tsx,
 * 검색을 지운 뒤 목록·Tab 정지가 돌아오는 시험은 SchemaExplorer.test.tsx 로 옮겼다(WD-1437).
 * 여기에는 방향키·Home·End 가 걸러진 목록을 따라가는 포커스 이동만 남긴다.
 */
const SEARCH_PLACEHOLDER = '테이블 · 컬럼 검색...';

// 컬럼은 id/name/region — 검색어 perf_ds_1 이 컬럼에 걸리지 않아 이름으로만 걸린다
const searchTables: SchemaTable[] = createSchemaTableList(150, {
  tablePrefix: 'perf_ds_',
  datasetPrefix: '성능 데이터셋 ',
  columns: () => [
    createSchemaColumn({ columnName: 'id', dataType: 'BIGINT', displayName: '아이디' }),
    createSchemaColumn({ columnName: 'name', displayName: '이름' }),
    createSchemaColumn({ columnName: 'region', displayName: '지역' }),
  ],
});

test.describe('검색어 변경 (WD-1395)', { tag: '@input' }, () => {
  test('검색으로 목록이 바뀐 뒤에도 방향키·Home·End 가 걸러진 목록을 따른다 (WD-1395)', async ({ authenticatedPage: page }) => {
    await setupNewQueryEditorMocks(page);
    await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', { tables: searchTables });
    await page.goto('/analytics/queries/new');
    await expect(page.getByRole('button', { name: searchTables[0].tableName, exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'perf_ds_5', exact: true }).focus(); // 활성 줄을 걸러질 줄로
    await page.getByPlaceholder(SEARCH_PLACEHOLDER).fill('perf_ds_1');
    const list = page.getByRole('group', { name: /테이블 목록/ });
    await expect(page.getByRole('button', { name: 'perf_ds_5', exact: true })).toHaveCount(0);
    await expect(list.locator('button[aria-expanded]:not([aria-haspopup])[tabindex="0"]')).toHaveCount(1);
    await expect(list.locator('button[aria-expanded]:not([aria-haspopup])[tabindex="0"]')).toHaveText('perf_ds_1');
    await page.getByRole('button', { name: 'perf_ds_10', exact: true }).focus();
    await page.keyboard.press('ArrowDown');
    await expect(page.getByRole('button', { name: 'perf_ds_11', exact: true })).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await expect(page.getByRole('button', { name: 'perf_ds_1', exact: true })).toBeFocused();
    await page.keyboard.press('End');
    await expect(page.getByRole('button', { name: 'perf_ds_150', exact: true })).toBeFocused();
    await page.keyboard.press('Home');
    await expect(page.getByRole('button', { name: 'perf_ds_1', exact: true })).toBeFocused();
  });
});
