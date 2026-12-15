/**
 * usePipelineValidation E2E 테스트
 *
 * 저장 전 검증의 오류 문구·요청 차단은 vitest(PipelineEditorPage.validation.test.tsx)로 옮겼다.
 * 여기에는 CodeMirror 에 실제로 입력해 유효한 파이프라인이 POST 로 저장되는 대표 흐름만 남긴다.
 */

import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { clickToolbarAddStep, grantPipelinePermissions } from '../../fixtures/pipeline.fixture';

test.describe('usePipelineValidation — 유효한 파이프라인 저장', () => {
  // 추가·삭제·생성 경로·실행·수정 버튼은 권한이 있을 때만 보인다(WD-219) — 기본 인증 fixture 는 권한이 비어 있어 모든 파이프라인 권한을 준다.
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  /**
   * 유효한 파이프라인(이름 + 스텝 + scriptContent) 저장 → POST API 호출
   * validate() === true 분기를 커버한다.
   * CodeMirror 에디터에 내용 입력 후 저장.
   */
  test('유효한 파이프라인 저장 시 POST API가 호출된다', { tag: ['@flow', '@smoke'] }, async ({
    authenticatedPage: page,
  }) => {
    await mockApi(page, 'GET', '/api/v1/datasets', {
      content: [],
      page: 0,
      size: 1000,
      totalElements: 0,
      totalPages: 0,
    });

    // 파이프라인 생성 API 모킹
    const savedPipeline = {
      id: 99,
      name: '유효한 파이프라인',
      description: '',
      steps: [],
      createdAt: '2024-01-01T00:00:00Z',
    };
    const captureCreate = await mockApi(page, 'POST', '/api/v1/pipelines', savedPipeline, {
      capture: true,
    });

    await page.goto('/pipelines/new');

    // 파이프라인 이름 입력
    const nameInput = page.getByPlaceholder(/파이프라인 이름|이름 입력/).first();
    await nameInput.fill('유효한 파이프라인');

    // 스텝 추가
    await clickToolbarAddStep(page);
    await expect(page.locator('#step-name')).toBeVisible({ timeout: 10000 });
    await page.locator('#step-name').fill('데이터 처리');

    // CodeMirror 에디터에 SQL 입력 (scriptContent 필수)
    const cmEditor = page.locator('.cm-content').first();
    await expect(cmEditor).toBeVisible({ timeout: 5000 });
    await cmEditor.click();
    await page.keyboard.type('SELECT 1');

    // 저장 버튼 클릭 → validate() === true → POST 호출
    await page.getByRole('button', { name: '저장', exact: true }).click();

    // API가 호출되었는지 확인
    await expect
      .poll(() => captureCreate.requests.length, { timeout: 8000 })
      .toBeGreaterThan(0);

    // 저장된 payload에 파이프라인 이름 포함 확인
    const req = captureCreate.lastRequest();
    expect(req?.payload).toMatchObject({ name: '유효한 파이프라인' });
  });
});
