import type { Page } from '@playwright/test';

import { createAccount, createAccountPage } from './factories/platform.factory';
import { mockApi, mockApiFailable, revisitWithStaleCache } from './fixtures/api-mock';
import { expect, loginAs, test } from './fixtures/auth.fixture';
import { mockStatusToggle } from './fixtures/status-toggle-mock';

const KIM = createAccount({ id: 10, name: '김소방', username: 'kim@example.com', email: 'kim@example.com', active: true });

/** q 요청이 끝나(이전 쪽 placeholder 해제) 김소방 행이 그려지고 오류 안내가 없는지 — 실패면 오류 행으로 바뀌어 행이 없다(WD-1351) */
async function expectSearchRowsRendered(page: Page) {
  const table = page.getByRole('table', { name: '계정 목록' });
  await expect(table).not.toHaveAttribute('aria-busy', 'true');
  await expect(table.getByRole('cell', { name: '김소방', exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
}
const LEE = createAccount({ id: 11, name: '이정지', username: 'lee@example.com', email: 'lee@example.com', active: false });
const OPS = createAccount({ id: 1, name: '김운영', username: 'ops@example.com', email: 'ops@example.com', operator: true });

const DEACTIVATE_COPY =
  '"김소방"(kim@example.com) 계정을 비활성화합니다. 모든 워크스페이스에서 로그인할 수 없고, 권한이 필요한 작업은 즉시 거부됩니다. 이미 열린 화면은 최대 30분간 일부 보일 수 있습니다. 재활성화하면 다시 로그인해 쓸 수 있습니다.';

/** WD-1393 낡은 목록 배너 — 행이 보이는 채 재조회가 실패하면 표 위에 뜬다 */
const staleBanner = (page: Page) =>
  page.getByRole('status').filter({ hasText: '목록을 새로 불러오지 못했습니다. 보이는 내용이 최신이 아닐 수 있습니다.' });

test.describe('계정 화면 (#784)', () => {
  test('검색어 → GET /accounts?q= → 표에 이름·아이디·상태를 그린다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([KIM, LEE, OPS]), { capture: true });
    await page.goto('/accounts');

    await expect(page.getByRole('link', { name: '계정' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('heading', { name: '계정' })).toBeVisible();
    await page.getByRole('textbox', { name: '계정 검색' }).fill('kim');

    // 첫 진입 요청(q 없음) 뒤에 검색 요청이 따로 나간다(WD-47) — 마지막 요청을 기다린다.
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('q')).toBe('kim');
    const table = page.getByRole('table', { name: '계정 목록' });
    const kimRow = table.getByRole('row').filter({ hasText: '김소방' });
    const kimUsernameCell = kimRow.getByRole('cell', { name: 'kim@example.com' }).first();
    await expect(kimUsernameCell).toBeVisible();
    await expect(kimRow.getByText('활성', { exact: true })).toBeVisible();
    // WD-7: 계정 식별자(아이디)는 일반 텍스트(mono 아님)
    await expect(kimUsernameCell).not.toHaveCSS('font-family', /mono/i);
    await expect(table.getByRole('row').filter({ hasText: '이정지' }).getByText('비활성', { exact: true })).toBeVisible();
    // WD-47: 20건 상한 안내는 사라졌다(페이지 목록).
    await expect(page.getByText(/최대 20건/)).toHaveCount(0);
  });

  test('검색어는 100자에서 막혀 서버 상한(400)을 넘기지 않는다 (WD-317)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([KIM]), { capture: true });
    await page.goto('/accounts');

    const search = page.getByRole('textbox', { name: '계정 검색' });
    await search.fill('a'.repeat(101));
    // 입력란이 서버 상한(100자)에서 잘라 101자째는 들어가지 않는다.
    await expect(search).toHaveValue('a'.repeat(100));
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('q')).toBe('a'.repeat(100));
    await expectSearchRowsRendered(page);
  });

  test('한글 조합이 끝난 값이 100자를 넘어도 잘려 q 가 100자로 나간다 (WD-1297)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([KIM]), { capture: true });
    await page.goto('/accounts');

    const search = page.getByRole('textbox', { name: '계정 검색' });
    // IME 조합이 끝나는 순간에는 브라우저 maxlength 가 안 먹어 101자가 그대로 들어온다 — 조합 이벤트로 그 경우를 재현한다.
    await search.dispatchEvent('compositionstart');
    await search.evaluate((el) => {
      const input = el as HTMLInputElement;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(input, '가'.repeat(101));
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await search.dispatchEvent('compositionend');

    await expect(search).toHaveValue('가'.repeat(100));
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('q')).toBe('가'.repeat(100));
    await expectSearchRowsRendered(page);
  });

  test('아이디와 같은 이메일은 반복하지 않고, 다를 때만 보조 줄로 보인다 (WD-15)', async ({ authenticatedPage: page }) => {
    const DIFF = createAccount({ id: 12, name: '박연락', username: 'park@example.com', email: 'park.contact@example.org', active: true });
    // 대소문자만 다른 주소는 같은 메일함 — 반복으로 본다.
    const CASE = createAccount({ id: 13, name: '최대문', username: 'choi@example.com', email: 'CHOI@example.com', active: true });
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([KIM, DIFF, CASE]));
    await page.goto('/accounts');
    await page.getByRole('textbox', { name: '계정 검색' }).fill('ki');
    const table = page.getByRole('table', { name: '계정 목록' });
    await expect(table.getByRole('columnheader', { name: '이메일' })).toHaveCount(0);
    await expect(table.getByRole('row').filter({ hasText: '김소방' }).getByText('kim@example.com')).toHaveCount(1);
    await expect(table.getByRole('row').filter({ hasText: '박연락' }).getByText('이메일 park.contact@example.org')).toBeVisible();
    await expect(table.getByRole('row').filter({ hasText: '최대문' }).getByText(/이메일 /)).toHaveCount(0);
  });

  test('조회 실패는 표 안에 서버 사유와 다시 시도를 그리고, 누르면 회복한다 (WD-16·WD-1351)', async ({ authenticatedPage: page }) => {
    const mock = await mockApiFailable(page, 'GET', '/api/platform/accounts', createAccountPage([KIM]), { message: '계정 저장소 점검 중' });
    await page.goto('/accounts');
    const table = page.getByRole('table', { name: '계정 목록' });
    await expect(table.getByText('계정 저장소 점검 중')).toBeVisible();

    mock.setFailing(false);
    await table.getByRole('button', { name: '다시 시도' }).click();
    await expect(table.getByRole('cell', { name: '김소방', exact: true })).toBeVisible();
    await expect(table.getByText('계정 저장소 점검 중')).toHaveCount(0);
    await expect(table.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
  });

  test('서버 사유가 없는 500 은 고정 문구를 보인다 (WD-1351)', async ({ authenticatedPage: page }) => {
    await mockApiFailable(page, 'GET', '/api/platform/accounts', createAccountPage([KIM]));
    await page.goto('/accounts');
    await expect(page.getByRole('table', { name: '계정 목록' }).getByText('계정 목록을 불러오지 못했습니다.')).toBeVisible();
  });

  test('다시 시도가 또 실패하면 초점이 새 다시 시도 버튼으로 돌아온다 (WD-1351)', async ({ authenticatedPage: page }) => {
    await mockApiFailable(page, 'GET', '/api/platform/accounts', createAccountPage([KIM]), { message: '계속 실패' });
    await page.goto('/accounts');
    await page.getByRole('button', { name: '다시 시도' }).click();
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeFocused();
  });

  test('첫 진입에 검색어 없이 전체 목록을 부르고 소속·생성일 열을 그린다 (WD-47)', async ({ authenticatedPage: page }) => {
    const LONELY = createAccount({ id: 12, name: '최미소', username: 'choi@example.com', email: 'choi@example.com', membershipCount: 0 });
    const MULTI = createAccount({ id: 13, name: '박다중', username: 'park@example.com', email: 'park@example.com', membershipCount: 3 });
    const capture = await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([KIM, LONELY, MULTI]), { capture: true });
    await page.goto('/accounts');

    const request = await capture.waitForRequest();
    expect(request.searchParams.has('q')).toBe(false);
    expect(request.searchParams.get('page')).toBe('0');
    expect(request.searchParams.get('size')).toBe('20');

    const table = page.getByRole('table', { name: '계정 목록' });
    await expect(table.getByRole('columnheader')).toHaveText(['이름', '아이디', '소속', '상태', '생성일', '작업']);
    await expect(table.getByRole('row').filter({ hasText: '최미소' }).getByText('미소속', { exact: true })).toBeVisible();
    await expect(table.getByRole('row').filter({ hasText: '박다중' }).getByText('3개', { exact: true })).toBeVisible();
    await expect(table.getByRole('row').filter({ hasText: '김소방' }).getByText('1개', { exact: true })).toBeVisible();
    // 생성일은 날짜만(로컬). 2026-03-04T00:21:14Z 는 어느 TZ 에서도 03-03 또는 03-04 다.
    await expect(table.getByRole('row').filter({ hasText: '김소방' }).getByText(/^2026-03-0[34]$/)).toBeVisible();
    await expect(page.getByText(/2자 이상/)).toHaveCount(0);
  });

  test('1자 검색어도 필터로 보내고, 검색어가 바뀌면 첫 페이지로 돌아간다 (WD-47)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(
      page,
      'GET',
      '/api/platform/accounts',
      createAccountPage([KIM], { totalElements: 45, totalPages: 3 }),
      { capture: true },
    );
    await page.goto('/accounts');
    await expect(page.getByText('총 45건')).toBeVisible();

    // 2쪽으로 이동
    await page.getByRole('button', { name: '2 페이지' }).click();
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('page')).toBe('1');

    // 검색어 입력 → q=k, page=0 (이전 쪽 번호로 요청하지 않는다)
    await page.getByRole('textbox', { name: '계정 검색' }).fill('k');
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('q')).toBe('k');
    expect(capture.requests.at(-1)?.searchParams.get('page')).toBe('0');
    expect(capture.requests.some((r) => r.searchParams.get('q') === 'k' && r.searchParams.get('page') === '1')).toBe(false);
  });

  test('빈 결과: 검색 중이면 검색어와 초기화, 전체가 비면 "등록된 계정이 없습니다." (WD-47)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([]));
    await page.goto('/accounts');
    const table = page.getByRole('table', { name: '계정 목록' });
    await expect(table.getByText('등록된 계정이 없습니다.')).toBeVisible();

    await page.getByRole('textbox', { name: '계정 검색' }).fill('nobody');
    await expect(table.getByText("'nobody'")).toBeVisible();
    await expect(table.getByText('에 대한 결과가 없습니다.')).toBeVisible();
    await table.getByRole('button', { name: '검색 초기화' }).click();
    await expect(page.getByRole('textbox', { name: '계정 검색' })).toHaveValue('');
    // WD-1270: 초기화 버튼이 사라져도 키보드 초점이 body 로 떨어지지 않고 검색 입력으로 돌아온다.
    await expect(page.getByRole('textbox', { name: '계정 검색' })).toBeFocused();
    await expect(table.getByText('등록된 계정이 없습니다.')).toBeVisible();
  });

  test('검색어 지우기(X) 뒤 초점이 계정 검색 입력에 남는다 (WD-1272)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([KIM]));
    await page.goto('/accounts');

    const input = page.getByRole('textbox', { name: '계정 검색' });
    await input.fill('kim');
    await page.getByRole('button', { name: '검색어 지우기' }).focus();
    await page.keyboard.press('Enter');

    await expect(input).toHaveValue('');
    await expect(page.getByRole('button', { name: '검색어 지우기' })).toHaveCount(0);
    await expect(input).toBeFocused();
  });

  test('비활성화: 확인 문구(D-2) → POST deactivate → 토스트 → 상태 갱신', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([KIM]));
    const capture = await mockApi(page, 'POST', '/api/platform/accounts/10/deactivate', null, { status: 204, capture: true });
    await page.goto('/accounts');
    await page.getByRole('textbox', { name: '계정 검색' }).fill('kim');
    await page.getByRole('button', { name: '김소방 계정 비활성화' }).click();

    const dialog = page.getByRole('alertdialog');
    await expect(dialog.getByRole('heading', { name: '계정 비활성화' })).toBeVisible();
    await expect(dialog.getByText(DEACTIVATE_COPY)).toBeVisible();
    // 다음 GET 은 비활성으로 — 나중에 등록한 route 가 우선한다.
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([{ ...KIM, active: false }]));
    await dialog.getByRole('button', { name: '비활성화' }).click();

    await capture.waitForRequest();
    await expect(page.getByText('계정을 비활성화했습니다.')).toBeVisible();
    await expect(page.getByRole('row').filter({ hasText: '김소방' }).getByText('비활성', { exact: true })).toBeVisible();
  });

  test('확인 다이얼로그에서 취소하면 API 를 부르지 않는다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([KIM]));
    const capture = await mockApi(page, 'POST', '/api/platform/accounts/10/deactivate', null, { status: 204, capture: true });
    await page.goto('/accounts');
    await page.getByRole('textbox', { name: '계정 검색' }).fill('kim');
    await page.getByRole('button', { name: '김소방 계정 비활성화' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '취소' }).click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(capture.requests).toHaveLength(0);
  });

  test('재활성화는 확인 없이 즉시 POST activate (D-2)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([LEE]));
    const capture = await mockApi(page, 'POST', '/api/platform/accounts/11/activate', null, { status: 204, capture: true });
    await page.goto('/accounts');
    await page.getByRole('textbox', { name: '계정 검색' }).fill('lee');
    await page.getByRole('button', { name: '이정지 계정 재활성화' }).click();
    await capture.waitForRequest();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.getByText('계정을 재활성화했습니다.')).toBeVisible();
  });

  /** 계정 1건의 활성 상태를 들고 있는 목록 모킹 (WD-1975) */
  const mockStatefulAccount = (page: Page, initial: typeof KIM) =>
    mockStatusToggle(page, {
      getPath: '/api/platform/accounts',
      actionPath: /^\/api\/platform\/accounts\/\d+\/(activate|deactivate)$/,
      initial,
      apply: (account, action) => ({ ...account, active: action === 'activate' }),
      toBody: (account) => createAccountPage([account]),
    });

  test('재활성화를 키보드로 누르면 초점이 바뀐 「비활성화」 버튼에 남는다 (WD-1975)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const mock = await mockStatefulAccount(page, LEE);
    await page.goto('/accounts');
    const activate = page.getByRole('button', { name: '이정지 계정 재활성화' });
    await activate.focus();
    const releasePost = mock.holdPost();
    const releaseGet = mock.holdGet();
    try {
      await page.keyboard.press('Enter');
      await expect.poll(() => mock.posts.length).toBe(1);
      await expect(activate).toBeFocused();
      await expect(activate).toHaveAttribute('aria-disabled', 'true');

      releasePost();
      // 재조회가 실제로 나가 붙잡힌 구간에서 연타해도 요청이 더 나가지 않는다
      await expect.poll(() => mock.heldGets()).toBe(1);
      await expect(page.getByText('계정을 재활성화했습니다.')).toBeVisible();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      await expect(activate).toBeFocused();
    } finally {
      releasePost();
      releaseGet();
    }

    const deactivate = page.getByRole('button', { name: '이정지 계정 비활성화' });
    await expect(deactivate).toBeFocused();
    await expect(deactivate).not.toHaveAttribute('aria-disabled', /.*/);
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(mock.posts).toEqual(['activate']);
  });

  test('Enter 를 길게 눌러 재활성화해도 바뀐 「비활성화」가 이어 눌리지 않는다 (WD-1975)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const mock = await mockStatefulAccount(page, LEE);
    await page.goto('/accounts');
    await page.getByRole('button', { name: '이정지 계정 재활성화' }).focus();
    await page.keyboard.down('Enter');
    const deactivate = page.getByRole('button', { name: '이정지 계정 비활성화' });
    await expect(deactivate).toBeFocused();
    await expect(deactivate).not.toHaveAttribute('aria-disabled', /.*/);
    // 떼지 않고 다시 down 하면 반복 입력(event.repeat)이 된다
    await page.keyboard.down('Enter');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await page.keyboard.up('Enter');

    // 떼었다가 새로 누르면 확인 창이 열린다
    await page.keyboard.press('Enter');
    await expect(page.getByRole('alertdialog')).toBeVisible();
    expect(mock.posts).toEqual(['activate']);
  });

  test('재활성화가 실패해도 초점이 남고 다시 누를 수 있다 (WD-1975)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const mock = await mockStatefulAccount(page, LEE);
    mock.setPostStatus(500);
    await page.goto('/accounts');
    const activate = page.getByRole('button', { name: '이정지 계정 재활성화' });
    await activate.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText('계정 재활성화에 실패했습니다.')).toBeVisible();
    await expect(activate).not.toHaveAttribute('aria-disabled', /.*/);
    await expect(activate).toBeFocused();

    mock.setPostStatus(204);
    await page.keyboard.press('Enter');
    await expect(page.getByText('계정을 재활성화했습니다.')).toBeVisible();
    await expect(page.getByRole('button', { name: '이정지 계정 비활성화' })).toBeFocused();
    expect(mock.posts).toEqual(['activate', 'activate']);
  });

  test('확인 창으로 비활성화한 뒤 초점이 바뀐 「재활성화」 버튼에 있다 (WD-1975)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockStatefulAccount(page, KIM);
    await page.goto('/accounts');
    await page.getByRole('button', { name: '김소방 계정 비활성화' }).focus();
    await page.keyboard.press('Enter');
    const confirm = page.getByRole('alertdialog').getByRole('button', { name: '비활성화' });
    await confirm.focus();
    await page.keyboard.press('Enter');

    await expect(page.getByText('계정을 비활성화했습니다.')).toBeVisible();
    await expect(page.getByRole('button', { name: '김소방 계정 재활성화' })).toBeFocused();
  });

  test('운영자 행은 배지가 붙고 비활성화 버튼이 막혀 있다', async ({ authenticatedPage: page }) => {
    // WD-1527: 비운영자 행 단언이 실제로 물릴 수 있게 일반 계정(김소방)도 함께 섞는다.
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([OPS, KIM]));
    await page.goto('/accounts');
    await page.getByRole('textbox', { name: '계정 검색' }).fill('ops');
    const row = page.getByRole('row').filter({ hasText: '김운영' });
    await expect(row.getByText('운영자', { exact: true })).toBeVisible();
    const button = row.getByRole('button', { name: '김운영 계정 비활성화' });
    await expect(button).toBeDisabled();
    // WD-1527: 꺼진 이유는 화면에 늘 보여야 한다 — 비활성 버튼은 pointer-events: none 이라 title 툴팁이 뜨지 않는다.
    await expect(row.getByText('운영자 계정은 비활성화할 수 없습니다')).toBeVisible();

    // 비운영자 행에는 그 문구가 없다 — 그 행이 실제로 있는지부터 단언해 두라(행이 0개여도 헛통과가 된다)
    const normalRow = page.getByRole('row').filter({ hasText: '김소방' });
    await expect(normalRow).toBeVisible();
    await expect(normalRow.getByText('운영자 계정은 비활성화할 수 없습니다')).toHaveCount(0);
  });

  test('0건을 받아 둔 목록의 재조회가 실패하면 결과 없음 대신 서버 사유와 다시 시도를 보인다 (WD-1351)', async ({ authenticatedPage: page }) => {
    const mock = await mockApiFailable(page, 'GET', '/api/platform/accounts', createAccountPage([]), { message: '계정 재조회 실패', failing: false });
    await page.clock.install({ time: new Date() });
    await page.goto('/accounts');
    const table = page.getByRole('table', { name: '계정 목록' });
    await expect(table.getByText('등록된 계정이 없습니다.')).toBeVisible();

    await revisitWithStaleCache(page, '테넌트', '계정', () => mock.setFailing(true));
    await expect(table.getByText('계정 재조회 실패')).toBeVisible();
    await expect(table.getByText('등록된 계정이 없습니다.')).toHaveCount(0);

    mock.setFailing(false);
    await table.getByRole('button', { name: '다시 시도' }).click();
    await expect(table.getByText('등록된 계정이 없습니다.')).toBeVisible();
    await expect(table.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
  });

  test('검색 중 이전 결과가 남아 있는 동안 표를 흐리거나 막지 않는다 (WD-1351)', async ({ authenticatedPage: page }) => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let searchSent: () => void = () => {};
    const searchRequested = new Promise<void>((resolve) => { searchSent = resolve; });
    await page.route(
      (url) => url.pathname === '/api/platform/accounts',
      async (route) => {
        // 검색 요청만 붙잡아 이전 결과(placeholder)가 화면에 남는 구간을 만든다
        if (new URL(route.request().url()).searchParams.has('q')) {
          searchSent();
          await gate;
        }
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createAccountPage([KIM])) });
      },
    );
    await page.goto('/accounts');
    const table = page.getByRole('table', { name: '계정 목록' });
    await expect(table.getByRole('cell', { name: '김소방', exact: true })).toBeVisible();

    try {
      await page.getByRole('textbox', { name: '계정 검색' }).fill('kim');
      // 검색 요청이 실제로 나가 붙잡힌 뒤에야 단언한다 — 아니면 요청 전 상태를 검사하는 헛통과가 된다
      await searchRequested;
      // 검색 응답이 오기 전 — 이전 결과가 그대로 보이되 흐리지도 막지도 않는다
      await expect(table.getByRole('cell', { name: '김소방', exact: true })).toBeVisible();
      await expect(table).not.toHaveClass(/opacity-60/);
      await expect(table).not.toHaveAttribute('aria-busy', /.*/);
      await expect(table.locator('tbody')).not.toHaveAttribute('inert', /.*/);
    } finally {
      release();
    }
  });

  test('행이 보이는 채 재조회만 실패하면 행을 지우지 않는다 (WD-1351)', async ({ authenticatedPage: page }) => {
    // 비활성화 성공 뒤 목록 무효화 재조회가 실패해도, 이미 보이던 행을 오류 행으로 바꾸지 않는다(다시 시도 없이 갇히지 않게)
    const list = await mockApiFailable(page, 'GET', '/api/platform/accounts', createAccountPage([KIM]), {
      message: '재조회 실패',
      failing: false,
    });
    await mockApi(page, 'POST', '/api/platform/accounts/10/deactivate', { ...KIM, active: false });
    await page.goto('/accounts');
    const table = page.getByRole('table', { name: '계정 목록' });
    await expect(table.getByRole('cell', { name: '김소방', exact: true })).toBeVisible();

    list.setFailing(true);
    const before = list.requests.length;
    await page.getByRole('button', { name: '김소방 계정 비활성화' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '비활성화' }).click();
    // 재조회와 그 자동 재시도 1회가 모두 실패할 때까지 기다린다
    await expect.poll(() => list.requests.length).toBeGreaterThanOrEqual(before + 2);
    await expect(table.getByRole('cell', { name: '김소방', exact: true })).toBeVisible();
    await expect(page.getByText('재조회 실패')).toHaveCount(0);
  });

  test('행이 보이는 채 재조회가 실패하면 표 위 배너로 알리고, 다시 시도가 성공하면 배너가 사라지며 초점이 표로 간다 (WD-1393)', async ({ authenticatedPage: page }) => {
    const list = await mockApiFailable(page, 'GET', '/api/platform/accounts', createAccountPage([KIM]), { failing: false });
    await mockApi(page, 'POST', '/api/platform/accounts/10/deactivate', { ...KIM, active: false });
    await page.goto('/accounts');
    const table = page.getByRole('table', { name: '계정 목록' });
    await expect(table.getByRole('cell', { name: '김소방', exact: true })).toBeVisible();

    list.setFailing(true);
    const before = list.requests.length;
    await page.getByRole('button', { name: '김소방 계정 비활성화' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '비활성화' }).click();
    // 재조회와 앱의 자동 재시도 1회가 모두 실패할 때까지 기다린다
    await expect.poll(() => list.requests.length).toBeGreaterThanOrEqual(before + 2);

    const banner = staleBanner(page);
    await expect(banner).toBeVisible();
    // 행은 그대로 남고 오류 행(다시 시도 버튼이 표 안에 생기는 것)은 만들어지지 않는다
    await expect(table.getByRole('cell', { name: '김소방', exact: true })).toBeVisible();
    await expect(table.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
    // 행이 있는 실패는 표 안 오류 행 문구를 만들지 않는다
    await expect(table.getByText('계정 목록을 불러오지 못했습니다.')).toHaveCount(0);

    list.setFailing(false);
    const retry = banner.getByRole('button', { name: '다시 시도' });
    await retry.focus();
    await retry.click();
    await expect(banner).toHaveCount(0);
    await expect(table).toBeFocused();
  });

  test('배너 다시 시도가 또 실패하면 배너와 그 버튼의 초점이 그대로다 (WD-1393)', async ({ authenticatedPage: page }) => {
    const list = await mockApiFailable(page, 'GET', '/api/platform/accounts', createAccountPage([KIM]), { failing: false });
    await mockApi(page, 'POST', '/api/platform/accounts/10/deactivate', { ...KIM, active: false });
    await page.goto('/accounts');
    const table = page.getByRole('table', { name: '계정 목록' });
    await expect(table.getByRole('cell', { name: '김소방', exact: true })).toBeVisible();

    list.setFailing(true);
    await page.getByRole('button', { name: '김소방 계정 비활성화' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '비활성화' }).click();
    const banner = staleBanner(page);
    await expect(banner).toBeVisible();

    // 재시도 요청이 실제로 나가 두 번(첫 시도+앱의 자동 재시도) 실패할 때까지 요청 횟수로 기다린다
    const retry = banner.getByRole('button', { name: '다시 시도' });
    await retry.focus();
    const before = list.requests.length;
    await page.keyboard.press('Enter');
    await expect.poll(() => list.requests.length).toBeGreaterThanOrEqual(before + 2);
    await expect(retry).not.toHaveAttribute('aria-disabled', 'true');

    await expect(banner).toBeVisible();
    await expect(retry).toBeFocused();
  });

  test('오프라인에서 배너 다시 시도를 눌러 조회가 멈춰도 배너가 남고 버튼은 aria-disabled 다 (WD-1393)', async ({ authenticatedPage: page }) => {
    const list = await mockApiFailable(page, 'GET', '/api/platform/accounts', createAccountPage([KIM]), { failing: false });
    await mockApi(page, 'POST', '/api/platform/accounts/10/deactivate', { ...KIM, active: false });
    await page.goto('/accounts');
    const table = page.getByRole('table', { name: '계정 목록' });
    await expect(table.getByRole('cell', { name: '김소방', exact: true })).toBeVisible();

    list.setFailing(true);
    await page.getByRole('button', { name: '김소방 계정 비활성화' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '비활성화' }).click();
    const banner = staleBanner(page);
    await expect(banner).toBeVisible();

    // 오프라인에서 다시 시도 → 조회가 멈춰도(paused) 낡은 행이 최신처럼 보이지 않게 배너가 남아야 한다
    await page.context().setOffline(true);
    const retry = banner.getByRole('button', { name: '다시 시도' });
    await retry.click();
    await expect(retry).toHaveAttribute('aria-disabled', 'true');
    await expect(banner).toBeVisible();
    await expect(table.getByRole('cell', { name: '김소방', exact: true })).toBeVisible();
    await page.context().setOffline(false);
  });

  test('재조회가 403 으로 실패하면 배너도 다시 시도 버튼도 없다 (WD-1393)', async ({ authenticatedPage: page }) => {
    let forbidden = false;
    await page.route(
      (url) => url.pathname === '/api/platform/accounts',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        if (forbidden) {
          return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ status: 403, error: 'Forbidden' }) });
        }
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createAccountPage([KIM])) });
      },
    );
    await mockApi(page, 'POST', '/api/platform/accounts/10/deactivate', { ...KIM, active: false });
    await page.goto('/accounts');
    const table = page.getByRole('table', { name: '계정 목록' });
    await expect(table.getByRole('cell', { name: '김소방', exact: true })).toBeVisible();

    forbidden = true;
    await page.getByRole('button', { name: '김소방 계정 비활성화' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '비활성화' }).click();
    // 403 은 앱이 재시도하지 않고 바로 오류가 된다 — 권한 안내가 뜬 뒤(재조회 실패 확인)에 낡은 목록 배너가 없는지 본다
    await expect(page.getByText('이 작업을 수행할 권한이 없습니다.')).toBeVisible();
    await expect(page.getByText('목록을 새로 불러오지 못했습니다.')).toHaveCount(0);
    await expect(page.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
  });

  test('보일 행이 없는 실패의 다시 시도는 재조회 중 disabled 가 아니라 aria-disabled 다 (WD-1393)', async ({ authenticatedPage: page }) => {
    const mock = await mockApiFailable(page, 'GET', '/api/platform/accounts', createAccountPage([]), { message: '계정 재조회 실패', failing: false });
    await page.clock.install({ time: new Date() });
    await page.goto('/accounts');
    const table = page.getByRole('table', { name: '계정 목록' });
    await expect(table.getByText('등록된 계정이 없습니다.')).toBeVisible();

    await revisitWithStaleCache(page, '테넌트', '계정', () => mock.setFailing(true));
    const retry = table.getByRole('button', { name: '다시 시도' });
    await expect(retry).toBeVisible();

    // 재조회 응답을 붙잡아 조회 중인 구간을 만든다 — 나중에 등록한 route 가 먼저 처리된다
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route(
      (url) => url.pathname === '/api/platform/accounts',
      async (route) => {
        await gate;
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createAccountPage([])) });
      },
    );
    try {
      await retry.click();
      await expect(retry).toHaveAttribute('aria-disabled', 'true');
      await expect(retry).not.toHaveAttribute('disabled', /.*/);
    } finally {
      release();
    }
    await expect(table.getByText('등록된 계정이 없습니다.')).toBeVisible();
  });

  test('409 는 서버 메시지를 토스트로 보여 준다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([KIM]));
    await mockApi(page, 'POST', '/api/platform/accounts/10/deactivate',
      { status: 409, error: 'Conflict', message: '운영자 계정은 비활성화할 수 없습니다' }, { status: 409 });
    await page.goto('/accounts');
    await page.getByRole('textbox', { name: '계정 검색' }).fill('kim');
    await page.getByRole('button', { name: '김소방 계정 비활성화' }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: '비활성화' }).click();
    await expect(page.getByText('운영자 계정은 비활성화할 수 없습니다')).toBeVisible();
  });

  test('변경 권한(platform:tenant:suspend)이 없으면 작업 열이 없다', async ({ page }) => {
    await loginAs(page, ['platform:tenant:read', 'platform:member:read']);
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([KIM]));
    await page.goto('/accounts');
    await page.getByRole('textbox', { name: '계정 검색' }).fill('kim');
    await expect(page.getByRole('row').filter({ hasText: '김소방' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '작업' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /계정 비활성화/ })).toHaveCount(0);
  });

  test('조회 권한(platform:member:read)이 없으면 메뉴가 없고 직접 진입은 권한 안내', async ({ page }) => {
    await loginAs(page, ['platform:tenant:read']);
    await page.goto('/accounts');
    await expect(page.getByRole('link', { name: '계정' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: '계정' })).toBeVisible(); // ProtectedRoute deniedTitle
    await expect(page.getByText('이 작업을 수행할 권한이 없습니다.')).toBeVisible(); // PermissionDeniedBanner
  });
});

