import { createRole, createUserDetail } from '../../factories/auth.factory';
import { setupAdminAuth } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * WD-1322 — 사용자 상세에서 그사이 삭제된 역할로 저장하면 서버가 409 ROLE_REFERENCE_GONE 로 거부한다.
 * 화면은 안내 토스트를 띄우고 역할 목록을 다시 읽어 지워진 역할의 체크를 없앤 뒤 이어 저장할 수 있어야 한다.
 */
const ROLE_REFERENCE_GONE_BODY = {
  status: 409,
  error: 'Conflict',
  code: 'ROLE_REFERENCE_GONE',
  message: '선택한 역할 중 삭제된 역할이 있어 저장하지 못했습니다. 역할 목록을 다시 불러온 뒤 저장하세요.',
};
const STALE_TOAST =
  '선택한 역할 중 다른 곳에서 삭제된 역할이 있어 역할 목록을 새로 불러왔습니다. 확인한 뒤 다시 저장하세요.';

const USER_ROLE = createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true });
const ADMIN_ROLE = createRole({ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true });
const EDITOR_ROLE = createRole({ id: 4, name: 'EDITOR', description: '편집자', isSystem: false });
const STALE_ROLE = createRole({ id: 3, name: 'STALE', description: '곧 지워질 역할', isSystem: false });

