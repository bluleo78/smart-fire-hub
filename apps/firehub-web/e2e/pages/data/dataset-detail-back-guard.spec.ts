/**
 * 데이터셋 상세 — 저장하지 않은 편집이 있을 때의 뒤로·앞으로 가기 E2E (WD-1883)
 *
 * 탭이 바뀌지 않는 이력 이동은 묻지 않고 편집을 남기고, 탭이 바뀌는 이동만 확인한다.
 * 판정별 분기는 vitest(DatasetDetailPage.test.tsx)가 본다. 여기서는 실제 브라우저 이력으로 한 번 잇는다 —
 * happy-dom 은 가드가 pushState 로 되돌린 뒤의 이력 순회(goBack·goForward)를 재지 못한다.
 */

import type { Page } from '@playwright/test';

import { createCategories } from '../../factories/dataset.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetDetailMocks } from '../../fixtures/dataset.fixture';

const BASE = '/data/datasets/1';

/** 앱 안 링크로 옮긴 것과 같은 이력을 한 칸 쌓는다 */
async function pushInApp(page: Page, path: string) {
  await page.evaluate((to) => {
    history.pushState(null, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, path);
}

test('뒤로·앞으로 가기: 탭이 그대로면 편집이 남고, 탭이 바뀔 때만 확인한다 (WD-1883)', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
  await setupDatasetDetailMocks(page, 1);
  await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
  await mockApi(page, 'GET', '/api/v1/datasets/tags', []);

  const tab = (name: '정보' | '데이터') => page.getByRole('tab', { name, exact: true });
  const description = page.getByLabel('설명');
  const dialog = page.getByRole('alertdialog', { name: '저장하지 않은 변경사항' });
  const expectUrl = (path: string) => expect.poll(() => new URL(page.url()).pathname + new URL(page.url()).search).toBe(path);
  const expectEditKept = async (path: string) => {
    await expectUrl(path);
    await expect(tab('정보')).toHaveAttribute('aria-selected', 'true');
    await expect(dialog).toBeHidden();
    await expect(description).toHaveValue('저장 안 한 설명');
  };

  // 깨끗한 상태에서 이력 ?tab=data → ?tab=info → 기본 주소를 만든다
  await page.goto(`${BASE}?tab=data`);
  await expect(tab('데이터')).toHaveAttribute('aria-selected', 'true');
  await pushInApp(page, `${BASE}?tab=info`);
  await expect(tab('정보')).toHaveAttribute('aria-selected', 'true');
  await pushInApp(page, BASE);
  await page.getByRole('button', { name: '수정' }).click();
  await description.fill('저장 안 한 설명');

  // 탭이 그대로인 뒤로·앞으로 가기는 묻지 않는다
  await page.goBack();
  await expectEditKept(`${BASE}?tab=info`);
  await page.goForward();
  await expectEditKept(BASE);

  // 통과한 뒤 탭이 바뀌는 뒤로 가기 — 「취소」하면 통과한 주소에 남는다
  await page.goBack();
  await expectEditKept(`${BASE}?tab=info`);
  await page.goBack();
  await dialog.getByRole('button', { name: '취소' }).click();
  await expectEditKept(`${BASE}?tab=info`);

  // 「이탈」하면 데이터 탭으로 간다
  await page.goBack();
  await dialog.getByRole('button', { name: '이탈' }).click();
  await expect(tab('데이터')).toHaveAttribute('aria-selected', 'true');
  await expectUrl(`${BASE}?tab=data`);
});
