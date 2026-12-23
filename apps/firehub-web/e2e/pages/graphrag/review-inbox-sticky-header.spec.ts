/**
 * AI 검수 목록 머리글 고정 E2E (WD-1735) — 표를 내려도 머리글이 열 위에 남는지는 실제 레이아웃이 있어야 잴 수 있다.
 * @layout: 고정 위치·열 맞춤·다크 모드 불투명 바탕·맨 위 상태·가로 넘침, @input: 키보드로 위로 옮길 때 초점이 가리지 않는지.
 */
import type { Page } from '@playwright/test';

import { createSynonymReviewItem } from '../../factories/reviewItem.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { gotoUntilReady } from '../../fixtures/first-visit';
import { waitTwoFrames } from '../../fixtures/frames';
import { mainScroller, scrollMainTo } from '../../fixtures/main-scroll';
import { paintedAlpha } from '../../fixtures/painted-alpha';

const HEADERS = ['종류', '내용', '신호', '조치'];
/** 50건 미만이라 「더 보기」가 없고, 30건을 넘어 행 가상화가 켜진다 */
const ITEMS = Array.from({ length: 49 }, (_, i) =>
  createSynonymReviewItem({ id: i + 1, payload: { entityType: 'Cause', nameA: `항목${i + 1}A`, nameB: `항목${i + 1}B` } }),
);

const table = (page: Page) => page.getByTestId('review-inbox-table');
const tableBox = (page: Page) => page.locator('[data-slot="table-container"]').filter({ has: table(page) });

/**
 * 머리글 네 칸의 고정 상태를 잰다 — 고정 자리(main 안쪽 여백 바로 아래)와의 차이, 중심점이 가려졌는지,
 * 화면에 보이는 본문 행의 같은 열 칸과 왼쪽 끝이 어긋났는지.
 */
function measureHeaders(page: Page) {
  return page.evaluate(() => {
    const main = document.querySelector('main#main-content')!;
    const pinTop = main.getBoundingClientRect().top + parseFloat(getComputedStyle(main).paddingTop);
    const t = document.querySelector('[data-testid="review-inbox-table"]')!;
    const heads = Array.from(t.querySelectorAll('thead th'));
    const headBottom = t.querySelector('thead')!.getBoundingClientRect().bottom;
    // 가상화 여백 행(칸 하나)은 빼고, 머리글 아래로 보이는 첫 데이터 행
    const row = Array.from(t.querySelectorAll('tbody tr')).find(
      (tr) => tr.children.length === heads.length && tr.getBoundingClientRect().bottom > headBottom + 1,
    );
    return heads.map((th, i) => {
      const r = th.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      const cell = row?.children[i];
      return {
        name: th.textContent,
        topGap: Math.abs(r.top - pinTop),
        uncovered: hit !== null && th.contains(hit),
        leftGap: cell ? Math.abs(cell.getBoundingClientRect().left - r.left) : Number.POSITIVE_INFINITY,
      };
    });
  });
}

/** 머리글 네 칸이 고정 자리에 가림 없이, 본문 열과 맞춰 남아 있다 */
async function expectHeadersPinned(page: Page, label: string) {
  for (const name of HEADERS) await expect(page.getByRole('columnheader', { name, exact: true })).toBeVisible();
  await expect
    .poll(async () => (await measureHeaders(page)).map((h) => ({ name: h.name, pinned: h.topGap <= 1, uncovered: h.uncovered, aligned: h.leftGap <= 1 })), { message: label })
    .toEqual(HEADERS.map((name) => ({ name, pinned: true, uncovered: true, aligned: true })));
}

