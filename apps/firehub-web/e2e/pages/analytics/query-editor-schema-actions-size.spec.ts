import { setupNewQueryEditorMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * WD-1211: 쿼리 편집기 스키마 탐색기 테이블 행의 「테이블명 삽입」「빠른 쿼리」 버튼이
 * 16×16 이라 누르기 어려웠다. 클릭 타깃을 32×32 로 키우되, 버튼이 자기 행 밖으로 넘쳐
 * 이웃 행의 버튼과 겹치지 않아야 한다(리뷰 지적 — 넘치면 가장자리 클릭이 다음 테이블로 샌다).
 */
test.describe('쿼리 편집기 테이블 행 작업 버튼 크기 (WD-1211)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupNewQueryEditorMocks(page);
    await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', {
      tables: ['orders', 'products'].map((tableName, i) => ({
        tableName,
        datasetName: tableName,
        datasetId: i + 1,
        columns: [{ columnName: 'region', dataType: 'VARCHAR', displayName: '지역' }],
      })),
    });
    await page.goto('/analytics/queries/new');
    await expect(page.getByRole('button', { name: /orders/ }).first()).toBeVisible();
  });

  test('두 버튼이 32×32 이상이고 서로 떨어져 있으며 자기 행 안에 든다', async ({
    authenticatedPage: page,
  }) => {
    const rowOf = (name: RegExp) => page.getByRole('button', { name }).first().locator('..');
    for (const name of ['orders', 'products']) {
      const row = (await rowOf(new RegExp(name)).boundingBox())!;
      const insert = (await page.getByTitle('테이블명 삽입').and(page.getByLabel(name + ' 테이블명 삽입')).boundingBox())!;
      const quick = (await page.getByTitle('빠른 쿼리').and(page.getByLabel(name + ' 빠른 쿼리')).boundingBox())!;
      expect(insert.width).toBeGreaterThanOrEqual(32);
      expect(insert.height).toBeGreaterThanOrEqual(32);
      expect(quick.width).toBeGreaterThanOrEqual(32);
      expect(quick.height).toBeGreaterThanOrEqual(32);
      expect(quick.x - (insert.x + insert.width)).toBeGreaterThanOrEqual(4);
      // 버튼 상자가 자기 행 안에 든다(0.5px 반올림 여유)
      for (const b of [insert, quick]) {
        expect(b.y).toBeGreaterThanOrEqual(row.y - 0.5);
        expect(b.y + b.height).toBeLessThanOrEqual(row.y + row.height + 0.5);
      }
    }
  });

  test('첫 행 「테이블명 삽입」 아래 가장자리를 눌러도 첫 테이블 이름이 들어간다', async ({
    authenticatedPage: page,
  }) => {
    const insert = page.getByLabel('orders 테이블명 삽입');
    await insert.hover();
    const box = (await insert.boundingBox())!;
    // 아래 가장자리 1px 안쪽 — 다음 행(products) 버튼이 위에 겹쳐 있으면 products 가 들어간다
    await page.mouse.click(box.x + box.width / 2, box.y + box.height - 1);
    const editor = page.locator('.cm-content').first();
    await expect(editor).toContainText('orders');
    await expect(editor).not.toContainText('products');
  });
});
