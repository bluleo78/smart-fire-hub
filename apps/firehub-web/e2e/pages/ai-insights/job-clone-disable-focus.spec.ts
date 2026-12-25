import type { Page } from '@playwright/test';

import { createJob } from '../../factories/ai-insight.factory';
import { mockProactivePermissions, setupJobDetailMocks, setupJobListMocks } from '../../fixtures/ai-insight.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectSingleHeldRequest, holdApi } from '../../fixtures/hold-api';

/**
 * 「복제」·「끄기」 키보드 초점 (WD-1979 리뷰 후속).
 * 진행 중 잠금이 disabled 면 누른 버튼의 초점이 body 로 떨어지고, 「끄기」는 성공하면 버튼 자체가 사라진다 —
 * 실제 브라우저의 초점 이동은 happy-dom 이 믿을 만하게 재지 못해 E2E 로 본다.
 */

const JOB_NAME = '잡 1';
const JOB_PATH = '/api/v1/proactive/jobs/1';
const CLONE_ERROR = '복제 서버 오류';
const DISABLE_ERROR = '끄기 서버 오류';

/** 작업 1 상세 — 알림·제목을 이름으로 찾도록 이름을 정한 작업으로 덮는다 */
async function setupDetail(page: Page) {
  await setupJobDetailMocks(page, 1);
  await mockApi(page, 'GET', JOB_PATH, createJob({ id: 1, name: JOB_NAME }));
}

const CLONE_SCREENS = [
  {
    screen: '목록',
    path: '/ai-insights/jobs',
    buttonName: `${JOB_NAME} 복제`,
    setup: (page: Page) => setupJobListMocks(page, [createJob({ id: 1, name: JOB_NAME })]),
  },
  { screen: '상세', path: '/ai-insights/jobs/1', buttonName: '복제', setup: setupDetail },
];

for (const target of CLONE_SCREENS) {
  test(`스마트 작업 ${target.screen} — 복제가 실패해도 초점이 「복제」에 있다`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await target.setup(page);
    await mockProactivePermissions(page);
    const held = await holdApi(page, 'POST', '/api/v1/proactive/jobs', 500, { message: CLONE_ERROR });
    await page.goto(target.path);
    const button = page.getByRole('button', { name: target.buttonName, exact: true });
    await button.focus();
    await page.keyboard.press('Enter');

    // 요청 중: 초점은 그대로이고 잠겼으며(aria-disabled), 한 번 더 눌러도 요청은 1회 — 떼지 않고 쥐어 둔다
    await expect(button).toBeFocused();
    await expect(button).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.down('Enter');
    await expectSingleHeldRequest(() => held.requests.length);
    held.release();

    await expect(page.getByText(CLONE_ERROR)).toBeVisible();
    await expect(button).not.toHaveAttribute('aria-disabled', 'true');
    await expect(button).toBeFocused();
    // 실패 뒤에도 누르고 있던 Enter 가 복제를 다시 보내지 않는다
    await page.keyboard.down('Enter');
    await expectSingleHeldRequest(() => held.requests.length, '누르고 있는 동안 복제 요청은 1회여야 한다');
    await page.keyboard.up('Enter');
  });
}

/** 쓰기 권한을 잃은 작성자의 상세에서 「끄기」를 Enter 로 누른다 — 요청은 release() 까지 붙잡고, 성공하면 재조회가 꺼진 값을 준다 */
async function pressDisable(page: Page, status = 200) {
  await setupDetail(page);
  await mockProactivePermissions(page, { canWrite: false });
  const held = await holdApi(page, 'POST', `${JOB_PATH}/disable`, status, status === 200 ? {} : { message: DISABLE_ERROR });
  await page.goto('/ai-insights/jobs/1');
  const button = page.getByRole('button', { name: '끄기', exact: true });
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(button).toHaveAttribute('aria-disabled', 'true');
  if (status === 200) await mockApi(page, 'GET', JOB_PATH, createJob({ id: 1, name: JOB_NAME, enabled: false }));
  return { held, button };
}

test.describe('스마트 작업 상세 — 「끄기」 키보드 초점', () => {
  test('요청 중에는 버튼에, 성공하면 작업 제목에 초점이 있다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const { held, button } = await pressDisable(page);
    await expect(button).toBeFocused();
    await page.keyboard.press('Enter');
    await expectSingleHeldRequest(() => held.requests.length);
    held.release();

    await expect(button).toHaveCount(0);
    await expect(page.getByRole('heading', { name: JOB_NAME, level: 1 })).toBeFocused();
  });

  test('실패하면 초점이 버튼에 그대로 있다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const { held, button } = await pressDisable(page, 500);
    held.release();

    await expect(page.getByText(DISABLE_ERROR)).toBeVisible();
    await expect(button).not.toHaveAttribute('aria-disabled', 'true');
    await expect(button).toBeFocused();
  });

  test('기다리는 동안 옮긴 초점은 빼앗지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const { held, button } = await pressDisable(page);
    const other = page.getByRole('button', { name: '삭제', exact: true });
    await other.focus();
    held.release();

    await expect(button).toHaveCount(0);
    await expect(other).toBeFocused();
  });
});
