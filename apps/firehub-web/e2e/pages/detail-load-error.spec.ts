import { createSavedQueryList, createSchemaInfo } from '../factories/analytics.factory';
import { createPageResponse,mockApi } from '../fixtures/api-mock';
import { expect, test } from '../fixtures/auth.fixture';

/**
 * 상세 조회 실패 — 다시 시도도 실패하면 오류 제목으로 포커스가 돌아온다 (WD-1228)
 *
 * 404(와 잘못된 id)만 「찾을 수 없음」, 그 밖은 다시 시도할 수 있는 「불러오지 못함」이라는 안내 문구·상태 자체
 * (쿼리·차트·파이프라인·대시보드의 500·403·404·복구·저장 뒤 재조회 실패·네트워크 끊김)는 vitest 로 옮겼다
 * (src/pages/commonRoutes.test.tsx — WD-1440). 포커스 이동은 happy-dom 이 거짓 통과하므로 이 시험만 E2E 에 남긴다(@input).
 */
test.describe('상세 조회 실패 — 포커스 (WD-1228)', () => {
  // 네 화면이 같은 ResourceEntryFailure 를 쓰므로 쿼리 상세 하나로 충분하다
  test('쿼리 — 다시 시도도 실패하면 오류 제목으로 포커스가 돌아온다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/analytics/queries/schema', createSchemaInfo());
    await mockApi(page, 'GET', '/api/v1/analytics/queries/folders', []);
    await mockApi(page, 'GET', '/api/v1/analytics/queries', createPageResponse(createSavedQueryList(3)));
    await mockApi(page, 'GET', '/api/v1/analytics/queries/1', { message: '서버 오류' }, { status: 500 });
    await page.goto('/analytics/queries/1');

    const heading = page.getByRole('heading', { name: '쿼리 정보를 불러오지 못했습니다.' });
    await expect(heading).toBeVisible();
    await page.getByRole('button', { name: '다시 시도' }).click();

    // 재시도 중 스켈레톤으로 바뀌어 옛 제목이 사라졌다가(클릭 직후 옛 제목으로 통과하지 않게 먼저 확인),
    // 다시 실패하면 새로 뜬 제목이 포커스를 받는다
    await expect(heading).toHaveCount(0);
    await expect(heading).toBeVisible();
    await expect(heading).toBeFocused();
  });
});
