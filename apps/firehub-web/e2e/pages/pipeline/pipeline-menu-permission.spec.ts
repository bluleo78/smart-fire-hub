import { createPipelines } from '../../factories/pipeline.factory';
import { setupAdminAuth } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { gotoWithPermissions, nextFrame, sidebarLink } from '../../fixtures/permission-nav';
import { grantPipelinePermissions, setupPipelineMocks } from '../../fixtures/pipeline.fixture';

/**
 * 파이프라인 메뉴·목록 라우트 권한 (WD-1307).
 *
 * 서버 GET /pipelines 는 pipeline:read 를 요구하는데, 예전에는 권한이 없는 비 ADMIN 에게도 「파이프라인」 메뉴가 보이고
 * 목록이 표 머리글 + 권한 안내만 그렸다. 이제 메뉴는 숨기고 라우트에서 진입부터 막으며, 메뉴가 모두 숨은 「자동화」 그룹 제목도 감춘다.
 */

const FORBIDDEN_MESSAGE = '이 화면을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.';

test.describe('파이프라인 메뉴·목록 권한 — pipeline:read', () => {
  test('pipeline:read 가 없으면 파이프라인 메뉴가 없고 /pipelines 는 권한 안내만 보인다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/auth/me/permissions', ['apiconnection:read']);
    // 목록 API 가 불리는지 잡는다 — 가드가 진입부터 막으면 한 번도 불리지 않아야 한다.
    const listRequests: string[] = [];
    await page.route(
      (url) => url.pathname === '/api/v1/pipelines',
      (route) => {
        listRequests.push(route.request().url());
        return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ message: 'forbidden' }) });
      },
    );

    await gotoWithPermissions(page, '/pipelines');
    await nextFrame(page);

    await expect(page.getByTestId('screen-forbidden')).toHaveText(FORBIDDEN_MESSAGE);
    await expect(page).toHaveURL(/\/pipelines$/);
    await expect(sidebarLink(page, '파이프라인')).toHaveCount(0);
    await expect(sidebarLink(page, 'API 연결')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: '파이프라인 관리' })).toHaveCount(0);
    expect(listRequests).toHaveLength(0);
  });

  test('권한이 하나도 없으면 자동화 그룹이 보이지 않는다', async ({ authenticatedPage: page }) => {
    await gotoWithPermissions(page, '/');
    await nextFrame(page);

    await expect(page.getByRole('navigation').getByText('자동화')).toHaveCount(0);
  });

  test('pipeline:read 가 있으면 메뉴가 보이고 목록이 열린다', async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page, ['pipeline:read']);
    await setupPipelineMocks(page, 3);

    await gotoWithPermissions(page, '/');
    await sidebarLink(page, '파이프라인').click();

    await expect(page.getByRole('heading', { name: '파이프라인 관리' })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: createPipelines(3)[0].name }).first()).toBeVisible();
  });

  test('ADMIN 은 권한 코드 없이도 메뉴와 목록이 보인다', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    // 권한 코드를 비워도 ADMIN 역할이면 보여야 한다.
    await mockApi(page, 'GET', '/api/v1/auth/me/permissions', []);
    await setupPipelineMocks(page, 3);

    await gotoWithPermissions(page, '/');
    await expect(sidebarLink(page, '파이프라인')).toBeVisible();
    await sidebarLink(page, '파이프라인').click();

    await expect(page.getByRole('heading', { name: '파이프라인 관리' })).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: createPipelines(3)[0].name }).first()).toBeVisible();
  });
});
