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
import { dragSelect, readOpened, selectCellText, spyWindowOpen, waitForClick } from '../../fixtures/row-click';

/**
 * 분석(쿼리·차트·대시보드) 목록 행 클릭 판정 (WD-1290)
 * - 글자 선택·Shift 는 이동하지 않고, Ctrl/Cmd·가운데 클릭은 새 탭, 일반 클릭은 같은 탭 이동.
 * - 이름 링크·행 작업 버튼의 가운데 클릭은 행 동작과 겹쳐 새 탭이 두 번 열리면 안 된다.
 *
 * WD-1437: 글자 끌어 고르기·Shift 클릭 선택 유지·Ctrl/가운데 클릭이 여는 실제 새 탭은 happy-dom 이 재현하지 못해(@input) 여기 남긴다.
 * 일반 클릭 이동·이름 링크/편집 버튼의 가운데 클릭이 window.open 을 부르지 않음은 vitest(analyticsListShared.test.tsx)로 옮겼다.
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
  test.describe(`${c.title} 목록 행 클릭 (WD-1290)`, { tag: '@input' }, () => {
    /** 목록을 열고 검색어를 넣어 결과가 걸린 상태로 만든다(검색어는 로컬 상태라 이동하면 사라진다). */
    async function openWithSearch(page: Page) {
      await c.setupList(page);
      await c.setupDetail(page);
      await spyWindowOpen(page);
      await page.goto(c.listUrl);
      await expect(page.getByRole('row').nth(1)).toBeVisible();
      const search = page.getByRole('textbox', { name: c.placeholder });
      // 검색 debounce(300ms) 뒤 검색어를 실은 목록 응답이 온 것을 조건으로 기다린다(고정 대기 대신) — 그 뒤에도 목록이 걸려 있어야 한다
      const searched = page.waitForResponse((r) => {
        const url = new URL(r.url());
        return url.pathname === `/api/v1${c.listUrl}` && url.searchParams.get('search') === c.term;
      });
      await search.fill(c.term);
      await searched;
      await expect(page.getByRole('row').nth(1)).toBeVisible();
      return {
        search,
        cell: page.getByRole('row').nth(1).getByRole('cell').nth(c.cellIndex),
      };
    }

    test('칸 글자를 끌어 고르면 이동하지 않고 선택이 남는다 (WD-1290)', async ({ authenticatedPage: page }) => {
      const { search, cell } = await openWithSearch(page);
      const historyBefore = await page.evaluate(() => window.history.length);
      await dragSelect(page, cell);
      await waitForClick(page);
      await expect(page).toHaveURL(c.listUrl);
      expect(await page.evaluate(() => window.history.length)).toBe(historyBefore);
      await expect(search).toHaveValue(c.term);
      expect(await page.evaluate(() => window.getSelection()?.toString().trim())).not.toBe('');
    });

    test('글자를 골라 둔 채 Shift 클릭하면 이동도 새 탭도 없다 (WD-1290)', async ({ authenticatedPage: page }) => {
      const { search, cell } = await openWithSearch(page);
      const historyBefore = await page.evaluate(() => window.history.length);
      await selectCellText(cell);
      await cell.click({ modifiers: ['Shift'] });
      await waitForClick(page);
      expect(await readOpened(page)).toEqual([]);
      await expect(page).toHaveURL(c.listUrl);
      expect(await page.evaluate(() => window.history.length)).toBe(historyBefore);
      await expect(search).toHaveValue(c.term);
    });

    test('Ctrl 클릭은 새 탭에서 상세를 열고 지금 탭은 목록에 남는다 (WD-1290)', async ({ authenticatedPage: page }) => {
      const { search, cell } = await openWithSearch(page);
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
      const { search, cell } = await openWithSearch(page);
      const popupPromise = page.context().waitForEvent('page', { timeout: 5_000 });
      await cell.click({ button: 'middle' });
      const popup = await popupPromise;
      // 원래 탭 단언 전에 팝업을 닫아 교차 탭 영향을 없앤다.
      await popup.close();
      expect(await readOpened(page)).toEqual([[c.detailUrl, '_blank', 'noopener']]);
      await expect(page).toHaveURL(c.listUrl);
      await expect(search).toHaveValue(c.term);
    });

    // 리눅스는 가운데 버튼을 뗄 때 고른 글자를 포커스된 입력에 붙인다. 고른 글자는 시험이 스스로 만들어 앞 시험에 기대지 않는다.
    test('고른 글자가 있어도 가운데 클릭이 검색칸에 붙이지 않는다 (WD-1728)', async ({ authenticatedPage: page }) => {
      const { search, cell } = await openWithSearch(page);
      await dragSelect(page, cell);
      await waitForClick(page);
      // 고른 글자가 없으면 붙을 것도 없어 거짓 통과한다 — 실제로 골라졌는지 먼저 본다
      expect(await page.evaluate(() => window.getSelection()?.toString().trim())).not.toBe('');
      await search.focus();
      const popupPromise = page.context().waitForEvent('page', { timeout: 5_000 });
      await cell.click({ button: 'middle' });
      const popup = await popupPromise;
      await popup.close();
      expect(await readOpened(page)).toEqual([[c.detailUrl, '_blank', 'noopener']]);
      await expect(page).toHaveURL(c.listUrl);
      await expect(search).toHaveValue(c.term);
      await expect(search).toBeFocused();
    });
  });
}