test.describe('사용자 상세 — 삭제된 역할로 저장 (WD-1322)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await mockApi(page, 'GET', '/api/v1/users/1', createUserDetail({
      id: 1, name: '테스트 사용자', username: 'user1', email: 'user1@example.com', roles: [USER_ROLE],
    }));
  });

  test('지워진 역할로 저장하면 안내 후 역할 목록을 다시 읽고 그 체크를 없앤다 (WD-1322)', async ({ authenticatedPage: page }) => {
    // GET /roles — 409 를 받기 전엔 STALE 이 있고, 받은 뒤(다시 읽기)부터 없다. 진입 때 몇 번 읽는지는 가리지 않도록 409 이후 호출만 센다.
    let rejected = false;
    let rolesCallsAfterReject = 0;
    await page.route('**/api/v1/roles', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      if (rejected) rolesCallsAfterReject += 1;
      const body = rejected
        ? [USER_ROLE, ADMIN_ROLE, EDITOR_ROLE]
        : [USER_ROLE, ADMIN_ROLE, STALE_ROLE, EDITOR_ROLE];
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
    // PUT — 첫 저장은 409, 이어 저장은 200
    const putPayloads: { roleIds: number[] }[] = [];
    await page.route('**/api/v1/users/1/roles', async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      putPayloads.push(route.request().postDataJSON());
      if (putPayloads.length === 1) {
        rejected = true;
        await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify(ROLE_REFERENCE_GONE_BODY) });
      } else {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });
      }
    });

    await page.goto('/admin/users/1');
    const staleCheckbox = page.getByRole('checkbox', { name: /STALE/ });
    await staleCheckbox.click();
    await page.getByRole('checkbox', { name: /ADMIN/ }).click();
    await page.getByRole('button', { name: '역할 저장' }).click();

    await expect(page.getByText(STALE_TOAST)).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /STALE/ })).toHaveCount(0);
    expect(rolesCallsAfterReject).toBe(1);
    // 편집 충돌 창은 뜨지 않는다
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    // 남은 선택(ADMIN)은 유지된다 — 다른 역할을 더 체크하고 이어 저장
    await expect(page.getByRole('checkbox', { name: /ADMIN/ })).toBeChecked();
    await page.getByRole('checkbox', { name: /EDITOR/ }).click();
    await page.getByRole('button', { name: '역할 저장' }).click();

    await expect(page.getByText('역할이 저장되었습니다.')).toBeVisible();
    expect(putPayloads).toHaveLength(2);
    expect(putPayloads[0].roleIds).toContain(3);
    expect(putPayloads[1].roleIds).not.toContain(3);
    expect([...putPayloads[1].roleIds].sort((a, b) => a - b)).toEqual([1, 2, 4]);
  });

  test('역할 목록 다시 읽기가 실패하면 일반 실패 안내 (WD-1322)', async ({ authenticatedPage: page }) => {
    let rejected = false;
    await page.route('**/api/v1/roles', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      if (!rejected) {
        await route.fulfill({
          status: 200, contentType: 'application/json',
          body: JSON.stringify([USER_ROLE, ADMIN_ROLE, STALE_ROLE]),
        });
      } else {
        await route.fulfill({
          status: 500, contentType: 'application/json',
          body: JSON.stringify({ status: 500, error: 'Internal Server Error' }),
        });
      }
    });
    await page.route('**/api/v1/users/1/roles', async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      rejected = true;
      await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify(ROLE_REFERENCE_GONE_BODY) });
    });

    await page.goto('/admin/users/1');
    await page.getByRole('checkbox', { name: /STALE/ }).click();
    await page.getByRole('button', { name: '역할 저장' }).click();

    await expect(
      page.getByText('선택한 역할 중 삭제된 역할이 있어 저장하지 못했습니다. 역할 목록을 불러오지 못했으니 새로고침해 주세요.'),
    ).toBeVisible();
    // 다시 읽기가 실패했으니 「새로 불러왔습니다」는 뜨지 않고, 지워진 역할 체크도 그대로다
    await expect(page.getByText(STALE_TOAST)).toHaveCount(0);
    await expect(page.getByRole('checkbox', { name: /STALE/ })).toBeChecked();
    // 화면은 남아 있다
    await expect(page.getByRole('button', { name: '역할 저장' })).toBeEnabled();
    await expect(page).toHaveURL(/\/admin\/users\/1$/);
  });

  test('대상이 갖고 있던 역할이 지워졌으면 편집 충돌 → 덮어쓰기 → 삭제 안내 뒤 기준을 새로 잡아 이어 저장이 막히지 않는다 (WD-1322 리뷰 후속)', async ({ authenticatedPage: page }) => {
    // 대상이 STALE 을 갖고 있었다 — 서버에서 지워지며 CASCADE 로 대상의 역할에서도 빠졌다(서버 지금 역할 = [USER]).
    // 실제 서버는 화면의 기준([USER, STALE])이 지금 역할과 달라 EDIT_CONFLICT 를 먼저 주고, 덮어쓰기(기준 없음)에서 ROLE_REFERENCE_GONE 을 준다.
    let rejected = false;
    await page.route('**/api/v1/users/1', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const roles = rejected ? [USER_ROLE] : [USER_ROLE, STALE_ROLE];
      await route.fulfill({
        status: 200, contentType: 'application/json',
        body: JSON.stringify(createUserDetail({
          id: 1, name: '테스트 사용자', username: 'user1', email: 'user1@example.com', roles,
        })),
      });
    });
    await page.route('**/api/v1/roles', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const body = rejected ? [USER_ROLE, ADMIN_ROLE, EDITOR_ROLE] : [USER_ROLE, ADMIN_ROLE, STALE_ROLE, EDITOR_ROLE];
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
    const putPayloads: { roleIds: number[]; expectedRoleIds?: number[] }[] = [];
    await page.route('**/api/v1/users/1/roles', async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback();
      putPayloads.push(route.request().postDataJSON());
      if (putPayloads.length === 1) {
        await route.fulfill({
          status: 409, contentType: 'application/json',
          body: JSON.stringify({ status: 409, code: 'EDIT_CONFLICT', message: '다른 관리자가 먼저 바꿨습니다. 새로 불러온 뒤 다시 저장하세요.' }),
        });
      } else if (putPayloads.length === 2) {
        rejected = true;
        await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify(ROLE_REFERENCE_GONE_BODY) });
      } else {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });
      }
    });

    await page.goto('/admin/users/1');
    await page.getByRole('checkbox', { name: /EDITOR/ }).click();
    await page.getByRole('button', { name: '역할 저장' }).click();
    // 1) 편집 충돌 창 → 덮어쓰기
    await page.getByRole('alertdialog').getByRole('button', { name: '내 변경으로 덮어쓰기' }).click();
    // 2) 덮어쓰기가 삭제된 역할로 막힌다 — 안내, 창 닫힘, STALE 체크 사라짐(사용자도 다시 읽어 user.roles 에서도 빠진다)
    await expect(page.getByText(STALE_TOAST)).toBeVisible();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.getByRole('checkbox', { name: /STALE/ })).toHaveCount(0);
    await expect(page.getByRole('checkbox', { name: /EDITOR/ })).toBeChecked();

    // 3) 이어 저장 — 기준이 서버의 지금 역할([USER])로 새로 잡혀 편집 충돌 창이 다시 뜨지 않는다
    await page.getByRole('button', { name: '역할 저장' }).click();
    await expect(page.getByText('역할이 저장되었습니다.')).toBeVisible();
    expect(putPayloads).toHaveLength(3);
    expect(putPayloads[0].expectedRoleIds).toContain(3);
    expect(putPayloads[1].expectedRoleIds).toBeUndefined();
    expect(putPayloads[2].expectedRoleIds).toEqual([1]);
    expect([...putPayloads[2].roleIds].sort((a, b) => a - b)).toEqual([1, 4]);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
  });
});
