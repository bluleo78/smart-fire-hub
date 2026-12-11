import type { Page } from '@playwright/test';

import {
  setupChartBuilderMocks,
  setupChartListMocks,
  setupDashboardEditorMocks,
  setupDashboardListMocks,
  setupQueryEditorMocks,
  setupQueryListMocks,
} from '../../fixtures/analytics.fixture';
import { expect, test } from '../../fixtures/auth.fixture';
import { dragSelect, readOpened, selectCellText, spyWindowOpen } from '../../fixtures/row-click';

/**
 * 분석(쿼리·차트·대시보드) 목록 행 클릭 판정 (WD-1290)
 * - 글자 선택·Shift 는 이동하지 않고, Ctrl/Cmd·가운데 클릭은 새 탭, 일반 클릭은 같은 탭 이동.
 * - 이름 링크·행 작업 버튼의 가운데 클릭은 행 동작과 겹쳐 새 탭이 두 번 열리면 안 된다.
 */

interface ListCase {
  title: string;
  listUrl: string;
  detailUrl: string;
  placeholder: string;
  /** 검색창에 넣을 첫 행 이름 일부 */
  term: string;
  /** 글자 칸(수정일) 의 열 번호 — 이름·작업 버튼 칸이 아닌 칸 */
  cellIndex: number;
  setupList: (page: Page) => Promise<void>;
  setupDetail: (page: Page) => Promise<void>;
}

const cases: ListCase[] = [
  {
    title: '쿼리',
    listUrl: '/analytics/queries',
    detailUrl: '/analytics/queries/1',
    placeholder: '쿼리 검색...',
    term: '저장 쿼리',
    cellIndex: 4,
    setupList: async (page) => setupQueryListMocks(page),
    setupDetail: async (page) => setupQueryEditorMocks(page, 1),
  },
  {
    title: '차트',
    listUrl: '/analytics/charts',
    detailUrl: '/analytics/charts/1',
    placeholder: '차트 검색...',
    term: '테스트 차트',
    cellIndex: 3,
    setupList: async (page) => setupChartListMocks(page),
    setupDetail: async (page) => setupChartBuilderMocks(page, 1),
  },
  {
    title: '대시보드',
    listUrl: '/analytics/dashboards',
    detailUrl: '/analytics/dashboards/1',
    placeholder: '대시보드 검색...',
    term: '테스트 대시보드',
    cellIndex: 3,
    setupList: async (page) => setupDashboardListMocks(page),
    setupDetail: async (page) => setupDashboardEditorMocks(page, 1),
  },
];

