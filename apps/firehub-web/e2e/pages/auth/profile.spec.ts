/**
 * 프로필 페이지 E2E 테스트
 *
 * WD-1440: 브라우저가 필요 없는 검증(초기값·유효성·payload·실패 안내·저장 뒤 다시 읽기 실패·헤더 이름 반영)은
 * src/pages/ProfilePage.test.tsx 로 옮겼다. 여기엔 대표 저장 흐름(@wiring)과 Enter 제출·실패 뒤 포커스(@input, WD-572)만 남는다.
 */

import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

test.describe('프로필 페이지', () => {
  /**
   * 프로필 저장 성공 — PUT /api/v1/users/me 호출 및 payload 검증
   * onProfileSubmit → usersApi.updateMe → refreshUser → toast.success
   */
  test('프로필 저장 성공 → PUT /users/me 호출되고 성공 토스트가 표시된다', { tag: '@wiring' }, async ({ authenticatedPage: page }) => {
    await page.goto('/profile');

    const updateCapture = await mockApi(page, 'PUT', '/api/v1/users/me', {}, { capture: true });

    await expect(page.locator('#profile-name')).toBeVisible({ timeout: 5000 });
    await page.locator('#profile-name').fill('수정된 사용자');

    await page.getByRole('button', { name: '저장' }).first().click();

    // PUT payload 검증
    const captured = await updateCapture.waitForRequest();
    expect(captured.payload).toMatchObject({ name: '수정된 사용자' });

    // toast.success 확인
    await expect(page.getByText('프로필이 업데이트되었습니다.').first()).toBeVisible({ timeout: 5000 });
  });

  /** 회귀 테스트 (WD-572): Enter 로 저장해 실패해도 포커스가 body 로 떨어지지 않고 저장 버튼에 남는다. */
  test('Enter 로 프로필 저장이 실패해도 포커스가 저장 버튼에 남는다 (WD-572)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await page.goto('/profile');
    const save = await mockApi(page, 'PUT', '/api/v1/users/me', { message: '서버 오류가 발생했습니다.' },
      { status: 500, delayMs: 500, capture: true });

    await expect(page.locator('#profile-name')).toBeVisible({ timeout: 5000 });
    await page.locator('#profile-name').fill('에러 테스트');
    const button = page.getByRole('button', { name: '저장', exact: true });
    await button.focus();
    await page.keyboard.press('Enter');

    const pending = page.getByRole('button', { name: '저장 중...' });
    await expect(pending).toHaveAttribute('aria-disabled', 'true');
    await expect(pending).toBeFocused();
    // 제출 중 다시 Enter — 요청이 두 번 나가지 않아야 한다
    await page.keyboard.press('Enter');

    await expect(page.getByText('서버 오류가 발생했습니다.')).toBeVisible({ timeout: 5000 });
    await expect(button).toBeFocused();
    expect(save.requests.length).toBe(1);
  });

  /** 회귀 테스트 (WD-1856): 입력 검사에 걸리면 요청을 보내지 않으므로, 오류 칸은 잠기지 않은 채 초점을 받아야 한다(낭독기가 「읽기 전용」으로 읽지 않게). */
  test('이름을 비우고 저장하면 잠기지 않은 이름 칸으로 포커스가 간다 (WD-1856)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await page.goto('/profile');
    const name = page.locator('#profile-name');
    await expect(name).not.toHaveValue('', { timeout: 5000 });
    await name.fill('');
    await name.evaluate((el: HTMLInputElement) => {
      el.addEventListener('focus', () => { el.dataset.lockedOnFocus = String(el.readOnly); });
    });
    await page.getByRole('button', { name: '저장', exact: true }).focus();
    await page.keyboard.press('Enter');

    await expect(name).toBeFocused();
    await expect(name).toHaveAttribute('aria-invalid', 'true');
    await expect(name).toHaveAttribute('data-locked-on-focus', 'false');
  });

  /** 회귀 테스트 (WD-2073): 폭 없는 문자만인 이름은 요청을 보내지 않고 이름 칸에서 막는다. */
  test('폭 없는 문자만인 이름은 저장하지 않고 이름 칸에 오류를 보이며 포커스를 준다 (WD-2073)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await page.goto('/profile');
    const save = await mockApi(page, 'PUT', '/api/v1/users/me', {}, { capture: true });
    const name = page.locator('#profile-name');
    await expect(name).not.toHaveValue('', { timeout: 5000 });
    await name.fill('\u200B');
    await page.getByRole('button', { name: '저장', exact: true }).click();

    await expect(page.getByText('이름을 입력하세요')).toBeVisible();
    await expect(name).toBeFocused();
    await expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(save.requests.length).toBe(0);
  });

  /** 회귀 테스트 (WD-572): Enter 로 비밀번호 변경이 현재 비밀번호 오류로 실패하면 포커스가 현재 비밀번호 칸으로 간다. */
  test('Enter 로 비밀번호 변경이 실패하면 포커스가 현재 비밀번호 칸으로 간다 (WD-572)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await page.goto('/profile');
    const change = await mockApi(page, 'PUT', '/api/v1/users/me/password',
      { status: 400, error: 'Bad Request', code: 'WRONG_CURRENT_PASSWORD', message: '현재 비밀번호가 올바르지 않습니다' },
      { status: 400, delayMs: 500, capture: true });

    await expect(page.locator('#current-password')).toBeVisible({ timeout: 5000 });
    await page.locator('#current-password').fill('wrongpassword');
    await page.locator('#new-password').fill('NewPass456!');
    await page.locator('#confirm-password').fill('NewPass456!');
    // 잠긴 채 초점을 받으면 낭독기가 「읽기 전용」으로 읽는다 — 초점을 받는 순간의 잠금을 적어 둔다 (WD-1856)
    await page.locator('#current-password').evaluate((el: HTMLInputElement) => {
      el.addEventListener('focus', () => { el.dataset.lockedOnFocus = String(el.readOnly); });
    });
    await page.getByRole('button', { name: '비밀번호 변경' }).focus();
    await page.keyboard.press('Enter');

    const pending = page.getByRole('button', { name: '변경 중...' });
    await expect(pending).toHaveAttribute('aria-disabled', 'true');
    await expect(pending).toBeFocused();
    await expect(page.locator('#current-password')).not.toBeEditable();
    await page.keyboard.press('Enter');

    await expect(page.getByText('현재 비밀번호가 올바르지 않습니다').first()).toBeVisible({ timeout: 5000 });
    await expect(page.locator('#current-password')).toBeFocused();
    await expect(page.locator('#current-password')).toHaveAttribute('data-locked-on-focus', 'false');
    expect(change.requests.length).toBe(1);
  });
});
