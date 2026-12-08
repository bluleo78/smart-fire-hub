import type { Page } from '@playwright/test';

import type { SchemaTable } from '../../../src/types/analytics';
import { createSchemaColumn, createSchemaTableList } from '../../factories/analytics.factory';
import { setupNewQueryEditorMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 쿼리 편집기 왼쪽 테이블 목록 — 검색 성능 (WD-1284)
 * - 예전에는 검색 글자 하나에 컬럼이 걸린 테이블이 전부 자동으로 펼쳐져(데이터셋 120개 × 컬럼 수) 첫 글자에서 화면이 멈췄다.
 * - 이제 자동 펼침은 앞의 10개 테이블까지만이고, 나머지는 사용자가 눌러 펼친다. 사용자가 직접 펼친 테이블은 검색을 비워도 남는다.
 */
const SEARCH_PLACEHOLDER = '테이블 · 컬럼 검색...';

// 모킹 데이터에 src/types 타입을 적용해 API 스펙이 바뀌면 컴파일 에러로 잡는다
type MockTable = SchemaTable;

/** 편집기를 열고 스키마 모킹을 건 뒤 첫 테이블이 보일 때까지 기다린다 */
async function open(page: Page, tables: MockTable[]) {
  await setupNewQueryEditorMocks(page);
  await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', { tables });
  await page.goto('/analytics/queries/new');
  await expect(page.getByRole('button', { name: tables[0].tableName, exact: true })).toBeVisible();
}

test.describe('쿼리 편집기 테이블 검색 — 자동 펼침 상한 (WD-1284)', () => {
  const TABLE_COUNT = 120;
  // 모든 테이블이 이름(perf_ds_*)·컬럼(part) 양쪽에서 「p」에 걸리는 120개 테이블
  const tables: MockTable[] = createSchemaTableList(TABLE_COUNT, {
    tablePrefix: 'perf_ds_',
    datasetPrefix: '성능 데이터셋 ',
    columns: () => [
      createSchemaColumn({ columnName: 'id', dataType: 'BIGINT', displayName: '아이디' }),
      createSchemaColumn({ columnName: 'name', displayName: '이름' }),
      createSchemaColumn({ columnName: 'part', displayName: '부품' }),
      createSchemaColumn({ columnName: 'region', displayName: '지역' }),
    ],
  });

  test('컬럼이 걸린 테이블이 120개여도 자동으로 펼쳐지는 것은 앞의 10개뿐이다', async ({ authenticatedPage: page }) => {
    await open(page, tables);
    await page.getByPlaceholder(SEARCH_PLACEHOLDER).fill('p');

    const list = page.getByRole('group', { name: /테이블 목록/ });
    await expect(list.locator('button[aria-expanded="true"]')).toHaveCount(10);
    await expect(page.getByRole('button', { name: 'perf_ds_1', exact: true })).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('button', { name: 'perf_ds_10', exact: true })).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('button', { name: 'perf_ds_11', exact: true })).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('button', { name: 'perf_ds_120', exact: true })).toHaveAttribute('aria-expanded', 'false');
  });

  test('자동으로 펼쳐지지 않은 테이블을 눌러 펼치면, 검색을 비워도 그 테이블만 펼친 채 남는다', async ({
    authenticatedPage: page,
  }) => {
    await open(page, tables);
    const search = page.getByPlaceholder(SEARCH_PLACEHOLDER);
    await search.fill('p');

    // 검색이 적용돼(자동 펼침 10개) 있는지 먼저 확인한 뒤 접힌 테이블을 누른다
    const list = page.getByRole('group', { name: /테이블 목록/ });
    await expect(list.locator('button[aria-expanded="true"]')).toHaveCount(10);

    const last = page.getByRole('button', { name: 'perf_ds_120', exact: true });
    await expect(last).toHaveAttribute('aria-expanded', 'false');
    await last.click();
    await expect(last).toHaveAttribute('aria-expanded', 'true');

    // 검색을 비우면 자동 펼침은 사라지고 사용자가 직접 펼친 perf_ds_120 만 남는다
    await search.fill('');
    await expect(list.locator('button[aria-expanded="true"]')).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'perf_ds_120', exact: true })).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('button', { name: 'perf_ds_1', exact: true })).toHaveAttribute('aria-expanded', 'false');
  });
});

