import type { Page } from '@playwright/test';

import { createRole, createUserDetail } from '../../factories/auth.factory';
import { setupAdminAuth } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 사용자 상세(WD-2, 와이어프레임 ④) — 잠금 사유 툴팁(@input)만 E2E 에 둔다.
 * 정지·재활성·제거·역할 잠금·오류 안내와 잠금 래퍼의 접근 가능한 이름은 vitest(UserDetailPage.test.tsx)가 맡는다 —
 * 툴팁은 키보드 포커스·마우스 호버로 열리므로 실제 브라우저에서만 잴 수 있다.
 */
async function openDetail(page: Page, overrides: Parameters<typeof createUserDetail>[0] = {}) {
  await mockApi(page, 'GET', '/api/v1/roles', [
    createRole({ id: 1, name: 'USER', isSystem: true }),
    createRole({ id: 2, name: 'ADMIN', isSystem: true }),
  ]);
  await mockApi(page, 'GET', '/api/v1/users/5',
    createUserDetail({ id: 5, name: '김지수', username: 'jisu@acme.io', email: 'jisu@acme.io', ...overrides }));
  await page.goto('/admin/users/5');
}

test.describe('멤버십 정지·제거 잠금 툴팁', { tag: '@input' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page); // 현재 사용자 = id 2 (createAdminUserDetail)
  });

  for (const [label, overrides, reason] of [
    ['OWNER', { membershipRole: 'OWNER' }, '워크스페이스 소유자는 제거할 수 없습니다'],
    ['마지막 ADMIN', { lastActiveAdmin: true }, '마지막 활성 ADMIN 은 제거할 수 없습니다'],
  ] as const) {
    test(`${label}: 키보드 포커스로 제거 잠금 툴팁`, async ({ authenticatedPage: page }) => {
      await openDetail(page, overrides);
      await page.getByTestId('remove-lock-trigger').focus();
      await expect(page.getByRole('tooltip')).toHaveText(reason);
    });

    test(`${label}: 키보드 포커스로 정지 스위치 잠금 툴팁`, async ({ authenticatedPage: page }) => {
      await openDetail(page, overrides);
      await page.getByTestId('suspend-lock-trigger').focus();
      await expect(page.getByRole('tooltip')).toHaveText(reason.replace('제거', '정지'));
    });
  }

  test('자기 자신: 제거 잠금 위에 마우스를 올리면 툴팁이 뜬다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/roles', [createRole({ id: 1, name: 'USER', isSystem: true })]);
    await mockApi(page, 'GET', '/api/v1/users/2', createUserDetail({ id: 2, name: '관리자', username: 'admin@example.com' }));
    await page.goto('/admin/users/2');
    await page.getByTestId('remove-lock-trigger').hover();
    await expect(page.getByRole('tooltip')).toHaveText('자기 자신은 제거할 수 없습니다');
  });
});
