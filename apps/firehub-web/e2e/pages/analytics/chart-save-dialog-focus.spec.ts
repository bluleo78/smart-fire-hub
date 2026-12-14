/**
 * 차트 저장 다이얼로그 초점 복귀 E2E (WD-1359)
 *
 * 클릭 응답을 줄이는 조치(미리보기 지연 렌더·저장 창 상태를 SaveDialogHost 로 내림)가 저장 창의 열기·닫기 동작,
 * 특히 닫은 뒤 초점이 「저장」 버튼으로 돌아오는 키보드 흐름을 깨뜨리지 않는지 확인한다.
 */

import type { Page } from '@playwright/test';

import { createQueryResult } from '../../factories/analytics.factory';
import { setupNewChartBuilderMocks } from '../../fixtures/analytics.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/** 새 차트 빌더에서 쿼리를 실행해 「저장」 버튼이 활성화된 상태까지 준비한다 */
async function prepare(page: Page) {
  await setupNewChartBuilderMocks(page);
  await mockApi(page, 'POST', '/api/v1/analytics/queries/1/execute', createQueryResult());
  await page.goto('/analytics/charts/new');
  await page.getByRole('combobox').click();
  await page.getByRole('option', { name: '저장 쿼리 1' }).click();
  await page.getByRole('button', { name: '쿼리 실행' }).click();
  await expect(page.getByText(/행 로드됨/).first()).toBeVisible();
}

test.describe('차트 저장 다이얼로그 — 초점 복귀 (WD-1359)', { tag: '@input' }, () => {
  test('저장 모달을 열고 취소하면 「저장」 버튼으로 초점이 돌아온다', async ({ authenticatedPage: page }) => {
    await prepare(page);
    const saveBtn = page.getByRole('button', { name: '저장', exact: true });
    await saveBtn.click();
    const dialog = page.getByRole('dialog', { name: '새 차트' });
    await expect(dialog).toBeVisible();

    await dialog.getByRole('button', { name: '취소' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(saveBtn).toBeFocused();
  });

  test('저장 모달을 Esc 로 닫으면 「저장」 버튼으로 초점이 돌아온다', async ({ authenticatedPage: page }) => {
    await prepare(page);
    const saveBtn = page.getByRole('button', { name: '저장', exact: true });
    await saveBtn.click();
    const dialog = page.getByRole('dialog', { name: '새 차트' });
    await expect(dialog).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(saveBtn).toBeFocused();
  });
});
