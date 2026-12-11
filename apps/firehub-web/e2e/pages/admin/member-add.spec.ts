import type { Page } from '@playwright/test';

import type { MemberLookupResponse } from '@/types/user';

import { createRole, createUser } from '../../factories/auth.factory';
import { setupAdminAuth } from '../../fixtures/admin.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 멤버 추가(WD-2) — 와이어프레임 ①②③. 대표 정상 흐름(@wiring·@platform: 실제 클립보드)과
 * 브라우저에서만 재는 부분(Esc 뒤 트리거 초점 복원 @input, 좁은 화면 알림 위치 @layout)만 E2E 에 둔다.
 * 입력 검증·payload·409/400 안내·이메일 존재 확인(WD-751·771·779)·위임 관리자 역할 잠금(WD-291)은 vitest(MemberAddDialog.test.tsx)가 맡는다.
 * 단 제출이 거절돼 버튼이 잠길 때 실제 브라우저에서 초점이 body 로 떨어지지 않는지(@input)는 E2E 가 재고, vitest 는 setFocus 호출(프로그램 초점)만 확인한다.
 * 문구는 스펙 §4 인용문 기준(pre-flight F8): 결과 화면 "직접 전달하세요. 첫 로그인 시 변경해야 합니다".
 */
const ROLES = [
  createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true }),
  createRole({ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true }),
];

/** 멤버 추가 전 이메일 존재 확인(WD-751). 이메일이 URL 에 남지 않게 POST 본문으로 보낸다. */
const LOOKUP_PATH = '/api/v1/users/member-lookup';
const LOOKUP_NEW: MemberLookupResponse = { status: 'NEW', userId: null, name: null };

/** 이미 가입된 계정 — 이메일 확인 결과(WD-771). 제출이 409 로 거절되는 시나리오에 쓴다. */
const LOOKUP_EXISTING: MemberLookupResponse = { status: 'EXISTING', userId: null, name: '김지수' };

