/**
 * 상세 404 안내(ResourceNotFound) — 제목이 표준 제목 크기이고 설명 한 줄이 있다 (WD-1221)
 *
 * 숫자가 아닌 id 는 API 요청 없이 화면 안 안내를 보이므로(invalid-route-id.spec.ts) 모킹 없이 확인한다.
 */
import type { Page } from '@playwright/test';

import { MEMBER_GONE_MESSAGE, USER_NOT_IN_WORKSPACE_CODE } from '../../src/lib/api-error';
import { setupAdminAuth, setupRoleListMocks, setupUserListMocks } from '../fixtures/admin.fixture';
import { mockApi } from '../fixtures/api-mock';
import { expect, test } from '../fixtures/auth.fixture';
import { expectNoHorizontalOverflow } from '../fixtures/long-unbroken-name';

const DESCRIPTION = '주소가 틀렸거나 이미 삭제되었을 수 있습니다. 목록에서 다시 찾아 주세요.';

const CASES: [string, string][] = [
  ['/analytics/dashboards/abc', '대시보드를 찾을 수 없습니다.'],
  ['/analytics/queries/abc', '쿼리를 찾을 수 없습니다.'],
  ['/analytics/charts/abc', '차트를 찾을 수 없습니다.'],
];

test.describe('상세 404 안내 (WD-1221)', () => {
  for (const [path, message] of CASES) {
    test(`상세 404 안내 제목이 표준 제목 크기이고 설명 한 줄이 있다 — ${path} (WD-1221)`, async ({
      authenticatedPage: page,
    }) => {
      await page.goto(path);

      const heading = page.getByRole('heading', { level: 1, name: message, exact: true });
      await expect(heading).toBeVisible();
      const style = await heading.evaluate((el) => {
        const s = getComputedStyle(el);
        return { fontSize: s.fontSize, fontWeight: s.fontWeight };
      });
      expect(style).toEqual({ fontSize: '28px', fontWeight: '600' });

      const desc = page.getByText(DESCRIPTION, { exact: true });
      await expect(desc).toBeVisible();
      expect(await desc.evaluate((el) => getComputedStyle(el).fontSize)).toBe('14px');
    });
  }

  test('좁은 폭(390px)에서도 제목이 가로로 넘치지 않는다 (WD-1221)', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/analytics/dashboards/abc');

    await expect(page.getByRole('heading', { level: 1, name: '대시보드를 찾을 수 없습니다.' })).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  // 이유를 이미 담은 역할·사용자 404 문구는 다음 행동만 설명한다 — 이유가 두 번 나오지 않는다 (WD-1221)
  const ROLE_GONE = '역할을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.';
  const NEXT_ACTION_ONLY = '목록에서 다시 찾아 주세요.';

  /** 역할 404 화면 — 서버가 이유를 담은 문구를 준 경우 */
  async function openRoleNotFound(page: Page) {
    await setupAdminAuth(page);
    await setupRoleListMocks(page);
    await mockApi(page, 'GET', '/api/v1/permissions', []);
    await mockApi(page, 'GET', '/api/v1/roles/3', { status: 404, error: 'Not Found', message: ROLE_GONE }, { status: 404 });
    await page.goto('/admin/roles/3');
  }

  /** 제거된 멤버 404 화면 — 서버가 이유를 담은 문구와 코드를 준 경우 */
  async function openMemberGone(page: Page) {
    await setupAdminAuth(page);
    await setupUserListMocks(page);
    await mockApi(
      page,
      'GET',
      '/api/v1/users/1',
      { status: 404, error: 'Not Found', message: MEMBER_GONE_MESSAGE, code: USER_NOT_IN_WORKSPACE_CODE },
      { status: 404 },
    );
    await page.goto('/admin/users/1');
  }

  const REASON_CASES: [string, string, (page: Page) => Promise<void>][] = [
    ['역할', ROLE_GONE, openRoleNotFound],
    ['제거된 사용자', MEMBER_GONE_MESSAGE, openMemberGone],
  ];

  for (const [name, message, open] of REASON_CASES) {
    test(`이유를 담은 ${name} 404 는 설명이 다음 행동 한 줄뿐이다 (WD-1221)`, async ({ authenticatedPage: page }) => {
      await open(page);

      await expect(page.getByRole('heading', { level: 1, name: message, exact: true })).toBeVisible();
      await expect(page.getByText(NEXT_ACTION_ONLY, { exact: true })).toBeVisible();
      await expect(page.getByText(DESCRIPTION, { exact: true })).toHaveCount(0);
      await expect(page.getByText('주소가 틀렸거나')).toHaveCount(0);
    });

    test(`이유를 담은 ${name} 404 는 좁은 폭(390px)에서도 가로로 넘치지 않는다 (WD-1221)`, async ({
      authenticatedPage: page,
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await open(page);

      await expect(page.getByRole('heading', { level: 1, name: message, exact: true })).toBeVisible();
      await expectNoHorizontalOverflow(page);
    });
  }
});
