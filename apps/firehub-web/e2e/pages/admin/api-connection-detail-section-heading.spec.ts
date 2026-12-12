import { setupAdminAuth, setupApiConnectionDetailMocks } from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * API 연결 상세 섹션 제목 E2E (WD-1361)
 * - 카드 제목(연결 상태·최근 테스트 결과·기본 정보·인증 설정)이 제목 요소(h2)로 노출되어
 *   스크린리더 제목 목록으로 섹션을 찾을 수 있는지, 모양은 기존 CardTitle(16px)과 같은지 검증한다.
 */
test.describe('API 연결 상세 섹션 제목 (WD-1361)', () => {
  test('API 연결 상세 섹션 제목이 h2 16px 이다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupApiConnectionDetailMocks(page, 1);
    await page.goto('/admin/api-connections/1');

    // 최근 테스트 결과 카드는 「지금 확인」 후에만 나타나므로 먼저 한 번 실행한다
    await page.getByRole('button', { name: '지금 확인' }).click();
    await expect(page.getByTestId('test-result-card')).toBeVisible();

    const names = ['연결 상태', '최근 테스트 결과', '기본 정보', '인증 설정'];
    await expect(page.getByRole('heading', { level: 2 })).toHaveText(names);
    for (const name of names) {
      await expect(page.getByRole('heading', { level: 2, name })).toHaveCSS('font-size', '16px');
    }
    // 제목 id 로 aria-labelledby 연결된 결과 영역이 그대로 이름을 갖는다
    await expect(page.getByRole('region', { name: '최근 테스트 결과' })).toBeVisible();
  });
});
