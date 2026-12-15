import type { Page } from '@playwright/test';

import { createPipelineDetail, createStep } from '../../factories/pipeline.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { measureTextContrast } from '../../fixtures/contrast';
import { grantPipelinePermissions } from '../../fixtures/pipeline.fixture';

/**
 * 파이프라인 스크립트 편집기 줄번호 글자 대비 E2E (WD-1558)
 * - 다크 모드 줄번호는 기본색(#6c6c6c)이 칸 배경(oklch 0.15)에서 3.75:1 이라 WCAG AA(4.5:1)에 못 미쳤다.
 * - 계산 색·배경은 happy-dom 이 재지 못해 E2E(@layout)로 잰다.
 * - 활성 줄 칸 배경은 반투명(oklch(1 0 0 / 5%))이므로, 반투명 층을 아래 불투명 배경 위에 알파 합성해 잰다.
 */

const MIN_RATIO = 4.5;
const SCRIPT = 'SELECT 1\nFROM src\nWHERE a = 1\n  AND b = 2\nORDER BY a';

/** 파이프라인 상세 진입에 필요한 API 를 모킹한다. */
async function setupMocks(page: Page) {
  const step = createStep({ id: 5, scriptType: 'SQL', scriptContent: SCRIPT });
  await mockApi(page, 'GET', '/api/v1/pipelines/1', createPipelineDetail({ id: 1, steps: [step] }));
  await mockApi(page, 'GET', '/api/v1/pipelines/1/executions', createPageResponse([]));
  await mockApi(page, 'GET', '/api/v1/pipelines/1/triggers', []);
  await mockApi(page, 'GET', '/api/v1/pipelines/1/trigger-events', []);
  await mockApi(page, 'GET', '/api/v1/datasets', { content: [], page: 0, size: 1000, totalElements: 0, totalPages: 0 });
}

test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantPipelinePermissions(page);
});

test.describe('파이프라인 스크립트 편집기 줄번호 대비 (WD-1558)', { tag: '@layout' }, () => {
  for (const theme of ['dark', 'light'] as const) {
    test(`${theme} 모드 줄번호(활성 줄 포함)가 배경 대비 4.5:1 이상이다`, async ({ authenticatedPage: page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
      await setupMocks(page);
      await page.goto('/pipelines/1');
      await page.locator('.react-flow__node').first().click();
      await expect(page.locator('.cm-lineNumbers .cm-gutterElement').filter({ hasText: /^5$/ })).toBeVisible();
      // 지정한 테마로 그려졌는지 먼저 확인한다 — 다른 경로로 테마가 바뀌면 엉뚱한 색을 잰다.
      if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/);
      else await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
      // 활성 줄 칸도 재도록 커서를 둔다(읽기 전용이어도 클릭하면 커서가 놓인다).
      await page.locator('.cm-content .cm-line').nth(2).click();
      // 숫자만 — 첫 요소는 폭 확보용 숨은 자리표시자다
      const ratios = await measureTextContrast(page, '.cm-lineNumbers .cm-gutterElement', '^\\d+$');
      expect(ratios.length).toBeGreaterThanOrEqual(5);
      for (const ratio of ratios) expect(ratio).toBeGreaterThanOrEqual(MIN_RATIO);
    });
  }
});