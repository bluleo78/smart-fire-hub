/**
 * 파이프라인 에디터 — 원문을 숨긴 스텝 (WD-1306)
 *
 * 서버는 조회자가 볼 수 없는 데이터셋을 다루는 스텝의 스크립트를 가려(scriptContent null, scriptMasked true) 준다.
 * 편집기는 코드 편집기 대신 안내를 보이고, 저장 때 그 스텝의 scriptContent 를 null 로 보내 서버가 저장된 원문을 유지하게 한다.
 * 가리지 않은 스텝의 빈 스크립트 검증은 그대로여야 한다.
 */

import type { Page } from '@playwright/test';

import { createPipelineDetail, createStep } from '../../factories/pipeline.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantPipelinePermissions } from '../../fixtures/pipeline.fixture';

const MASKED_NOTICE = '이 스텝은 열람 권한이 없는 데이터셋을 다뤄 스크립트를 숨겼습니다';
// WD-1313: API_CALL·AI_CLASSIFY 는 스크립트가 아니라 설정을 가린다
const CONFIG_MASKED_NOTICE = '이 스텝은 열람 권한이 없는 데이터셋을 다뤄 설정을 숨겼습니다';

async function setupMocks(page: Page, stepOverrides: Parameters<typeof createStep>[0]) {
  const step = createStep({ id: 5, name: '가린 스텝', ...stepOverrides });
  await mockApi(page, 'GET', '/api/v1/pipelines/1', createPipelineDetail({ id: 1, steps: [step] }));
  await mockApi(page, 'GET', '/api/v1/pipelines/1/executions', createPageResponse([]));
  await mockApi(page, 'GET', '/api/v1/pipelines/1/triggers', []);
  await mockApi(page, 'GET', '/api/v1/pipelines/1/trigger-events', []);
  await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([]));
}

async function openStep(page: Page) {
  await page.goto('/pipelines/1');
  await page.getByRole('button', { name: '수정' }).click();
  await page.locator('.react-flow__node').first().click();
}

