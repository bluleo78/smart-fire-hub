import type { Page } from '@playwright/test';

import { ROW_NAVIGATE_DELAY_MS } from '../src/lib/row-click';
import { createTenant } from './factories/platform.factory';
import { mockApi, mockApiFailable, revisitWithStaleCache } from './fixtures/api-mock';
import { expect, loginAs, test } from './fixtures/auth.fixture';

// 데이터 행마다 하나 있는 이름 링크 — 행이 표의 행으로 남은 뒤(WD-1271) 행 개수는 이 링크로 센다.
const tenantLinks = (page: Page) => page.locator('tbody').getByRole('link');

const TENANTS = [
  createTenant({ id: 1, name: '한빛소방서', slug: 'hanbit', status: 'ACTIVE', memberCount: 12, createdAt: '2026-03-04T00:21:14Z' }),
  createTenant({ id: 2, name: '남부지사', slug: 'nambu', status: 'SUSPENDED', memberCount: 3, createdAt: '2026-05-19T02:00:00Z' }),
];

test.describe('테넌트 목록', () => {
  // WD-11: 생성일은 서버가 저장 TZ 오프셋을 붙여 준 순간을 브라우저 로컬 날짜로 그린다 — KST 로 고정해 결정적으로 단언한다.
  test.use({ timezoneId: 'Asia/Seoul' });

  test('KST 00~09시에 생성된 테넌트는 전날이 아니라 KST 날짜로 보인다 (WD-11)', async ({ authenticatedPage: page }) => {
    // 운영 저장 TZ=UTC: KST 2026-03-04 00:30 생성 → 서버는 2026-03-03T15:30:00Z 로 준다. 자르면 03-03 으로 하루 밀린다.
    await mockApi(page, 'GET', '/api/platform/tenants', [
      createTenant({ id: 3, name: '새벽지사', slug: 'dawn', createdAt: '2026-03-03T15:30:00Z' }),
    ]);
    await page.goto('/tenants');

    // 행은 표의 role=row 이고, 이름 칸의 링크가 상세 진입점이다(WD-1271).
    const row = page.getByRole('row', { name: /새벽지사/ });
    await expect(row.getByRole('cell', { name: '2026-03-04', exact: true })).toBeVisible();
    await expect(row.getByRole('cell', { name: '2026-03-03', exact: true })).toHaveCount(0);
  });

  test('목록이 렌더되고 상태 배지가 붙는다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await page.goto('/tenants');

    await expect(page.getByRole('heading', { name: '테넌트' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '이름' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '식별자' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '상태' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '멤버' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '생성일' })).toBeVisible();

    await expect(page.getByRole('cell', { name: '한빛소방서', exact: true })).toBeVisible();
    const slugCell = page.getByRole('cell', { name: 'hanbit', exact: true });
    await expect(slugCell).toBeVisible();
    // WD-7: 보조 열 slug 는 mono 13px
    await expect(slugCell).toHaveCSS('font-family', /mono/i);
    await expect(slugCell).toHaveCSS('font-size', '13px');
    await expect(page.getByText('활성')).toBeVisible();
    await expect(page.getByText('정지됨')).toBeVisible();
    await expect(page.getByRole('cell', { name: '2026-03-04', exact: true })).toBeVisible();

    // 기본 정렬은 createdAt 내림차순 — 남부지사(2026-05-19)가 먼저다.
    const links = tenantLinks(page);
    await expect(links).toHaveCount(2);
    await expect(links.first()).toHaveText('남부지사');
  });

  test('이름/식별자(slug) 로 클라이언트 검색한다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await page.goto('/tenants');

    const search = page.getByPlaceholder('이름 또는 식별자로 검색...');
    await search.fill('nambu');
    await page.waitForTimeout(400);

    await expect(tenantLinks(page)).toHaveCount(1);
    await expect(page.getByRole('cell', { name: '남부지사', exact: true })).toBeVisible();
  });

  test('검색어 지우기(X)를 누르면 입력이 비고 초점이 검색 입력에 남는다 (WD-1272)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await page.goto('/tenants');

    const input = page.getByPlaceholder('이름 또는 식별자로 검색...');
    await input.fill('nambu');
    // 키보드 사용자처럼 X 버튼에 초점을 두고 Enter 로 누른다 — X 가 사라져도 초점이 body 로 떨어지면 안 된다.
    await page.getByRole('button', { name: '검색어 지우기' }).focus();
    await page.keyboard.press('Enter');

    await expect(input).toHaveValue('');
    await expect(page.getByRole('button', { name: '검색어 지우기' })).toHaveCount(0);
    await expect(input).toBeFocused();
  });

  test('검색 결과가 0건이면 검색 빈 상태와 초기화 버튼이 나온다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await page.goto('/tenants');

    await page.getByPlaceholder('이름 또는 식별자로 검색...').fill('없는이름');
    await page.waitForTimeout(400);

    await expect(page.getByText("'없는이름'에 대한 결과가 없습니다.")).toBeVisible();
    await page.getByRole('button', { name: '검색 초기화' }).click();
    await expect(tenantLinks(page)).toHaveCount(2);
    // WD-1270: 초기화 버튼이 사라져도 키보드 초점이 body 로 떨어지지 않고 검색 입력으로 돌아온다.
    await expect(page.getByPlaceholder('이름 또는 식별자로 검색...')).toBeFocused();
  });

  test('상태 필터가 동작한다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await page.goto('/tenants');

    await page.getByRole('combobox', { name: '상태 필터' }).click();
    await page.getByRole('option', { name: '정지됨' }).click();

    await expect(tenantLinks(page)).toHaveCount(1);
    await expect(page.getByRole('cell', { name: '남부지사', exact: true })).toBeVisible();
  });

  test('상태 필터로 0건이면 「조건에 맞는 테넌트가 없습니다」와 필터 초기화가 나온다 (WD-318)', async ({ authenticatedPage: page }) => {
    // 정지된 테넌트가 없는 목록 — 「정지됨」을 고르면 0건이지만 테넌트가 없는 것은 아니다.
    await mockApi(page, 'GET', '/api/platform/tenants', [TENANTS[0]]);
    await page.goto('/tenants');

    await page.getByRole('combobox', { name: '상태 필터' }).click();
    await page.getByRole('option', { name: '정지됨' }).click();

    await expect(page.getByText('조건에 맞는 테넌트가 없습니다.')).toBeVisible();
    await expect(page.getByText('등록된 테넌트가 없습니다.')).toHaveCount(0);
    await page.getByRole('button', { name: '필터 초기화' }).click();
    await expect(tenantLinks(page)).toHaveCount(1);
    await expect(page.getByRole('combobox', { name: '상태 필터' })).toHaveText('전체');
    await expect(page.getByRole('combobox', { name: '상태 필터' })).toBeFocused(); // WD-1272
  });

  test('검색어와 상태 필터가 함께 걸린 0건도 필터 초기화로 둘 다 되돌린다 (WD-318)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await page.goto('/tenants');

    await page.getByRole('combobox', { name: '상태 필터' }).click();
    await page.getByRole('option', { name: '정지됨' }).click();
    await page.getByPlaceholder('이름 또는 식별자로 검색...').fill('한빛');
    await page.waitForTimeout(400);

    // 「검색 초기화」만 주면 필터가 남아 여전히 비어 보이므로, 필터 결과 문구와 전체 초기화를 준다.
    await expect(page.getByText('조건에 맞는 테넌트가 없습니다.')).toBeVisible();
    await expect(page.getByRole('button', { name: '검색 초기화' })).toHaveCount(0);
    await page.getByRole('button', { name: '필터 초기화' }).click();
    await expect(tenantLinks(page)).toHaveCount(2);
    await expect(page.getByPlaceholder('이름 또는 식별자로 검색...')).toHaveValue('');
    await expect(page.getByRole('combobox', { name: '상태 필터' })).toBeFocused(); // WD-1272
  });

  test('데이터 행은 표의 행으로 읽히고 버튼이 아니다 (WD-1271)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await page.goto('/tenants');

    const row = page.getByRole('row', { name: /한빛소방서/ });
    await expect(row).toBeVisible();
    await expect(row.getByRole('cell', { name: 'hanbit', exact: true })).toBeVisible();
    await expect(page.locator('tbody').getByRole('button')).toHaveCount(0);
    await expect(page.locator('tbody tr[tabindex]')).toHaveCount(0);
  });

  test('키보드로 이름 링크에 닿아 Enter 로 상세에 간다 (WD-1271)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await mockApi(page, 'GET', '/api/platform/tenants/1', TENANTS[0]);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', []);
    await page.goto('/tenants');

    // 실제 Tab 순회로 닿는지 본다 — focus() 는 탭 순서에서 빠진 링크(tabIndex=-1)도 잡아 회귀를 놓친다.
    // 상태 필터 다음 탭 정지점은 표의 첫 이름 링크(생성일 내림차순이라 남부지사), 그다음 한빛소방서다 — 행(tr)에는 멈추지 않는다.
    await page.getByRole('combobox', { name: '상태 필터' }).focus();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: '남부지사', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: '한빛소방서', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL('/tenants/1');
  });

  test('이름이 아닌 칸을 눌러도 상세로 간다 (WD-1271)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await mockApi(page, 'GET', '/api/platform/tenants/1', TENANTS[0]);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', []);
    await page.goto('/tenants');

    // 행 전체 클릭(마우스 사용자 경로)이 유지되는지 — 식별자 칸을 누른다
    await page.getByRole('cell', { name: 'hanbit', exact: true }).click();
    await expect(page).toHaveURL('/tenants/1');
  });

  test('이름 링크를 누르면 한 번만 이동한다 (WD-1271)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await mockApi(page, 'GET', '/api/platform/tenants/1', TENANTS[0]);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', []);
    await page.goto('/tenants');

    await page.getByRole('link', { name: '한빛소방서', exact: true }).click();
    await expect(page).toHaveURL('/tenants/1');
    // 링크와 행 onClick 이 이중 push 하면 뒤로 가기 후에도 /tenants/1 에 머문다
    await page.goBack();
    await expect(page).toHaveURL('/tenants');
  });

  // WD-1275: 행 전체 onClick 이 글자 선택(복사)과 Ctrl/가운데 클릭(새 탭)을 가로채던 결함.
  // 목록은 createdAt 내림차순이라 남부지사(id 2)가 첫 행이다.
  test('칸 글자를 골라 둔 채 행을 누르면 상세로 이동하지 않는다 (WD-1275)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await mockApi(page, 'GET', '/api/platform/tenants/2', TENANTS[1]);
    await mockApi(page, 'GET', '/api/platform/tenants/2/members', []);
    await page.goto('/tenants');

    const slugCell = page.getByRole('cell', { name: 'nambu', exact: true });
    // 식별자 칸의 글자(nambu)를 드래그로 고른 것과 같은 상태를 만든다.
    await slugCell.evaluate((el) => {
      const textNode = el.firstChild as Text;
      const range = document.createRange();
      range.selectNodeContents(textNode);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('nambu');

    // 글자가 선택된 채로 같은 칸을 누른다 — 이동하면 안 된다.
    await slugCell.click();
    await expect(page).toHaveURL(/\/tenants$/);
  });

  // 새 탭 테스트: 실제로 열린 팝업 탭은 page.route 모킹·인증 초기화가 닿지 않아 /login 으로 튕길 수 있어 불안정하다.
  // 그래서 팝업을 기다리지 않고 window.open 호출 자체(인자)를 기록용 스텁으로 받아 단언한다.
  async function stubWindowOpen(page: Page) {
    await page.addInitScript(() => {
      const w = window as unknown as { __opened: unknown[][] };
      w.__opened = [];
      window.open = ((...args: unknown[]) => {
        w.__opened.push(args);
        return null;
      }) as typeof window.open;
    });
  }
  const readOpened = (page: Page) =>
    page.evaluate(() => (window as unknown as { __opened: unknown[][] }).__opened);

  test('Ctrl 클릭은 같은 탭이 아니라 새 탭에서 상세를 연다 (WD-1275)', async ({ authenticatedPage: page }) => {
    await stubWindowOpen(page);
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await page.goto('/tenants');

    await page.getByRole('cell', { name: 'nambu', exact: true }).click({ modifiers: ['ControlOrMeta'] });

    expect(await readOpened(page)).toEqual([['/tenants/2', '_blank', 'noopener']]);
    // 원래 탭은 목록에 그대로 남는다.
    await expect(page).toHaveURL(/\/tenants$/);
  });

  test('글자를 골라 둔 채 Shift 클릭하면 이동도 새 탭도 없다 — 선택 넓히기다 (WD-1275)', async ({ authenticatedPage: page }) => {
    await stubWindowOpen(page);
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await page.goto('/tenants');

    const slugCell = page.getByRole('cell', { name: 'nambu', exact: true });
    await slugCell.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el.firstChild as Text);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });

    await slugCell.click({ modifiers: ['Shift'] });

    expect(await readOpened(page)).toEqual([]);
    await expect(page).toHaveURL(/\/tenants$/);
  });

  test('선택 없이 Shift 클릭해도 이동도 새 탭도 없다 — 브라우저가 mousedown 에서 선택을 넓힌다 (WD-1275)', async ({ authenticatedPage: page }) => {
    await stubWindowOpen(page);
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await page.goto('/tenants');

    // 미리 고른 글자 없이 Shift 만 누르고 누른다 — 실제 브라우저에서도 같은 판정이어야 한다.
    await page.getByRole('cell', { name: 'nambu', exact: true }).click({ modifiers: ['Shift'] });

    expect(await readOpened(page)).toEqual([]);
    await expect(page).toHaveURL(/\/tenants$/);
  });

  test('가운데 클릭은 새 탭에서 상세를 연다 (WD-1275)', async ({ authenticatedPage: page }) => {
    await stubWindowOpen(page);
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await page.goto('/tenants');

    await page.getByRole('cell', { name: 'nambu', exact: true }).click({ button: 'middle' });

    expect(await readOpened(page)).toEqual([['/tenants/2', '_blank', 'noopener']]);
    await expect(page).toHaveURL(/\/tenants$/);
  });

  // WD-1728: 리눅스는 가운데 버튼을 뗄 때 고른 글자(PRIMARY)를 포커스된 입력에 붙인다. 행이 mousedown 을 막아
  // 포커스가 검색칸에 남으므로, mouseup 도 막지 않으면 검색어가 더럽혀진다.
  test('고른 글자가 있어도 가운데 클릭이 검색칸에 붙이지 않는다 (WD-1728)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await stubWindowOpen(page);
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await page.goto('/tenants');

    const searchInput = page.getByPlaceholder('이름 또는 식별자로 검색...');
    await searchInput.fill('nambu');
    await expect(tenantLinks(page)).toHaveCount(1);

    // 실제 마우스 드래그로 골라야 리눅스의 붙여넣기 원본(PRIMARY)이 채워진다.
    const slugCell = page.getByRole('cell', { name: 'nambu', exact: true });
    const box = (await slugCell.boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 2, y, { steps: 5 });
    await page.mouse.up();
    expect(await page.evaluate(() => window.getSelection()?.toString().trim())).toBe('nambu');

    await searchInput.focus();
    await slugCell.click({ button: 'middle' });

    expect(await readOpened(page)).toEqual([['/tenants/2', '_blank', 'noopener']]);
    await expect(searchInput).toHaveValue('nambu');
    await expect(searchInput).toBeFocused();
  });

  test('일반 클릭은 기존처럼 같은 탭에서 상세로 이동한다 (WD-1275)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await mockApi(page, 'GET', '/api/platform/tenants/2', TENANTS[1]);
    await mockApi(page, 'GET', '/api/platform/tenants/2/members', []);
    await page.goto('/tenants');

    await page.getByRole('cell', { name: 'nambu', exact: true }).click();
    await expect(page).toHaveURL(/\/tenants\/2$/);
  });

  // WD-1294: 더블·트리플 클릭의 첫 클릭이 상세 이동을 시작해 단어를 고르려는 사용자가 튕기던 결함.
  test('칸 글자를 더블클릭하면 단어가 골라지고 상세로 이동하지 않는다 (WD-1294)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await mockApi(page, 'GET', '/api/platform/tenants/2', TENANTS[1]);
    await mockApi(page, 'GET', '/api/platform/tenants/2/members', []);
    await page.goto('/tenants');

    await page.getByRole('cell', { name: 'nambu', exact: true }).dblclick({ position: { x: 8, y: 8 } }); // 칸 가운데는 글자 밖 빈 곳일 수 있어 글자 위를 누른다
    await page.waitForTimeout(ROW_NAVIGATE_DELAY_MS + 200); // 지연 이동이 울릴 만큼 기다려도 이동하지 않아야 한다

    await expect(page).toHaveURL(/\/tenants$/);
    expect(await page.evaluate(() => window.getSelection()?.toString().trim())).toBe('nambu');
  });

  test('칸 글자를 트리플클릭해도 상세로 이동하지 않고 선택이 남는다 (WD-1294)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await mockApi(page, 'GET', '/api/platform/tenants/2', TENANTS[1]);
    await mockApi(page, 'GET', '/api/platform/tenants/2/members', []);
    await page.goto('/tenants');

    await page.getByRole('cell', { name: 'nambu', exact: true }).click({ clickCount: 3 });
    await page.waitForTimeout(ROW_NAVIGATE_DELAY_MS + 200); // 지연 이동이 울릴 만큼 기다려도 이동하지 않아야 한다

    await expect(page).toHaveURL(/\/tenants$/);
    expect(await page.evaluate(() => window.getSelection()?.toString().trim())).not.toBe('');
  });

  // WD-1294 리뷰: 미룬 같은 탭 이동은 행 onClick 밖의 동작에도 취소돼야 엉뚱한 테넌트로 가지 않는다.
  async function openList(page: Page) {
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await mockApi(page, 'GET', '/api/platform/tenants/1', TENANTS[0]);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', []);
    await mockApi(page, 'GET', '/api/platform/tenants/2', TENANTS[1]);
    await mockApi(page, 'GET', '/api/platform/tenants/2/members', []);
    await page.goto('/tenants');
  }

  test('행을 누른 직후 다른 행의 이름 링크를 누르면 링크 쪽 상세에 머문다 (WD-1294)', async ({ authenticatedPage: page }) => {
    await openList(page);

    await page.getByRole('cell', { name: 'nambu', exact: true }).click();
    await page.getByRole('link', { name: '한빛소방서', exact: true }).click();
    await expect(page).toHaveURL(/\/tenants\/1$/);
    await page.waitForTimeout(ROW_NAVIGATE_DELAY_MS + 200); // 미룬 이동이 남아 있으면 여기서 /tenants/2 로 옮겨진다

    await expect(page).toHaveURL(/\/tenants\/1$/);
  });

  test('행을 누른 직후 가운데 클릭하면 새 탭만 열리고 지금 탭은 목록에 머문다 (WD-1294)', async ({ authenticatedPage: page }) => {
    await openList(page);

    await page.getByRole('cell', { name: 'nambu', exact: true }).click();
    const popup = page.context().waitForEvent('page');
    await page.getByRole('cell', { name: 'hanbit', exact: true }).click({ button: 'middle' });
    await popup;
    await page.waitForTimeout(ROW_NAVIGATE_DELAY_MS + 200);

    await expect(page).toHaveURL(/\/tenants$/);
  });

  test('행을 누른 직후 검색어를 바꾸면 옛 행 상세로 이동하지 않는다 (WD-1294)', async ({ authenticatedPage: page }) => {
    await openList(page);

    await page.getByRole('cell', { name: 'nambu', exact: true }).click();
    await page.getByPlaceholder('이름 또는 식별자로 검색...').fill('han');
    await page.waitForTimeout(ROW_NAVIGATE_DELAY_MS + 200);

    // 검색어가 주소 쿼리에 실리므로(WD-1352) 목록(/tenants?...)에 머문 것을 상세 경로가 아닌 것으로 단언한다.
    await expect(page).toHaveURL(/\/tenants(\?.*)?$/);
    await expect(tenantLinks(page)).toHaveCount(1);
  });

  test('행을 누른 직후 상태 필터를 바꾸면 옛 행 상세로 이동하지 않는다 (WD-1294)', async ({ authenticatedPage: page }) => {
    // 드롭다운 조작이 이동 지연(500ms)보다 오래 걸려 실제 시간으로는 이동이 먼저 울린다 — 가짜 시계를 멈춰 두고 조작을 마친 뒤 지연만큼 흘린다.
    await page.clock.install();
    await openList(page);
    await expect(tenantLinks(page)).toHaveCount(TENANTS.length); // 목록이 그려진 뒤에 시계를 멈춘다
    await page.clock.pauseAt(new Date(Date.now() + 60_000));
    await page.getByRole('cell', { name: 'nambu', exact: true }).click();
    await page.getByRole('combobox', { name: '상태 필터' }).click();
    await page.getByRole('option', { name: '활성' }).click();
    await page.clock.runFor(ROW_NAVIGATE_DELAY_MS + 200);

    await expect(page).toHaveURL(/\/tenants(\?.*)?$/);
  });

  test('빈 목록은 전용 문구를 보여준다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', []);
    await page.goto('/tenants');
    await expect(page.getByText('등록된 테넌트가 없습니다.')).toBeVisible();
  });

  test('건수 「총 N개」는 role=status 로 낭독되고 0건은 낭독 리전 밖 일반 문구다 (WD-1554)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await page.goto('/tenants');
    // DelayedStatus 가 지연 뒤 노드를 갈아 끼우므로 status 에서 기다려 확인한다
    await expect(page.getByRole('status').filter({ hasText: /^총 2개$/ })).toBeVisible();

    // 검색이 모두 가리면 0건 — 「총 0개」는 보이되 status 는 표의 빈 안내 쪽만 남는다
    await page.getByPlaceholder('이름 또는 식별자로 검색...').fill('없는이름');
    await expect(page.getByText(/^총 0개$/)).toBeVisible();
    // 빈 안내가 지연 뒤 status 로 나타날 때까지 기다린 다음 본다 — 그 전에 세면 지연 중인 「총 0개」 status 를 놓친다
    await expect(page.getByRole('status').filter({ hasText: '결과가 없습니다' })).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: /^총 0개$/ })).toHaveCount(0);
  });

  test('조회 실패는 표 안에 서버 사유와 다시 시도를 그리고, 누르면 회복한다 (WD-1351)', async ({ authenticatedPage: page }) => {
    const mock = await mockApiFailable(page, 'GET', '/api/platform/tenants', TENANTS, { message: '테넌트 저장소 점검 중' });
    await page.goto('/tenants');
    const table = page.getByRole('table', { name: '테넌트 목록' });
    await expect(table.getByText('테넌트 저장소 점검 중')).toBeVisible();
    // 데이터 없이 실패한 동안 「총 0개」로 오해하지 않게 카운터를 숨긴다
    await expect(page.getByText(/^총 \d+개$/)).toHaveCount(0);

    mock.setFailing(false);
    await table.getByRole('button', { name: '다시 시도' }).click();
    await expect(table.getByRole('cell', { name: '한빛소방서' })).toBeVisible();
    await expect(table.getByText('테넌트 저장소 점검 중')).toHaveCount(0);
    await expect(table.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
    await expect(page.getByText('총 2개')).toBeVisible();
  });

  // WD-1575: 긴 서버 오류 문구(98자)가 셀 기본 whitespace-nowrap 때문에 표를 가로로 부풀려 「다시 시도」를
  // 화면 밖으로 밀던 회귀 — 기하(폭·경계) 단언으로 막는다. 문구 자체 가독성은 TableErrorRow 단위 테스트가 맡는다.
  test('긴 서버 오류 문구는 표를 부풀리지 않고 문구·다시 시도가 화면 안에 있다 (WD-1575)', async ({ authenticatedPage: page }) => {
    // 이슈 재현과 같은 1280×800 — 좁은 폭이 긴 문구 회귀를 가장 잘 드러낸다.
    await page.setViewportSize({ width: 1280, height: 800 });
    // WD-1351 과 같은 실패 모킹(500 + 서버 사유) — 문구만 98자로 바꾼다. 길이가 회귀의 조건이다.
    await mockApiFailable(page, 'GET', '/api/platform/tenants', TENANTS, {
      message:
        '테넌트 목록 조회 중 내부 데이터베이스 연결이 예기치 않게 끊겨 요청을 처리하지 못했습니다. 잠시 후에 다시 시도해 주시기 바라며, 계속되면 시스템 관리자에게 문의해 주십시오.',
    });
    await page.goto('/tenants');
    const table = page.getByRole('table', { name: '테넌트 목록' });
    // 문구 상자(DelayedStatus 지연 갱신)가 그려진 뒤에 재야 한다 — 그 전에 재면 빗나간다.
    await expect(table.getByText(/내부 데이터베이스 연결/)).toBeVisible();

    // 래퍼는 표의 바로 위 div — 페이지에 다른 표가 생겨도 이 표의 래퍼만 잡는다
    const wrapper = table.locator('..');
    const viewportWidth = (await page.viewportSize())!.width;

    // ① 스크롤 래퍼가 표 때문에 부풀지 않는다 — 긴 문구가 가로 스크롤(=버튼 밀림)의 원인이 되는지 여기서 먼저 잡는다.
    const wrap = await wrapper.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    expect(wrap.scrollWidth, '표를 감싼 스크롤 래퍼의 가로 넘침').toBeLessThanOrEqual(wrap.clientWidth);

    // ② 문구 상자의 오른쪽 끝이 래퍼 오른쪽 안쪽(±1px 여유) — 표 테두리에서 잘리지 않고 보이는 폭 안에 들어온다.
    //    동시에 상자는 래퍼 폭을 유지해야 한다 — 좌우로 붕괴돼도 통과하면 안 되므로 하단도 단언한다.
    const wrapBox = await wrapper.boundingBox();
    const contentBox = await table.locator('[data-slot="table-visible-content"]').boundingBox();
    expect(wrapBox, '스크롤 래퍼가 측정된다').not.toBeNull();
    expect(contentBox, '문구 상자가 측정된다').not.toBeNull();
    expect(contentBox!.x + contentBox!.width, '문구 상자 오른쪽 끝 ≤ 래퍼 오른쪽 + 1px').toBeLessThanOrEqual(
      wrapBox!.x + wrapBox!.width + 1,
    );
    expect(contentBox!.width, '문구 상자는 래퍼 폭을 잃지 않는다').toBeGreaterThanOrEqual(wrapBox!.width - 2);

    // ③ 「다시 시도」 버튼이 기본 스크롤 위치에서 뷰포트 안에 있다 — 가로 스크롤 없이 복구 가능한지.
    const retryBox = await table.getByRole('button', { name: '다시 시도' }).boundingBox();
    expect(retryBox, '다시 시도 버튼이 측정된다').not.toBeNull();
    expect(retryBox!.x + retryBox!.width, '다시 시도 오른쪽 끝 ≤ 화면 폭').toBeLessThanOrEqual(viewportWidth);
  });

  test('0건을 받아 둔 목록의 재조회가 실패하면 결과 없음 대신 서버 사유와 다시 시도를 보인다 (WD-1351)', async ({ authenticatedPage: page }) => {
    const mock = await mockApiFailable(page, 'GET', '/api/platform/tenants', [], { message: '테넌트 재조회 실패', failing: false });
    await page.clock.install({ time: new Date() });
    await page.goto('/tenants');
    const table = page.getByRole('table', { name: '테넌트 목록' });
    await expect(table.getByText('등록된 테넌트가 없습니다.')).toBeVisible();

    await revisitWithStaleCache(page, '계정', '테넌트', () => mock.setFailing(true));
    await expect(table.getByText('테넌트 재조회 실패')).toBeVisible();
    await expect(table.getByText('등록된 테넌트가 없습니다.')).toHaveCount(0);
    // 실패 중에는 「총 0개」 카운터를 숨긴다 — 0건으로 오해하지 않게
    await expect(page.getByText(/총 \d+개/)).toHaveCount(0);

    mock.setFailing(false);
    await table.getByRole('button', { name: '다시 시도' }).click();
    await expect(table.getByText('등록된 테넌트가 없습니다.')).toBeVisible();
    await expect(table.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
  });

  test('받아 둔 테넌트가 있는데 검색이 모두 가린 채 재조회가 실패하면 검색 결과 없음을 그대로 보인다 (WD-1351)', async ({ authenticatedPage: page }) => {
    const mock = await mockApiFailable(page, 'GET', '/api/platform/tenants', TENANTS, { message: '테넌트 재조회 실패', failing: false });
    await page.clock.install({ time: new Date() });
    await page.goto('/tenants');
    const table = page.getByRole('table', { name: '테넌트 목록' });
    await expect(table.getByRole('cell', { name: '한빛소방서' })).toBeVisible();

    // 캐시가 낡은 채 다시 들어와 배경 재조회가 실패한다 — 받아 둔 2건은 그대로 남는다
    const before = mock.requests.length;
    await revisitWithStaleCache(page, '계정', '테넌트', () => mock.setFailing(true));
    // 첫 요청과 앱의 1회 재시도가 모두 실패할 때까지 기다린다 — 아니면 실패 전 상태를 검사하는 헛통과가 된다
    await page.clock.runFor(1500);
    await expect.poll(() => mock.requests.length).toBeGreaterThanOrEqual(before + 2);
    await expect(table.getByRole('cell', { name: '한빛소방서' })).toBeVisible();

    // 검색이 행을 모두 가려도 실패 행이 아니라 검색 결과 없음과 카운터를 보인다 — 필터가 비운 것이지 못 불러온 것이 아니다
    await page.getByPlaceholder('이름 또는 식별자로 검색...').fill('없는이름');
    await page.clock.runFor(400);
    await expect(page.getByText("'없는이름'에 대한 결과가 없습니다.")).toBeVisible();
    await expect(table.getByText('테넌트 재조회 실패')).toHaveCount(0);
    await expect(table.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
    await expect(page.getByText(/^총 0개$/)).toBeVisible();
  });

  test('검색이 모든 행을 가린 채 재조회가 실패하면 검색 결과 없음과 낡은 목록 배너가 함께 보인다 (WD-1393)', async ({ authenticatedPage: page }) => {
    const mock = await mockApiFailable(page, 'GET', '/api/platform/tenants', TENANTS, { failing: false });
    await page.clock.install({ time: new Date() });
    await page.goto('/tenants');
    const table = page.getByRole('table', { name: '테넌트 목록' });
    await expect(table.getByRole('cell', { name: '한빛소방서' })).toBeVisible();

    const before = mock.requests.length;
    await revisitWithStaleCache(page, '계정', '테넌트', () => mock.setFailing(true));
    await page.clock.runFor(1500);
    await expect.poll(() => mock.requests.length).toBeGreaterThanOrEqual(before + 2);

    await page.getByPlaceholder('이름 또는 식별자로 검색...').fill('없는이름');
    await page.clock.runFor(400);
    await expect(page.getByText("'없는이름'에 대한 결과가 없습니다.")).toBeVisible();
    const banner = page.getByRole('status').filter({ hasText: '목록을 새로 불러오지 못했습니다. 보이는 내용이 최신이 아닐 수 있습니다.' });
    await expect(banner).toBeVisible();
  });

  test('서버 사유가 없는 500 은 고정 문구를 보인다 (WD-1351)', async ({ authenticatedPage: page }) => {
    await mockApiFailable(page, 'GET', '/api/platform/tenants', TENANTS);
    await page.goto('/tenants');
    await expect(page.getByRole('table', { name: '테넌트 목록' }).getByText('테넌트 목록을 불러오지 못했습니다.')).toBeVisible();
  });

  test('다시 시도가 또 실패하면 초점이 새 다시 시도 버튼으로 돌아온다 (WD-1351)', async ({ authenticatedPage: page }) => {
    await mockApiFailable(page, 'GET', '/api/platform/tenants', TENANTS, { message: '계속 실패' });
    await page.goto('/tenants');
    const retry = page.getByRole('button', { name: '다시 시도' });
    await retry.click();
    await expect(page.getByRole('button', { name: '다시 시도' })).toBeFocused();
  });

  test('403 이면 본문을 권한 배너로 교체한다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', {}, { status: 403 });
    await page.goto('/tenants');
    // role 까지 고정한다 — InlineBanner 는 role="status" + aria-live="polite" 다.
    // 문구만 잡으면 나중에 누가 평범한 <p> 로 바꿔도 테스트가 통과해 버린다.
    await expect(
      page.getByRole('status').filter({ hasText: '이 작업을 수행할 권한이 없습니다.' }),
    ).toBeVisible();
    // 서버 403 으로 본문이 권한 안내면 탭 제목도 같다 (WD-1553)
    await expect(page).toHaveTitle('접근 권한 없음 · 운영자 콘솔 · Smart Fire Hub');
  });

  test('생성 권한이 없으면 생성 버튼을 렌더하지 않는다', async ({ page }) => {
    await loginAs(page, ['platform:tenant:read', 'platform:member:read']);
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await page.goto('/tenants');

    await expect(page.getByRole('heading', { name: '테넌트' })).toBeVisible();
    await expect(page.getByRole('link', { name: '테넌트 생성' })).toHaveCount(0);
  });

  test('20건을 넘으면 클라이언트 페이지네이션이 나온다', async ({ authenticatedPage: page }) => {
    const many = Array.from({ length: 24 }, (_, i) =>
      createTenant({ id: i + 1, name: `테넌트 ${i + 1}`, slug: `t${i + 1}`, createdAt: '2026-01-01T00:00:00Z' }),
    );
    await mockApi(page, 'GET', '/api/platform/tenants', many);
    await page.goto('/tenants');

    await expect(tenantLinks(page)).toHaveCount(20);
    await expect(page.getByText('총 24건 중 1-20')).toBeVisible();
    await page.getByRole('button', { name: '다음 페이지' }).click();
    await expect(tenantLinks(page)).toHaveCount(4);
  });
});

