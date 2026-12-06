import { createMember, createTenant } from './factories/platform.factory';
import { mockApi } from './fixtures/api-mock';
import { expect, test } from './fixtures/auth.fixture';
import { expectInsideViewport, expectNoOverflow, VIEWPORT_WIDTH } from './fixtures/layout';

/**
 * WD-1199: 공백 없는 긴 테넌트 이름이 확인 창·일반 창을 넓혀 버튼·설명이 화면 밖으로 밀리던 것.
 * web 의 WD-632/648/660 과 같은 폭 묶기(grid-cols-[minmax(0,1fr)] wrap-break-word, 헤더 *:min-w-0 *:max-w-full)를 검증한다.
 */
const LONG_NAME = 'a'.repeat(255);
const TENANT = createTenant({ id: 1, name: LONG_NAME, slug: 'hanbit', status: 'ACTIVE', memberCount: 2 });
const MEMBERS = [
  createMember({ userId: 10, username: 'kimsb', email: 'kim@example.com', role: 'OWNER' }),
  createMember({ userId: 11, username: 'leead', email: 'lee@example.com', role: 'ADMIN' }),
];

test.describe('대화상자 — 공백 없는 긴 테넌트 이름 (WD-1199)', () => {
  test.use({ viewport: { width: VIEWPORT_WIDTH, height: 900 } });

  // 세 창 모두 같은 긴 이름 테넌트 상세에서 연다 — 조회 모킹은 한 번만 둔다(쓰기 요청 모킹은 시험마다).
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants/1', TENANT);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
  });

  test('정지 확인 창의 「정지」 버튼이 창 안에 있어 마우스로 누른다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'POST', '/api/platform/tenants/1/suspend', {}, { status: 204, capture: true });
    await page.goto('/tenants/1');
    await expect(page.getByRole('cell', { name: 'kim@example.com' })).toBeVisible();

    await page.getByRole('button', { name: '테넌트 정지' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await expectNoOverflow(dialog);
    const suspend = dialog.getByRole('button', { name: '정지', exact: true });
    await expectInsideViewport(suspend);

    await suspend.click();
    await capture.waitForRequest();
    expect(capture.requests).toHaveLength(1);
  });

  // 활성화는 확인 창 없이 즉시 실행된다(tenant-detail.spec 의 '활성화는 확인 없이 즉시 실행된다') — 폭 묶기 대상 창이 없다.

  test('소유자로 지정 창의 이름 입력·버튼이 창 안에 있다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'POST', '/api/platform/tenants/1/owner', null, { status: 204, capture: true });
    await page.goto('/tenants/1');
    await expect(page.getByRole('cell', { name: 'lee@example.com' })).toBeVisible();

    await page.getByRole('button', { name: '소유자로 지정' }).click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await expectNoOverflow(dialog);
    const input = dialog.getByLabel('확인하려면 테넌트 이름을 입력하세요');
    const cancel = dialog.getByRole('button', { name: '취소' });
    const confirm = dialog.getByRole('button', { name: '소유자로 지정' });
    await expectInsideViewport(input);
    // WD-1204: placeholder 는 긴 이름 대신 짧은 안내이고, 입력할 전체 이름은 설명에 창 안에서 보인다.
    await expect(input).toHaveAttribute('placeholder', '테넌트 이름');
    const nameDescription = dialog.getByText(`"${LONG_NAME}" 워크스페이스의 소유자가`, { exact: false });
    await expect(nameDescription).toBeVisible();
    await expectNoOverflow(nameDescription);
    await expectInsideViewport(cancel);
    await expectInsideViewport(confirm);

    await input.fill(LONG_NAME);
    await expect(confirm).toBeEnabled();
    await confirm.click();
    const request = await capture.waitForRequest();
    expect(request.payload).toEqual({ userId: 11, confirmName: LONG_NAME });
  });

  test('멤버 추가 창 설명이 창 밖으로 흘러나가지 않는다', async ({ authenticatedPage: page }) => {
    await page.goto('/tenants/1');
    await expect(page.getByRole('cell', { name: 'kim@example.com' })).toBeVisible();

    await page.getByRole('button', { name: '멤버 추가' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const description = dialog.getByText('테넌트에 기존 계정을 넣거나', { exact: false });
    await expect(description).toBeVisible();

    // 넘친 글자는 설명 상자 폭을 키우지 않아 상자 끝 비교로는 못 잡는다 — 설명 자체와 창의 가로 넘침을 본다.
    await expectNoOverflow(description);
    await expectNoOverflow(dialog);
  });
});