test.describe('계정 목록 — 검색을 주소에 (WD-1352)', () => {
  const SEARCH = '계정 검색';
  const MANY = () => createAccountPage([KIM], { totalElements: 45, totalPages: 3 });

  test('검색하면 주소에 q 가 담기고 새로고침 뒤 같은 검색으로 조회한다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', '/api/platform/accounts', MANY(), { capture: true });
    await page.goto('/accounts');

    await page.getByRole('textbox', { name: SEARCH }).fill('tmp8');
    await expect(page).toHaveURL(/q=tmp8/);

    await page.reload();
    await expect(page.getByRole('textbox', { name: SEARCH })).toHaveValue('tmp8');
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('q')).toBe('tmp8');
  });

  test('다음 페이지로 가면 page=1 이 담기고, 주소로 열면 그 페이지를 요청한다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', '/api/platform/accounts', MANY(), { capture: true });
    await page.goto('/accounts');
    await page.getByRole('button', { name: '다음 페이지' }).click();
    await expect(page).toHaveURL(/page=1/);

    // 직전 화면에서 날아가던 요청과 섞이지 않게, 주소로 연 뒤 q=a·page=2 요청이 실제로 나갔는지를 기다린다.
    await page.goto('/accounts?q=a&page=2');
    await expect
      .poll(() => capture.requests.some((r) => r.searchParams.get('q') === 'a' && r.searchParams.get('page') === '2'))
      .toBe(true);
  });

  test('다른 화면 갔다 뒤로가기면 검색이 남는다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/accounts', MANY());
    await page.goto('/accounts');
    await page.getByRole('textbox', { name: SEARCH }).fill('tmp8');
    await expect(page).toHaveURL(/q=tmp8/);

    // 전체 로드가 아니라 SPA 안 링크 이동 뒤 뒤로가기.
    await page.getByRole('link', { name: '테넌트', exact: true }).click();
    await expect(page).toHaveURL(/\/tenants/);
    await page.goBack();
    await expect(page.getByRole('textbox', { name: SEARCH })).toHaveValue('tmp8');
  });

  test('화면 안에서 주소의 q 가 바뀌면 입력과 조회가 따라온다 (상단 「계정」 링크)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', '/api/platform/accounts', MANY(), { capture: true });
    // 주소로 연 검색 상태에서 시작해, 캐시에 없는 "검색어 없음" 조회가 새로 나가는지 본다.
    await page.goto('/accounts?q=tmp8');
    const input = page.getByRole('textbox', { name: SEARCH });
    await expect(input).toHaveValue('tmp8');
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('q')).toBe('tmp8');

    // 재마운트 없이 같은 화면의 주소만 /accounts 로 바뀐다.
    await page.getByRole('link', { name: '계정', exact: true }).click();
    await expect(page).toHaveURL(/\/accounts$/);
    await expect(input).toHaveValue('');
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('q')).toBeNull();
  });

  test('검색어를 바꾸면 page 가 사라지고 옛 검색어로 page 0 을 요청하지 않는다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', '/api/platform/accounts', MANY(), { capture: true });
    await page.goto('/accounts?q=a&page=2');
    await expect(page.getByText('총 45건')).toBeVisible();

    await page.getByRole('textbox', { name: SEARCH }).fill('b');
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('q')).toBe('b');
    await expect(page).toHaveURL(/q=b/);
    await expect(page).not.toHaveURL(/page=/);
    expect(capture.requests.some((r) => r.searchParams.get('q') === 'a' && r.searchParams.get('page') === '0')).toBe(false);
    expect(capture.requests.some((r) => r.searchParams.get('q') === 'b' && r.searchParams.get('page') === '2')).toBe(false);
  });

  test('검색 초기화 뒤 주소가 비워지고 초점이 검색칸으로 간다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([]));
    await page.goto('/accounts?q=zzz');
    await page.getByRole('button', { name: '검색 초기화' }).click();

    await expect(page).toHaveURL(/\/accounts$/);
    await expect(page.getByRole('textbox', { name: SEARCH })).toBeFocused();
  });

  test('잘못된 page 는 0 으로 읽는다', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', '/api/platform/accounts', MANY(), { capture: true });
    await page.goto('/accounts?page=x');
    const first = await capture.waitForRequest();
    expect(first.searchParams.get('page')).toBe('0');
  });

  test('주소의 page 가 마지막 쪽을 넘으면 마지막 쪽으로 고치고 빈 상태 문구를 보이지 않는다 (WD-1352)', async ({ authenticatedPage: page }) => {
    const requested: string[] = [];
    await page.route(
      (url) => url.pathname === '/api/platform/accounts',
      (route) => {
        const p = new URL(route.request().url()).searchParams.get('page') ?? '0';
        requested.push(p);
        const body = Number(p) >= 3 ? createAccountPage([], { totalElements: 45, totalPages: 3, page: Number(p) }) : MANY();
        return route.fulfill({ json: body });
      },
    );
    await page.goto('/accounts?page=5');

    await expect(page).toHaveURL(/page=2/);
    await expect.poll(() => requested.includes('2')).toBe(true);
    await expect(page.getByText('등록된 계정이 없습니다.')).toHaveCount(0);
    await expect(page.getByText('김소방')).toBeVisible();
  });

  test('주소가 밖에서 q 와 page 를 함께 바꾸면(뒤로가기·링크) page 를 지우지 않는다 (WD-1352)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', '/api/platform/accounts', MANY(), { capture: true });
    await page.goto('/accounts?q=a');
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('q')).toBe('a');

    // 재마운트 없이 history 항목만 바뀐다 — 뒤로가기·앞으로가기와 같은 popstate.
    await page.evaluate(() => {
      window.history.pushState({}, '', '/accounts?q=b&page=2');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(page.getByRole('textbox', { name: SEARCH })).toHaveValue('b');
    await expect
      .poll(() => capture.requests.some((r) => r.searchParams.get('q') === 'b' && r.searchParams.get('page') === '2'))
      .toBe(true);
    // 디바운스(300ms)가 따라온 뒤에도 page 가 남아 있다.
    await page.waitForTimeout(600);
    await expect(page).toHaveURL(/q=b&page=2/);
  });

  test('검색 초기화는 옛 검색어로 page 0 을 요청하지 않고 page 를 비운다 (WD-1352)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([]), { capture: true });
    await page.goto('/accounts?q=zzz&page=1');
    await expect.poll(() => capture.requests.some((r) => r.searchParams.get('q') === 'zzz')).toBe(true);
    await page.getByRole('button', { name: '검색 초기화' }).click();

    await expect(page).toHaveURL(/\/accounts$/);
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('q')).toBeNull();
    expect(capture.requests.some((r) => r.searchParams.get('q') === 'zzz' && r.searchParams.get('page') === '0')).toBe(false);
  });

  test('입력을 되돌린 뒤 뒤로가기로 같은 검색어가 와도 page 를 지우지 않는다 (WD-1352 후속)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', '/api/platform/accounts', MANY(), { capture: true });
    await page.goto('/accounts?q=a');
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('q')).toBe('a');

    // 디바운스(300ms) 안에 한 글자 더 쳤다가 되돌린다 — 적용 값은 그대로 'a'.
    const search = page.getByRole('textbox', { name: SEARCH });
    await search.pressSequentially('b');
    await search.press('Backspace');
    await page.waitForTimeout(600);

    // 다른 검색어로 갔다가 page 가 붙은 같은 검색어로 돌아온다(뒤로가기·링크와 같은 popstate).
    await page.evaluate(() => {
      window.history.pushState({}, '', '/accounts?q=b');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(search).toHaveValue('b');
    await page.waitForTimeout(600);
    await page.evaluate(() => {
      window.history.pushState({}, '', '/accounts?q=a&page=2');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect(search).toHaveValue('a');
    await page.waitForTimeout(600);
    await expect(page).toHaveURL(/q=a&page=2/);
  });

  test('주소가 밖에서 q 와 page 를 바꾸면 옛 검색어와 새 page 의 요청이 나가지 않는다 (WD-1352 후속)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', '/api/platform/accounts', MANY(), { capture: true });
    await page.goto('/accounts?q=a');
    await expect.poll(() => capture.requests.at(-1)?.searchParams.get('q')).toBe('a');

    await page.evaluate(() => {
      window.history.pushState({}, '', '/accounts?q=b&page=2');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expect
      .poll(() => capture.requests.some((r) => r.searchParams.get('q') === 'b' && r.searchParams.get('page') === '2'))
      .toBe(true);
    await page.waitForTimeout(600);
    expect(capture.requests.some((r) => r.searchParams.get('q') === 'a' && r.searchParams.get('page') === '2')).toBe(false);
  });

  test('범위 밖 page 를 고친 직후 고친 쪽 응답이 오기 전에도 빈 목록 문구를 보이지 않는다 (WD-1352 후속)', async ({ authenticatedPage: page }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requested: string[] = [];
    await page.route(
      (url) => url.pathname === '/api/platform/accounts',
      async (route) => {
        const p = new URL(route.request().url()).searchParams.get('page') ?? '0';
        requested.push(p);
        // 고친 쪽(2) 응답은 풀어 줄 때까지 붙잡아 자리표시(빈 옛 응답) 구간을 늘린다.
        if (p === '2') await gate;
        const body = Number(p) >= 3 ? createAccountPage([], { totalElements: 45, totalPages: 3, page: Number(p) }) : MANY();
        return route.fulfill({ json: body });
      },
    );
    await page.goto('/accounts?page=5');

    await expect.poll(() => requested.includes('2')).toBe(true);
    await page.waitForTimeout(300);
    await expect(page.getByText('등록된 계정이 없습니다.')).toHaveCount(0);
    release();
    await expect(page.getByText('김소방')).toBeVisible();
  });
});
