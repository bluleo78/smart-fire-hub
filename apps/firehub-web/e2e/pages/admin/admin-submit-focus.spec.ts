import type { Locator, Page } from '@playwright/test';

import { createRole } from '../../factories/auth.factory';
import { setupAdminAuth, setupRoleDetailMocks, setupRoleListMocks, setupUserDetailMocks } from '../../fixtures/admin.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectSingleHeldRequest, holdApi, holdRequests, submitAndRetryWhilePending } from '../../fixtures/hold-api';
import { setupSecurityLevelMocks } from '../../fixtures/security-level.fixture';

/**
 * 관리 화면 다이얼로그 제출·상세 저장 중 포커스 유지 E2E (WD-637, WD-572 후속, WD-1974)
 *
 * 결함: 멤버 추가·새 역할 다이얼로그의 제출 버튼이 disabled={isSubmitting} 이라, Enter 로 제출하면
 * 포커스가 있던 버튼이 비활성화되며 다이얼로그 밖(body)으로 떨어졌다(WCAG 2.4.3).
 * 이제 PendingSubmitButton(aria-disabled) + useSubmitGuard 로 포커스를 버튼에 두고, 진행 중 재제출은 무시한다.
 *
 * 전부 포커스 위치(document.activeElement)·Enter 키 제출이 판정 기준이라 happy-dom 이 거짓 통과할 수 있어 E2E 에 둔다(@input).
 */

/** 포커스가 열린 다이얼로그 안에 있는가 */
async function focusInsideDialog(page: Page) {
  return page.evaluate(() => !!document.querySelector('[role="dialog"]')?.contains(document.activeElement));
}

/**
 * 폼이 아닌 저장 버튼용 — Enter 로 저장한 뒤 진행 중(응답 붙잡힘)에 포커스·aria-disabled 를 확인하고,
 * 포커스된 잠긴 버튼에서 Enter 를 다시 눌러도 요청이 한 번뿐인지 본다 (WD-1974).
 */
async function pressAndRetryWhilePending(page: Page, button: Locator, pending: Locator, held: { requests: unknown[] }) {
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(pending).toBeFocused();
  await expect(pending).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Enter');
  await expectSingleHeldRequest(() => held.requests.length);
}

test.describe('멤버 추가 — 제출 중 포커스 (WD-637)', { tag: '@input' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await mockApi(page, 'GET', '/api/v1/roles', [createRole({ id: 1, name: 'USER', isSystem: true })]);
    await mockApi(page, 'GET', '/api/v1/users', createPageResponse([]));
  });

  /** 다이얼로그를 열어 필수 칸을 채운다(임시 비밀번호는 열 때 자동 생성) */
  async function openAndFill(page: Page) {
    await page.goto('/admin/users');
    await page.getByRole('button', { name: '멤버 추가' }).click();
    const dialog = page.getByRole('dialog', { name: '멤버 추가' });
    await dialog.getByLabel('이메일').fill('newbie@acme.io');
    await dialog.getByLabel('이름').fill('뉴비');
    return dialog;
  }

  test('서버 오류: Enter 로 제출해도 포커스가 「추가」에 남고 요청은 한 번만 간다', async ({ authenticatedPage: page }) => {
    const post = await holdApi(page, 'POST', '/api/v1/users', 500, { status: 500, message: '서버 오류가 발생했습니다.' });
    const dialog = await openAndFill(page);
    const submit = dialog.getByRole('button', { name: '추가', exact: true });

    // 진행 중 라벨은 「추가」 그대로다(스피너만 붙는다)
    await submitAndRetryWhilePending(page, submit, submit, post);
    post.release();

    await expect(dialog.getByRole('alert')).toHaveText('서버 오류가 발생했습니다.');
    await expect(submit).toBeFocused();
    expect(await focusInsideDialog(page)).toBe(true);
  });

  test('이미 멤버(409): 포커스가 다이얼로그 안의 이메일 칸으로 옮겨진다', async ({ authenticatedPage: page }) => {
    await mockApi(
      page,
      'POST',
      '/api/v1/users',
      { status: 409, message: '이미 이 워크스페이스의 멤버입니다', code: 'MEMBER_ALREADY_EXISTS' },
      { status: 409 },
    );
    const dialog = await openAndFill(page);

    await dialog.getByRole('button', { name: '추가', exact: true }).focus();
    await page.keyboard.press('Enter');

    // 409 뒤 판정이 MEMBER 로 바뀌어 이미 멤버 배너가 보인다 — 같은 문구의 칸 오류는 두지 않는다(WD-771).
    await expect(dialog.getByRole('status').filter({ hasText: '이미 이 워크스페이스의 멤버입니다' })).toBeVisible();
    await expect(dialog.locator('#member-email-error')).toHaveCount(0);
    await expect(dialog.getByLabel('이메일')).toBeFocused();
    expect(await focusInsideDialog(page)).toBe(true);
  });
});