test.describe('테넌트 목록 — 검색·필터를 주소에 (WD-1352)', () => {
  test.use({ timezoneId: 'Asia/Seoul' });

  const SEARCH_PLACEHOLDER = '이름 또는 식별자로 검색...';
  const EXPLORER = [
    createTenant({ id: 1, name: '탐색소방서', slug: 'explorer', status: 'ACTIVE', createdAt: '2026-03-04T00:00:00Z' }),
    createTenant({ id: 2, name: '탐색지사', slug: 'explorer-2', status: 'SUSPENDED', createdAt: '2026-05-19T00:00:00Z' }),
    createTenant({ id: 3, name: '남부지사', slug: 'nambu', status: 'SUSPENDED', createdAt: '2026-06-01T00:00:00Z' }),
  ];

  test('검색·상태를 고르면 주소에 담기고 새로고침해도 유지된다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', EXPLORER);
    await page.goto('/tenants');

    await page.getByPlaceholder(SEARCH_PLACEHOLDER).fill('explorer');
    await page.getByRole('combobox', { name: '상태 필터' }).click();
    await page.getByRole('option', { name: '정지됨' }).click();

    await expect(page).toHaveURL(/\/tenants\?.*q=explorer/);
    await expect(page).toHaveURL(/status=SUSPENDED/);
    await expect(tenantLinks(page)).toHaveCount(1);

    await page.reload();
    await expect(page.getByPlaceholder(SEARCH_PLACEHOLDER)).toHaveValue('explorer');
    await expect(page.getByRole('combobox', { name: '상태 필터' })).toHaveText('정지됨');
    await expect(tenantLinks(page)).toHaveCount(1);
    await expect(page.getByRole('cell', { name: '탐색지사', exact: true })).toBeVisible();
  });

  test('주소로 바로 열면 그 조건으로 보인다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', EXPLORER);
    await page.goto('/tenants?q=explorer&status=ACTIVE');

    await expect(page.getByPlaceholder(SEARCH_PLACEHOLDER)).toHaveValue('explorer');
    await expect(page.getByRole('combobox', { name: '상태 필터' })).toHaveText('활성');
    await expect(tenantLinks(page)).toHaveCount(1);
    await expect(page.getByRole('cell', { name: '탐색소방서', exact: true })).toBeVisible();
  });

  test('기본값이면 쿼리가 없다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', EXPLORER);
    await page.goto('/tenants');

    const input = page.getByPlaceholder(SEARCH_PLACEHOLDER);
    await input.fill('explorer');
    await expect(page).toHaveURL(/q=explorer/);
    await input.fill('');
    await expect(page).toHaveURL(/\/tenants$/);
  });

  test('잘못된 값은 기본값으로 읽는다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', EXPLORER);
    await page.goto('/tenants?status=BOGUS&page=-3');

    await expect(page.getByRole('combobox', { name: '상태 필터' })).toHaveText('전체');
    await expect(tenantLinks(page)).toHaveCount(3);
  });

  test('범위를 넘는 page 는 마지막 페이지로 보인다', async ({ authenticatedPage: page }) => {
    const many = Array.from({ length: 25 }, (_, i) =>
      createTenant({ id: i + 1, name: `테넌트 ${i + 1}`, slug: `t${i + 1}`, createdAt: '2026-01-01T00:00:00Z' }),
    );
    await mockApi(page, 'GET', '/api/platform/tenants', many);
    await page.goto('/tenants?page=99');

    await expect(tenantLinks(page)).toHaveCount(5);
    await expect(page.getByText('총 25건 중 21-25')).toBeVisible();
  });

  test('다른 화면 갔다 뒤로가기면 조건이 남는다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', EXPLORER);
    await page.goto('/tenants');

    await page.getByPlaceholder(SEARCH_PLACEHOLDER).fill('explorer');
    await expect(page).toHaveURL(/q=explorer/);
    // SPA 안 이동(전체 로드 아님) 뒤 뒤로가기 — 조건은 히스토리 항목의 주소에서 복원된다.
    await page.getByRole('link', { name: '계정' }).click();
    await expect(page).toHaveURL(/\/accounts/);
    await page.goBack();

    await expect(page.getByPlaceholder(SEARCH_PLACEHOLDER)).toHaveValue('explorer');
    await expect(tenantLinks(page)).toHaveCount(2);
  });

  test('필터 초기화를 누르면 주소가 비워진다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', [EXPLORER[0]]);
    await page.goto('/tenants');

    await page.getByRole('combobox', { name: '상태 필터' }).click();
    await page.getByRole('option', { name: '정지됨' }).click();
    await expect(page).toHaveURL(/status=SUSPENDED/);
    await expect(page.getByText('조건에 맞는 테넌트가 없습니다.')).toBeVisible();

    await page.getByRole('button', { name: '필터 초기화' }).click();
    await expect(page).toHaveURL(/\/tenants$/);
    await expect(tenantLinks(page)).toHaveCount(1);
    await expect(page.getByRole('combobox', { name: '상태 필터' })).toBeFocused();
  });

  test('다음 페이지는 page=1 로 담기고 검색을 바꾸면 page 가 사라진다', async ({ authenticatedPage: page }) => {
    const many = Array.from({ length: 24 }, (_, i) =>
      createTenant({ id: i + 1, name: `테넌트 ${i + 1}`, slug: `t${i + 1}`, createdAt: '2026-01-01T00:00:00Z' }),
    );
    await mockApi(page, 'GET', '/api/platform/tenants', many);
    await page.goto('/tenants');

    await page.getByRole('button', { name: '다음 페이지' }).click();
    await expect(page).toHaveURL(/page=1/);
    await expect(tenantLinks(page)).toHaveCount(4);

    await page.getByPlaceholder(SEARCH_PLACEHOLDER).fill('테넌트');
    await expect(page).toHaveURL(/q=/);
    await expect(page).not.toHaveURL(/page=/);
  });

  test('화면 안에서 주소의 q 가 바뀌면 입력과 결과가 따라온다 (사이드바 링크)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', EXPLORER);
    await page.goto('/tenants');

    const input = page.getByPlaceholder(SEARCH_PLACEHOLDER);
    await input.fill('explorer');
    await expect(page).toHaveURL(/q=explorer/);
    await expect(tenantLinks(page)).toHaveCount(2);

    // 재마운트 없이 같은 화면의 주소만 /tenants 로 바뀐다.
    await page.getByRole('link', { name: '테넌트', exact: true }).click();
    await expect(page).toHaveURL(/\/tenants$/);
    await expect(input).toHaveValue('');
    await expect(tenantLinks(page)).toHaveCount(3);
  });
});

