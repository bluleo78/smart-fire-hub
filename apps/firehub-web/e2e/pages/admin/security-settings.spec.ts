import { createLevels } from '../../factories/security-level.factory';
import {
  setupAdminAuth,
  setupSettingsMocks,
} from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { setupSecurityLevelMocks } from '../../fixtures/security-level.fixture';
import { expectLongValueTruncated, expectValueNotTruncated } from '../../fixtures/table-layout';

// WD-1435: 정책 저장·허용 목록·순서·삭제·409 인라인 오류 시험은 src/pages/admin/settings-security.test.tsx(vitest)로 옮겼다.
// 화면당 @wiring 1건과 폭·크기(@layout)·포커스 복원(@input)만 남긴다.
/** 화면 1(목업 s1) — 등급 목록·정책 저장·허용 목록 켜기 확인·순서 적용·이동 삭제. */
test.describe('설정 › 데이터 보안', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupSettingsMocks(page);
    await setupSecurityLevelMocks(page);
  });

  async function openTab(page: import('@playwright/test').Page) {
    await page.goto('/admin/settings');
    await page.getByRole('tab', { name: '데이터 보안' }).click();
  }

  test(
    '등급 목록이 순서·배지·사용량과 함께 보인다',
    { tag: ['@wiring', '@smoke'] },
    async ({ authenticatedPage: page }) => {
      await openTab(page);
      await expect(
        page.getByText('등급은 아래로 갈수록 높습니다.', { exact: false }),
      ).toBeVisible();
      const rows = page.getByTestId('security-level-row');
      await expect(rows).toHaveCount(4);
      await expect(rows.nth(0)).toContainText('공개');
      await expect(rows.nth(1)).toContainText('기본');
      await expect(rows.nth(1)).toContainText('데이터셋 230 · 역할 4');
      await expect(
        rows.nth(3).getByTestId('security-level-badge'),
      ).toHaveAttribute('data-tone', 'caution');
    },
  );

  /**
   * WD-294: 모바일(390px)에서 사용량 문구가 한 글자씩 세로로 쪼개지지 않고 한 줄로 읽히며, 「기본」 배지가 붙은 행도 펼치기·메뉴 버튼이
   * 카드 안에 남는다. 예전에는 줄바꿈 없는 한 줄 flex 라 사용량 span 이 12px 로 눌려 높이 180px 가 되고, 기본 행의 ⋯ 버튼이 카드 밖으로 나갔다.
   */
  test('모바일 폭에서 사용량 문구는 한 줄이고 행 버튼은 카드 안에 있다 (WD-294)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openTab(page);
    const rows = page.getByTestId('security-level-row');
    await expect(rows).toHaveCount(4);
    for (let i = 0; i < 4; i++) {
      const row = rows.nth(i);
      const rowBox = (await row.boundingBox())!;
      const usage = row.getByText(/^데이터셋 \d+ · 역할 \d+$/);
      const usageBox = (await usage.boundingBox())!;
      // 한 줄(text-sm 줄 높이 20px 안팎) — 쪼개지면 수십~수백 px 가 된다.
      expect(usageBox.height).toBeLessThan(30);
      for (const name of ['펼치기', '메뉴']) {
        const btn = (await row.getByRole('button', { name: new RegExp(`${name}$`) }).boundingBox())!;
        expect(btn.x).toBeGreaterThanOrEqual(rowBox.x);
        expect(btn.x + btn.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
      }
    }
    // 기본 등급 행도 사용량이 그대로 읽힌다.
    await expect(rows.nth(1)).toContainText('데이터셋 230 · 역할 4');
  });

  /**
   * WD-861: 375px 에서 긴 등급 이름 배지가 행(카드) 밖으로 넘치지 않고 말줄임되며, 전체 이름은 title 로 보인다.
   * 예전에는 배지가 shrink-0 whitespace-nowrap 이라 긴 이름만큼 폭이 커져 오른쪽이 카드 밖으로 나갔다.
   */
  test('좁은 폭에서 긴 등급 이름 배지는 행 안에서 말줄임되고 전체 이름은 title 로 보인다 (WD-861)', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    const longName = '개인정보보호법 적용대상 고객민감정보 외부반출 금지 등급';
    const wideName = 'ABCDEFGHIJ'.repeat(5);
    const levels = createLevels().map((l) =>
      l.rank === 2 ? { ...l, name: longName } : l.rank === 3 ? { ...l, name: wideName } : l,
    );
    await mockApi(page, 'GET', '/api/v1/security-levels', levels);
    await page.setViewportSize({ width: 375, height: 812 });
    await openTab(page);
    const rows = page.getByTestId('security-level-row');
    await expect(rows).toHaveCount(4);
    for (let i = 0; i < 4; i++) {
      const row = rows.nth(i);
      const rowBox = (await row.boundingBox())!;
      const badgeBox = (await row.getByTestId('security-level-badge').boundingBox())!;
      expect(badgeBox.x).toBeGreaterThanOrEqual(rowBox.x);
      expect(badgeBox.x + badgeBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
    }
    // 배지 안 이름 요소(TruncatedText 의 title 붙은 span).
    const nameOf = (idx: number) => rows.nth(idx).getByTestId('security-level-badge').locator('[title]');
    // 긴 두 행 — title 이 전체 이름이고 말줄임이 실제로 걸린다.
    for (const [idx, name] of [[1, longName], [2, wideName]] as const) {
      await expectLongValueTruncated(nameOf(idx), name);
    }
    // 기본 배지도 행 안.
    const defRow = (await rows.nth(1).boundingBox())!;
    const defBox = (await rows.nth(1).getByText('기본', { exact: true }).boundingBox())!;
    expect(defBox.x + defBox.width).toBeLessThanOrEqual(defRow.x + defRow.width);
    // 짧은 이름은 잘리지 않는다.
    await expectValueNotTruncated(nameOf(0));
    // 넓은 화면에서는 30자 이름과 50자 이름 모두 잘리지 않는다.
    await page.setViewportSize({ width: 1280, height: 800 });
    // 크기 바꾼 직후 레이아웃이 늦게 잡힐 수 있어 다시 재며 기다린다.
    for (const idx of [1, 2]) {
      await expect.poll(() => nameOf(idx).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
  });

  /** WD-407: ⋯ 메뉴의 「삭제」로 연 확인 창을 Esc·「취소」로 닫으면 포커스가 그 행의 ⋯ 버튼으로 돌아온다. */
  test('등급 삭제 창을 닫으면 포커스가 ⋯ 메뉴 버튼으로 돌아온다 (WD-407)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openTab(page);
    const menuButton = page.getByRole('button', { name: '민감 메뉴' });
    for (const close of ['escape', 'cancel'] as const) {
      await menuButton.focus();
      await page.keyboard.press('Enter');
      await page.getByRole('menuitem', { name: '삭제' }).press('Enter');
      const dialog = page.getByRole('dialog', { name: "'민감' 등급 삭제" });
      await expect(dialog).toBeVisible();
      if (close === 'escape') await page.keyboard.press('Escape');
      else await dialog.getByRole('button', { name: '취소' }).click();
      await expect(dialog).toBeHidden();
      await expect(menuButton).toBeFocused();
    }
  });

  /**
   * WD-1973: 키보드로 등급을 끝까지 옮기면 누른 버튼이 잠기는데, `disabled` 로 잠그면 실제 브라우저가 초점을 body 로 떨어뜨린다.
   * jsdom 은 이 동작을 흉내 내지 않아 브라우저에서만 확인할 수 있다.
   */
  test('보안 등급을 키보드로 맨 위·맨 아래까지 옮겨도 초점이 누른 버튼에 남는다 (WD-1973)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openTab(page);
    const rows = page.getByTestId('security-level-row');
    await expect(rows).toContainText(['공개', '내부', '민감', '기밀']);
    const up = page.getByRole('button', { name: '기밀 위로' });
    const down = page.getByRole('button', { name: '기밀 아래로' });
    const unsaved = page.getByText('저장되지 않은 순서 변경');

    // 「위로」 3번 — 매번 한 칸씩 올라가고 초점은 누른 버튼에 남는다.
    await up.focus();
    for (const order of [
      ['공개', '내부', '기밀', '민감'],
      ['공개', '기밀', '내부', '민감'],
      ['기밀', '공개', '내부', '민감'],
    ]) {
      await page.keyboard.press('Enter');
      await expect(rows).toContainText(order);
      await expect(up).toBeFocused();
    }
    await expect(up).toHaveAttribute('aria-disabled', 'true');
    await expect(unsaved).toBeVisible();

    // 끝에 닿은 버튼에서 한 번 더 눌러도 순서와 초점이 그대로다.
    await page.keyboard.press('Enter');
    await expect(rows).toContainText(['기밀', '공개', '내부', '민감']);
    await expect(up).toBeFocused();

    // 「아래로」 3번으로 원래 순서에 돌려놓는다 — 안내가 사라져도 초점은 버튼에 남는다.
    await page.keyboard.press('Tab');
    await expect(down).toBeFocused();
    for (const order of [
      ['공개', '기밀', '내부', '민감'],
      ['공개', '내부', '기밀', '민감'],
      ['공개', '내부', '민감', '기밀'],
    ]) {
      await page.keyboard.press('Enter');
      await expect(rows).toContainText(order);
      await expect(down).toBeFocused();
    }
    await expect(unsaved).toBeHidden();
    await expect(down).toHaveAttribute('aria-disabled', 'true');
    await expect(down).toBeFocused();
  });

  /** WD-1973 리뷰 후속: 안내 줄의 「되돌리기」·「적용」은 누르면 줄과 함께 사라진다 — 초점이 body 로 빠지지 않고 마지막으로 옮긴 행에 남아야 한다. */
  test('순서를 되돌리거나 적용하면 초점이 마지막으로 누른 이동 버튼으로 간다 (WD-1973)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'POST', '/api/v1/security-levels/reorder/preview', { roles: [] });
    await mockApi(page, 'PUT', '/api/v1/security-levels/reorder', {});
    await openTab(page);
    const rows = page.getByTestId('security-level-row');
    const up = page.getByRole('button', { name: '민감 위로' });
    const unsaved = page.getByText('저장되지 않은 순서 변경');

    await up.press('Enter');
    await expect(unsaved).toBeVisible();
    await page.getByRole('button', { name: '되돌리기' }).press('Enter');
    await expect(unsaved).toBeHidden();
    await expect(rows).toContainText(['공개', '내부', '민감', '기밀']);
    await expect(up).toBeFocused();

    await up.press('Enter');
    await page.getByRole('button', { name: '적용' }).press('Enter');
    // 적용 뒤 다시 받는 목록은 새 순서다
    const [a, b, c, d] = createLevels();
    await mockApi(page, 'GET', '/api/v1/security-levels', [a, c, b, d].map((l, i) => ({ ...l, rank: i + 1 })));
    await page.getByRole('alertdialog').getByRole('button', { name: '적용' }).press('Enter');
    await expect(page.getByText('등급 순서를 적용했습니다')).toBeVisible();
    await expect(unsaved).toBeHidden();
    await expect(rows).toContainText(['공개', '민감', '내부', '기밀']);
    await expect(up).toBeFocused();
  });

  /** WD-1973 리뷰 후속: React 는 옮긴 행의 초점을 되돌리지만 스크롤은 그대로 둔다 — 낮은 화면에서 누른 버튼이 화면 밖으로 나갔다. */
  test('낮은 화면에서 키보드로 여러 번 옮겨도 누른 버튼이 화면 안에 있다 (WD-1973)', { tag: ['@input', '@layout'] }, async ({ authenticatedPage: page }) => {
    const [base] = createLevels();
    await mockApi(page, 'GET', '/api/v1/security-levels',
      Array.from({ length: 16 }, (_, i) => ({ ...base, id: i + 1, name: `등급${i + 1}`, rank: i + 1 })));
    await page.setViewportSize({ width: 1280, height: 480 });
    await openTab(page);
    const badges = page.getByTestId('security-level-row').getByTestId('security-level-badge');
    for (const [name, dir, block] of [['등급5', 1, 'end'], ['등급12', -1, 'start']] as const) {
      const button = page.getByRole('button', { name: `${name} ${dir > 0 ? '아래로' : '위로'}`, exact: true });
      const from = Number(name.slice(2)) - 1;
      // 움직이는 쪽 화면 끝에 두고 시작한다 — 몇 번만 옮겨도 스크롤 없이는 화면 밖으로 나간다
      await button.evaluate((el, b) => el.scrollIntoView({ block: b }), block);
      await button.focus();
      for (let n = 1; n <= 5; n += 1) {
        await page.keyboard.press('Enter');
        await expect(badges.nth(from + dir * n)).toHaveText(name);
      }
      await expect(button).toBeFocused();
      await expect(button).toBeInViewport({ ratio: 1 });
      await page.getByRole('button', { name: '되돌리기' }).click();
    }
  });

  /** WD-902: 등급 행의 위로·아래로·펼치기·메뉴 아이콘 버튼은 클릭 대상이 28×28 이라 작았다 — 모두 32×32 이상이어야 한다. */
  test('등급 행의 위로·아래로·펼치기·메뉴 버튼이 모두 32×32 이상 (WD-902)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openTab(page);
    const rows = page.getByTestId('security-level-row');
    await expect(rows).toHaveCount(4);
    // 4행 × 4버튼 = 16개 — 개수를 확인한 뒤 크기를 한 번에 모아 가장 작은 폭·높이를 본다
    const buttons = rows.getByRole('button', { name: /(위로|아래로|펼치기|메뉴)$/ });
    await expect(buttons).toHaveCount(16);
    const sizes = await buttons.evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { w: r.width, h: r.height };
      }),
    );
    expect(Math.min(...sizes.map((s) => s.w))).toBeGreaterThanOrEqual(32);
    expect(Math.min(...sizes.map((s) => s.h))).toBeGreaterThanOrEqual(32);
  });
});
