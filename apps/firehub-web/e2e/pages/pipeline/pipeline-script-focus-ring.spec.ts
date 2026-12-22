import type { Page } from '@playwright/test';

import { createPipelineDetail, createStep } from '../../factories/pipeline.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { readFocusRing } from '../../fixtures/focus-ring';
import { hasShadowSpread } from '../../fixtures/keyboard-focus';
import { grantPipelinePermissions } from '../../fixtures/pipeline.fixture';

/**
 * 파이프라인 스크립트 편집기 초점 링 E2E (WD-1591)
 * - CodeMirror 기본 초점 표시(1px 점선)는 보이지 않았다. 이 편집기는 래퍼가 테두리·overflow-hidden 을 가져
 *   편집기 바깥 그림자가 잘리므로, 점선은 끄고 래퍼(focus-within)에 3px --ring 링을 둔다.
 * - 계산 스타일은 happy-dom 이 재지 못해 E2E(@input)로 잰다. 수정 모드에서 잰다(보기 모드는 편집기가 초점을 받지 못한다).
 */

const SCRIPT = 'SELECT 1\nFROM src';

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

test.describe('파이프라인 스크립트 편집기 초점 링 (WD-1591)', { tag: '@input' }, () => {
  for (const theme of ['light', 'dark'] as const) {
    test(`${theme} 모드에서 초점이 오면 래퍼에 3px --ring 링이 보이고 빠지면 사라진다`, async ({ authenticatedPage: page }) => {
      await page.emulateMedia({ colorScheme: theme });
      await page.addInitScript((t) => localStorage.setItem('theme', t), theme);
      await setupMocks(page);
      await page.goto('/pipelines/1');
      // 보기 모드의 .cm-content 는 contenteditable 이 아니라 초점을 받지 못하므로 수정 모드로 들어간다.
      await page.getByRole('button', { name: '수정' }).click();
      await page.locator('.react-flow__node').first().click();
      await expect(page.locator('.cm-content')).toBeVisible();
      if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/\bdark\b/);
      else await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);

      await page.locator('.cm-content').focus();
      // cm-focused 는 초점 뒤 수백 ms 늦게 붙으므로 재시도 단언으로 기다린다.
      await expect(page.locator('.cm-editor')).toHaveClass(/cm-focused/);
      // 전이 중간값(2.93px 등)이 아니라 바깥 링 끝값 3px 층이 그려진 뒤에 읽는다 (래퍼 ring 은 inset 아님, WD-1713)
      await expect.poll(async () => hasShadowSpread((await readFocusRing(page, 'wrapper')).boxShadow, '3px')).toBe(true);
      const focused = await readFocusRing(page, 'wrapper');
      expect(focused.outlineStyle).toBe('none');
      expect(focused.boxShadow).toContain(focused.ring);
      // 래퍼 테두리도 링 색으로 바뀐다(focus-within:border-ring).
      expect(focused.borderColor).toBe(focused.ring);

      await page.evaluate(() => (document.activeElement as HTMLElement).blur());
      await expect(page.locator('.cm-editor')).not.toHaveClass(/cm-focused/);
      await expect.poll(async () => (await readFocusRing(page, 'wrapper')).boxShadow).toBe('none');
    });
  }
});
