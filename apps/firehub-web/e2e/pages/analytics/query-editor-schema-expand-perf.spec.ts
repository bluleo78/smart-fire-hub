import type { Page } from '@playwright/test';

import type { SchemaTable } from '../../../src/types/analytics';
import { createSchemaColumn, createSchemaTableList } from '../../factories/analytics.factory';
import { setupNewQueryEditorMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 쿼리 편집기 왼쪽 테이블 목록 — 펼침·접기 성능 (WD-1395)
 * - 예전에는 테이블 하나를 펼치면 새 Set 이 목록 props 로 내려가 150개 줄이 전부 다시 그려졌다.
 * - 이제 줄이 memo 컴포넌트라 펼침이 바뀐 줄(과 활성 줄이 옮겨 간 직전·직후 줄)만 다시 그려진다.
 * - 시간(ms) 대신 E2E 빌드가 노출하는 줄별 커밋 횟수(window.__schemaRowRenders)로 가른다.
 */
/** 검색창 placeholder */
const SEARCH_PLACEHOLDER = '테이블 · 컬럼 검색...';

/** 편집기를 열고 스키마 모킹을 건 뒤 첫 테이블이 보일 때까지 기다린다 */
async function open(page: Page, tables: SchemaTable[]) {
  await setupNewQueryEditorMocks(page);
  await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', { tables });
  await page.goto('/analytics/queries/new');
  await expect(page.getByRole('button', { name: tables[0].tableName, exact: true })).toBeVisible();
}

/** 줄별 커밋 횟수 스냅샷 */
async function readRenders(page: Page): Promise<Record<string, number>> {
  return page.evaluate(() => ({
    ...(window as unknown as { __schemaRowRenders?: Record<string, number> }).__schemaRowRenders,
  }));
}

/** before 보다 횟수가 늘어난 줄 이름(새로 생긴 키 포함) */
function changedRows(before: Record<string, number>, after: Record<string, number>): string[] {
  return Object.keys(after).filter((name) => after[name] > (before[name] ?? 0));
}

const tables: SchemaTable[] = createSchemaTableList(150, {
  tablePrefix: 'perf_ds_',
  datasetPrefix: '성능 데이터셋 ',
  columns: () => [
    createSchemaColumn({ columnName: 'id', dataType: 'BIGINT', displayName: '아이디' }),
    createSchemaColumn({ columnName: 'name', displayName: '이름' }),
    createSchemaColumn({ columnName: 'part', displayName: '부품' }),
    createSchemaColumn({ columnName: 'region', displayName: '지역' }),
  ],
});

test('테이블 하나를 펼치고 접어도 다른 줄은 다시 그리지 않는다 (WD-1395)', async ({ authenticatedPage: page }) => {
  await open(page, tables);
  const target = page.getByRole('button', { name: 'perf_ds_75', exact: true });
  const before = await readRenders(page);
  expect(Object.keys(before)).toHaveLength(150); // 카운터가 켜져 있음을 먼저 보장
  await target.click();
  await expect(target).toHaveAttribute('aria-expanded', 'true');
  const afterOpen = await readRenders(page);
  // 클릭 = 포커스(활성 줄 이동: 직전 활성 perf_ds_1) + 토글 — 이 두 줄만 다시 그려진다
  expect(changedRows(before, afterOpen).sort()).toEqual(['perf_ds_1', 'perf_ds_75']);
  await target.click();
  await expect(target).toHaveAttribute('aria-expanded', 'false');
  expect(changedRows(afterOpen, await readRenders(page))).toEqual(['perf_ds_75']);
});

test('검색 중 자동 펼침 줄을 접어도 다른 줄은 다시 그리지 않는다 (WD-1395)', async ({ authenticatedPage: page }) => {
  await open(page, tables);
  await page.getByPlaceholder(SEARCH_PLACEHOLDER).fill('p');
  const list = page.getByRole('group', { name: /테이블 목록/ });
  await expect(list.locator('button[aria-expanded="true"]')).toHaveCount(10);
  const before = await readRenders(page);
  const second = page.getByRole('button', { name: 'perf_ds_2', exact: true });
  await second.click();
  await expect(second).toHaveAttribute('aria-expanded', 'false');
  await expect(list.locator('button[aria-expanded="true"]')).toHaveCount(9);
  expect(changedRows(before, await readRenders(page)).sort()).toEqual(['perf_ds_1', 'perf_ds_2']);
});

test.describe('검색어 변경 (WD-1395)', () => {
  // 컬럼은 id/name/region — 검색어 perf_ds_1 이 컬럼에 걸리지 않아 이름으로만 걸린 줄의 table 객체가 그대로다
  const searchTables: SchemaTable[] = createSchemaTableList(150, {
    tablePrefix: 'perf_ds_',
    datasetPrefix: '성능 데이터셋 ',
    columns: () => [
      createSchemaColumn({ columnName: 'id', dataType: 'BIGINT', displayName: '아이디' }),
      createSchemaColumn({ columnName: 'name', displayName: '이름' }),
      createSchemaColumn({ columnName: 'region', displayName: '지역' }),
    ],
  });
  // 검색어 perf_ds_1 에 이름으로 남는 줄: 1, 10~19, 100~150 (62개)
  const KEPT: string[] = searchTables.map((t) => t.tableName).filter((n) => n.includes('perf_ds_1'));

  test('검색어가 바뀌어도 이름으로 남은 줄은 다시 그리지 않는다 (WD-1395)', async ({ authenticatedPage: page }) => {
    await open(page, searchTables);
    const search = page.getByPlaceholder(SEARCH_PLACEHOLDER);
    const before = await readRenders(page);
    await search.fill('perf_ds_1');
    await expect(page.getByRole('button', { name: 'perf_ds_2', exact: true })).toHaveCount(0); // 지연 렌더 끝
    const afterFilter = await readRenders(page);
    expect(changedRows(before, afterFilter).filter((n) => KEPT.includes(n))).toEqual([]);
    // 검색 지움: 남아 있던 줄은 그대로, 걸러졌던 88줄만 새로 마운트된다
    await page.getByRole('button', { name: '검색어 지우기' }).click();
    await expect(page.getByRole('button', { name: 'perf_ds_2', exact: true })).toHaveCount(1);
    expect(changedRows(afterFilter, await readRenders(page)).filter((n) => KEPT.includes(n))).toEqual([]);
  });

  test('검색으로 목록이 바뀐 뒤에도 방향키·Home·End 가 걸러진 목록을 따른다 (WD-1395)', async ({ authenticatedPage: page }) => {
    await open(page, searchTables);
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

  test('일치 0건 뒤 검색을 지우면 목록과 Tab 정지 하나가 돌아온다 (WD-1395)', async ({ authenticatedPage: page }) => {
    await open(page, searchTables);
    const search = page.getByPlaceholder(SEARCH_PLACEHOLDER);
    await search.fill('zz_none');
    await expect(page.getByText('일치하는 테이블이 없습니다')).toBeVisible();
    await search.fill('');
    const list = page.getByRole('group', { name: /테이블 목록/ });
    await expect(list.locator('button[aria-expanded]:not([aria-haspopup])')).toHaveCount(150);
    await expect(list.locator('button[aria-expanded]:not([aria-haspopup])[tabindex="0"]')).toHaveCount(1);
  });
});
