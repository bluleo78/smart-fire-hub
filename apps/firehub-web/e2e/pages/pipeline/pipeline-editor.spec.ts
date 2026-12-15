import { expect, test } from '../../fixtures/auth.fixture';
import { grantPipelinePermissions, setupPipelineEditorMocks } from '../../fixtures/pipeline.fixture';

/**
 * 파이프라인 에디터 페이지 E2E 테스트 — 화면 대표 흐름 하나만 남긴다(WD-1439).
 * 탭 전환·실행 이력 표·빈 상태·조회 실패·파이프라인 사이 이동·없는/잘못된 id·h1 은 vitest 로 옮겼다
 * (src/pages/pipeline/PipelineEditorPage.basics.test.tsx).
 * 남긴 것: 라우트 → 페이지 → API → 화면의 대표 정상 흐름(@wiring).
 */
test.describe('파이프라인 에디터 페이지', () => {
  // 실행·수정·트리거 편집 버튼은 권한이 있을 때만 보인다(WD-219) — 기본 인증 fixture 는 권한이 비어 있어 모든 쓰기 권한을 준다.
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  test('기존 파이프라인을 로드하면 탭 메뉴가 표시된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    // 에디터 API 모킹
    await setupPipelineEditorMocks(page, 1);

    await page.goto('/pipelines/1');

    // 파이프라인 ID가 있을 때 탭 목록(개요/트리거/실행 이력)이 표시된다
    await expect(page.getByRole('tab', { name: '개요' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '트리거' })).toBeVisible();
    await expect(page.getByRole('tab', { name: '실행 이력' })).toBeVisible();
  });
});
