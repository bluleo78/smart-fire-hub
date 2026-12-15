/**
 * 파이프라인 실행 상세(ExecutionStepPanel) E2E 테스트
 *
 * 스텝 상세·요약·재실행·삭제된 스텝 등 DOM 만으로 판정되는 검증은 vitest 로 옮겼다(WD-1439 —
 * src/pages/pipeline/PipelineEditorPage.execution-detail.test.tsx). 여기에는 브라우저가 필요한 것만 남긴다:
 * - 실행 탭에서 실행 행을 눌러 ExecutionSummary 가 뜨는 대표 흐름(@wiring — 라우트 → 페이지 → API → 화면)
 * - 실행 번호 링크를 포커스한 채 Enter 로 실행 상세를 연다(@input — 포커스·키보드)
 * - 가려진 오류 블록의 제한 상태 스타일을 스크린샷으로 남긴다(@layout — 디자인 검토 증빙)
 */

import type { Page } from '@playwright/test';

import { createExecutionDetail, createStepExecution } from '../../factories/pipeline.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantPipelinePermissions, setupPipelineEditorMocks } from '../../fixtures/pipeline.fixture';

/** 가림 표시 스크린샷 경로 — `apps/firehub-web/test-results/tc/<suite>/` 규약(디자인 검토 증빙). */
const MASKED_SCREENSHOT_DIR = 'test-results/tc/security-level-execution-masked';

/**
 * 가림 문구 블록이 제한 상태 스타일인지 단언한다(디자인 검토 필수 항목).
 * 원문 오류처럼 보이면 안 되므로: <pre> 아님, destructive 클래스 없음, 오류 섹션 안에 role=alert 0건, Lock 아이콘 동반.
 */
async function expectMutedMaskedBlock(page: Page, maskedText: string) {
  const textNode = page.getByText(maskedText, { exact: true });
  await expect(textNode).toBeVisible();
  const block = textNode.locator('xpath=..');
  expect(await block.evaluate((el) => el.tagName)).toBe('P');
  await expect(block).toHaveClass(/bg-muted/);
  await expect(block).toHaveClass(/text-muted-foreground/);
  await expect(block).not.toHaveClass(/destructive/);
  await expect(block.locator('svg.lucide-lock')).toHaveCount(1);
  // 오류 섹션(오류 상세 라벨을 담은 div) 안에 원문용 <pre>·오류색·경보 역할이 없어야 한다.
  const section = block.locator('xpath=..');
  await expect(section.locator('pre')).toHaveCount(0);
  await expect(section.locator('[class*="destructive"]')).toHaveCount(0);
  await expect(section.locator('[role="alert"]')).toHaveCount(0);
}