test.describe('새 역할 — 제출 중 포커스 (WD-637)', { tag: '@input' }, () => {
  test('서버 오류: Enter 로 제출해도 포커스가 「만들기」에 남고 요청은 한 번만 간다', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupRoleListMocks(page);
    const post = await holdApi(page, 'POST', '/api/v1/roles', 500, { status: 500, message: '역할 서버 오류' });

    await page.goto('/admin/roles');
    await page.getByRole('button', { name: '새 역할' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('역할 이름').fill('FOCUS_ROLE');
    await submitAndRetryWhilePending(
      page,
      dialog.getByRole('button', { name: '만들기' }),
      dialog.getByRole('button', { name: '만드는 중...' }),
      post,
    );
    post.release();

    await expect(dialog.getByText('역할 서버 오류')).toBeVisible();
    await expect(dialog.getByRole('button', { name: '만들기' })).toBeFocused();
    expect(await focusInsideDialog(page)).toBe(true);
  });
});

test.describe('역할 상세 — 저장 중 포커스 (WD-1974)', { tag: '@input' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupRoleDetailMocks(page, 3);
  });

  /** 역할 정보 폼의 칸·버튼 — 열람 등급 카드에도 「저장」이 있어 이름 칸이 든 form 안으로 좁힌다 */
  async function openRoleInfo(page: Page) {
    await page.goto('/admin/roles/3');
    const form = page.locator('form').filter({ has: page.getByLabel('역할 이름') });
    return {
      descInput: form.getByLabel('설명'),
      save: form.getByRole('button', { name: '저장', exact: true }),
      saving: form.getByRole('button', { name: '저장 중...' }),
    };
  }

  /** 권한 카드의 저장 버튼 — 화면에 '저장 중...' 버튼은 저장 중인 하나뿐이다 */
  async function openPermissions(page: Page) {
    await page.goto('/admin/roles/3');
    return {
      save: page.getByRole('button', { name: '권한 저장' }),
      saving: page.getByRole('button', { name: '저장 중...' }),
    };
  }

  test('역할 정보: 설명을 고쳐 Enter 로 저장해도 포커스가 「저장」에 남고 요청은 한 번만 간다', async ({ authenticatedPage: page }) => {
    const put = await holdApi(page, 'PUT', '/api/v1/roles/3', 200, {});
    const { descInput, save, saving } = await openRoleInfo(page);
    await descInput.fill('초점 확인');

    await submitAndRetryWhilePending(page, save, saving, put);
    // 저장 중 입력칸 Enter(암묵적 제출)도 무시한다
    await descInput.press('Enter');
    await expectSingleHeldRequest(() => put.requests.length);
    await saving.focus();
    put.release();

    await expect(page.getByText('역할 정보가 업데이트되었습니다.').first()).toBeVisible();
    await expect(save).toBeFocused();
  });

  test('역할 정보: 서버 오류여도 포커스가 「저장」에 남는다', async ({ authenticatedPage: page }) => {
    const put = await holdApi(page, 'PUT', '/api/v1/roles/3', 500, { status: 500, message: '역할 서버 오류' });
    const { descInput, save, saving } = await openRoleInfo(page);
    await descInput.fill('초점 확인');

    await submitAndRetryWhilePending(page, save, saving, put);
    put.release();

    await expect(page.getByRole('alert').filter({ hasText: '역할 서버 오류' })).toBeVisible();
    await expect(save).toBeFocused();
    await expect(save).not.toHaveAttribute('aria-disabled');
  });

  test('권한 저장: Enter 로 저장해도 포커스가 「권한 저장」에 남고 요청은 한 번만 간다', async ({ authenticatedPage: page }) => {
    const put = await holdApi(page, 'PUT', '/api/v1/roles/3/permissions', 200, {});
    const { save, saving } = await openPermissions(page);
    await page.getByRole('checkbox').first().press('Space');

    await pressAndRetryWhilePending(page, save, saving, put);
    put.release();

    await expect(page.getByText('권한이 저장되었습니다.').first()).toBeVisible();
    await expect(save).toBeFocused();
  });

  test('권한 저장: 서버 오류여도 포커스가 「권한 저장」에 남는다', async ({ authenticatedPage: page }) => {
    const put = await holdApi(page, 'PUT', '/api/v1/roles/3/permissions', 500, { status: 500, message: '권한 서버 오류' });
    const { save, saving } = await openPermissions(page);
    await page.getByRole('checkbox').first().press('Space');

    await pressAndRetryWhilePending(page, save, saving, put);
    put.release();

    await expect(page.getByText('권한 서버 오류').first()).toBeVisible();
    await expect(save).toBeFocused();
    await expect(save).not.toHaveAttribute('aria-disabled');
  });

  test('권한 전체 해제: 확인 창에서 Enter 로 저장하면 포커스가 「권한 저장」으로 돌아온다', async ({ authenticatedPage: page }) => {
    const put = await holdApi(page, 'PUT', '/api/v1/roles/3/permissions', 200, {});
    const { save, saving } = await openPermissions(page);
    await expect(save).toBeVisible();
    // 체크를 모두 해제한다
    const checked = page.getByRole('checkbox', { checked: true });
    await expect(checked.first()).toBeVisible();
    while ((await checked.count()) > 0) await checked.first().press('Space');

    await save.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: '권한 해제' }).focus();
    await page.keyboard.press('Enter');

    await expect(dialog).toBeHidden();
    await expect(saving).toBeFocused();
    await expectSingleHeldRequest(() => put.requests.length);
    put.release();

    await expect(save).toBeFocused();
    expect(JSON.parse(put.requests[0]!).permissionIds).toEqual([]);
  });
});

