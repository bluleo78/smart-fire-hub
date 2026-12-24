import type { Page } from '@playwright/test';

import { createTemplate } from '../../factories/ai-insight.factory';
import { createCategories } from '../../factories/dataset.factory';
import { mockProactivePermissions, setupTemplateDetailMocks } from '../../fixtures/ai-insight.fixture';
import { setupChartListMocks, setupDashboardListMocks, setupQueryListMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetDetailMocks } from '../../fixtures/dataset.fixture';
import { grantPipelinePermissions, setupPipelineEditorMocks } from '../../fixtures/pipeline.fixture';

/**
 * 토스트를 누른 뒤 다른 탭을 누르면 누른 탭에 남는다 — 상태로 탭을 정하는 화면(WD-1902).
 * 토스트(sonner)가 누르기 전 탭으로 되돌리는 초점은 실제 브라우저의 누름·초점 순서에서만 나온다(@input).
 */

const TOAST_TEXT = '초점 확인용 알림';

/** 앱이 E2E 빌드에서 내놓은 toast(main.tsx)로 실제 토스트를 띄우고 눌러 초점을 토스트로 옮긴다 — dev·preview 어느 서버에서나 같다 */
async function focusToast(page: Page) {
  await page.evaluate((text) => {
    if (!window.__e2eToast) throw new Error('window.__e2eToast 가 없습니다 — E2E 빌드(__E2E__)로 띄운 앱인지 확인하세요');
    window.__e2eToast(text, { duration: 60_000 });
  }, TOAST_TEXT);
  await page.getByText(TOAST_TEXT).click();
  await expect
    .poll(() => page.evaluate(() => !!document.activeElement?.closest('[data-sonner-toaster]')))
    .toBe(true);
}

const tabOf = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });

/** 탭 from 에 있다가 토스트를 누르고 탭 to 를 누르면 to 가 선택되고 초점도 to 에 있다 */
async function expectTabKept(page: Page, from: string, to: string) {
  await tabOf(page, from).click();
  await expect(tabOf(page, from)).toBeFocused();
  await focusToast(page);
  await tabOf(page, to).click();
  await expect(tabOf(page, to)).toHaveAttribute('aria-selected', 'true');
  await expect(tabOf(page, to)).toBeFocused();
}

/** 데이터셋 상세(id 1) 모킹 */
async function openDatasetDetail(page: Page) {
  await grantDatasetPermissions(page);
  await setupDatasetDetailMocks(page, 1);
  await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
  await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
  await page.goto('/data/datasets/1');
}

test.describe('토스트가 되돌린 초점과 탭 (WD-1902)', { tag: '@input' }, () => {
  test('데이터셋 상세 — 누른 탭에 남는다', async ({ authenticatedPage: page }) => {
    await openDatasetDetail(page);
    await expectTabKept(page, '정보', '필드');
    await expect(page).toHaveURL(/[?&]tab=columns/);
  });

  test('데이터셋 상세 — 편집 중 「이동」을 고르면 한 번만 묻고 누른 탭에 남는다', async ({ authenticatedPage: page }) => {
    await openDatasetDetail(page);
    await page.getByRole('button', { name: '수정' }).click();
    await page.getByLabel('설명').fill('버릴 변경');
    const confirms: string[] = [];
    page.on('dialog', (dialog) => {
      confirms.push(dialog.message());
      void dialog.accept();
    });

    await expectTabKept(page, '정보', '필드');
    expect(confirms).toHaveLength(1);
  });

  for (const [title, path, setup, mine] of [
    ['쿼리 목록', '/analytics/queries', setupQueryListMocks, '내 쿼리'],
    ['차트 목록', '/analytics/charts', setupChartListMocks, '내 차트'],
    ['대시보드 목록', '/analytics/dashboards', setupDashboardListMocks, '내 대시보드'],
  ] as const) {
    test(`${title} — 누른 탭에 남는다`, async ({ authenticatedPage: page }) => {
      await setup(page);
      await page.goto(path);
      await expectTabKept(page, mine, '공유됨');
    });
  }

  test('리포트 양식 상세 — 누른 탭에 남는다', async ({ authenticatedPage: page }) => {
    await mockProactivePermissions(page);
    await setupTemplateDetailMocks(page, 1, createTemplate({ id: 1, name: '양식', builtin: false }));
    await page.goto('/ai-insights/templates/1');
    await page.getByRole('button', { name: '편집' }).click();
    await expectTabKept(page, '빌더', 'JSON');
  });

  test('파이프라인 편집기 — 누른 탭에 남는다', async ({ authenticatedPage: page }) => {
    await grantPipelinePermissions(page);
    await setupPipelineEditorMocks(page, 1);
    await page.goto('/pipelines/1');
    await expectTabKept(page, '개요', '트리거');
  });
});
