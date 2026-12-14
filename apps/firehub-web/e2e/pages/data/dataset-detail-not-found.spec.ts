import { createDatasets } from '../../factories/dataset.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { setupDatasetMocks } from '../../fixtures/dataset.fixture';

/**
 * 데이터셋 상세 — 존재하지 않는 ID 처리 (WD-1436)
 *
 * 404 안내·최근 접근 이력·500 토스트 등 한 화면 안의 단언은 vitest(DatasetDetailPage.test.tsx)로 옮겼다.
 * 여기에는 목록 → 상세 → 「목록으로」 → 목록을 가로지르는 캐시 무효화 흐름(@flow)만 남긴다.
 * WD-581: 목록 캐시(staleTime 30초)가 살아 있는 동안 돌아오므로, 무효화하지 않으면 목록 GET 이 다시 나가지 않는다.
 */
test.describe('데이터셋 상세 — 존재하지 않는 ID 처리 (#96, WD-581)', () => {
  test('목록에서 연 데이터셋이 404 면 「목록으로」에서 목록을 다시 받아 지워진 행이 남지 않는다 (WD-581)', { tag: '@flow' }, async ({
    authenticatedPage: page,
  }) => {
    await setupDatasetMocks(page);
    // 목록 캐시(staleTime 30초)가 살아 있는 동안 돌아오므로, 무효화하지 않으면 목록 GET 이 다시 나가지 않는다
    const listCapture = await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse(createDatasets(5)), {
      capture: true,
    });
    await mockApi(page, 'GET', '/api/v1/datasets/1', { message: '데이터셋을 찾을 수 없습니다.' }, { status: 404 });

    await page.goto('/data/datasets');
    await expect(page.getByRole('cell', { name: '데이터셋 1', exact: true })).toBeVisible();
    await expect.poll(() => listCapture.requests.length).toBe(1);

    // 행을 눌러 상세로 간다(앱 안 이동이라 목록 캐시가 유지된다)
    await page.getByRole('cell', { name: '데이터셋 1', exact: true }).click();
    await expect(page.getByRole('heading', { name: '데이터셋을 찾을 수 없습니다.' })).toBeVisible();
    await page.getByRole('button', { name: '목록으로' }).click();

    await expect(page).toHaveURL(/\/data\/datasets$/);
    await expect.poll(() => listCapture.requests.length).toBeGreaterThan(1);
  });
});
