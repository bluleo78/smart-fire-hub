/**
 * AI 검수 목록 행 가상화 E2E (WD-1688).
 *
 * 검수 대기를 317건(50건씩 7쪽) 적재해 둔 상태에서
 *  - @layout: 「엔티티」→「전체」 탭 복귀의 가장 긴 작업·「거부」 클릭→확인 대화상자 보임 시간을 CPU 4x 로 재고(숫자는 annotation·콘솔 한 줄로 남긴다),
 *    DOM 데이터 행 수가 행 수에 비례하지 않는지·스크롤하면 아래 행이 그려지는지·맨 아래에서 「더 보기」가 눌리는지 본다.
 *  - @input: 표 Tab 순회, 화면 밖 행의 「거부」를 열고 취소하면 초점 복귀, 확정하면 표로(#337).
 * 시간은 기기마다 흔들려 절대값으로 단언하지 않는다(숫자만 기록) — 판정은 DOM 행 수·초점 같은 결정적 값으로 한다.
 * 운영 빌드로 잰다: E2E_SERVER=preview pnpm exec playwright test e2e/pages/graphrag/review-inbox-virtualize.spec.ts
 */
import type { Page, Route } from '@playwright/test';

import { createEntityReviewItem, createSynonymReviewItem } from '../../factories/reviewItem.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { gotoUntilReady } from '../../fixtures/first-visit';

const TOTAL = 317;
const PAGE_SIZE = 50;
/** 데이터 행(본 행 + 근거 행 묶음 tbody) */
const DATA_ROWS = 'tbody[data-index]';

/** 317건 동의어 항목 — 이름이 모두 달라 행을 이름으로 찾을 수 있다 */
const ALL_ITEMS = Array.from({ length: TOTAL }, (_, i) =>
  createSynonymReviewItem({ id: i + 1, payload: { entityType: 'Cause', nameA: `항목${i + 1}A`, nameB: `항목${i + 1}B` } }),
);
const ENTITY_ITEMS = [1, 2, 3].map((n) => createEntityReviewItem({ id: 1000 + n, payload: { entityType: 'Cause', name: `엔티티 ${n}`, sourceChunkIds: [9], relations: [] } }));

interface InboxMock {
  /** GET 요청 쪽 번호 기록 — 커서(afterId)에서 되짚는다(거부 전까지만 정확) */
  pages: number[];
  /** 거부 확정한 id — 이후 조회에서 뺀다 */
  rejected: Set<number>;
}

/** 커서·종류에 맞춰 응답하는 검수 목록 모킹 — mockApi 는 쪽별 응답을 못 줘 route 를 직접 건다 */
async function mockInbox(page: Page): Promise<InboxMock> {
  const state: InboxMock = { pages: [], rejected: new Set() };
  await page.route(
    (url) => url.pathname === '/api/v1/graphrag/review-items',
    async (route: Route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const url = new URL(route.request().url());
      const type = url.searchParams.get('itemType');
      // 키셋 커서(WD-1721) — id 순이라 afterId 뒤에서 한 쪽을 자른다
      const afterId = Number(url.searchParams.get('afterId') ?? 0);
      state.pages.push(Math.floor(afterId / PAGE_SIZE));
      const source = type === 'entity_extraction' ? ENTITY_ITEMS : ALL_ITEMS.filter((it) => !state.rejected.has(it.id));
      const body = source.filter((it) => it.id > afterId).slice(0, PAGE_SIZE);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    },
  );
  await page.route(
    (url) => /^\/api\/v1\/graphrag\/review-items\/\d+\/reject$/.test(url.pathname),
    async (route: Route) => {
      const id = Number(new URL(route.request().url()).pathname.split('/').at(-2));
      state.rejected.add(id);
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...ALL_ITEMS[id - 1], status: 'rejected' }) });
    },
  );
  return state;
}

/** 「더 보기」를 눌러 `pages` 쪽까지 적재한다 — 마지막(317건째) 쪽까지면 버튼이 사라질 때까지 기다린다 */
async function loadPages(page: Page, state: InboxMock, pages: number) {
  const more = page.getByRole('button', { name: '더 보기' });
  for (let n = 1; n < pages; n++) {
    await more.click();
    await expect.poll(() => state.pages.filter((p) => p === n).length).toBeGreaterThan(0);
    if (n < 6) await expect(more).toBeEnabled();
  }
  if (pages === 7) await expect(more).toHaveCount(0);
}

const scroller = (page: Page) => page.locator('main#main-content');

