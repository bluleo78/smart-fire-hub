/**
 * 관리 화면 — 동시 편집 충돌 E2E (WD-440)
 *
 * 결함: 두 관리자가 같은 사용자의 역할·역할의 권한·보안 등급 정책을 고치면, 옛 화면에서 나중에 저장한 쪽이
 * 먼저 회수한 역할·권한을 경고 없이 되살리거나 먼저 강화한 정책을 다시 풀었다.
 * 이제 저장 요청이 편집을 시작하며 읽은 기준(expectedRoleIds·expectedPermissionIds·expected)을 싣고,
 * 서버가 409 EDIT_CONFLICT 로 거부하면 충돌 안내 창(다시 불러오기 / 내 변경으로 덮어쓰기)이 뜬다.
 *
 * 기준 payload·충돌 안내·다시 불러오기·덮어쓰기(사용자 역할·역할 권한·보안 등급)는 vitest 가 맡는다 — adminEditConflict.test.tsx.
 * 여기에는 키보드(Enter·Escape)와 포커스가 걸린 WD-678 만 남긴다(@input). Escape 로 닫은 뒤 늦게 온 응답은 버려진다(WD-1740).
 *
 * 서버는 상태를 가진 모킹이다 — 기준이 지금 서버 값과 다르면 실제 서버처럼 409 를 돌려준다.
 */

import type { Page, Route } from '@playwright/test';

import {
  createAiClassifyCredential,
  createAiCredential,
  createPermissions,
  createRoleDetail,
} from '../../factories/admin.factory';
import {
  mockAiClassifyCredential,
  mockAiCredential,
  setupAdminAuth,
  setupEmbeddingMocks,
  setupSettingsMocks,
} from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectLockedInFlight, holdRequests } from '../../fixtures/hold-api';
import { setupSecurityLevelMocks } from '../../fixtures/security-level.fixture';

const conflictDialog = (page: Page) => page.getByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });

/** 실제 서버의 편집 충돌 응답과 같은 모양 */
function conflict(route: Route) {
  return route.fulfill({
    status: 409,
    contentType: 'application/json',
    body: JSON.stringify({ status: 409, code: 'EDIT_CONFLICT', message: '다른 관리자가 먼저 바꿨습니다. 새로 불러온 뒤 다시 저장하세요.' }),
  });
}

const json = (route: Route, body: unknown) =>
  route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

/** 순서와 무관하게 같은 id 집합인가 */
const sameIds = (a: number[], b: number[]) => [...a].sort().join(',') === [...b].sort().join(',');

/** 권한을 가진 가짜 역할 서버 — 역할 3(EDITOR)은 DATASET_READ·DATASET_WRITE 로 시작한다. */
async function mockRolePermissionsServer(page: Page) {
  let permissionIds = [1, 2];
  const puts: { permissionIds: number[]; expectedPermissionIds?: number[] }[] = [];
  await mockApi(page, 'GET', '/api/v1/permissions', createPermissions());
  await mockApi(page, 'GET', '/api/v1/roles/3/clearance', { roleId: 3, securityLevelId: 2, userCount: 14, fixed: false });
  await setupSecurityLevelMocks(page);
  await page.route(
    (url) => url.pathname === '/api/v1/roles/3',
    (route) =>
      route.request().method() === 'GET'
        ? json(
            route,
            createRoleDetail({
              id: 3,
              name: 'EDITOR',
              description: '편집자 역할',
              isSystem: false,
              permissions: createPermissions().filter((p) => permissionIds.includes(p.id)),
            }),
          )
        : route.fallback(),
  );
  await page.route(
    (url) => url.pathname === '/api/v1/roles/3/permissions',
    (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      const body = route.request().postDataJSON() as (typeof puts)[number];
      puts.push(body);
      if (body.expectedPermissionIds && !sameIds(body.expectedPermissionIds, permissionIds)) return conflict(route);
      permissionIds = body.permissionIds;
      return json(route, {});
    },
  );
  return {
    puts,
    permissionIds: () => permissionIds,
    /** 다른 관리자가 먼저 DATASET_WRITE 권한을 회수했다 */
    otherAdminRevokesDatasetWrite: () => {
      permissionIds = permissionIds.filter((id) => id !== 2);
    },
  };
}

