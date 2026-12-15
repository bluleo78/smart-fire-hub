import { expect, test } from '../fixtures/auth.fixture';
import { mockBrandingConfig } from '../fixtures/branding.fixture';

/**
 * 런타임 브랜딩 파비콘 E2E (WD-1440) — /config.js 스크립트가 문서를 열 때 심는 link[rel=icon] 만 남긴다.
 * 브랜드명·로고·탭 제목·폴백 시험은 src/pages/branding.test.tsx 로 옮겼다.
 * 남긴 이유(@platform): config.js 는 실제 문서 로드 때 동기 실행되는 스크립트라 happy-dom 에서 잴 수 없다.
 */
test.describe('런타임 브랜딩 파비콘', { tag: '@platform' }, () => {
  test('override: 커스텀 파비콘이 link[rel=icon] 에 설정된다', async ({ authMockedPage: page }) => {
    await mockBrandingConfig(page, { brandName: 'Acme Data', logoUrl: null, faviconUrl: '/branding/acme-fav.svg' });

    await page.goto('/login');

    // 파비콘 link href가 커스텀 값으로 설정됨
    await expect(page.locator("link[rel='icon']")).toHaveAttribute('href', '/branding/acme-fav.svg');
  });
});