test.describe('AI 검수 목록 머리글 고정 (WD-1735)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/auth/me/permissions', ['dataset:read', 'dataset:write']);
    await mockApi(page, 'GET', '/api/v1/graphrag/review-items', ITEMS);
    await page.setViewportSize({ width: 1280, height: 800 });
    await gotoUntilReady(page, '/knowledge-graph/review', page.getByText('항목1A'));
  });

  test('1440·1280px 에서 목록을 중간·끝까지 내려도 머리글 네 칸이 화면에 남는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    for (const width of [1440, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      for (const top of [1500, 'bottom'] as const) {
        await scrollMainTo(page, top);
        await expectHeadersPinned(page, `${width}px, scrollTop ${top}`);
      }
    }

    // 다크의 --muted·--card 는 반투명이라, 고정 머리글 바탕이 불투명해야 뒤로 지나가는 행이 비치지 않는다
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await scrollMainTo(page, 1500);
    await expectHeadersPinned(page, '다크, scrollTop 1500');
    await expect.poll(() => paintedAlpha(table(page).locator('thead')), { message: '다크 머리글 바탕 알파' }).toBe(255);
  });

  test('맨 위에서는 머리글이 제자리에 있고 바탕 띠가 필터 탭을 가리지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await scrollMainTo(page, 0);
    const tab = page.getByRole('tab', { name: '엔티티' });
    await expect
      .poll(() => tab.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      }), { message: '탭 중심이 가려지지 않음' })
      .toBe(true);
    const thead = table(page).locator('thead');
    await expect
      .poll(async () => Math.abs((await thead.boundingBox())!.y - (await tableBox(page).boundingBox())!.y), { message: '머리글은 표 상자 맨 위' })
      .toBeLessThanOrEqual(1);

    // 스크롤한 뒤에는 머리글 위 여백으로 지나가는 행이 바탕 띠에 가려진다
    await scrollMainTo(page, 1500);
    await expect
      .poll(() => thead.evaluate((el) => Array.from(el.querySelectorAll('th')).filter((th) => {
        const r = th.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, el.getBoundingClientRect().top - 10);
        return hit === null || hit.closest('tbody') !== null;
      }).length), { message: '머리글 위 10px 에 본문이 비치는 열 수' })
      .toBe(0);
  });

  test('인쇄에서는 머리글이 고정되지 않고 바탕 띠가 앞 쪽 행을 덮지 않는다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
    // 가상화하지 않는 30건 이하 — 인쇄물에 모든 행이 나오는 목록
    await mockApi(page, 'GET', '/api/v1/graphrag/review-items', ITEMS.slice(0, 30));
    await gotoUntilReady(page, '/knowledge-graph/review', page.getByText('항목30A'));
    await page.emulateMedia({ media: 'print' });
    // Chromium 은 thead 를 쪽마다 반복하므로, 위 40px 띠가 남으면 앞 쪽 맨 아래 행이 인쇄물에서 빠진다
    await expect
      .poll(() => table(page).locator('thead').evaluate((el) => ({
        position: getComputedStyle(el).position,
        band: getComputedStyle(el, '::before').content,
        line: getComputedStyle(el.querySelector('tr')!).borderBottomWidth,
      })))
      .toEqual({ position: 'static', band: 'none', line: '1px' });
  });

  test('고대비에서도 고정 머리글 아래 선이 따라온다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.emulateMedia({ forcedColors: 'active' });
    await scrollMainTo(page, 1500);
    // 고대비에는 box-shadow 가 없고 tr 테두리는 sticky 를 따라오지 않아, thead 의 ::after 테두리로 긋는다
    await expect
      .poll(() => table(page).locator('thead').evaluate((el) => {
        const line = getComputedStyle(el, '::after');
        return { position: line.position, bottom: line.bottom, style: line.borderBottomStyle, width: line.borderBottomWidth };
      }))
      .toEqual({ position: 'absolute', bottom: '0px', style: 'solid', width: '1px' });
  });

  test('가로로 넘치는 375px 에서는 가로 스크롤을 지키고, 넓히면 다시 고정된다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await expect(tableBox(page)).toHaveAttribute('data-sticky-header', 'true');

    await page.setViewportSize({ width: 375, height: 800 });
    await expect(tableBox(page)).not.toHaveAttribute('data-sticky-header');
    await expect(page.locator('[data-slot="table-scroll-hint-right"]')).toBeVisible();
    await expect.poll(() => tableBox(page).evaluate((el) => { el.scrollLeft = 100; return el.scrollLeft; })).toBe(100);

    // 가로로 밀어 둔 채 넓혀도 다시 고정돼야 한다
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(tableBox(page)).toHaveAttribute('data-sticky-header', 'true');
    await scrollMainTo(page, 1500);
    await expectHeadersPinned(page, '375 → 1280px, scrollTop 1500');
  });

  test('Shift+Tab 으로 위로 옮겨도 초점 버튼이 머리글에 가리지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await scrollMainTo(page, 1500);
    // 머리글 바로 아래 첫 행의 「거부」에서 시작해, 위쪽 행으로 옮길 때마다 스크롤이 따라오게 한다
    await table(page).evaluate((t) => {
      // 고정된 머리글 아래 — 늘 그려 두는 화면 밖 첫 행은 고르지 않는다
      const headBottom = t.querySelector('thead')!.getBoundingClientRect().bottom;
      const button = Array.from(t.querySelectorAll<HTMLElement>('tbody button[aria-label$="거부"]')).find((b) => b.getBoundingClientRect().top >= headBottom)!;
      button.focus({ preventScroll: true });
    });
    const startTop = await mainScroller(page).evaluate((el) => el.scrollTop);

    let checked = 0;
    for (let i = 0; i < 20; i++) {
      await page.keyboard.press('Shift+Tab');
      await waitTwoFrames(page);
      const gap = await page.evaluate(() => {
        const active = document.activeElement!;
        if (!active.closest('tbody')) return null;
        const head = document.querySelector('[data-testid="review-inbox-table"] thead')!;
        return active.getBoundingClientRect().top - head.getBoundingClientRect().bottom;
      });
      if (gap === null) continue;
      checked++;
      expect(gap, `Shift+Tab ${i + 1}번째 — 초점 요소 top − 머리글 bottom`).toBeGreaterThanOrEqual(-1);
    }
    expect(checked, '표 안에서 확인한 횟수').toBe(20);
    expect(await mainScroller(page).evaluate((el) => el.scrollTop), '위로 스크롤이 따라옴').toBeLessThan(startTop);
  });
});
