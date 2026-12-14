import type { Page } from '@playwright/test';

import type { DatasetResponse } from '@/types/dataset';

import { createCategories, createDatasets } from '../../factories/dataset.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/** 서버(DatasetSort)처럼 sortBy·sortDir 파라미터를 받아 정렬해 응답하는 목록 모킹 (WD-1186) */
async function mockDatasetsSorted(page: Page, content: DatasetResponse[]) {
  await page.route((url) => url.pathname === '/api/v1/datasets', (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const params = new URL(route.request().url()).searchParams;
    const sortBy = params.get('sortBy');
    const sortDir = params.get('sortDir');
    const rows = [...content];
    if (sortBy === 'name') rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) * (sortDir === 'desc' ? -1 : 1));
    else if (sortBy === 'createdAt') rows.sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0) * (sortDir === 'desc' ? -1 : 1));
    else if (sortBy === 'id') rows.sort((a, b) => (a.id - b.id) * (sortDir === 'desc' ? -1 : 1));
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createPageResponse(rows)) });
  });
}

/**
 * 이슈 #80 회귀 테스트 — 데이터셋 목록 컬럼 헤더 클릭 정렬
 * WD-1436: aria-sort 토글·행 순서·서버 정렬 파라미터·받는 중 표시·연속 클릭은 happy-dom 으로 옮겼다
 * (src/pages/data/DatasetListPage.filters.test.tsx). 여기에는 페이지를 새로 열고(goto) 뒤로가기(goBack)로
 * 주소가 되돌아간 뒤의 순환만 남겼다(@platform — 하드 이동은 happy-dom 이 못 한다).
 */
test.describe('데이터셋 목록 — 컬럼 헤더 정렬 (#80)', () => {
  /**
   * 이슈 #358 — 뒤로가기로 정렬 상태가 되돌아간 뒤의 클릭도 URL 기준으로 이어져야 한다.
   * (클릭 시점 기준값을 ref 로 들고 있으므로, 히스토리 이동 시 재동기화되는지 확인)
   */
  test('뒤로가기로 정렬 상태가 바뀐 뒤에도 순환이 URL 기준으로 이어진다 (이슈 #358)', { tag: '@platform' }, async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockDatasetsSorted(page, createDatasets(3));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);

    await page.goto('/data/datasets?sort=name&order=asc');
    const nameHeader = page.getByRole('columnheader', { name: /이름/ });
    await expect(nameHeader).toHaveAttribute('aria-sort', 'ascending');

    await page.goto('/data/datasets?sort=name&order=desc');
    await expect(nameHeader).toHaveAttribute('aria-sort', 'descending');

    // 뒤로 → asc 로 복귀. 이후 클릭은 URL(asc) 기준으로 desc → none 순환해야 한다
    await page.goBack();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'ascending');
    await nameHeader.getByRole('button').click();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'descending');
    await nameHeader.getByRole('button').click();
    await expect(nameHeader).toHaveAttribute('aria-sort', 'none');
  });
});