test.describe('파이프라인 에디터 — 원문을 숨긴 스텝 (WD-1306)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
  });

  test('가린 스텝을 고르면 편집기 대신 안내가 보인다', async ({ authenticatedPage: page }) => {
    await setupMocks(page, { scriptContent: null, scriptMasked: true });
    await openStep(page);

    await expect(page.getByRole('note').filter({ hasText: MASKED_NOTICE })).toBeVisible();
    await expect(page.locator('.cm-editor')).toHaveCount(0);
    // 유형을 바꾸면 서버가 저장 원문을 되채우지 않으므로 가린 스텝의 스크립트 유형 선택은 잠긴다
    await expect(page.getByRole('combobox', { name: '스크립트 타입' })).toBeDisabled();
    // 리뷰 ①: 원문을 못 본 채 출력·입력을 바꾸면 되채운 원문이 새 설정과 함께 저장돼 드러날 수 있어 출력·입력 선택도 잠긴다
    await expect(page.getByRole('combobox', { name: '출력 데이터셋' })).toBeDisabled();
    await expect(page.getByRole('combobox', { name: '입력 데이터셋' })).toBeDisabled();
  });

  test('가린 스텝이 있어도 설명만 바꿔 저장하면 PUT 에 그 스텝 scriptContent 가 null 로 간다', async ({
    authenticatedPage: page,
  }) => {
    await setupMocks(page, { scriptContent: null, scriptMasked: true });
    const putCapture = await mockApi(page, 'PUT', '/api/v1/pipelines/1', {}, { capture: true });
    await openStep(page);

    await page.locator('#step-description').fill('설명만 바꿈');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    const payload = (await putCapture.waitForRequest()).payload as {
      steps: Array<{ id: number; scriptContent: string | null; description: string }>;
    };
    expect(payload.steps[0].id).toBe(5);
    expect(payload.steps[0].scriptContent).toBeNull();
    expect(payload.steps[0].description).toBe('설명만 바꿈');
    await expect(page.locator('[data-sonner-toast][data-type="error"]')).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    // 저장 뒤 보기 모드에서도 안내가 그대로 보인다
    await expect(page.getByRole('button', { name: '수정' })).toBeVisible();
    await expect(page.getByRole('note').filter({ hasText: MASKED_NOTICE })).toBeVisible();
  });

  test('가리지 않은 SQL 스텝의 빈 스크립트는 여전히 저장이 막힌다', async ({ authenticatedPage: page }) => {
    await setupMocks(page, { scriptContent: '', scriptMasked: false });
    const putCapture = await mockApi(page, 'PUT', '/api/v1/pipelines/1', {}, { capture: true });
    await openStep(page);
    // 양성 대조: 가리지 않은 스텝은 출력·입력을 고를 수 있다
    await expect(page.getByRole('combobox', { name: '출력 데이터셋' })).toBeEnabled();
    await expect(page.getByRole('combobox', { name: '입력 데이터셋' })).toBeEnabled();

    // 저장 버튼은 변경이 있어야 켜진다 — 설명만 바꿔 눌러도 빈 SQL 스크립트 검증이 막아야 한다
    await page.locator('#step-description').fill('설명 변경');
    await page.getByRole('button', { name: '저장', exact: true }).click();
    await expect(page.getByText('스크립트를 입력하세요')).toBeVisible();
    expect(putCapture.requests).toHaveLength(0);
  });
  // WD-1313: AI_CLASSIFY·API_CALL 은 설정(aiConfig/apiConfig)을 가려 받는다 — SQL 스크립트와 같이 안내만 보이고 잠긴다
  test('가린 API_CALL 스텝은 설정 대신 안내를 보이고 편집할 수 없다', async ({ authenticatedPage: page }) => {
    await setupMocks(page, { scriptType: 'API_CALL', scriptContent: null, scriptMasked: true, apiConfig: null });
    await openStep(page);

    await expect(page.getByRole('note').filter({ hasText: CONFIG_MASKED_NOTICE })).toBeVisible();
    await expect(page.locator('#api-custom-url')).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: '스크립트 타입' })).toBeDisabled();
    await expect(page.getByRole('combobox', { name: '출력 데이터셋' })).toBeDisabled();
  });

  test('가린 AI_CLASSIFY 스텝도 설정 대신 안내를 보이고 편집할 수 없다', async ({ authenticatedPage: page }) => {
    await setupMocks(page, {
      scriptType: 'AI_CLASSIFY',
      scriptContent: null,
      scriptMasked: true,
      aiConfig: null as unknown as undefined,
    });
    await openStep(page);

    await expect(page.getByRole('note').filter({ hasText: CONFIG_MASKED_NOTICE })).toBeVisible();
    await expect(page.getByLabel('프롬프트')).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: '스크립트 타입' })).toBeDisabled();
  });

  for (const scriptType of ['API_CALL', 'AI_CLASSIFY'] as const) {
    test(`가린 ${scriptType} 스텝이 있어도 다른 스텝을 고쳐 저장하면 PUT 에 그 스텝 설정이 null 로 간다`, async ({
      authenticatedPage: page,
    }) => {
      const masked = createStep({
        id: 5,
        name: '가린 스텝',
        scriptType,
        scriptContent: null,
        scriptMasked: true,
        apiConfig: null,
        aiConfig: null as unknown as undefined,
      });
      const other = createStep({ id: 6, name: '다른 스텝', description: '' });
      await mockApi(page, 'GET', '/api/v1/pipelines/1', createPipelineDetail({ id: 1, steps: [masked, other] }));
      await mockApi(page, 'GET', '/api/v1/pipelines/1/executions', createPageResponse([]));
      await mockApi(page, 'GET', '/api/v1/pipelines/1/triggers', []);
      await mockApi(page, 'GET', '/api/v1/pipelines/1/trigger-events', []);
      await mockApi(page, 'GET', '/api/v1/datasets', createPageResponse([]));
      const putCapture = await mockApi(page, 'PUT', '/api/v1/pipelines/1', {}, { capture: true });

      await page.goto('/pipelines/1');
      await page.getByRole('button', { name: '수정' }).click();
      await page.locator('.react-flow__node').filter({ hasText: '다른 스텝' }).click();
      await page.locator('#step-description').fill('다른 스텝만 바꿈');
      await page.getByRole('button', { name: '저장', exact: true }).click();

      const payload = (await putCapture.waitForRequest()).payload as {
        steps: Array<{ id: number; scriptType: string; apiConfig?: unknown; aiConfig?: unknown; description?: string }>;
      };
      const sent = payload.steps.find((s) => s.id === 5)!;
      expect(sent.scriptType).toBe(scriptType);
      expect(sent.apiConfig ?? null).toBeNull();
      expect(sent.aiConfig ?? null).toBeNull();
      expect(payload.steps.find((s) => s.id === 6)!.description).toBe('다른 스텝만 바꿈');
      await expect(page.locator('[data-sonner-toast][data-type="error"]')).toHaveCount(0);
      await expect(page.getByRole('alert')).toHaveCount(0);
    });
  }
});