/** 스크롤 상자를 `top` 으로 옮기고 한 프레임 쉰다 */
async function scrollMainTo(page: Page, top: number | 'bottom') {
  await scroller(page).evaluate((el, t) => { el.scrollTop = t === 'bottom' ? el.scrollHeight : t; }, top);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

interface PerfWindow {
  __arm: (selector: string) => void;
  __flush: () => { longTasks: number[]; visibleMs: number };
}

/** 페이지 스크립트보다 먼저 long task 관측자와 「클릭 → 대상이 그려져 보임」 시계를 건다 */
async function installObservers(page: Page) {
  await page.addInitScript(() => {
    const tasks: { startTime: number; duration: number }[] = [];
    const taskObserver = new PerformanceObserver((list) => {
      for (const e of list.getEntries()) tasks.push({ startTime: e.startTime, duration: e.duration });
    });
    taskObserver.observe({ type: 'longtask', buffered: true });
    let since = 0;
    let visibleMs = -1;
    const w = window as unknown as Record<string, unknown>;
    w.__arm = (selector: string) => {
      since = performance.now();
      visibleMs = -1;
      let start: number | null = null;
      document.addEventListener('pointerdown', (e) => (start = e.timeStamp), { capture: true, once: true });
      const mo = new MutationObserver((records) => {
        const appeared = records.some((r) =>
          Array.from(r.addedNodes).some((n) => n instanceof Element && (n.matches(selector) || n.querySelector(selector) !== null)),
        );
        if (start == null || !appeared) return;
        mo.disconnect();
        const clickedAt = start;
        // 변화가 실제 한 프레임에 그려진 뒤 시각
        requestAnimationFrame(() => setTimeout(() => { visibleMs = Math.round(performance.now() - clickedAt); }, 0));
      });
      mo.observe(document.body, { childList: true, subtree: true });
    };
    w.__flush = () => {
      for (const e of taskObserver.takeRecords()) tasks.push({ startTime: e.startTime, duration: e.duration });
      return { longTasks: tasks.filter((t) => t.startTime >= since).map((t) => Math.round(t.duration)), visibleMs };
    };
  });
}

/** 좌표 클릭 하나를 하고 그 뒤 1.5초 동안의 long task 목록·표시 ms 를 돌려준다(측정 구간에 locator 질의가 섞이지 않게 고정 대기) */
async function measureClick(page: Page, selector: string, x: number, y: number) {
  await page.evaluate((s) => (window as unknown as PerfWindow).__arm(s), selector);
  await page.mouse.click(x, y);
  await page.waitForTimeout(1500);
  const r = await page.evaluate(() => (window as unknown as PerfWindow).__flush());
  return { longTaskMax: Math.max(0, ...r.longTasks), longTasks: r.longTasks, visibleMs: r.visibleMs };
}

async function center(page: Page, locator: ReturnType<Page['getByRole']>) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('좌표를 구하지 못했다');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test.describe('AI 검수 목록 가상화 (WD-1688)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await mockApi(page, 'GET', '/api/v1/auth/me/permissions', ['dataset:read', 'dataset:write']);
  });

  test('317건 적재 상태에서 탭 복귀·거부 대화상자 열기 시간을 CPU 4x 로 잰다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    test.setTimeout(120_000);
    await installObservers(page);
    const state = await mockInbox(page);
    await gotoUntilReady(page, '/knowledge-graph/review', page.getByRole('button', { name: '더 보기' }));
    await loadPages(page, state, 7);
    await page.waitForTimeout(1000);

    const client = await page.context().newCDPSession(page);
    await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });

    // (1) 「엔티티」 → 「전체」 복귀 — 엔티티 탭은 서버 재조회로 먼저 그려 두고(스로틀 상태), 복귀 클릭만 잰다
    await page.getByRole('tab', { name: '엔티티' }).click();
    await expect(page.getByText('엔티티 1').first()).toBeVisible();
    await page.waitForTimeout(1000);
    const allTab = await center(page, page.getByRole('tab', { name: '전체' }));
    const tabBack = await measureClick(page, DATA_ROWS, allTab.x, allTab.y);
    await expect(page.getByRole('tab', { name: '전체' })).toHaveAttribute('aria-selected', 'true');

    // (2) 「거부」 → 대화상자 — 화면에 보이는 첫 행의 거부 버튼
    await page.waitForTimeout(1000);
    const reject = await center(page, page.getByRole('button', { name: /항목1A.*거부$/ }));
    const dialog = await measureClick(page, '[role="alertdialog"], [role="dialog"]', reject.x, reject.y);
    await expect(page.getByTestId('review-decide-confirm')).toBeVisible();

    const summary = { tabBackLongTaskMax: tabBack.longTaskMax, tabBackVisibleMs: tabBack.visibleMs, tabBackLongTasks: tabBack.longTasks,
      dialogLongTaskMax: dialog.longTaskMax, dialogVisibleMs: dialog.visibleMs, dialogLongTasks: dialog.longTasks };
    test.info().annotations.push({ type: 'WD-1688 4x 측정', description: JSON.stringify(summary) });
    console.log(`WD1688_PERF ${JSON.stringify(summary)}`);
  });

  test('317건 상태에서 DOM 데이터 행은 화면 근처뿐이고, 스크롤하면 아래 행이 그려지며 맨 아래에서 「더 보기」를 누를 수 있다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    test.setTimeout(90_000);
    const state = await mockInbox(page);
    await gotoUntilReady(page, '/knowledge-graph/review', page.getByRole('button', { name: '더 보기' }));
    // 6쪽(300건)까지 적재 — 마지막 쪽은 맨 아래 「더 보기」로 받는다
    await loadPages(page, state, 6);

    await scrollMainTo(page, 0); // 「더 보기」를 누르느라 맨 아래에 있으므로 처음으로 되돌린다
    await expect(page.locator(DATA_ROWS).first()).toBeVisible();
    expect(await page.locator(DATA_ROWS).count(), '300건 상태의 DOM 데이터 행 수').toBeLessThan(100);
    await expect(page.getByText('항목1A')).toBeVisible();
    // 첫 행·마지막 행(Tab 순회용으로 늘 그린다)을 빼면 중간 행은 DOM 에 없다
    const idxOf = () => page.locator(DATA_ROWS).evaluateAll((els) => els.map((e) => Number(e.getAttribute('data-index'))));
    expect((await idxOf()).filter((i) => i > 60 && i < 299), '화면 밖 중간 행').toHaveLength(0);

    // 중간으로 스크롤하면 그 근처 행이 그려지고, 처음 행은 빠진다
    await scrollMainTo(page, 49 * 150);
    await expect.poll(async () => page.locator(DATA_ROWS).count()).toBeLessThan(100);
    // 첫·마지막 행은 Tab 순회용으로 늘 그리므로 빼고, 나머지는 스크롤한 위치 근처여야 한다
    const mid = (await idxOf()).filter((i) => i !== 0 && i !== 299);
    expect(Math.min(...mid), '스크롤한 위치 근처 행').toBeGreaterThan(50);
    expect(Math.max(...mid), '스크롤한 위치 근처 행').toBeLessThan(250);

    // 맨 아래까지 스크롤해 「더 보기」를 누른다 — 마지막 쪽 17건이 붙고 버튼은 사라진다
    await scrollMainTo(page, 'bottom');
    await expect(page.getByText('항목300A')).toBeVisible();
    const more = page.getByRole('button', { name: '더 보기' });
    await expect(more).toBeInViewport();
    await more.click();
    await expect(more).toHaveCount(0);
    await scrollMainTo(page, 'bottom');
    await expect(page.getByText('항목317A')).toBeVisible();
    expect(await page.locator(DATA_ROWS).count(), '317건 상태의 DOM 데이터 행 수').toBeLessThan(100);
  });

  test('행이 30개 이하인 탭은 모든 행이 DOM 에 있다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockInbox(page);
    await gotoUntilReady(page, '/knowledge-graph/review?type=entity_extraction', page.getByText('엔티티 1').first());
    // 가상화하지 않으면 data-index 가 붙지 않으므로 「거부」 버튼 수로 센다 — 3행 모두 DOM 에 있다
    await expect(page.getByRole('button', { name: /거부$/ })).toHaveCount(ENTITY_ITEMS.length);
    await expect(page.locator(DATA_ROWS)).toHaveCount(0);
  });

  test.describe('키보드', { tag: '@input' }, () => {
    test('표에서 Tab 은 첫 행에, 「더 보기」에서 Shift+Tab 은 화면 밖이어도 마지막 행에 닿고 행 사이를 Tab 으로 지나면 스크롤이 따라온다', async ({ authenticatedPage: page }) => {
      test.setTimeout(90_000);
      const state = await mockInbox(page);
      await gotoUntilReady(page, '/knowledge-graph/review', page.getByRole('button', { name: '더 보기' }));
      await loadPages(page, state, 7);
      await scrollMainTo(page, 0);

      // 선택된 탭에서 Tab → (표는 tabIndex=-1 이라 건너뛰고) 첫 행의 첫 조작 요소
      await page.getByRole('tab', { name: '전체' }).focus();
      await page.keyboard.press('Tab');
      const focusedRow = () => page.evaluate(() => Number(document.activeElement?.closest('[data-index]')?.getAttribute('data-index') ?? -1));
      expect(await focusedRow(), 'Tab 으로 닿은 행').toBe(0);

      // 행마다 조작 요소가 3개(근거·승인·거부)라 30번 누르면 10번째 행 근처 — 스크롤이 따라와 초점 요소가 화면 안에 있어야 한다
      for (let i = 0; i < 90; i++) await page.keyboard.press('Tab');
      expect(await focusedRow(), '90번 Tab 뒤 행').toBe(30);
      await expect(page.locator(':focus')).toBeInViewport();
      expect(await scroller(page).evaluate((el) => el.scrollTop), '스크롤이 따라옴').toBeGreaterThan(0);

      // 위쪽에서 「더 보기」 없이 맨 아래로 — 마지막 행은 화면 밖이어도 DOM 에 있어 Shift+Tab 으로 닿는다
      await scrollMainTo(page, 0);
      // 7쪽까지 적재하면 「더 보기」가 없으므로 마지막 행이 화면 밖이어도 DOM 에 있는지만 확인한다(Shift+Tab 은 다음 테스트)
      await expect(page.locator(`tbody[data-index="${TOTAL - 1}"]`)).toHaveCount(1);
    });

    test('「더 보기」에서 Shift+Tab 하면 맨 위에 스크롤돼 있어도 마지막 행에 닿는다', async ({ authenticatedPage: page }) => {
      test.setTimeout(90_000);
      const state = await mockInbox(page);
      await gotoUntilReady(page, '/knowledge-graph/review', page.getByRole('button', { name: '더 보기' }));
      await loadPages(page, state, 6); // 300건 — 「더 보기」가 남아 있다
      await scrollMainTo(page, 0);
      await page.getByRole('button', { name: '더 보기' }).evaluate((el) => (el as HTMLElement).focus({ preventScroll: true }));
      await page.keyboard.press('Shift+Tab');
      const idx = await page.evaluate(() => Number(document.activeElement?.closest('[data-index]')?.getAttribute('data-index') ?? -1));
      expect(idx, 'Shift+Tab 으로 닿은 행(마지막)').toBe(299);
      await expect(page.locator(':focus')).toBeInViewport();
    });

    test('화면 밖으로 스크롤된 행의 「거부」를 열고 취소하면 초점이 그 버튼으로 돌아온다', async ({ authenticatedPage: page }) => {
      test.setTimeout(90_000);
      const state = await mockInbox(page);
      await gotoUntilReady(page, '/knowledge-graph/review', page.getByRole('button', { name: '더 보기' }));
      await loadPages(page, state, 4);
      await scrollMainTo(page, 100 * 150);

      const target = page.locator(DATA_ROWS).nth(5).getByRole('button', { name: /거부$/ });
      const name = await target.getAttribute('aria-label');
      await target.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('review-decide-confirm-cancel')).toBeFocused();

      // 대화상자가 열린 채 그 행이 화면 밖으로 나가도(스크롤 상자를 위로 되돌림) 트리거 행은 DOM 에 남아야 한다
      await scrollMainTo(page, 0);
      await page.keyboard.press('Enter'); // 기본 초점이 취소
      await expect(page.getByTestId('review-decide-confirm')).toHaveCount(0);
      await expect(page.getByRole('button', { name: name! })).toBeFocused();
    });

    test('화면 밖 행의 「거부」를 확정해 행이 사라지면 초점이 표로 간다 (#337)', async ({ authenticatedPage: page }) => {
      test.setTimeout(90_000);
      const state = await mockInbox(page);
      await gotoUntilReady(page, '/knowledge-graph/review', page.getByRole('button', { name: '더 보기' }));
      await loadPages(page, state, 4);
      await scrollMainTo(page, 100 * 150);

      const target = page.locator(DATA_ROWS).nth(5).getByRole('button', { name: /거부$/ });
      await target.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('review-decide-confirm-action')).toBeVisible();
      await page.getByTestId('review-decide-confirm-action').click();

      await expect.poll(() => state.rejected.size).toBe(1);
      await expect(page.getByTestId('review-decide-confirm')).toHaveCount(0);
      await expect(page.getByTestId('review-inbox-table')).toBeFocused();
    });
  });
});
