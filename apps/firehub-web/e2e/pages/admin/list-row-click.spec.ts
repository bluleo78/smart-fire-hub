import type { Locator, Page } from '@playwright/test';

import {
  setupAdminAuth,
  setupApiConnectionDetailMocks,
  setupApiConnectionListMocks,
  setupRoleDetailMocks,
  setupRoleListMocks,
  setupUserDetailMocks,
  setupUserListMocks,
} from '../../fixtures/admin.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { dragSelect, readOpened, selectCellText, spyWindowOpen, waitForAuxClick } from '../../fixtures/row-click';

/**
 * 관리 목록(역할·사용자·API 연결) 행 클릭 판정 (WD-1291)
 * - 세 목록이 WD-1290 의 도우미(rowClickProps)를 쓴다.
 * - 글자 선택·Shift 는 이동하지 않고, Ctrl/Cmd·가운데 클릭은 새 탭, 일반 클릭은 같은 탭 이동.
 * - 판정이 포인터 입력(끌기·보조 버튼)에 달려 happy-dom 으로 잴 수 없어 모든 테스트에 @input 을 단다.
 */

// 관리 화면은 ADMIN 권한 사용자를 전제로 한다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await setupAdminAuth(page);
  await spyWindowOpen(page);
});

/** 같은 탭 이동·새 탭 판정 공통 다섯 테스트 — 대상마다 화면 준비·끌기 칸·상세 경로만 다르다. */
interface Target {
  /** 목록 화면을 모킹하고 연다(spyWindowOpen 은 호출 전에 심어져 있다) */
  open: (page: Page) => Promise<void>;
  /** 끌기·클릭 대상(링크·버튼이 아닌 글자 칸) */
  cell: (page: Page) => Locator;
  /** 목록 화면 경로(이동하지 않았음을 확인) */
  listUrl: string;
  /** 상세 경로(새 탭 인자·같은 탭 이동 확인) */
  detailUrl: string;
  /** 일반 클릭이 이동한 뒤 상세 화면이 요청하는 API 모킹 */
  mockDetail: (page: Page) => Promise<void>;
}

function defineCommonTests(targets: Target) {
  test('칸 글자를 끌어 고르면 이동하지 않고 선택이 남는다 (WD-1291)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await targets.open(page);
    await dragSelect(page, targets.cell(page));
    // 이동이 있다면 비동기로 일어나므로 잠깐 기다린 뒤 URL 을 본다(즉시 단언은 이동 전이라 항상 통과한다).
    await page.waitForTimeout(300);
    await expect(page).toHaveURL(targets.listUrl);
    expect(await page.evaluate(() => window.getSelection()?.toString().trim())).not.toBe('');
  });

  test('글자를 골라 둔 채 Shift 클릭하면 이동도 새 탭도 없다 (WD-1291)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await targets.open(page);
    // 고치기 전 코드에서 상세로 이동하면 목록으로 되돌아가 통과해 버리지 않도록 상세 API 를 모킹해 둔다.
    await targets.mockDetail(page);
    const cell = targets.cell(page);
    await selectCellText(cell);
    await cell.click({ modifiers: ['Shift'] });
    await page.waitForTimeout(300);
    expect(await readOpened(page)).toEqual([]);
    await expect(page).toHaveURL(targets.listUrl);
  });

  test('Ctrl 클릭은 새 탭에서 상세를 열고 지금 탭은 목록에 남는다 (WD-1291)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await targets.open(page);
    const popupPromise = page.context().waitForEvent('page', { timeout: 5_000 });
    await targets.cell(page).click({ modifiers: ['ControlOrMeta'] });
    const popup = await popupPromise;
    // 원래 탭 단언 전에 팝업을 닫아 교차 탭 영향을 없앤다.
    await popup.close();
    expect(await readOpened(page)).toEqual([[targets.detailUrl, '_blank', 'noopener']]);
    await expect(page).toHaveURL(targets.listUrl);
  });

  test('가운데 클릭은 새 탭에서 상세를 열고 지금 탭은 목록에 남는다 (WD-1291)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await targets.open(page);
    const popupPromise = page.context().waitForEvent('page', { timeout: 5_000 });
    await targets.cell(page).click({ button: 'middle' });
    const popup = await popupPromise;
    await popup.close();
    expect(await readOpened(page)).toEqual([[targets.detailUrl, '_blank', 'noopener']]);
    await expect(page).toHaveURL(targets.listUrl);
  });

  test('글자를 고르지 않은 일반 클릭은 같은 탭에서 상세로 이동한다 (WD-1291)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await targets.open(page);
    await targets.mockDetail(page);
    await targets.cell(page).click();
    await expect(page).toHaveURL(targets.detailUrl);
  });
}

const ROLE_LIST_URL = '/admin/roles';

