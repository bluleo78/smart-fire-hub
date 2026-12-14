import type { AnalyticsAdminItem } from '../../../src/types/analytics';
import {
  mockAnalyticsAdminPermissions,
  setupChartListMocks,
  setupDashboardListMocks,
  setupQueryListMocks,
} from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { holdApi } from '../../fixtures/hold-api';

/**
 * 워크스페이스 분석 자산 관리 E2E (WD-199).
 *
 * 대시보드·차트·저장 쿼리의 수정·삭제는 작성자 한정이라, 작성자가 정지·제거되면 그가 공유한 자산을 아무도(관리자도) 정리할 수 없었다.
 * analytics:admin 이 있으면 세 목록 화면의 「워크스페이스 전체」 보기에서 남의 자산을 최소 정보로 보고 공유 해제·삭제만 할 수 있다
 * (WD-192 스마트 작업 「워크스페이스 전체」와 같은 방식). 권한이 없으면 탭 자체가 없다.
 */

function createAdminItem(overrides?: Partial<AnalyticsAdminItem>): AnalyticsAdminItem {
  return {
    id: 10,
    name: '남의 자산',
    ownerId: 99,
    ownerName: '홍길동',
    ownerActive: true,
    isShared: true,
    updatedAt: '2026-10-20T09:00:00',
    ...overrides,
  };
}

test.describe('분석 자산 「워크스페이스 전체」 보기 (WD-199)', () => {

  test('관리자 — 검색 초기화를 Enter 로 누르면 초점이 검색 입력으로 간다 (WD-985)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupChartListMocks(page, 1);
    await mockAnalyticsAdminPermissions(page);
    await mockApi(page, 'GET', '/api/v1/analytics/admin/queries', [
      createAdminItem({ id: 31, name: '매출 쿼리', ownerName: '홍길동' }),
    ]);
    await setupQueryListMocks(page, 1);

    await page.goto('/analytics/queries');
    await page.getByRole('tab', { name: '워크스페이스 전체' }).click();
    const input = page.getByPlaceholder('이름·작성자 검색...');
    await input.fill('없는말');
    const reset = page.getByRole('button', { name: '검색 초기화' });
    await expect(reset).toBeVisible();
    // 키보드로 누르면 버튼이 사라져도 초점이 body 로 떨어지지 않고 검색 입력으로 가야 한다
    await reset.focus();
    await page.keyboard.press('Enter');
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();
  });

  // WD-524: 공유 해제 확인 창의 「공유 해제」를 더블클릭하면 닫힘 애니메이션 동안 남은 버튼이 두 번째 클릭을 받아
  // unshare POST 가 두 번 나갔다. 응답을 붙잡아 진행 중에도 두 번째 요청이 나가지 않는지 세 종류 모두 본다.
  test('관리자 — 공유 해제 확인 창의 「공유 해제」를 더블클릭해도 unshare 요청은 한 번만 나간다 (WD-524)', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await mockAnalyticsAdminPermissions(page);
    await setupDashboardListMocks(page, 1);
    await setupChartListMocks(page, 1);
    await setupQueryListMocks(page, 1);

    for (const [kind, entity, id] of [
      ['dashboards', '대시보드', 40],
      ['charts', '차트', 41],
      ['queries', '쿼리', 42],
    ] as const) {
      const name = `공유된 ${entity}`;
      await mockApi(page, 'GET', `/api/v1/analytics/admin/${kind}`, [createAdminItem({ id, name })]);
      const unshare = await holdApi(page, 'POST', `/api/v1/analytics/admin/${kind}/${id}/unshare`, 200, {});

      await page.goto(`/analytics/${kind}`);
      await page.getByRole('tab', { name: '워크스페이스 전체' }).click();
      await page.getByTestId(`workspace-analytics-${kind}-${id}`).getByRole('button', { name: `${name} 공유 해제` }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: '공유 해제' }).dblclick();

      // 첫 요청이 붙잡힌 동안 두 번째 클릭이 요청을 더 보내지 않아야 한다
      await expect.poll(() => unshare.requests.length).toBe(1);
      // 두 클릭은 같은 틱에 요청을 보내므로 첫 요청이 붙잡힌 시점에 둘째도 이미 나가 있다 — 화면 한 프레임이 지난 뒤 횟수를 본다
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      expect(unshare.requests).toHaveLength(1);

      unshare.release();
      await expect(page.getByText(`${entity} "${name}"의 공유를 해제했습니다.`)).toBeVisible();
      expect(unshare.requests).toHaveLength(1);
    }
  });
});
