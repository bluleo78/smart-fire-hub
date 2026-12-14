import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions, setupDatasetDetailMocks, setupDatasetMocks } from '../../fixtures/dataset.fixture';
import { dragSelect, readOpened, selectCellText, spyWindowOpen } from '../../fixtures/row-click';

/**
 * 데이터셋 목록 행 클릭 판정 (WD-1290)
 * - 글자 선택·Shift 는 이동하지 않고, Ctrl/Cmd·가운데 클릭은 새 탭, 일반 클릭은 같은 탭 이동.
 *
 * Ctrl·가운데·일반 클릭과 링크·즐겨찾기 칸의 가운데 클릭은 vitest 로 옮겼다(DatasetListPage.more.test.tsx).
 * 여기에는 실제 글자 선택이 필요한 것만 남는다 — happy-dom 은 끌어서 고른 글자(window.getSelection)를 만들지 못한다(@input).
 */
const LIST_URL = '/data/datasets?q=데이터셋&status=CERTIFIED';

/**
 * 일정 시간 동안 주소와 window.open 호출을 기록해 돌려준다 — 「이동도 새 탭도 없다」를 늦게 오는 이동까지 보고 단언하기 위한 창.
 * expect.poll 안에서 던지면 삼켜지므로 기록만 하고 단언은 호출한 쪽이 한다.
 */
async function watchNavigation(page: Page, ms = 300) {
  const urls: string[] = [];
  const opened: unknown[][] = [];
  const start = Date.now();
  await expect
    .poll(
      async () => {
        urls.push(page.url());
        opened.push(...(await readOpened(page)));
        return Date.now() - start;
      },
      { intervals: [50], timeout: ms + 5_000 },
    )
    .toBeGreaterThanOrEqual(ms);
  return { urls, opened };
}

test.describe('데이터셋 목록 행 클릭 (WD-1290)', { tag: '@input' }, () => {
  test('칸 글자를 끌어 고르면 이동하지 않고 선택이 남는다 (WD-1290)', async ({ authenticatedPage: page }) => {
    await grantDatasetPermissions(page);
    await setupDatasetMocks(page);
    await setupDatasetDetailMocks(page, 1);
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    await expect(page.getByRole('row').nth(1)).toBeVisible();
    const cellEl = page.getByRole('row').nth(1).getByRole('cell').nth(5);
    await dragSelect(page, cellEl);
    // 이동이 있다면 비동기로 일어나므로 창을 두고 기록한 주소를 본다(즉시 단언은 이동 전이라 항상 통과한다).
    const watched = await watchNavigation(page);
    expect(watched.urls.every((u) => decodeURI(u).endsWith(LIST_URL))).toBe(true);
    await expect(page).toHaveURL(LIST_URL);
    await expect(page.getByRole('searchbox').or(page.getByRole('textbox')).first()).toHaveValue('데이터셋');
    expect(await page.evaluate(() => window.getSelection()?.toString().trim())).not.toBe('');
  });

  test('끌어 고른 글자를 다시 한 번 클릭하면 상세로 이동한다 (WD-1290 리뷰)', async ({ authenticatedPage: page }) => {
    // 판정은 클릭 순간의 문서 선택을 본다 — 고른 글자 위를 끌지 않고 누르면 브라우저가 그 선택을 풀어야 이동한다.
    // 선택이 클릭 때까지 남아 행이 멈춘 것처럼 보이는 회귀를 막는다(코드 리뷰 지적).
    await grantDatasetPermissions(page);
    await setupDatasetMocks(page);
    await setupDatasetDetailMocks(page, 1);
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    await expect(page.getByRole('row').nth(1)).toBeVisible();
    const cellEl = page.getByRole('row').nth(1).getByRole('cell').nth(5);
    await dragSelect(page, cellEl);
    expect(await page.evaluate(() => window.getSelection()?.toString().trim())).not.toBe('');
    await cellEl.click();
    await expect(page).toHaveURL('/data/datasets/1');
  });

  test('글자를 골라 둔 채 Shift 클릭하면 이동도 새 탭도 없다 (WD-1290)', async ({ authenticatedPage: page }) => {
    await grantDatasetPermissions(page);
    await setupDatasetMocks(page);
    await setupDatasetDetailMocks(page, 1);
    await spyWindowOpen(page);
    await page.goto(LIST_URL);
    await expect(page.getByRole('row').nth(1)).toBeVisible();
    const cellEl = page.getByRole('row').nth(1).getByRole('cell').nth(5);
    await selectCellText(cellEl);
    await cellEl.click({ modifiers: ['Shift'] });
    const watched = await watchNavigation(page);
    expect(watched.opened).toEqual([]);
    expect(watched.urls.every((u) => decodeURI(u).endsWith(LIST_URL))).toBe(true);
    await expect(page).toHaveURL(LIST_URL);
  });
});