test.describe('역할 상세 — 열람 등급 저장 포커스 (WD-1974 리뷰 후속)', { tag: '@input' }, () => {
  /** 역할 3(내부)의 등급 카드를 연다 — 저장 뒤 재조회가 바꾼 등급을 돌려주게 상태를 둔다. lost 는 확인 창을 띄우는 본인 손실 수 */
  async function openClearance(page: Page, { lost = 0, putStatus = 204 } = {}) {
    await setupAdminAuth(page);
    await setupRoleDetailMocks(page, 3);
    await setupSecurityLevelMocks(page);
    await mockApi(page, 'POST', '/api/v1/roles/3/clearance/preview', {
      callerLostDatasetCount: lost,
      topLevelRoleCountAfter: 1,
      roleUserCount: 14,
    });
    let securityLevelId = 2;
    const puts: number[] = [];
    await page.route(
      (url) => url.pathname === '/api/v1/roles/3/clearance',
      async (route) => {
        if (route.request().method() === 'PUT') {
          const body = route.request().postDataJSON() as { securityLevelId: number };
          puts.push(body.securityLevelId);
          if (putStatus !== 204) {
            return route.fulfill({
              status: putStatus,
              contentType: 'application/json',
              body: JSON.stringify({ status: putStatus, message: '등급 서버 오류' }),
            });
          }
          securityLevelId = body.securityLevelId;
          return route.fulfill({ status: 204 });
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ roleId: 3, securityLevelId, userCount: 14, fixed: false }),
        });
      },
    );
    const hold = await holdRequests(page, '/api/v1/roles/3/clearance', 'PUT');
    await page.goto('/admin/roles/3');
    const card = page.getByTestId('role-clearance-card');
    return {
      card,
      puts,
      hold,
      save: card.getByRole('button', { name: '저장', exact: true }),
      saving: card.getByRole('button', { name: '저장 중...' }),
      internal: card.getByRole('radio', { name: /내부/ }),
      sensitive: card.getByRole('radio', { name: /민감/ }),
    };
  }

  /** 등급을 고르고 미리보기가 와 저장이 열리면 Enter 로 누른다 */
  async function pressSave(page: Page, radio: Locator, save: Locator) {
    await radio.click();
    await expect(save).toBeEnabled();
    await save.focus();
    await page.keyboard.press('Enter');
  }

  test('저장 중에는 「저장」에, 성공하면 고른 등급 라디오에 포커스가 있다', async ({ authenticatedPage: page }) => {
    const { save, saving, sensitive, hold } = await openClearance(page);
    await pressSave(page, sensitive, save);
    await expect(saving).toBeFocused();
    await expect(saving).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Enter');
    await expectSingleHeldRequest(hold.count);
    hold.release();

    await expect(save).toBeDisabled();
    await expect(sensitive).toBeChecked();
    await expect(sensitive).toBeFocused();
  });

  test('서버 오류면 포커스가 「저장」에 남는다', async ({ authenticatedPage: page }) => {
    const { save, saving, sensitive, hold } = await openClearance(page, { putStatus: 500 });
    await pressSave(page, sensitive, save);
    await expect(saving).toBeFocused();
    hold.release();

    await expect(page.getByText('등급 서버 오류').first()).toBeVisible();
    await expect(save).toBeEnabled();
    await expect(save).toBeFocused();
  });

  test('저장 중 다른 곳으로 옮기면 성공해도 포커스를 빼앗지 않는다', async ({ authenticatedPage: page }) => {
    const { save, saving, sensitive, hold } = await openClearance(page);
    await pressSave(page, sensitive, save);
    await expect(saving).toBeFocused();
    const desc = page.getByLabel('설명', { exact: true });
    await desc.focus();
    hold.release();

    await expect(page.getByText('열람 등급을 저장했습니다').first()).toBeVisible();
    await expect(save).toBeDisabled();
    await expect(desc).toBeFocused();
  });

  test('「낮추기」 확인 창이 닫히기 전에 저장이 끝나도 포커스가 고른 등급 라디오로 간다', async ({ authenticatedPage: page }) => {
    const { card, puts, save, hold } = await openClearance(page, { lost: 9 });
    hold.release();
    const open = card.getByRole('radio', { name: /공개/ });
    await pressSave(page, open, save);
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: '낮추기' }).focus();
    await page.keyboard.press('Enter');

    await expect(dialog).toBeHidden();
    await expect(save).toBeDisabled();
    await expect(open).toBeFocused();
    expect(puts).toEqual([1]);
  });
});