test.describe('파이프라인 실행 상세 — ExecutionStepPanel', () => {
  // 실행·수정·트리거 편집 버튼은 권한이 있을 때만 보인다(WD-219) — 기본 인증 fixture 는 권한이 비어 있어 모든 쓰기 권한을 준다.
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  test('실행 탭에서 실행 클릭 시 ExecutionSummary가 표시된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    await setupPipelineEditorMocks(page, 1);

    // 실행 상세 API 모킹 (id=1)
    const detail = createExecutionDetail({
      id: 1,
      pipelineId: 1,
      status: 'COMPLETED',
      executedBy: 'testuser',
      stepExecutions: [
        createStepExecution({ id: 1, stepName: '데이터 추출', status: 'COMPLETED', outputRows: 100 }),
        createStepExecution({ id: 2, stepId: 2, stepName: '데이터 변환', status: 'COMPLETED', outputRows: 95 }),
      ],
      startedAt: '2024-01-01T00:00:00Z',
      completedAt: '2024-01-01T00:01:00Z',
    });
    await mockApi(page, 'GET', '/api/v1/pipelines/1/executions/1', detail);

    await page.goto('/pipelines/1');

    // 실행 이력 탭으로 이동
    await page.getByRole('tab', { name: /실행|이력/ }).click();

    // 실행 행 클릭
    const rows = page.getByRole('row');
    await rows.nth(1).click();

    // ExecutionStepPanel이 열리고 "실행 정보" 헤더 표시 (selectedStepName 없음)
    await expect(page.getByText('실행 정보')).toBeVisible({ timeout: 5000 });

    // ExecutionSummary: 실행자, 스텝 현황, 안내 문구 확인
    await expect(page.getByText('testuser')).toBeVisible();
    await expect(page.getByText(/DAG에서 스텝을 클릭/)).toBeVisible();
  });

  test('실행 이력의 실행 번호 링크로 키보드(Tab·Enter)만으로 실행 상세를 연다 (WD-436)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // 행 클릭은 마우스로만 열려 키보드 사용자는 실행 상세에 들어갈 수 없었다 — 실행 번호가 링크가 되어 Tab 으로 닿아야 한다
    await setupPipelineEditorMocks(page, 1);
    await mockApi(page, 'GET', '/api/v1/pipelines/1/executions/1', createExecutionDetail({ id: 1, pipelineId: 1, status: 'COMPLETED' }));

    await page.goto('/pipelines/1');
    await page.getByRole('tab', { name: /실행|이력/ }).click();

    const link = page.getByRole('row').nth(1).getByRole('link', { name: '1', exact: true });
    await expect(link).toHaveAttribute('href', '/pipelines/1/executions/1');
    await link.focus();
    await expect(link).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(page).toHaveURL(/\/pipelines\/1\/executions\/1$/);
    await expect(page.getByText('실행 정보')).toBeVisible({ timeout: 5000 });
  });

  test('가려진 스텝 오류(errorMasked)에는 "아래 오류 정보를 참고" 안내가 빠지고 실패 사실과 가림 문구만 표시된다 (WD-27)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 조회자가 관련 데이터를 볼 수 없으면 서버가 원문 대신 가림 문구 + errorMasked=true 를 보낸다.
    // 아래에 참고할 원문이 없으므로 "아래 오류 정보를 참고하여 스텝 설정을 확인하세요" 안내를 숨겨야 한다(문자열 비교가 아니라 플래그로 판단).
    await setupPipelineEditorMocks(page, 1);

    const maskedMsg = '이 스텝의 상세 오류는 관련 데이터를 볼 수 있는 사용자에게만 표시됩니다.';
    const detail = createExecutionDetail({
      id: 1,
      pipelineId: 1,
      status: 'FAILED',
      stepExecutions: [
        createStepExecution({
          id: 1,
          stepName: '데이터 추출',
          status: 'FAILED',
          errorMessage: maskedMsg,
          errorMasked: true,
          completedAt: '2024-01-01T00:00:10Z',
        }),
      ],
      startedAt: '2024-01-01T00:00:00Z',
      completedAt: '2024-01-01T00:00:10Z',
    });
    await mockApi(page, 'GET', '/api/v1/pipelines/1/executions/1', detail);

    await page.goto('/pipelines/1');
    await page.getByRole('tab', { name: /실행|이력/ }).click();
    await page.getByRole('row').nth(1).click();
    await expect(page.getByText('실행 정보')).toBeVisible({ timeout: 5000 });
    await page.locator('.react-flow__node').first().click();

    await expect(page.getByText('오류 상세')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText(maskedMsg)).toBeVisible();
    await expect(page.getByText('스텝 실행 중 오류가 발생했습니다.', { exact: true })).toBeVisible();
    // 참고 안내는 가렸을 때 렌더링되지 않는다(양성 대조는 위 '사용자 친화적 안내' 테스트).
    await expect(page.getByText(/아래 오류 정보를 참고하여/)).toHaveCount(0);
    // 가림 문구는 빨간 원문 블록이 아니라 muted + Lock 제한 상태 블록이다(디자인 검토).
    await expectMutedMaskedBlock(page, maskedMsg);
    await page.screenshot({ path: `${MASKED_SCREENSHOT_DIR}/step-masked.png` });
  });

  test('가려진 실행 단위 오류(errorMasked)에는 "아래 오류 정보를 참고하세요" 가 빠지고 실패 사실만 안내한다 (WD-27)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupPipelineEditorMocks(page, 1);

    const maskedExecMsg = '이 실행의 상세 오류는 관련 데이터를 볼 수 있는 사용자에게만 표시됩니다.';
    const detail = createExecutionDetail({
      id: 1,
      pipelineId: 1,
      status: 'FAILED',
      stepExecutions: [],
      startedAt: '2024-01-01T00:00:00Z',
      completedAt: '2024-01-01T00:00:01Z',
      errorMessage: maskedExecMsg,
      errorMasked: true,
    });
    await mockApi(page, 'GET', '/api/v1/pipelines/1/executions/1', detail);

    await page.goto('/pipelines/1');
    await page.getByRole('tab', { name: /실행|이력/ }).click();
    await page.getByRole('row').nth(1).click();

    await expect(page.getByText('실행 정보')).toBeVisible({ timeout: 5000 });
    await expect(page.getByText(maskedExecMsg)).toBeVisible();
    await expect(page.getByText('스텝이 실행되기 전 파이프라인 실행 자체가 실패했습니다.', { exact: true })).toBeVisible();
    await expect(page.getByText(/아래 오류 정보를 참고하세요/)).toHaveCount(0);
    await expectMutedMaskedBlock(page, maskedExecMsg);
    await page.screenshot({ path: `${MASKED_SCREENSHOT_DIR}/execution-masked.png` });
  });
});
