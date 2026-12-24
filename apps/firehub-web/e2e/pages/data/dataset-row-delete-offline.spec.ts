import { createCategories, createColumn, createDatasetDetail } from '../../factories/dataset.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetDetailMocks } from '../../fixtures/dataset.fixture';

/**
 * 오프라인에서 확정한 행 삭제가 연결된 뒤 뒤늦게 실행되지 않는다 (WD-1901).
 * vitest 는 시험용 클라이언트를 쓰므로, 실제 앱 부팅(main.tsx)이 그 기본값을 쓰는지는 여기서 본다.
 */
test('오프라인에서 확정한 행 삭제는 바로 실패하고, 연결돼도 뒤늦게 나가지 않는다', { tag: '@platform' }, async ({
  authenticatedPage: page,
}) => {
  const columns = [
    createColumn({ id: 1, columnName: 'id', displayName: 'ID', dataType: 'INTEGER', isPrimaryKey: true }),
    createColumn({ id: 2, columnName: 'name', displayName: '이름', dataType: 'TEXT', isPrimaryKey: false, columnOrder: 1 }),
  ];
  await grantDatasetPermissions(page);
  await setupDatasetDetailMocks(page, 1);
  await mockApi(page, 'GET', '/api/v1/datasets/1', createDatasetDetail({ id: 1, rowCount: 1, columns }));
  await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
  await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
  await mockApi(page, 'GET', '/api/v1/datasets/1/data', {
    columns,
    rows: [{ _id: 101, id: 1, name: 'Alice' }],
    page: 0,
    size: 50,
    totalElements: 1,
    totalPages: 1,
  });
  // page.route 는 오프라인에서도 응답할 수 있다 — 오프라인 중에는 끊어진 것으로 만들고, 연결된 뒤 닿은 삭제만 따로 센다
  let offline = false;
  let deletesAfterReconnect = 0;
  await page.route(
    (url) => url.pathname === '/api/v1/datasets/1/data/delete',
    (route) => {
      if (offline) return route.abort('internetdisconnected');
      deletesAfterReconnect += 1;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ deletedCount: 1 }) });
    },
  );

  await page.goto('/data/datasets/1?tab=data');
  await page.getByRole('checkbox', { name: '행 1 선택' }).click();
  await page.getByText('1개 행 선택됨').locator('..').getByRole('button', { name: '삭제' }).click();
  const dialog = page.getByRole('alertdialog');

  offline = true;
  await page.context().setOffline(true);
  await dialog.getByRole('button', { name: '삭제' }).click();
  await expect(page.getByText('삭제에 실패했습니다.')).toBeVisible();

  offline = false;
  await page.context().setOffline(false);
  // 멈춰 둔 삭제가 있다면 연결 직후 나간다 — 늦게 나가는 요청까지 볼 만큼 기다린다
  await page.waitForTimeout(1500);
  expect(deletesAfterReconnect).toBe(0);
  // 선택이 남아 있으면 문서가 새로 열린 것이 아니다(새로 열렸다면 위 0 은 뜻이 없다)
  await expect(page.getByText('1개 행 선택됨')).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Alice' })).toBeVisible();
});
