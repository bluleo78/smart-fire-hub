import type { Page } from '@playwright/test';

import { setupQueryEditorMocks } from '../../fixtures/analytics.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { measureTextContrast } from '../../fixtures/contrast';
import { grantDatasetPermissions, setupDatasetDetailMocks } from '../../fixtures/dataset.fixture';

/**
 * SQL 편집기 주석 글자 대비 E2E (WD-1558)
 * - oneDark 주석색(#7d8799)은 배경 #282c34 에서 3.86:1 이라 WCAG AA(4.5:1)에 못 미쳤다.
 * - 계산된 color 와 실제 배경은 happy-dom 이 재지 못해 E2E(@layout)로 잰다.
 * - 두 편집기는 활성 줄 강조(highlightActiveLine)를 쓰지 않아, 편집기 배경(#282c34) 위 대비를 잰다.
 */

const MIN_RATIO = 4.5;
const COMMENT = '-- 주석 확인';

/** 편집기에 주석을 입력한 뒤 주석 글자 대비가 기준 이상인지 단언한다. */
async function typeCommentAndExpectContrast(page: Page) {
  const content = page.locator('.cm-content');
  await content.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(COMMENT);
  await expect(page.locator('.cm-line span').filter({ hasText: COMMENT })).toBeVisible();
  // 주석 글자를 담은 강조 span — 정규식 특수문자가 없는 문구라 그대로 패턴으로 쓴다
  const ratios = await measureTextContrast(page, '.cm-line span', COMMENT);
  expect(ratios.length).toBeGreaterThanOrEqual(1);
  for (const ratio of ratios) {
    expect(ratio).toBeGreaterThanOrEqual(MIN_RATIO);
  }
}

test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

test.describe('SQL 편집기 주석 글자 대비 (WD-1558)', { tag: '@layout' }, () => {
  test('분석 쿼리 편집기의 주석이 배경 대비 4.5:1 이상이다', async ({ authenticatedPage: page }) => {
    await setupQueryEditorMocks(page, 1);
    await page.goto('/analytics/queries/1');
    await expect(page.getByText('테스트 쿼리')).toBeVisible();
    await typeCommentAndExpectContrast(page);
  });

  test('데이터셋 SQL 편집기의 주석이 배경 대비 4.5:1 이상이다', async ({ authenticatedPage: page }) => {
    await setupDatasetDetailMocks(page, 1);
    await page.goto('/data/datasets/1');
    await page.getByRole('tab', { name: '데이터' }).click();
    await page.getByRole('button', { name: 'SQL' }).click();
    await typeCommentAndExpectContrast(page);
  });
});