for (const c of cases) {
  test.describe(`${c.title} 목록 행 클릭 (WD-1290)`, () => {
    /** 목록을 열고 검색어를 넣어 결과가 걸린 상태로 만든다(검색어는 로컬 상태라 이동하면 사라진다). */
    async function openWithSearch(page: Page, withDetail: boolean) {
      await c.setupList(page);
      if (withDetail) await c.setupDetail(page);
      await spyWindowOpen(page);
      await page.goto(c.listUrl);
      await expect(page.getByRole('row').nth(1)).toBeVisible();
      const search = page.getByRole('textbox', { name: c.placeholder });
      await search.fill(c.term);
      // 검색 debounce(300ms) 가 지나도 목록이 그대로 걸려 있는지 본다
      await page.waitForTimeout(500);
      await expect(page.getByRole('row').nth(1)).toBeVisible();
      return {
        search,
        cell: page.getByRole('row').nth(1).getByRole('cell').nth(c.cellIndex),
      };
    }

    test('칸 글자를 끌어 고르면 이동하지 않고 선택이 남는다 (WD-1290)', async ({ authenticatedPage: page }) => {
      const { search, cell } = await openWithSearch(page, true);
      const historyBefore = await page.evaluate(() => window.history.length);
      await dragSelect(page, cell);
      await page.waitForTimeout(300);
      await expect(page).toHaveURL(c.listUrl);
      expect(await page.evaluate(() => window.history.length)).toBe(historyBefore);
      await expect(search).toHaveValue(c.term);
      expect(await page.evaluate(() => window.getSelection()?.toString().trim())).not.toBe('');
    });

    test('글자를 골라 둔 채 Shift 클릭하면 이동도 새 탭도 없다 (WD-1290)', async ({ authenticatedPage: page }) => {
      const { search, cell } = await openWithSearch(page, true);
      const historyBefore = await page.evaluate(() => window.history.length);
      await selectCellText(cell);
      await cell.click({ modifiers: ['Shift'] });
      await page.waitForTimeout(300);
      expect(await readOpened(page)).toEqual([]);
      await expect(page).toHaveURL(c.listUrl);
      expect(await page.evaluate(() => window.history.length)).toBe(historyBefore);
      await expect(search).toHaveValue(c.term);
    });

    test('Ctrl 클릭은 새 탭에서 상세를 열고 지금 탭은 목록에 남는다 (WD-1290)', async ({ authenticatedPage: page }) => {
      const { search, cell } = await openWithSearch(page, true);
      const popupPromise = page.context().waitForEvent('page', { timeout: 5_000 });
      await cell.click({ modifiers: ['ControlOrMeta'] });
      const popup = await popupPromise;
      // 원래 탭 단언 전에 팝업을 닫아 교차 탭 영향을 없앤다.
      await popup.close();
      expect(await readOpened(page)).toEqual([[c.detailUrl, '_blank', 'noopener']]);
      await expect(page).toHaveURL(c.listUrl);
      await expect(search).toHaveValue(c.term);
    });

    test('가운데 클릭은 새 탭에서 상세를 열고 지금 탭은 목록에 남는다 (WD-1290)', async ({ authenticatedPage: page }) => {
      const { search, cell } = await openWithSearch(page, true);
      const popupPromise = page.context().waitForEvent('page', { timeout: 5_000 });
      await cell.click({ button: 'middle' });
      const popup = await popupPromise;
      // 원래 탭 단언 전에 팝업을 닫아 교차 탭 영향을 없앤다.
      await popup.close();
      expect(await readOpened(page)).toEqual([[c.detailUrl, '_blank', 'noopener']]);
      await expect(page).toHaveURL(c.listUrl);
      await expect(search).toHaveValue(c.term);
    });

    test('글자를 고르지 않은 일반 클릭은 같은 탭에서 상세로 이동한다 (WD-1290)', async ({ authenticatedPage: page }) => {
      const { cell } = await openWithSearch(page, true);
      await cell.click();
      await expect(page).toHaveURL(c.detailUrl);
    });

    test('이름 링크 가운데 클릭은 window.open 을 부르지 않는다 (WD-1290)', async ({ authenticatedPage: page }) => {
      // 링크 가운데 클릭은 브라우저가 새 탭을 여는 기본 동작인데, 그 탭은 모킹이 없어 401 로 로그아웃을 일으켜 원래 탭 URL 판정을 흐린다.
      // 기본 동작만 막고(앱 핸들러엔 영향 없음) 앱 코드가 window.open 을 부르는지만 본다.
      await page.addInitScript(() => window.addEventListener('auxclick', (e) => e.preventDefault(), true));
      await openWithSearch(page, false);
      await page.getByRole('row').nth(1).getByRole('link').first().click({ button: 'middle' });
      await page.waitForTimeout(300);
      expect(await readOpened(page)).toEqual([]);
      await expect(page).toHaveURL(c.listUrl);
    });

    test('편집 버튼 가운데 클릭은 새 탭을 열지 않는다 (WD-1290)', async ({ authenticatedPage: page }) => {
      await openWithSearch(page, false);
      await page.getByRole('row').nth(1).getByRole('button', { name: '편집' }).click({ button: 'middle' });
      await page.waitForTimeout(300);
      expect(await readOpened(page)).toEqual([]);
      await expect(page).toHaveURL(c.listUrl);
    });
  });
}
