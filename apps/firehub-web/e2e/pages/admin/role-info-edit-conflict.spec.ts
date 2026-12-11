/**
 * 역할 상세 — 충돌 창 진행 중 포커스 유지 E2E (WD-678)
 *
 * 이름·설명 동시 편집 충돌(WD-575)·지난 저장 오류(WD-866)의 화면 로직은 vitest(RoleDetailPage.test.tsx)로 옮겼다(WD-1434).
 * 여기에는 키보드(Enter)로 충돌 창의 「다시 불러오기」를 눌렀을 때 진행 중 포커스가 그 버튼에 남는지 — 브라우저 포커스 동작 — 만 남긴다.
 *
 * 서버는 상태를 가진 모킹이다 — 기준이 지금 서버 값과 다르면 실제 서버처럼 409 를 돌려준다.
 */

import type { Page, Route } from '@playwright/test';

import type { UpdateRoleRequest } from '@/types/role';

import { createPermissions, createRoleDetail } from '../../factories/admin.factory';
import { setupAdminAuth } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectLockedInFlight, expectSingleHeldRequest, holdRequests } from '../../fixtures/hold-api';
import { setupSecurityLevelMocks } from '../../fixtures/security-level.fixture';

const conflictDialog = (page: Page) => page.getByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });

/** 역할 정보 카드의 저장 버튼 — 열람 등급 카드에도 「저장」이 있어 이름 입력란이 든 폼으로 좁힌다. */
const roleInfoSave = (page: Page) =>
  page.locator('form').filter({ has: page.getByLabel('역할 이름') }).getByRole('button', { name: '저장' });

const json = (route: Route, body: unknown) =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

/** 이름·설명을 가진 가짜 역할 서버 — 역할 3(EDITOR)으로 시작한다. */
async function mockRoleInfoServer(page: Page) {
  let name = 'EDITOR';
  let description: string | null = '편집자 역할';
  // 서버처럼 마이크로초까지 둔 문자열 — 화면은 받은 값을 그대로 돌려보내야 한다
  let updatedAt = '2026-01-01T09:00:00.123456';
  let version = 0;
  const bump = () => {
    version += 1;
    updatedAt = `2026-01-01T09:00:0${version}.654321`;
  };
  const puts: UpdateRoleRequest[] = [];

  await mockApi(page, 'GET', '/api/v1/permissions', createPermissions());
  await mockApi(page, 'GET', '/api/v1/roles/3/clearance', { roleId: 3, securityLevelId: 2, userCount: 14, fixed: false });
  await setupSecurityLevelMocks(page);
  await page.route(
    (url) => url.pathname === '/api/v1/roles/3',
    (route) => {
      const method = route.request().method();
      if (method === 'GET') {
        return json(
          route,
          createRoleDetail({
            id: 3,
            name,
            description,
            isSystem: false,
            permissions: createPermissions().filter((p) => [1, 2].includes(p.id)),
            updatedAt,
          }),
        );
      }
      if (method !== 'PUT') return route.fallback();
      const body = route.request().postDataJSON() as UpdateRoleRequest;
      puts.push(body);
      if (body.expectedUpdatedAt && body.expectedUpdatedAt !== updatedAt) {
        return route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({
            status: 409,
            code: 'EDIT_CONFLICT',
            message: '다른 관리자가 이 역할의 이름·설명을 바꿨습니다. 새로 불러온 뒤 다시 저장하세요.',
          }),
        });
      }
      name = body.name;
      description = body.description ?? null;
      bump();
      return route.fulfill({ status: 204 });
    },
  );
  return {
    puts,
    /** 다른 관리자가 먼저 역할 이름을 바꿨다 */
    otherAdminRenames: () => {
      name = 'EDITOR_RENAMED';
      bump();
    },
  };
}

test.describe('역할 상세 — 충돌 창 진행 중 포커스 유지 (WD-678)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  test(
    'Enter 로 「다시 불러오기」를 누르면 진행 중 포커스가 그 버튼에 남고, 다시 Enter 를 눌러도 GET 은 한 번만 간다',
    { tag: '@input' },
    async ({ authenticatedPage: page }) => {
      const server = await mockRoleInfoServer(page);
      await page.goto('/admin/roles/3');
      await expect(page.getByLabel('역할 이름')).toHaveValue('EDITOR');

      server.otherAdminRenames();
      await page.getByLabel('설명').fill('B 가 고친 설명');
      await roleInfoSave(page).click();
      await expect(conflictDialog(page)).toBeVisible();

      // 화면 첫 조회 뒤부터 역할 다시 읽기를 붙잡는다
      const hold = await holdRequests(page, '/api/v1/roles/3', 'GET');
      const reload = conflictDialog(page).getByRole('button', { name: '다시 불러오기' });
      await reload.focus();
      await page.keyboard.press('Enter');

      // 응답 전: disabled 가 아니라 aria-disabled 로 잠겨 포커스가 body 로 떨어지지 않는다
      await expect.poll(() => hold.count()).toBe(1);
      await expectLockedInFlight(conflictDialog(page), reload);

      // 진행 중 다시 Enter — 두 번째 조회가 나가지 않는다
      await page.keyboard.press('Enter');
      await expect(conflictDialog(page)).toBeVisible();
      // 두 번째 요청이 나갈 틈을 준 뒤 센다 — 누른 직후 바로 세면 아직 안 나간 요청을 놓친다
      await expectSingleHeldRequest(hold.count);

      hold.release();
      await expect(conflictDialog(page)).toBeHidden();
      await expect(page.getByLabel('역할 이름')).toHaveValue('EDITOR_RENAMED');
      await expect(page.getByLabel('설명')).toHaveValue('편집자 역할');
      expect(hold.count()).toBe(1);
      // 다시 불러오기는 저장하지 않는다 — 충돌을 낸 PUT 한 번뿐
      expect(server.puts).toHaveLength(1);
    },
  );
});