test.describe('멤버 추가', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await mockApi(page, 'GET', '/api/v1/roles', ROLES);
    await mockApi(
      page,
      'GET',
      '/api/v1/users',
      createPageResponse([
        createUser({ id: 1, name: '양동희', username: 'owner@acme.io', email: 'owner@acme.io', membershipRole: 'OWNER' }),
        createUser({ id: 3, name: '박민호', username: 'minho@acme.io', email: 'minho@acme.io', isActive: false }),
      ]),
    );
    // 이메일 칸을 벗어나면 존재 확인을 부른다(WD-751) — 기본은 「새 계정」.
    await mockApi(page, 'POST', LOOKUP_PATH, LOOKUP_NEW);
  });

  test('새 계정: 입력값이 그대로 전송되고 임시 비밀번호를 1회 보여 주며 실제 클립보드로 복사한다', { tag: ['@wiring', '@platform', '@smoke'] }, async ({ authenticatedPage: page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const capture = await mockApi(page, 'POST', '/api/v1/users', { userId: 9, created: true }, { status: 201, capture: true });

    await page.goto('/admin/users');
    await page.getByRole('button', { name: '멤버 추가' }).click();
    const dialog = page.getByRole('dialog', { name: '멤버 추가' });
    await dialog.getByLabel('이메일').fill('newbie@acme.io');
    await dialog.getByLabel('이름').fill('뉴비');
    // WD-908: 감싼 div 때문에 FormField 가 못 찾으니 화면이 직접 필수를 알린다
    await expect(dialog.getByLabel('임시 비밀번호')).toHaveAttribute('aria-required', 'true');
    const password = await dialog.getByLabel('임시 비밀번호').inputValue();
    expect(password).toMatch(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{12}$/); // 열 때 자동 생성
    await dialog.getByRole('checkbox', { name: /ADMIN/ }).check();
    await dialog.getByRole('button', { name: '추가' }).click();

    const req = await capture.waitForRequest();
    expect(req.payload).toEqual({ email: 'newbie@acme.io', name: '뉴비', temporaryPassword: password, roleIds: [2] });
    // 결과 화면에서는 다이얼로그 제목이 바뀌므로 이름 없는 dialog 로 다시 잡는다.
    const result = page.getByRole('dialog');
    await expect(result.getByRole('heading', { name: '계정을 만들었습니다' })).toBeVisible();
    await expect(result.getByText('이 화면을 닫으면 비밀번호를 다시 볼 수 없습니다')).toBeVisible();
    await expect(result.getByText('직접 전달하세요. 첫 로그인 시 변경해야 합니다', { exact: true })).toBeVisible();
    await expect(result.getByText('newbie@acme.io')).toBeVisible();
    await expect(result.getByText(password)).toBeVisible();
    // 결과 화면으로 바뀌면 포커스가 "함께 복사" 버튼으로 옮겨진다(제출 버튼이 사라져 포커스 유실 방지).
    const copyAll = result.getByRole('button', { name: '아이디·비밀번호 함께 복사' });
    await expect(copyAll).toBeFocused();

    await copyAll.click();
    await expect(page.getByText('클립보드에 복사되었습니다')).toBeVisible();
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toBe(`아이디: newbie@acme.io\n임시 비밀번호: ${password}`);

    // 결과 화면은 바깥 클릭으로 닫히지 않는다(비밀번호를 다시 볼 수 없으므로).
    await page.mouse.click(5, 5);
    await expect(result.getByRole('heading', { name: '계정을 만들었습니다' })).toBeVisible();

    await result.getByRole('button', { name: '닫기' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // 다시 열면 결과 화면이 아니라 빈 폼 + 새 임시 비밀번호 — 이전 비밀번호는 다시 보이지 않는다.
    await page.getByRole('button', { name: '멤버 추가' }).click();
    const reopened = page.getByRole('dialog', { name: '멤버 추가' });
    await expect(reopened.getByLabel('이메일')).toHaveValue('');
    await expect(reopened.getByLabel('임시 비밀번호')).not.toHaveValue(password);
    await expect(page.getByText(password)).toHaveCount(0);
  });

  test('기존 계정 제출이 409 로 거절돼 버튼이 잠겨도 초점이 이메일 칸에 남는다 — 클릭·Enter 모두 (WD-771)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // 확인 결과는 「이미 가입된 계정」 — 제출 버튼이 「기존 계정 추가」로 바뀐다
    await mockApi(page, 'POST', LOOKUP_PATH, LOOKUP_EXISTING);
    // 제출이 거절되면 버튼이 잠긴다(눌린 버튼이 disabled 가 되면 브라우저는 초점을 body 로 떨어뜨린다)
    await mockApi(
      page,
      'POST',
      '/api/v1/users',
      { status: 409, error: 'Conflict', message: '이미 이 워크스페이스의 멤버입니다', code: 'MEMBER_ALREADY_EXISTS' },
      { status: 409 },
    );
    await page.goto('/admin/users');
    await page.getByRole('button', { name: '멤버 추가' }).click();
    let dialog = page.getByRole('dialog', { name: '멤버 추가' });
    await dialog.getByLabel('이메일').fill('jisu@other.io');
    await dialog.getByLabel('이메일').blur();

    // 마우스로 누른 경우 — 이미 멤버 안내가 뜨고 버튼이 잠겨도 초점은 이메일 칸(body 아님)
    await dialog.getByRole('button', { name: '기존 계정 추가' }).click();
    await expect(dialog.getByRole('status').filter({ hasText: '이미 이 워크스페이스의 멤버입니다' })).toHaveCount(1);
    // 판정이 「이미 멤버」로 바뀌어 버튼 이름이 「추가」로 돌아오고 잠긴다
    await expect(dialog.getByRole('button', { name: '추가', exact: true })).toBeDisabled();
    await expect(dialog.getByLabel('이메일')).toBeFocused();
    await expect(page.locator('body')).not.toBeFocused();

    // 닫았다 다시 열어 Enter 로 제출하는 경우 — 비활성 계정(ACCOUNT_INACTIVE) 거절도 같은 결과
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await mockApi(
      page,
      'POST',
      '/api/v1/users',
      { status: 409, error: 'Conflict', message: '비활성화된 계정은 멤버로 추가할 수 없습니다', code: 'ACCOUNT_INACTIVE' },
      { status: 409 },
    );
    await page.getByRole('button', { name: '멤버 추가' }).click();
    dialog = page.getByRole('dialog', { name: '멤버 추가' });
    await dialog.getByLabel('이메일').fill('jisu@other.io');
    await dialog.getByLabel('이메일').blur();
    await dialog.getByRole('button', { name: '기존 계정 추가' }).focus();
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('status').filter({ hasText: '비활성화된 계정입니다' })).toHaveCount(1);
    await expect(dialog.getByRole('button', { name: '추가', exact: true })).toBeDisabled();
    await expect(dialog.getByLabel('이메일')).toBeFocused();
    await expect(page.locator('body')).not.toBeFocused();
  });

  test('키보드: Esc 로 닫으면 포커스가 "멤버 추가" 버튼으로 돌아간다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await page.goto('/admin/users');
    const trigger = page.getByRole('button', { name: '멤버 추가' });
    await trigger.click();
    await expect(page.getByRole('dialog').getByLabel('이메일')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
});

/**
 * 멤버 추가 — 제출 실패 문구 위치 (WD-291)
 *
 * 역할이 많아 본문이 스크롤될 때 실패 문구가 스크롤 영역 맨 위(화면 밖)에 붙어 「추가」를 눌러도 반응이 없어 보였다.
 * 문구가 스크롤 영역 밖, 「추가」 버튼 바로 위의 보이는 곳에 뜨는지는 뷰포트·좌표를 재야 해 E2E 에 둔다.
 * (실패 문구가 폼 알림 role=alert 로 오는지·위임 관리자 역할 잠금은 vitest 가 본다.)
 */
const SCOPE_MESSAGE = '자신에게 없는 권한·등급을 가진 역할은 부여하거나 회수할 수 없습니다';
const MANY_ROLES = [
  createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true }),
  createRole({ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true }),
  createRole({ id: 3, name: 'EDITOR', description: '편집자', isSystem: false }),
  createRole({ id: 4, name: 'QA267_TOP', description: '기밀 열람', isSystem: false }),
  // 역할 목록을 내려야 끝까지 보이도록 사용자 정의 역할을 많이 둔다.
  ...Array.from({ length: 16 }, (_, i) => createRole({ id: 10 + i, name: `TEAM_${i + 1}`, description: null, isSystem: false })),
];

