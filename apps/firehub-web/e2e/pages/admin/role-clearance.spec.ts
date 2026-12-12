import { setupAdminAuth, setupRoleDetailMocks } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { setupSecurityLevelMocks } from '../../fixtures/security-level.fixture';

/**
 * 역할 상세 화면(RoleDetailPage)의 대표 정상 흐름 E2E — 화면 3(목업 s3): 세로 라디오 + 누적 설명, 별도 저장.
 * 라우트 → 역할 상세 페이지 → GET /roles/:id·clearance·security-levels → 열람 등급 카드 → 저장(PUT) 의 배선을 본다.
 * 미리보기·잠김 방지 2종·시스템 ADMIN 고정·이탈 경고 등 화면 로직은 vitest(RoleDetailPage.test.tsx)로 옮겼다(WD-1434).
 */
test.describe('역할 편집 — 데이터 열람 등급', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupSecurityLevelMocks(page);
  });

  test(
    '누적 설명과 함께 현재 자격이 선택돼 있고 저장 시 PUT',
    { tag: ['@wiring', '@smoke'] },
    async ({ authenticatedPage: page }) => {
      await setupRoleDetailMocks(page, 3, false);
      await mockApi(page, 'GET', '/api/v1/roles/3/clearance', {
        roleId: 3,
        securityLevelId: 2,
        userCount: 14,
        fixed: false,
      });
      await mockApi(page, 'POST', '/api/v1/roles/3/clearance/preview', {
        callerLostDatasetCount: 0,
        topLevelRoleCountAfter: 1,
        roleUserCount: 14,
      });
      const put = await mockApi(page, 'PUT', '/api/v1/roles/3/clearance', {}, { status: 204, capture: true });
      await page.goto('/admin/roles/3');
      const card = page.getByTestId('role-clearance-card');
      await expect(card).toContainText('이 역할이 볼 수 있는 가장 높은 보안 등급');
      await expect(card).toContainText('공개·내부 데이터셋 열람');
      await expect(card).toContainText('기밀까지 열람 — 단, 허용 목록에 있는 데이터셋만');
      await expect(card).toContainText('이 역할 사용자 14명. 여러 역할이 있으면 가장 높은 등급이 적용됩니다.');
      await expect(card.getByRole('radio', { name: /내부/ })).toBeChecked();
      await card.getByRole('radio', { name: /민감/ }).check();
      await card.getByRole('button', { name: '저장' }).click();
      expect((await put.waitForRequest()).payload).toEqual({
        securityLevelId: 3,
      });
    },
  );
});