// WD-1559: 상태 필터는 비모달 FilterSelect(Radix Popover) — 열 때 문서 전체 잠금이 걸리지 않아야 저사양에서 열기가 가볍다.
test.describe('테넌트 목록 — 비모달 상태 필터 (WD-1559)', () => {
  test('필터를 열어도 문서 전체 잠금(body pointer-events·aria-hidden)이 걸리지 않는다 (WD-1559)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await page.goto('/tenants');

    await page.getByRole('combobox', { name: '상태 필터' }).click();
    await expect(page.getByRole('listbox', { name: '상태 필터' })).toBeVisible();
    expect(await page.evaluate(() => document.body.style.pointerEvents)).not.toBe('none');
    await expect(page.locator('main')).not.toHaveAttribute('aria-hidden', /.+/);
  });

  test('키보드: ↓ 로 열고 ↓ 로 옮겨 Enter 로 고르면 목록이 걸러지고, Esc 로 닫으면 초점이 트리거로 돌아온다 (WD-1559)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await page.goto('/tenants');
    await expect(tenantLinks(page)).toHaveCount(2);

    const trigger = page.getByRole('combobox', { name: '상태 필터' });
    const listbox = page.getByRole('listbox', { name: '상태 필터' });
    await trigger.focus();
    await page.keyboard.press('ArrowDown');
    await expect(listbox).toBeVisible();
    await expect(listbox.getByRole('option', { name: '전체' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(listbox.getByRole('option', { name: '활성' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(listbox).toHaveCount(0);
    await expect(trigger).toHaveText('활성');
    await expect(page).toHaveURL(/status=ACTIVE/);
    await expect(tenantLinks(page)).toHaveCount(1);
    await expect(trigger).toBeFocused();

    await page.keyboard.press('ArrowDown');
    await expect(listbox).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(listbox).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveText('활성');
  });

  test('필터를 연 채 Tab 을 누르면 목록이 닫히고 초점이 트리거에 남는다 (WD-1559)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', TENANTS);
    await page.goto('/tenants');

    const trigger = page.getByRole('combobox', { name: '상태 필터' });
    await trigger.click();
    await expect(page.getByRole('listbox', { name: '상태 필터' })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('listbox', { name: '상태 필터' })).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
});