test.describe('쿼리 편집기 테이블 검색 — 상한 아래에서는 모두 펼친다 (WD-1284)', () => {
  // 앞의 3개만 zzcol 컬럼을 가진다. 테이블 이름에는 zzcol 이 없어 컬럼으로만 걸린다.
  const tables: MockTable[] = createSchemaTableList(10, {
    tablePrefix: 'small_ds_',
    datasetPrefix: '작은 데이터셋 ',
    columns: (i) =>
      i < 3
        ? [
            createSchemaColumn({ columnName: 'id', dataType: 'BIGINT', displayName: '아이디' }),
            createSchemaColumn({ columnName: 'zzcol', displayName: '특수컬럼' }),
          ]
        : [createSchemaColumn({ columnName: 'id', dataType: 'BIGINT', displayName: '아이디' })],
  });

  test('컬럼이 걸린 테이블이 상한(10개)보다 적으면 모두 자동으로 펼쳐진다', async ({ authenticatedPage: page }) => {
    await open(page, tables);
    await page.getByPlaceholder(SEARCH_PLACEHOLDER).fill('zzcol');

    const list = page.getByRole('group', { name: /테이블 목록/ });
    await expect(list.locator('button[aria-expanded="true"]')).toHaveCount(3);
    for (const name of ['small_ds_1', 'small_ds_2', 'small_ds_3']) {
      await expect(page.getByRole('button', { name, exact: true })).toHaveAttribute('aria-expanded', 'true');
    }
    // 컬럼이 걸리지 않은 테이블은 목록에서 걸러진다
    await expect(page.getByRole('button', { name: 'small_ds_4', exact: true })).toBeHidden();
  });
});

test.describe('쿼리 편집기 테이블 검색 — 자동 펼침 테이블 접기 (WD-1299)', () => {
  // 앞의 2개만 zzcol 컬럼을 가진다(자동 펼침 대상). 이름에는 zzcol 이 없어 컬럼으로만 걸린다.
  const tables: MockTable[] = Array.from({ length: 5 }, (_, i) => ({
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

  test('자동으로 펼쳐진 테이블을 누르면 접히고, 검색을 비우면 검색 전처럼 모두 접힌다', async ({
    authenticatedPage: page,
  }) => {
    await open(page, tables);
    const search = page.getByPlaceholder(SEARCH_PLACEHOLDER);
    await search.fill('zzcol');

    const first = page.getByRole('button', { name: 'small_ds_1', exact: true });
    const second = page.getByRole('button', { name: 'small_ds_2', exact: true });
    await expect(first).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('특수컬럼', { exact: true }).first()).toBeVisible();

    // 검색으로 자동 펼쳐진 테이블을 눌러도 접혀야 한다(예전에는 펼침 상태가 그대로였다)
    await first.click();
    await expect(first).toHaveAttribute('aria-expanded', 'false');
    // 접힌 테이블의 컬럼 줄은 숨겨지고, 다른 자동 펼침 테이블은 영향받지 않는다
    await expect(second).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('특수컬럼', { exact: true })).toHaveCount(1);

    // 검색을 비우면 직접 펼친 테이블이 없으므로 모두 접힌다
    await search.fill('');
    const list = page.getByRole('group', { name: /테이블 목록/ });
    await expect(list.locator('button[aria-expanded="true"]')).toHaveCount(0);
  });

  test('키보드 Enter 로도 자동 펼침 테이블을 접는다', async ({ authenticatedPage: page }) => {
    await open(page, tables);
    await page.getByPlaceholder(SEARCH_PLACEHOLDER).fill('zzcol');

    const second = page.getByRole('button', { name: 'small_ds_2', exact: true });
    await expect(second).toHaveAttribute('aria-expanded', 'true');
    await second.focus();
    await page.keyboard.press('Enter');
    await expect(second).toHaveAttribute('aria-expanded', 'false');
  });
});
