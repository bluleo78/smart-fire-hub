import { setupAdminAuth, setupUserDetailMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 사용자 상세 섹션 제목 글자 크기 E2E (WD-1067)
 * - 카드 제목(기본 정보·이 워크스페이스에서 활성·역할 할당)의 모양이 기존 CardTitle(16px)과 같은지 검증한다.
 * - 제목이 h2 제목 요소로 노출되는지(제목 목록)는 vitest(UserDetailPage.test.tsx)가 맡는다 — 글자 크기는 CSS 가 적용된 브라우저에서만 잴 수 있다.
 */
test('사용자 상세 카드 제목은 h2 이고 16px 이다 (WD-1067)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  await setupUserDetailMocks(page, 1);
  await page.goto('/admin/users/1');

  for (const name of ['기본 정보', '이 워크스페이스에서 활성', '역할 할당']) {
    await expect(page.getByRole('heading', { level: 2, name })).toHaveCSS('font-size', '16px');
  }
});
