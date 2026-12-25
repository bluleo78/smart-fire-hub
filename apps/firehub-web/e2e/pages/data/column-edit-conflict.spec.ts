/**
 * 데이터셋 상세 — 필드 수정 창 편집 충돌 E2E (WD-1953)
 *
 * 판정 태그 @input: 충돌 창을 키보드 Enter 로 처리한 뒤의 포커스 위치는 실제 브라우저의 초점 동작이라 happy-dom 으로 잴 수 없다.
 * expected 본문·충돌 분기·다시 불러오기·덮어쓰기 값은 vitest(components/ColumnDialog.test.tsx)가 본다.
 */
import type { Route } from '@playwright/test';

import { createColumn, createDatasetDetail } from '../../factories/dataset.factory';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetDetailMocks } from '../../fixtures/dataset.fixture';

test.describe('데이터셋 필드 수정 — 충돌 뒤 다시 불러오기의 포커스 (WD-1953)', { tag: '@input' }, () => {
  test('Enter 로 「다시 불러오기」를 누르면 수정 창이 최신 값으로 남고 포커스가 그 창 안에 있다', async ({
    authenticatedPage: page,
  }) => {
    await grantDatasetPermissions(page);
    await setupDatasetDetailMocks(page, 1);
    let columns = [createColumn({ id: 2, columnName: 'memo', displayName: '메모', isPrimaryKey: false })];
    // 상세 기본 모킹보다 나중에 등록해 이쪽이 이긴다
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/1',
      (route: Route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(createDatasetDetail({ id: 1, columns })),
        });
      },
    );
    await page.route(
      (url) => url.pathname === '/api/v1/datasets/1/columns/2',
      (route: Route) => {
        // 창을 연 사이 다른 사용자가 표시명을 바꿨다
        columns = [{ ...columns[0], displayName: '남이 바꾼 표시명' }];
        return route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 409,
            code: 'EDIT_CONFLICT',
            message: '이 필드는 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.',
          }),
        });
      },
    );

    await page.goto('/data/datasets/1');
    await page.getByRole('tab', { name: '필드' }).click();
    await page.getByRole('button', { name: 'memo 편집' }).click();
    const dialog = page.getByRole('dialog', { name: '필드 수정' });
    await dialog.getByLabel('표시명').fill('내 표시명');
    await dialog.getByLabel('표시명').press('Enter');

    const conflict = page.getByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
    await expect(conflict).toBeVisible();
    await conflict.getByRole('button', { name: '다시 불러오기' }).focus();
    await page.keyboard.press('Enter');

    await expect(conflict).toBeHidden();
    await expect(dialog.getByLabel('표시명')).toHaveValue('남이 바꾼 표시명');
    // 포커스가 body 로 떨어지지 않고 수정 창 안에 있다
    await expect(dialog.locator(':focus')).toHaveCount(1);
  });
});