test.describe('역할 목록 행 클릭 (WD-1291)', () => {
  async function openRoleList(page: Page) {
    await setupRoleListMocks(page);
    await page.goto(ROLE_LIST_URL);
    await expect(page.getByRole('row').nth(1)).toBeVisible();
  }

  defineCommonTests({
    open: openRoleList,
    // 「설명」 칸(0: 이름, 1: 유형, 2: 설명, 3: 삭제) — 링크·버튼이 없는 글자 칸
    cell: (page) => page.getByRole('row').nth(1).getByRole('cell').nth(2),
    listUrl: ROLE_LIST_URL,
    detailUrl: '/admin/roles/1',
    mockDetail: async (page) => {
      await setupRoleDetailMocks(page, 1, true);
    },
  });

  test('이름 링크 가운데 클릭은 window.open 을 부르지 않는다 (WD-1291)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // 링크 자체의 새 탭 열기는 브라우저 몫이다 — 행이 window.open 으로 한 번 더 열지 않는지만 본다.
    // 실제 새 탭이 열리면 모킹 없는 탭의 401 로그아웃이 원래 탭 URL 판정을 흐리므로, 가운데 클릭 기본 동작을 캡처 단계에서 막는다.
    await page.addInitScript(() => window.addEventListener('auxclick', (e) => e.preventDefault(), true));
    await openRoleList(page);
    await page.getByRole('row').nth(1).getByRole('link').click({ button: 'middle' });
    await waitForAuxClick(page);
    expect(await readOpened(page)).toEqual([]);
    await expect(page).toHaveURL(ROLE_LIST_URL);
  });
});

const USER_LIST_URL = '/admin/users';

test.describe('사용자 목록 행 클릭 (WD-1291)', () => {
  async function openUserList(page: Page) {
    await setupUserListMocks(page, 3);
    await page.goto(USER_LIST_URL);
    await expect(page.getByRole('row').nth(1)).toBeVisible();
  }

  defineCommonTests({
    open: openUserList,
    // 「이메일」 칸(0: 이름, 1: 아이디, 2: 이메일, 3: 상태) — 링크·버튼이 없는 글자 칸
    cell: (page) => page.getByRole('row').nth(1).getByRole('cell').nth(2),
    listUrl: USER_LIST_URL,
    detailUrl: '/admin/users/1',
    mockDetail: async (page) => {
      await setupUserDetailMocks(page, 1);
    },
  });

  test('검색어가 있는 목록에서 행을 누르면 상세로 가고 「목록으로 돌아가기」가 검색어를 지킨다 (WD-1291)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // 검색어(q)가 URL 에 있는 목록으로 들어간다 — 행 클릭 판정 교체 뒤에도 router state 의 목록 주소(검색어 포함)가 유지돼야 한다.
    const searchedUrl = `${USER_LIST_URL}?q=user`;
    await setupUserListMocks(page, 3);
    await setupUserDetailMocks(page, 1);
    await page.goto(searchedUrl);
    await expect(page.getByRole('row').nth(1)).toBeVisible();
    await page.getByRole('row').nth(1).getByRole('cell').nth(2).click();
    await expect(page).toHaveURL('/admin/users/1');
    await page.getByRole('button', { name: '목록으로 돌아가기' }).click();
    await expect(page).toHaveURL(searchedUrl);
  });
});

const API_CONNECTION_LIST_URL = '/admin/api-connections';

test.describe('API 연결 목록 행 클릭 (WD-1291)', () => {
  async function openApiConnectionList(page: Page) {
    await setupApiConnectionListMocks(page);
    await page.goto(API_CONNECTION_LIST_URL);
    await expect(page.getByRole('row').nth(1)).toBeVisible();
  }

  defineCommonTests({
    open: openApiConnectionList,
    // 「수정일」 칸(0: 이름, 1: 인증, 2: 기본 URL, 3: 상태, 4: 설명, 5: 날짜, 6: 삭제) — 링크·버튼이 없는 글자 칸
    cell: (page) => page.getByRole('row').nth(1).getByRole('cell').nth(5),
    listUrl: API_CONNECTION_LIST_URL,
    detailUrl: '/admin/api-connections/1',
    mockDetail: async (page) => {
      await setupApiConnectionDetailMocks(page, 1);
    },
  });

  test('삭제 버튼 가운데 클릭은 새 탭을 열지 않는다 (WD-1291)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openApiConnectionList(page);
    await page.getByRole('row').nth(1).getByRole('button', { name: /삭제$/ }).click({ button: 'middle' });
    await waitForAuxClick(page);
    expect(await readOpened(page)).toEqual([]);
    await expect(page).toHaveURL(API_CONNECTION_LIST_URL);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
  });

  test('마지막 칸 여백 가운데 클릭은 새 탭을 열지 않는다 (WD-1291)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openApiConnectionList(page);
    // 삭제 버튼 바깥 칸 가장자리 — 이 칸은 click 만 막고 auxclick 은 행으로 새던 자리.
    await page.getByRole('row').nth(1).getByRole('cell').last().click({ button: 'middle', position: { x: 2, y: 2 } });
    await waitForAuxClick(page);
    expect(await readOpened(page)).toEqual([]);
    await expect(page).toHaveURL(API_CONNECTION_LIST_URL);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
  });
});