test.describe('관리 화면 — 동시 편집 충돌 (WD-440)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  /**
   * WD-678 — 이 창의 pending(isSavingPermissions)은 「다시 불러오기」를 덮지 않는다.
   * 창 안 잠금이 콜백의 Promise 를 따르므로, 다시 불러오기가 오래 걸려도 끝날 때까지 두 번째 조회·덮어쓰기 저장·「계속 편집」 닫기가 모두 막힌다.
   * Escape 는 끝나지 않는 요청의 비상구로 창을 닫되, 요청을 더 보내지 않는다.
   */
  test(
    '역할 권한 — 느린 「다시 불러오기」가 끝날 때까지 다시 Enter·덮어쓰기·계속 편집이 막히고 포커스는 누른 버튼에 남는다',
    { tag: '@input' },
    async ({ authenticatedPage: page }) => {
      const server = await mockRolePermissionsServer(page);
      await page.goto('/admin/roles/3');
      await expect(page.getByRole('checkbox', { name: 'DATASET_WRITE' })).toBeChecked();

      server.otherAdminRevokesDatasetWrite();
      await page.getByRole('checkbox', { name: 'PIPELINE_READ' }).check();
      await page.getByRole('button', { name: '권한 저장' }).click();
      await expect(conflictDialog(page)).toBeVisible();

      // 화면 첫 조회 뒤부터 역할 다시 읽기를 붙잡는다
      const hold = await holdRequests(page, '/api/v1/roles/3', 'GET');
      const reload = conflictDialog(page).getByRole('button', { name: '다시 불러오기' });
      const overwrite = conflictDialog(page).getByRole('button', { name: '내 변경으로 덮어쓰기' });
      const cancel = conflictDialog(page).getByRole('button', { name: '계속 편집' });
      await reload.focus();
      await page.keyboard.press('Enter');
      await expect.poll(() => hold.count()).toBe(1);
      await expectLockedInFlight(conflictDialog(page), reload);

      // 다시 Enter, 덮어쓰기·계속 편집 클릭(포커스를 옮기지 않으려 이벤트로 보낸다) — 모두 무시된다
      await page.keyboard.press('Enter');
      await overwrite.dispatchEvent('click');
      await cancel.dispatchEvent('click');
      // 요청이 나갈 틈을 잠깐 준 뒤 센다 — 누른 직후 바로 세면 아직 안 나간 요청을 놓친다
      await page.waitForTimeout(300);
      await expect(conflictDialog(page)).toBeVisible();
      await expect(reload).toBeFocused();
      await expect(reload).toHaveAttribute('aria-disabled', 'true');
      expect(hold.count()).toBe(1);
      // 충돌을 낸 첫 PUT 뿐 — 불러오는 중 덮어쓰기 저장이 나가지 않았다
      expect(server.puts).toHaveLength(1);

      // Escape 는 비상구로 창을 닫는다 — 요청은 더 나가지 않는다
      await page.keyboard.press('Escape');
      await expect(conflictDialog(page)).toBeHidden();
      expect(hold.count()).toBe(1);

      // 늦게 온 응답은 버린다(WD-1740). 처리 완료는 다시 띄운 충돌 창으로 본다 — 옛 요청이 끝날 때까지
      // 「다시 불러오기」가 잠겨 있으므로(WD-678) 잠금이 풀리는 것이 곧 응답을 받아 처리한 것이다
      await page.getByRole('button', { name: '권한 저장' }).click();
      await expect(conflictDialog(page)).toBeVisible();
      await expect(reload).toHaveAttribute('aria-disabled', 'true');
      hold.release();
      await expect(reload).not.toHaveAttribute('aria-disabled', 'true');
      // 창은 그대로이고, 서버에서 회수된 DATASET_WRITE 도 내가 고친 PIPELINE_READ 도 화면에 남는다
      await expect(conflictDialog(page)).toBeVisible();
      await cancel.click();
      await expect(conflictDialog(page)).toBeHidden();
      await expect(page.getByRole('checkbox', { name: 'DATASET_WRITE' })).toBeChecked();
      await expect(page.getByRole('checkbox', { name: 'PIPELINE_READ' })).toBeChecked();
    },
  );
});