async function openAddMember(page: Page) {
  await page.goto('/admin/users');
  await page.getByRole('button', { name: '멤버 추가' }).click();
  return page.getByRole('dialog', { name: '멤버 추가' });
}

test('역할 목록을 내린 채 「추가」가 실패하면 문구가 버튼 바로 위, 보이는 곳에 뜬다 (WD-291)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  // 기본 사용자는 USER(비 ADMIN) — 멤버 관리만 위임받은 사람.
  await mockApi(page, 'GET', '/api/v1/auth/me/permissions', ['user:read', 'user:write', 'role:read', 'role:assign']);
  await mockApi(page, 'GET', '/api/v1/users', createPageResponse([createUser({ id: 1, name: '양동희' })]));
  await mockApi(page, 'POST', LOOKUP_PATH, LOOKUP_NEW); // WD-751 존재 확인 — 새 계정
  await page.setViewportSize({ width: 390, height: 844 });
  await mockApi(page, 'GET', '/api/v1/roles', MANY_ROLES);
  // 잠긴 역할 없이(그 사이 역할 등급이 바뀐 경우 등) 서버가 추가를 403 으로 거부하는 상황.
  await mockApi(page, 'GET', '/api/v1/roles/grant-blocked', []);
  await mockApi(
    page,
    'POST',
    '/api/v1/users',
    { status: 403, error: 'Forbidden', message: SCOPE_MESSAGE, code: 'ROLE_GRANT_BEYOND_SCOPE' },
    { status: 403 },
  );

  const dialog = await openAddMember(page);
  await dialog.getByLabel('이메일').fill('qa267d4@example.com');
  await dialog.getByLabel('이름').fill('위임 대상');
  const last = dialog.getByRole('checkbox', { name: 'TEAM_16' });
  await last.scrollIntoViewIfNeeded();
  await last.check();
  // 역할 목록을 내렸으므로 이메일 칸은 화면 밖이다(재현 조건).
  await expect(dialog.getByLabel('이메일')).not.toBeInViewport();

  const submit = dialog.getByRole('button', { name: '추가' });
  await submit.click();
  const alert = dialog.getByRole('alert');
  await expect(alert).toHaveText(SCOPE_MESSAGE);
  await expect(alert).toBeInViewport();
  const alertBox = await alert.boundingBox();
  const submitBox = await submit.boundingBox();
  expect(alertBox!.y + alertBox!.height).toBeLessThanOrEqual(submitBox!.y);
});
