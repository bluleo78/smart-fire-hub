import { setupNewQueryEditorMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { holdApi } from '../../fixtures/hold-api';

/**
 * 쿼리 편집기 왼쪽 테이블 목록 — 다시 시도 버튼 크기 (WD-912)
 * 불러오는 중·빈 상태·오류·다시 시도(잠금·포커스 유지) 상태 전이는 QueryEditorPage.test.tsx 로 옮겼다(WD-1437).
 * 여기에는 happy-dom 이 재지 못하는 「다시 시도」 버튼 높이(@layout)와, 키보드로 눌러도 포커스가 버튼에 남는지(@input)만 남긴다.
 */
test.describe('쿼리 편집기 테이블 목록 오류 — 다시 시도 크기 (WD-912)', { tag: '@layout' }, () => {
  test('조회가 실패하면 보이는 「다시 시도」 버튼은 높이가 32px 이상이다', async ({ authenticatedPage: page }) => {
    await setupNewQueryEditorMocks(page);
    await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', { message: '스키마 조회 실패(테스트)' }, { status: 500 });
    await page.goto('/analytics/queries/new');

    // 전역 retry 가 1회라 오류는 약 1초 뒤에 나타난다(WD-912).
    await expect(page.getByRole('alert')).toContainText('테이블 정보를 불러오지 못했습니다.', { timeout: 10000 });
    const box = await page.getByRole('button', { name: '다시 시도' }).boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(32);
  });
});

test.describe('쿼리 편집기 테이블 목록 오류 — 다시 시도 포커스 (WD-912)', { tag: '@input' }, () => {
  test('키보드로 다시 시도를 누르면 잠긴 채(aria-disabled) 포커스가 버튼에 남고, 성공하면 목록이 나온다', async ({
    authenticatedPage: page,
  }) => {
    const schemaPath = '/api/v1/analytics/queries/schema';
    await setupNewQueryEditorMocks(page);
    await mockApi(page, 'GET', schemaPath, { message: '스키마 조회 실패(테스트)' }, { status: 500 });
    await page.goto('/analytics/queries/new');
    await expect(page.getByRole('alert')).toContainText('테이블 정보를 불러오지 못했습니다.', { timeout: 10000 });
    const retry = page.getByRole('button', { name: '다시 시도' });

    // 같은 경로를 다시 잡으면 나중 route 가 우선한다. 다시 시도 응답을 붙잡아 진행 중 상태를 확인한다.
    const { release } = await holdApi(page, 'GET', schemaPath, 200, {
      tables: [
        {
          tableName: 't_orders',
          datasetName: '주문',
          datasetId: 1,
          columns: [{ columnName: 'region', dataType: 'VARCHAR', displayName: '지역' }],
        },
      ],
    });
    // 키보드로 누른다 — native disabled 면 포커스가 body 로 떨어지므로 aria-disabled 잠금(PendingButton)이어야 한다.
    await retry.focus();
    await page.keyboard.press('Enter');
    await expect(retry).toHaveAttribute('aria-disabled', 'true');
    await expect(retry).toBeFocused();

    release();
    await expect(page.getByRole('button', { name: 't_orders', exact: true })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
});
