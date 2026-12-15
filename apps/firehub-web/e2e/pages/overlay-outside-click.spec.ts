/**
 * WD-1561: 오버레이(Radix DropdownMenu 등)가 열릴 때 body 에 걸리는 pointer-events:none 의 상속을
 * #root 에서 끊고, 대신 #root::after 투명 덮개로 바깥 누름을 받는다.
 *
 * 판정 태그 @input — 실제 브라우저의 hit-test(바깥 누름이 아래 요소를 활성화하는가)와
 * getComputedStyle 의 의사 요소 값은 happy-dom 이 재지 못해 vitest 로는 거짓 통과한다.
 */
import type { MembershipResponse } from '../../src/types/tenant';
import { createCategories, createColumn, createDatasetDetail } from '../factories/dataset.factory';
import { createPageResponse, mockApi } from '../fixtures/api-mock';
import { expect, MOCK_TOKEN_RESPONSE, test } from '../fixtures/auth.fixture';
import { grantDatasetPermissions } from '../fixtures/dataset.fixture';

const TENANT_A: MembershipResponse = { tenantId: 11, tenantSlug: 'alpha', tenantName: '알파 워크스페이스', role: 'OWNER' };
const TENANT_B: MembershipResponse = { tenantId: 22, tenantSlug: 'beta', tenantName: '베타 워크스페이스', role: 'MEMBER' };
const SWITCH_TRIGGER = `워크스페이스 전환 (현재: ${TENANT_A.tenantName})`;

test.describe('오버레이 바깥 누름 덮개 (WD-1561)', { tag: '@input' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    // 워크스페이스가 둘이어야 전환 드롭다운(Radix DropdownMenu)이 생긴다.
    await mockApi(page, 'POST', '/api/v1/auth/refresh', {
      ...MOCK_TOKEN_RESPONSE,
      activeTenantId: TENANT_A.tenantId,
      memberships: [TENANT_A, TENANT_B],
    });
    await page.goto('/');
    // 사이드바 링크가 그려진 뒤에 시작해야 메뉴가 열린 동안 링크를 찾을 수 있다.
    await expect(page.locator('nav a[href]').first()).toBeVisible();
  });

  test('메뉴가 열린 채 바깥 사이드바 링크를 누르면 메뉴만 닫히고 링크는 활성화되지 않는다', async ({ authenticatedPage: page }) => {
    await page.getByRole('button', { name: SWITCH_TRIGGER }).click();
    await expect(page.getByRole('menu')).toBeVisible();
    await expect(page.locator('body')).toHaveCSS('pointer-events', 'none');

    // (메뉴가 열리면 바깥이 aria-hidden 이 되므로 role 이 아닌 CSS 로 찾는다)
    // 사이드바(z-50) 링크를 고른다 — 덮개가 z-49 일 때 이 링크가 눌려 이동하던 회귀 지점이다.
    // 메뉴 밖에 있는 링크 중 그 중심 좌표를 실제 마우스로 누른다.
    const menuBox = await page.getByRole('menu').boundingBox();
    const links = page.locator('nav a[href]');
    const count = await links.count();
    let target: { x: number; y: number } | null = null;
    for (let i = 0; i < count; i++) {
      const box = await links.nth(i).boundingBox();
      if (!box) continue;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      const inMenu =
        !!menuBox && x >= menuBox.x && x <= menuBox.x + menuBox.width && y >= menuBox.y && y <= menuBox.y + menuBox.height;
      if (!inMenu && (await links.nth(i).getAttribute('href')) !== '/') {
        target = { x, y };
        break;
      }
    }
    if (!target) throw new Error('메뉴 밖 사이드바 링크를 찾지 못했다');
    const before = new URL(page.url()).pathname;

    await page.mouse.click(target.x, target.y);

    await expect(page.getByRole('menu')).toHaveCount(0);
    // 잘못 눌린 링크의 지연 라우트 전환은 메뉴가 닫힌 뒤 한 틱 늦게 주소를 바꿀 수 있다 — 잠시 동안 주소가 그대로인지 지켜본다(자체 리뷰).
    await page.waitForTimeout(500);
    expect(new URL(page.url()).pathname).toBe(before);
  });

  test('덮개가 있어도 열린 메뉴의 항목은 눌린다 (포털이 덮개 위)', async ({ authenticatedPage: page }) => {
    let selected = false;
    await page.route(
      (url) => url.pathname === '/api/v1/auth/select-tenant',
      (route) => {
        selected = true;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ...MOCK_TOKEN_RESPONSE, activeTenantId: TENANT_B.tenantId, memberships: [] }),
        });
      },
    );
    await page.getByRole('button', { name: SWITCH_TRIGGER }).click();
    await page.getByRole('menuitem').filter({ hasText: TENANT_B.tenantName }).click();
    await expect.poll(() => selected).toBe(true);
  });

  test('메뉴가 열린 동안만 #root::after 덮개가 화면을 덮는다', async ({ authenticatedPage: page }) => {
    const cover = () =>
      page.evaluate(() => {
        const cs = getComputedStyle(document.getElementById('root')!, '::after');
        return { content: cs.content, position: cs.position, pointerEvents: cs.pointerEvents, zIndex: cs.zIndex };
      });

    await page.getByRole('button', { name: SWITCH_TRIGGER }).click();
    await expect(page.getByRole('menu')).toBeVisible();
    expect(await cover()).toMatchObject({ position: 'fixed', pointerEvents: 'auto', zIndex: '50' });

    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    expect((await cover()).content).toBe('none');
  });
});

