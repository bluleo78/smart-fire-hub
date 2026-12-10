import type { Locator } from '@playwright/test';

import { createAccountPage, createMember, createTenant } from './factories/platform.factory';
import { mockApi } from './fixtures/api-mock';
import { expect, test } from './fixtures/auth.fixture';

/**
 * WD-1366: 공용 대화상자 닫기(X) 버튼의 클릭 영역이 아이콘 크기(16×16)여서 누르기 어렵던 것.
 * web 의 WD-901 과 같이 버튼을 32×32 로 넓히되 아이콘(16×16)의 중심은 대화상자 우상단에서 안쪽 24px 로 유지한다.
 */
async function expectCloseTarget(dialog: Locator) {
  const close = dialog.getByRole('button', { name: '닫기' });
  await expect(close).toBeVisible();
  // 열릴 때 zoom-in 애니메이션(scale)이 끝나기 전에 재면 크기가 축소돼 보이므로 애니메이션 종료를 기다린다.
  await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const box = await close.boundingBox();
  const dialogBox = await dialog.boundingBox();
  const icon = await close.locator('svg').boundingBox();
  if (!box || !dialogBox || !icon) throw new Error('요소 위치를 읽지 못했다');
  // 버튼은 32×32 (소수 오차 ±0.5)
  expect(Math.abs(box.width - 32)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(box.height - 32)).toBeLessThanOrEqual(0.5);
  // 아이콘은 그대로 16×16
  expect(Math.abs(icon.width - 16)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(icon.height - 16)).toBeLessThanOrEqual(0.5);
  // 버튼 중심이 대화상자 우상단에서 안쪽 24px (아이콘 위치 불변)
  const centerX = box.x + box.width / 2;
  const centerY = box.y + box.height / 2;
  expect(Math.abs(dialogBox.x + dialogBox.width - centerX - 24)).toBeLessThanOrEqual(1);
  expect(Math.abs(centerY - dialogBox.y - 24)).toBeLessThanOrEqual(1);
}

test.describe('대화상자 닫기(X) 클릭 영역 (WD-1366)', () => {
  test('계정 생성 대화상자 닫기 X 가 32×32 다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([]));
    await page.goto('/accounts');
    await page.getByRole('button', { name: '계정 생성' }).click();
    await expectCloseTarget(page.getByRole('dialog'));
  });

  test('테넌트 멤버 추가 대화상자 닫기 X 가 32×32 다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants/1', createTenant({ id: 1, name: '한빛소방서', slug: 'hanbit', status: 'ACTIVE', memberCount: 1 }));
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', [createMember({ userId: 10, username: 'kimsb', email: 'kim@example.com', role: 'OWNER' })]);
    await page.goto('/tenants/1');
    await expect(page.getByRole('cell', { name: 'kim@example.com' })).toBeVisible();
    await page.getByRole('button', { name: '멤버 추가' }).click();
    await expectCloseTarget(page.getByRole('dialog'));
  });
});
