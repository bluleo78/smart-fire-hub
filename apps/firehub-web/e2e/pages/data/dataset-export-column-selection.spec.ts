import type { Page } from '@playwright/test';

import { createDataset } from '../../factories/dataset.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 내보내기 다이얼로그 컬럼 선택 (WD-1341).
 * 예전에는 「빈 배열 = 전체」라는 중의적 상태 때문에 「선택 해제」가 아무것도 해제하지 못했고
 * 마지막 체크를 풀면 다시 전체가 되었다. 이제 0개는 0개로 유지되고 내보내기는 막힌다.
 */
test.describe('내보내기 다이얼로그 — 컬럼 선택', () => {
  const datasets = [
    createDataset({ id: 1, name: '고객 데이터셋', storageType: 'TABLE', originType: 'SOURCE', status: 'CERTIFIED' }),
  ];
  const HINT = '컬럼을 1개 이상 선택하세요';

  /** 목록 → 내보내기 다이얼로그를 열고, 내보내기 POST 본문을 모아 둔다. */
  async function openDialog(page: Page) {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse(datasets));
    await mockApi(page, 'GET', '/api/v1/datasets/1/export/estimate', {
      rowCount: 2,
      async: false,
      hasGeometryColumn: false,
      columns: [
        { columnName: 'row_id', displayName: 'row_id', isGeometry: false },
        { columnName: 'val', displayName: 'val', isGeometry: false },
      ],
    });
    const bodies: Record<string, unknown>[] = [];
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/1/export',
      (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        bodies.push(route.request().postDataJSON());
        return route.fulfill({ status: 200, contentType: 'text/csv', body: 'row_id,val\n1,a' });
      },
    );
    await page.goto('/data/datasets');
    await page.getByRole('button', { name: '내보내기' }).first().click({ force: true });
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('checkbox', { name: /val/ })).toBeVisible();
    return { dialog, bodies };
  }

  test('(a) 「선택 해제」는 모두 해제하고 내보내기를 막는다', async ({ authenticatedPage: page }) => {
    const { dialog } = await openDialog(page);
    await dialog.getByRole('button', { name: '선택 해제' }).click();
    await expect(dialog.getByRole('checkbox', { name: /row_id/ })).not.toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: /val/ })).not.toBeChecked();
    await expect(dialog.getByRole('button', { name: '전체 선택' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '내보내기' })).toBeDisabled();
    await expect(dialog.getByText(HINT)).toBeVisible();
  });

  test('(b) 마지막 하나를 해제하면 전체로 돌아가지 않고 0개를 유지한다', async ({ authenticatedPage: page }) => {
    const { dialog } = await openDialog(page);
    await dialog.getByRole('button', { name: '선택 해제' }).click();
    await dialog.getByRole('checkbox', { name: /val/ }).check();
    await dialog.getByRole('checkbox', { name: /val/ }).uncheck();
    await expect(dialog.getByRole('checkbox', { name: /row_id/ })).not.toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: /val/ })).not.toBeChecked();
    await expect(dialog.getByText(HINT)).toBeVisible();
    await expect(dialog.getByRole('button', { name: '내보내기' })).toBeDisabled();
  });

  test('(c) 0개에서 val 만 체크하면 val 만 내보낸다', async ({ authenticatedPage: page }) => {
    const { dialog, bodies } = await openDialog(page);
    await dialog.getByRole('button', { name: '선택 해제' }).click();
    await dialog.getByRole('checkbox', { name: /val/ }).check();
    await expect(dialog.getByRole('checkbox', { name: /val/ })).toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: /row_id/ })).not.toBeChecked();
    await expect(dialog.getByText(HINT)).toHaveCount(0);
    const exportBtn = dialog.getByRole('button', { name: '내보내기' });
    await expect(exportBtn).toBeEnabled();
    await exportBtn.click();
    await expect.poll(() => bodies.length).toBe(1);
    expect(bodies[0].columns).toEqual(['val']);
  });

  test('(d) 「전체 선택」은 모두 체크하고 columns 를 보내지 않는다', async ({ authenticatedPage: page }) => {
    const { dialog, bodies } = await openDialog(page);
    await dialog.getByRole('button', { name: '선택 해제' }).click();
    await dialog.getByRole('button', { name: '전체 선택' }).click();
    await expect(dialog.getByRole('checkbox', { name: /row_id/ })).toBeChecked();
    await expect(dialog.getByRole('checkbox', { name: /val/ })).toBeChecked();
    await dialog.getByRole('button', { name: '내보내기' }).click();
    await expect.poll(() => bodies.length).toBe(1);
    expect(bodies[0].columns).toBeUndefined();
  });

  test('(e) 일부 선택 뒤 나머지를 체크해 전체가 되면 columns 를 보내지 않는다', async ({ authenticatedPage: page }) => {
    const { dialog, bodies } = await openDialog(page);
    await dialog.getByRole('button', { name: '선택 해제' }).click();
    await dialog.getByRole('checkbox', { name: /val/ }).check();
    await dialog.getByRole('checkbox', { name: /row_id/ }).check();
    await expect(dialog.getByRole('button', { name: '선택 해제' })).toBeVisible();
    await dialog.getByRole('button', { name: '내보내기' }).click();
    await expect.poll(() => bodies.length).toBe(1);
    expect(bodies[0].columns).toBeUndefined();
  });

  test('(f) 건드리지 않고 바로 내보내면 columns 를 보내지 않는다', async ({ authenticatedPage: page }) => {
    const { dialog, bodies } = await openDialog(page);
    await dialog.getByRole('button', { name: '내보내기' }).click();
    await expect.poll(() => bodies.length).toBe(1);
    expect(bodies[0].columns).toBeUndefined();
  });

  test('(g) GeoJSON 은 GEOMETRY 컬럼을 해제하면 막고 이유를 보인다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse(datasets));
    await mockApi(page, 'GET', '/api/v1/datasets/1/export/estimate', {
      rowCount: 2,
      async: false,
      hasGeometryColumn: true,
      columns: [
        { columnName: 'name', displayName: 'name', isGeometry: false },
        { columnName: 'geom', displayName: 'geom', isGeometry: true },
      ],
    });
    await page.goto('/data/datasets');
    await page.getByRole('button', { name: '내보내기' }).first().click({ force: true });
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('button', { name: 'GeoJSON' }).click();
    await dialog.getByRole('checkbox', { name: /geom/ }).uncheck();
    await expect(dialog.getByText('GeoJSON 은 GEOMETRY 컬럼을 선택해야 합니다')).toBeVisible();
    await expect(dialog.getByRole('button', { name: '내보내기' })).toBeDisabled();
    await dialog.getByRole('checkbox', { name: /geom/ }).check();
    await expect(dialog.getByRole('button', { name: '내보내기' })).toBeEnabled();
  });

  test('(h) 컬럼이 없는 데이터셋은 막지 않는다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/dataset-categories', []);
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse(datasets));
    await mockApi(page, 'GET', '/api/v1/datasets/1/export/estimate', {
      rowCount: 0,
      async: false,
      hasGeometryColumn: false,
      columns: [],
    });
    await page.goto('/data/datasets');
    await page.getByRole('button', { name: '내보내기' }).first().click({ force: true });
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('포맷 선택')).toBeVisible(); // estimate 로드 뒤에만 단언
    await expect(dialog.getByRole('button', { name: '내보내기' })).toBeEnabled();
    await expect(dialog.getByText(HINT)).toHaveCount(0);
  });

  test('(i) 안내 문구가 없을 때 알림 영역은 높이를 차지하지 않고 간격도 만들지 않는다 (WD-1341 리뷰 후속)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const { dialog } = await openDialog(page);
    const status = dialog.getByRole('status');
    const box = await status.boundingBox();
    // 마지막 컬럼 줄이 목록 상자의 맨 아래 — 그 아래 알림 영역이 붙어 있어야 한다
    const lastRow = await dialog.locator('label').last().boundingBox();
    if (!box || !lastRow) throw new Error('알림 영역 또는 컬럼 줄의 위치를 잴 수 없다');
    expect(box.height).toBe(0);
    // 목록 상자 테두리·패딩(border 1 + p-2 8 = 9px)을 뺀 값이 0 이면 8px 빈칸이 없다
    const gap = Math.round(box.y - (lastRow.y + lastRow.height));
    expect(gap).toBeLessThanOrEqual(9);
    await dialog.getByRole('button', { name: '선택 해제' }).click();
    await expect(status).toHaveText(HINT);
  });
});