/**
 * WD-1561: 대화상자(Dialog) 안에서 Select 메뉴를 연 경우 — 바깥 누름 덮개와 겹치는 층 구조의 현재 동작을 고정한다.
 * - 메뉴·대화상자 포털과 덮개는 모두 z-50 이라 겹침은 트리 순서(포털이 #root 뒤)로 정해진다.
 * - 메뉴가 열린 동안 대화상자 내용은 상위 층이 아니라 pointer-events 가 꺼져, 안쪽 누름은 덮개가 받는다.
 *   그래서 메뉴만 닫히고 대화상자는 남으며 누른 요소(라벨→입력 초점)는 활성화되지 않는다.
 */
test.describe('대화상자 안 Select 메뉴와 바깥 누름 (WD-1561)', { tag: '@input' }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    // 필드 추가 대화상자(데이터 타입 Select 포함)까지 가는 최소 모킹.
    await grantDatasetPermissions(page);
    await mockApi(
      page,
      'GET',
      '/api/v1/datasets/5',
      createDatasetDetail({
        id: 5,
        rowCount: 0,
        columns: [createColumn({ id: 1, columnName: 'title', displayName: '제목', dataType: 'TEXT', columnOrder: 0 })],
      }),
    );
    await mockApi(page, 'GET', '/api/v1/dataset-categories', createCategories());
    await mockApi(page, 'GET', '/api/v1/datasets/5/queries', createPageResponse([]));
    await mockApi(page, 'GET', '/api/v1/datasets/tags', []);
    await mockApi(page, 'GET', '/api/v1/datasets/5/stats', []);
    await page.goto('/data/datasets/5');
    await page.getByRole('tab', { name: '필드' }).click();
    await page.getByRole('button', { name: '필드 추가' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
  });

  test('Select 메뉴가 열린 채 대화상자 안쪽(메뉴 밖)을 누르면 메뉴만 닫히고 대화상자는 남으며 누른 요소는 활성화되지 않는다', async ({
    authenticatedPage: page,
  }) => {
    // 메뉴가 열리면 대화상자가 aria-hidden 이 되어 getByRole 로는 못 찾으므로 CSS 로 잡는다.
    const dialog = page.locator('[role="dialog"]');
    await dialog.getByRole('combobox').click();
    await expect(page.getByRole('listbox')).toBeVisible();

    // 「표시명」 라벨을 누르면 활성화될 때 연결된 입력으로 초점이 간다 — 그게 일어나면 안 된다.
    const label = dialog.locator('label[for="displayName"]');
    const box = await label.boundingBox();
    if (!box) throw new Error('표시명 라벨 좌표를 얻지 못했다');
    await page.mouse.click(box.x + 4, box.y + box.height / 2);

    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('#displayName')).not.toBeFocused();
  });

  test('덮개가 있어도 대화상자 안 Select 메뉴의 항목은 눌린다 (메뉴 포털이 덮개 위)', async ({ authenticatedPage: page }) => {
    const dialog = page.getByRole('dialog');
    const trigger = dialog.getByRole('combobox');
    await trigger.click();
    await expect(page.getByRole('listbox')).toBeVisible();

    const option = page.getByRole('option').nth(1);
    const optionText = (await option.textContent())?.trim() ?? '';
    await option.click();

    await expect(page.getByRole('listbox')).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await expect(trigger).toContainText(optionText);
  });
});
