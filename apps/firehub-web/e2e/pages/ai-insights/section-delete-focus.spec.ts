import type { Page } from '@playwright/test';

import { createTemplate, createTemplateSection } from '../../factories/ai-insight.factory';
import { mockProactivePermissions } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * WD-1382 — 섹션 트리 삭제: 확인 창 + 포커스 복귀 + 삭제 안내.
 * 포커스 이동 검증이라 브라우저가 필요하다(@input).
 */
test.beforeEach(async ({ authenticatedPage: page }) => {
  await mockProactivePermissions(page);
});

/** 섹션 셋(첫·둘째·셋째)인 편집 중 템플릿을 열어 둔다 */
async function openEditor(page: Page) {
  const template = createTemplate({
    id: 30,
    name: '삭제 포커스 템플릿',
    builtin: false,
    sections: [
      createTemplateSection({ key: 's1', type: 'text', label: '첫 섹션' }),
      createTemplateSection({ key: 's2', type: 'text', label: '둘째 섹션' }),
      createTemplateSection({ key: 's3', type: 'text', label: '셋째 섹션' }),
    ],
  });
  await mockApi(page, 'GET', '/api/v1/proactive/templates/30', template);
  await mockApi(page, 'GET', '/api/v1/proactive/templates', [template]);
  await mockApi(page, 'GET', '/api/v1/proactive/messages/unread-count', { count: 0 });
  await page.goto('/ai-insights/templates/30');
  await expect(page.getByRole('heading', { name: '삭제 포커스 템플릿' })).toBeVisible({ timeout: 10000 });
  await page.getByRole('button', { name: '편집' }).click();
  await expect(page.getByTestId('section-tree-item')).toHaveCount(3);
}

/** 지금 포커스가 있는 요소의 접근 가능한 이름(행·버튼 aria-label) */
const activeLabel = (page: Page) => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName);

test.describe('섹션 삭제 확인·포커스 (WD-1382)', () => {
  test('@input 포인터로 가운데 행을 삭제 확정하면 포커스가 그 자리의 다음 행으로 가고 안내가 뜬다', async ({ authenticatedPage: page }) => {
    await openEditor(page);
    await page.getByRole('button', { name: '둘째 섹션 섹션 삭제', exact: true }).click({ force: true });
    // 확인 창이 먼저 뜨고 아직 지워지지 않는다
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await expect(page.getByTestId('section-tree-item')).toHaveCount(3);

    await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click();
    await expect(page.getByTestId('section-tree-item')).toHaveCount(2);
    await expect.poll(() => activeLabel(page)).toBe('셋째 섹션');
    await expect(page.getByTestId('section-delete-announce')).toHaveText('"둘째 섹션" 섹션을 삭제했습니다. 남은 섹션 2개.');
  });

  test('@input 키보드로 마지막 행을 삭제 확정하면 포커스가 새 마지막 행으로 간다', async ({ authenticatedPage: page }) => {
    await openEditor(page);
    await page.getByRole('button', { name: '셋째 섹션 섹션 삭제', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alertdialog')).toBeVisible();
    // 확인 창 안에서 Tab 으로 「삭제」에 닿아 Enter
    await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('section-tree-item')).toHaveCount(2);
    await expect.poll(() => activeLabel(page)).toBe('둘째 섹션');
  });

  test('@input 취소하면 삭제 버튼으로 포커스가 돌아오고 아무것도 지워지지 않는다', async ({ authenticatedPage: page }) => {
    await openEditor(page);
    await page.getByRole('button', { name: '첫 섹션 섹션 삭제', exact: true }).focus();
    await page.keyboard.press('Enter');
    await page.getByRole('alertdialog').getByRole('button', { name: '취소', exact: true }).click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.getByTestId('section-tree-item')).toHaveCount(3);
    await expect.poll(() => activeLabel(page)).toBe('첫 섹션 섹션 삭제');
  });

  test('@input 모두 지우면 포커스가 「섹션 추가」 버튼으로 간다', async ({ authenticatedPage: page }) => {
    await openEditor(page);
    for (const name of ['첫 섹션', '둘째 섹션', '셋째 섹션']) {
      await page.getByRole('button', { name: `${name} 섹션 삭제`, exact: true }).click({ force: true });
      await page.getByRole('alertdialog').getByRole('button', { name: '삭제', exact: true }).click();
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
    }
    await expect(page.getByTestId('section-tree-item')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /섹션 추가/ })).toBeFocused();
  });
});