/** 지정 경로의 PUT 만 409 로 거부한다 — 조회는 앞서 건 모킹이 맡는다 */
async function rejectPut(page: Page, pathname: string) {
  await page.route(
    (url) => url.pathname === pathname,
    (route) => (route.request().method() === 'PUT' ? conflict(route) : route.fallback()),
  );
}

test.describe('설정 AI 탭 — 동시 편집 충돌 창의 포커스 (WD-2011)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupSettingsMocks(page);
    await mockAiCredential(page, createAiCredential());
  });

  test('AI 에이전트 — 충돌 창을 Escape 로 닫으면 저장 버튼에 포커스가 돌아온다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await rejectPut(page, '/api/v1/settings/ai-credential');
    await page.goto('/admin/settings');
    await page.locator('#ai-cred-oauth-token').fill('sk-mine');
    const save = page.getByRole('button', { name: '저장', exact: true });
    await save.focus();
    await page.keyboard.press('Enter');
    await expect(conflictDialog(page)).toBeVisible();

    await page.keyboard.press('Escape');

    await expect(conflictDialog(page)).toBeHidden();
    await expect(save).toBeFocused();
  });

  test('AI 에이전트 — 모델만 바꾼 저장의 충돌 창을 Escape 로 닫으면 저장 버튼에 포커스가 돌아온다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await rejectPut(page, '/api/v1/settings');
    await page.goto('/admin/settings');
    await page.locator('#ai-model').click();
    await page.getByRole('option', { name: 'Claude Opus 4.8' }).click();
    const save = page.getByRole('button', { name: '저장', exact: true });
    await save.focus();
    await page.keyboard.press('Enter');
    await expect(conflictDialog(page)).toBeVisible();

    await page.keyboard.press('Escape');

    await expect(conflictDialog(page)).toBeHidden();
    await expect(save).toBeFocused();
  });

  test('AI 분류 — 충돌 창을 Escape 로 닫으면 저장 버튼에 포커스가 돌아온다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await mockAiClassifyCredential(
      page,
      createAiClassifyCredential({ configured: true, secretFieldNames: ['oauthToken'], model: 'claude-haiku-4-5' }),
    );
    await rejectPut(page, '/api/v1/settings/ai-classify-credential');
    await page.goto('/admin/settings?tab=ai-classify');
    await page.locator('#ai-classify-oauth-token').fill('sk-mine');
    const save = page.getByRole('button', { name: '저장', exact: true });
    await save.focus();
    await page.keyboard.press('Enter');
    await expect(conflictDialog(page)).toBeVisible();

    await page.keyboard.press('Escape');

    await expect(conflictDialog(page)).toBeHidden();
    await expect(save).toBeFocused();
  });

  test('AI 분류 — 해제 충돌 창을 Escape 로 닫으면 해제 버튼에 포커스가 돌아온다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await mockAiClassifyCredential(
      page,
      createAiClassifyCredential({ configured: true, secretFieldNames: ['oauthToken'], model: 'claude-haiku-4-5' }),
    );
    await page.route(
      (url) => url.pathname === '/api/v1/settings/ai-classify-credential',
      (route) => (route.request().method() === 'DELETE' ? conflict(route) : route.fallback()),
    );
    await page.goto('/admin/settings?tab=ai-classify');
    const clear = page.getByRole('button', { name: '분류 전용 설정 해제' });
    await clear.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('alertdialog').getByRole('button', { name: '분류 전용 설정 해제' }).click();
    await expect(conflictDialog(page)).toBeVisible();

    await page.keyboard.press('Escape');

    await expect(conflictDialog(page)).toBeHidden();
    await expect(clear).toBeFocused();
  });

  test('임베딩 — 충돌 창을 Escape 로 닫으면 저장 버튼에 포커스가 돌아온다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await setupEmbeddingMocks(page);
    await rejectPut(page, '/api/v1/settings/embedding');
    await page.goto('/admin/settings?tab=embedding');
    await page.getByLabel('모델').fill('bge-m3-v2');
    const save = page.getByRole('button', { name: '저장', exact: true });
    await save.focus();
    await page.keyboard.press('Enter');
    await expect(conflictDialog(page)).toBeVisible();

    await page.keyboard.press('Escape');

    await expect(conflictDialog(page)).toBeHidden();
    await expect(save).toBeFocused();
  });
});
