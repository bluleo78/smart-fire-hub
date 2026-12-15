import { expect, test } from '../fixtures/auth.fixture';

/**
 * AI 채팅 파일 첨부 사이즈 제한 E2E 테스트
 * - ChatInput 컴포넌트의 SIZE_LIMITS (DATA 256MB, 그 외 10MB) 검증
 * - 파일 크기가 제한 이내면 첨부 성공, 초과 시 toast 에러 표시 확인
 * - WD-1440: 한도 초과 토스트·CSV·PDF 시험은 vitest 로 옮겼다(src/components/ai/ChatInput.test.tsx). 홈 화면에서 첨부 pill 이 뜨는 대표 흐름(@wiring)만 남는다.
 * - 백엔드 API 불필요 — 파일 크기 검증 로직은 클라이언트 사이드에서 수행됨
 */

test.describe('AI 채팅 파일 첨부 사이즈 제한', () => {
  /**
   * 테스트 1: IMAGE 파일 7MB → 첨부 성공 (한도 10MB 이내)
   */
  test('IMAGE 파일 7MB 첨부가 허용된다 (한도 10MB)', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    await page.goto('/');

    const fileInput = page.locator('input[type="file"]').first();

    // 7MB 이미지 파일 (10MB 제한 이내 — 변경 전 5MB 제한 초과, 변경 후 허용)
    await fileInput.setInputFiles({
      name: 'test-image.png',
      mimeType: 'image/png',
      buffer: Buffer.alloc(7 * 1024 * 1024),
    });

    // 에러 토스트가 나타나지 않아야 한다 (사이즈 제한 에러 없음)
    await expect(page.getByText(/파일이 너무 큽니다/)).not.toBeVisible({ timeout: 2000 });
    // 파일 pill이 렌더링되어야 한다 — 입력→처리→출력 파이프라인 검증
    await expect(page.getByText('test-image.png')).toBeVisible({ timeout: 3000 });
  });
});
