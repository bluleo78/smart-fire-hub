import type { Page } from '@playwright/test';

import { createJob } from '../../factories/ai-insight.factory';
import { mockProactivePermissions, setupJobDetailMocks, setupJobListMocks } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectSingleHeldRequest, holdApi } from '../../fixtures/hold-api';

/**
 * 「지금 실행」 키보드 초점 (WD-1979).
 * 진행 중 잠금이 disabled 면 누른 버튼의 초점이 body 로 떨어진다 —
 * 실제 브라우저의 초점 이동은 happy-dom 이 믿을 만하게 재지 못해 E2E 로 본다.
 */

const EXECUTE_PATH = '/api/v1/proactive/jobs/1/execute';
const STARTED = '"잡 1" 실행이 시작되었습니다.';
const SERVER_ERROR = '실행 서버 오류';
/** 상세 「지금 실행」의 연타 잠금 시간(handleExecuteSafe) */
const EXECUTE_LOCK_MS = 1000;

/** 작업 1 의 실행 요청을 모킹하고 release() 까지 붙잡는다 — 진행 중 상태를 시간에 기대지 않고 본다 */
async function mockExecute(page: Page, status: number) {
  await mockProactivePermissions(page);
  // 성공 응답은 실제 서버처럼 본문 없는 202 다(WD-2009)
  return holdApi(page, 'POST', EXECUTE_PATH, status, status === 202 ? undefined : { message: SERVER_ERROR });
}

/** 실행 버튼이 있는 두 화면 — 목록 행 버튼과 상세 머리글 버튼 */
const SCREENS = [
  {
    screen: '목록',
    path: '/ai-insights/jobs',
    buttonName: '잡 1 지금 실행',
    setup: (page: Page) => setupJobListMocks(page, [createJob({ id: 1, name: '잡 1' })]),
  },
  {
    screen: '상세',
    path: '/ai-insights/jobs/1',
    buttonName: '지금 실행',
    setup: async (page: Page) => {
      await setupJobDetailMocks(page, 1);
      // 알림 문구를 목록과 같게 보도록 이름만 바꾼 작업으로 덮는다
      await mockApi(page, 'GET', '/api/v1/proactive/jobs/1', createJob({ id: 1, name: '잡 1' }));
    },
  },
];

/** 화면을 열고 「지금 실행」에 초점을 둔 뒤 Enter 로 누른다 */
async function pressExecute(page: Page, target: (typeof SCREENS)[number], status = 202) {
  await target.setup(page);
  const held = await mockExecute(page, status);
  await page.goto(target.path);
  const button = page.getByRole('button', { name: target.buttonName, exact: true });
  await button.focus();
  await page.keyboard.press('Enter');
  return { held, button };
}

for (const target of SCREENS) {
  test.describe(`스마트 작업 ${target.screen} — 「지금 실행」 키보드 초점 (WD-1979)`, () => {
    test('키보드로 실행하면 요청 중·뒤에도 초점이 버튼에 있다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
      const { held, button } = await pressExecute(page, target);

      // 요청 중: 초점은 그대로이고 잠겼으며(aria-disabled), 한 번 더 눌러도 요청은 1회
      await expect(button).toBeFocused();
      await expect(button).toHaveAttribute('aria-disabled', 'true');
      await page.keyboard.press('Enter');
      await expectSingleHeldRequest(() => held.requests.length);
      held.release();

      await expect(page.getByText(STARTED)).toBeVisible();
      await expect(button).not.toHaveAttribute('aria-disabled', 'true');
      await expect(button).toBeFocused();
    });

    test('실행이 실패해도 초점이 버튼에 있다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
      const { held, button } = await pressExecute(page, target, 500);
      await expect(button).toHaveAttribute('aria-disabled', 'true');
      held.release();

      await expect(page.getByText(SERVER_ERROR)).toBeVisible();
      await expect(button).not.toHaveAttribute('aria-disabled', 'true');
      await expect(button).toBeFocused();
    });

    test('Enter 를 누르고 있어도 응답 뒤 실행이 또 나가지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
      await target.setup(page);
      const held = await mockExecute(page, 202);
      await page.goto(target.path);
      const button = page.getByRole('button', { name: target.buttonName, exact: true });
      await button.focus();
      await page.keyboard.down('Enter');
      await expectSingleHeldRequest(() => held.requests.length);
      // 상세의 1초 연타 잠금(#49)이 풀린 뒤에 응답한다 — 그 잠금이 반복을 대신 막아 주지 않게
      await page.waitForTimeout(EXECUTE_LOCK_MS + 100);
      held.release();
      await expect(page.getByText(STARTED)).toBeVisible();
      await expect(button).not.toHaveAttribute('aria-disabled', 'true');

      // 떼지 않고 다시 down 하면 Playwright 가 repeat=true 로 보낸다
      for (let i = 0; i < 3; i++) await page.keyboard.down('Enter');
      await expectSingleHeldRequest(() => held.requests.length, '누르고 있는 동안 실행 요청은 1회여야 한다');
      await page.keyboard.up('Enter');

      // 떼었다 다시 누른 Enter 는 새 실행이다
      await page.keyboard.press('Enter');
      await expect.poll(() => held.requests.length).toBe(2);
    });
  });
}

test.describe('스마트 작업 목록 — 「지금 실행」 뒤 옮긴 초점 (WD-1979)', () => {
  test('기다리는 동안 옮긴 초점은 빼앗지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const { held, button } = await pressExecute(page, SCREENS[0]);
    await expect(button).toHaveAttribute('aria-disabled', 'true');
    const other = page.getByRole('button', { name: '잡 1 복제' });
    await other.focus();
    held.release();

    await expect(page.getByText(STARTED)).toBeVisible();
    await expect(button).not.toHaveAttribute('aria-disabled', 'true');
    await expect(other).toBeFocused();
  });
});
