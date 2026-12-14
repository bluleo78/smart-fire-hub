import { setupNewQueryEditorMocks, setupQueryEditorMocks } from '../../fixtures/analytics.fixture';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 쿼리 편집기 제목 크기 회귀 테스트 (WD-1210)
 * - 「새 쿼리」 h1 이 text-lg 없이 본문 크기(16px)로 렌더돼 저장 쿼리 제목(18px)과 어긋나던 결함을 막는다.
 * - 계산된 font-size 를 직접 읽어, 클래스명이 아니라 실제 렌더 크기를 검증한다.
 * - 새 쿼리·저장 쿼리는 모킹이 겹치지 않게 시험을 나눈다(한 페이지에 두 모킹을 쌓으면 어느 응답을 쓸지 순서에 기대게 된다).
 */
test.describe('쿼리 편집기 제목 크기', { tag: '@layout' }, () => {
  test('새 쿼리 편집기 제목은 18px 이다 (WD-1210)', async ({ authenticatedPage: page }) => {
    await setupNewQueryEditorMocks(page);
    await page.goto('/analytics/queries/new');

    const newTitle = page.getByRole('heading', { level: 1, name: '새 쿼리' });
    await expect(newTitle).toBeVisible();
    expect(await newTitle.evaluate((el) => getComputedStyle(el).fontSize)).toBe('18px');
  });

  test('비교 기준인 저장 쿼리 제목도 같은 18px 이다 (WD-1210)', async ({ authenticatedPage: page }) => {
    await setupQueryEditorMocks(page, 1);
    await page.goto('/analytics/queries/1');

    const savedTitle = page.getByRole('heading', { level: 1, name: '테스트 쿼리' });
    await expect(savedTitle).toBeVisible();
    expect(await savedTitle.evaluate((el) => getComputedStyle(el).fontSize)).toBe('18px');
  });
});