test.describe('사용자 상세 — 역할 저장 중 포커스 (WD-1974)', { tag: '@input' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupUserDetailMocks(page, 1);
  });

  /** ADMIN 체크를 바꿔 저장할 변경을 만든 뒤 저장 버튼을 돌려준다 */
  async function openRoles(page: Page) {
    await page.goto('/admin/users/1');
    await page.getByRole('checkbox', { name: /^ADMIN/ }).press('Space');
    return {
      save: page.getByRole('button', { name: '역할 저장' }),
      saving: page.getByRole('button', { name: '저장 중...' }),
    };
  }

  test('Enter 로 저장해도 포커스가 「역할 저장」에 남고 요청은 한 번만 간다', async ({ authenticatedPage: page }) => {
    const put = await holdApi(page, 'PUT', '/api/v1/users/1/roles', 200, {});
    const { save, saving } = await openRoles(page);

    await pressAndRetryWhilePending(page, save, saving, put);
    put.release();

    await expect(page.getByText('역할이 저장되었습니다.').first()).toBeVisible();
    await expect(save).toBeFocused();
  });

  test('서버 오류여도 포커스가 「역할 저장」에 남는다', async ({ authenticatedPage: page }) => {
    const put = await holdApi(page, 'PUT', '/api/v1/users/1/roles', 500, { status: 500, message: '역할 저장 서버 오류' });
    const { save, saving } = await openRoles(page);

    await pressAndRetryWhilePending(page, save, saving, put);
    put.release();

    await expect(page.getByText('역할 저장 서버 오류').first()).toBeVisible();
    await expect(save).toBeFocused();
    await expect(save).not.toHaveAttribute('aria-disabled');
  });

  test('편집 충돌에서 덮어쓰면 포커스가 「역할 저장」으로 돌아온다', async ({ authenticatedPage: page }) => {
    // 회귀 방지용 — 창이 닫힐 때의 초점 복원이라 WD-1974 수정 전에도 통과한다(결함 자체는 위 두 시험이 잡는다).
    // 기준(expectedRoleIds)을 실은 저장은 409, 덮어쓰기(기준 없음)는 성공.
    // 409 는 「저장 중」 화면이 그려진 뒤에 보낸다 — 실제 서버처럼 저장 중 상태를 거친 다음 충돌 창이 뜨는 순서를 재현한다.
    await page.route(
      (url) => url.pathname === '/api/v1/users/1/roles',
      async (route) => {
        if (route.request().method() !== 'PUT') return route.fallback();
        const conflicted = 'expectedRoleIds' in (route.request().postDataJSON() as object);
        await route.fulfill({
          status: conflicted ? 409 : 200,
          contentType: 'application/json',
          body: JSON.stringify(
            conflicted ? { status: 409, code: 'EDIT_CONFLICT', message: '다른 관리자가 먼저 바꿨습니다.' } : {},
          ),
        });
      },
    );
    const hold = await holdRequests(page, '/api/v1/users/1/roles', 'PUT');
    const { save, saving } = await openRoles(page);

    await save.focus();
    await page.keyboard.press('Enter');
    await expect(saving).toBeVisible();
    hold.release();
    const dialog = page.getByRole('alertdialog');
    await dialog.getByRole('button', { name: '내 변경으로 덮어쓰기' }).focus();
    await page.keyboard.press('Enter');

    await expect(dialog).toBeHidden();
    await expect(page.getByText('역할이 저장되었습니다.').first()).toBeVisible();
    await expect(save).toBeFocused();
  });
});
