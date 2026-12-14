import { createAdminJobRow } from '../../factories/ai-insight.factory';
import { mockProactiveAdminPermissions, setupJobListMocks } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 스마트 작업 탭 마운트 유지 E2E (WD-1401).
 *
 * 「내 작업」 ↔ 「워크스페이스 전체」 탭을 오갈 때마다 목록 표를 처음부터 다시 그리면(수십~수백 행) 전환이 느리다.
 * 한 번 연 탭은 마운트를 유지하고 숨기기만 해 돌아올 때 DOM 을 다시 만들지 않게 한다.
 * 같은 DOM 요소가 남는지·요청 횟수·폴링 정지·staleTime 은 src/pages/ai-insights/ProactiveJobListPage.more.test.tsx 로 옮겼다(WD-1438).
 * 여기에는 숨은 패널이 접근성 트리에서 빠지는지(숨김이 CSS 클래스라 happy-dom 이 못 봄)만 남긴다.
 */

test.describe('스마트 작업 탭 마운트 유지 (WD-1401)', () => {
  test('한 번 연 탭으로 돌아오면 목록을 새로 그리지 않고, 숨은 내 작업 패널은 접근성 트리에서 빠진다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupJobListMocks(page, 30);
    await mockApi(page, 'GET', '/api/v1/proactive/admin/jobs', [
      createAdminJobRow({ id: 10, name: '남의 작업 A', ownerName: '홍길동' }),
      createAdminJobRow({ id: 11, name: '남의 작업 B', ownerName: '김철수' }),
    ]);
    await mockProactiveAdminPermissions(page);

    await page.goto('/ai-insights/jobs');
    // 권한 조회 전에는 탭 없이 목록만 그리다 권한이 오면 탭 안으로 옮겨 다시 마운트된다 — 탭이 뜬 뒤에 표식을 단다
    await expect(page.getByRole('tab', { name: '워크스페이스 전체' })).toBeVisible();
    const myLink = page.getByRole('link', { name: '잡 1', exact: true });
    await expect(myLink).toBeVisible();
    // DOM 요소에 표식을 달아 두고, 다시 그려지면(요소가 새로 만들어지면) 표식이 사라지는 것으로 잡는다
    await myLink.evaluate((el) => {
      (el as HTMLElement).dataset.wd1401 = 'kept';
    });

    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();
    await expect(page.getByTestId('workspace-job-10')).toBeVisible();
    // 숨은 내 작업 패널은 접근성 트리에서 빠진다
    await expect(page.getByRole('link', { name: '잡 1', exact: true })).toHaveCount(0);

    await page.getByRole('tab', { name: '내 작업' }).click();
    await expect(page.getByRole('link', { name: '잡 1', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: '잡 1', exact: true })).toHaveAttribute('data-wd1401', 'kept');
  });
});
