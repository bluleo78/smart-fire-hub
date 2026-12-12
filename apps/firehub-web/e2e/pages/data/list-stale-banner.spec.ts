import type { Page } from '@playwright/test';

import { createCategories, createCategory, createDataset } from '../../factories/dataset.factory';
import { createPageResponse } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { grantDatasetPermissions } from '../../fixtures/dataset.fixture';
import { expectTableErrorAlert } from '../../fixtures/table-error-alert';

/**
 * WD-1393: 행이 보이는 채 목록 재조회가 실패하면 「낡은 목록」 배너를 띄운다.
 * 카테고리 화면에서 새 카테고리를 만들면 목록이 무효화돼 재조회되므로, 그 재조회 GET 만 실패시켜 상황을 만든다.
 */
const BANNER_TEXT = '목록을 새로 불러오지 못했습니다.';

/** 목록 GET 의 응답 모드 — 테스트 중간에 바꿔 「다시 시도」 결과를 조절한다 */
type Mode = 'ok' | 500 | 403;

/** 카테고리 GET·POST 를 모킹하고 모드를 바꾸는 함수를 돌려준다. 자동 재시도(react-query retry)까지 같은 모드를 따른다. */
async function mockCategories(page: Page, { firstEmpty = false }: { firstEmpty?: boolean } = {}) {
  let mode: Mode = 'ok';
  // 목록 GET 호출 횟수 — 「다시 시도」가 실제 재조회를 일으켰는지 증명하는 데 쓴다
  let getCount = 0;
  await page.route(
    (url) => url.pathname === '/api/v1/dataset-categories',
    (route) => {
      const method = route.request().method();
      if (method === 'POST') {
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createCategory({ id: 99, name: '신규' })) });
      }
      getCount += 1;
      if (mode === 'ok') {
        // firstEmpty 면 목록을 빈 배열로 준다 — 캐시된 [] 위 재조회 실패 상황용
        const body = firstEmpty ? [] : createCategories();
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      }
      return route.fulfill({ status: mode, contentType: 'application/json', body: JSON.stringify({ message: '실패' }) });
    },
  );
  return {
    setMode: (m: Mode) => {
      mode = m;
    },
    getCount: () => getCount,
  };
}

/** 목록을 연 뒤 모드를 바꾸고 새 카테고리를 만들어 재조회를 일으킨다 */
async function triggerRefetch(page: Page, mode: Mode, setMode: (m: Mode) => void) {
  await page.goto('/data/categories');
  await expect(page.getByRole('cell', { name: '소방 데이터', exact: true })).toBeVisible();
  setMode(mode);
  await createCategoryViaDialog(page);
}

/** 새 카테고리를 만들어 목록 무효화(재조회)를 일으킨다 */
async function createCategoryViaDialog(page: Page) {
  await page.getByRole('button', { name: '새 카테고리', exact: true }).click();
  await page.getByLabel('이름').fill('신규');
  await page.getByRole('button', { name: '만들기' }).click();
}

/** 화면에 기다릴 신호가 없는 부정 단언 전에 — 응답이 렌더에 반영되도록 프레임을 두 번 넘긴다 */
async function settleRender(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

/** 낡은 목록 배너 — 기본은 재조회 실패 문구, 403 은 권한 안내 문구로 찾는다 */
const banner = (page: Page, text = BANNER_TEXT) => page.getByRole('status').filter({ hasText: text });

test.beforeEach(async ({ authenticatedPage: page }) => {
  await grantDatasetPermissions(page);
});

test.describe('낡은 목록 배너 (WD-1393)', () => {
  test('배너가 보이고 행은 남는다', async ({ authenticatedPage: page }) => {
    const { setMode } = await mockCategories(page);
    await triggerRefetch(page, 500, setMode);

    await expect(banner(page)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('cell', { name: '소방 데이터', exact: true })).toBeVisible();
  });

  test('다시 시도 성공 시 배너가 사라지고 초점이 표로 간다', async ({ authenticatedPage: page }) => {
    const { setMode } = await mockCategories(page);
    await triggerRefetch(page, 500, setMode);
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });

    setMode('ok');
    const retry = banner(page).getByRole('button', { name: '다시 시도' });
    await retry.focus();
    await page.keyboard.press('Enter');

    await expect(banner(page)).toHaveCount(0, { timeout: 10_000 });
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('TABLE');
  });

  test('다시 실패하면 배너와 버튼 초점이 유지된다', async ({ authenticatedPage: page }) => {
    const { setMode, getCount } = await mockCategories(page);
    await triggerRefetch(page, 500, setMode);
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });

    const retry = banner(page).getByRole('button', { name: '다시 시도' });
    await retry.focus();
    const before = getCount();
    await page.keyboard.press('Enter');

    // Enter 가 실제 재조회를 일으켰는지(GET 횟수 증가) 확인하고, 재조회(자동 재시도 포함)가 끝나 버튼이 다시 눌릴 수 있을 때까지 기다린다
    await expect.poll(getCount, { timeout: 10_000 }).toBeGreaterThan(before);
    await expect(retry).not.toHaveAttribute('aria-disabled', 'true', { timeout: 10_000 });
    await expect(banner(page)).toBeVisible();
    await expect(retry).toBeFocused();
  });

  test('403 재조회 실패는 다시 시도 없이 권한 안내 배너로 남는다', async ({ authenticatedPage: page }) => {
    const { setMode } = await mockCategories(page);
    await page.goto('/data/categories');
    await expect(page.getByRole('cell', { name: '소방 데이터', exact: true })).toBeVisible();
    setMode(403);
    // 403 응답을 실제로 받은 뒤에 배너 없음을 단언한다(403 은 재시도하지 않는다)
    const forbidden = page.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/v1/dataset-categories' && r.request().method() === 'GET' && r.status() === 403,
    );
    await createCategoryViaDialog(page);
    await forbidden;
    // 403 은 다시 해도 같으므로 「다시 시도」 없이 권한 안내만 남긴다 — 낡은 행이 최신처럼 보이지 않게
    const forbiddenBanner = banner(page, '목록을 새로 불러올 권한이 없습니다.');
    await expect(forbiddenBanner).toBeVisible({ timeout: 10_000 });
    await expect(forbiddenBanner.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
    await expect(banner(page)).toHaveCount(0);
    await expect(page.getByRole('cell', { name: '소방 데이터', exact: true })).toBeVisible();
  });

  test('빈 목록의 재조회가 실패하면 배너를 띄우지 않는다(보이는 행이 없음)', async ({ authenticatedPage: page }) => {
    // 첫 GET 은 빈 목록, 그 뒤는 500 — 캐시된 [] 위에서 재조회가 실패하는 상황
    const { setMode, getCount } = await mockCategories(page, { firstEmpty: true });
    await page.goto('/data/categories');
    await expect(page.getByText('카테고리가 없습니다.')).toBeVisible();
    setMode(500);
    // 마지막 500 응답(재조회 + 자동 재시도 1회(main.tsx retry) = 두 번째 실패)을 기다린다 — 트리거 전에 대기를 걸어 둔다
    let failures = 0;
    const lastFailure = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === '/api/v1/dataset-categories' &&
        r.request().method() === 'GET' &&
        r.status() === 500 &&
        ++failures >= 2,
    );
    await createCategoryViaDialog(page);
    await lastFailure;
    expect(getCount()).toBeGreaterThanOrEqual(3);
    // 마지막 실패를 그린 뒤 단언한다
    await settleRender(page);
    await expect(banner(page)).toHaveCount(0);
    // WD-1422: 배너는 없지만 오류 행이 빈 상태 문구를 대신한다 — 「없습니다」만 남으면 0건으로 오해된다
    await expectTableErrorAlert(page, '실패', { action: '다시 시도' });
    await expect(page.getByText('카테고리가 없습니다.')).toHaveCount(0);

    // 「다시 시도」를 누르면 실제로 목록 GET 이 한 번 더 나간다 — 버튼이 장식이 아님(WD-1422)
    const before = getCount();
    await page.getByRole('button', { name: '다시 시도' }).click();
    await expect.poll(getCount, { timeout: 10_000 }).toBeGreaterThan(before);
    await expectTableErrorAlert(page, '실패', { action: '다시 시도' });
  });

  test('오프라인에서 다시 시도로 조회가 멈춰도 배너가 남고, 연결이 돌아와 성공하면 사라진다', async ({ authenticatedPage: page }) => {
    const { setMode, getCount } = await mockCategories(page);
    await triggerRefetch(page, 500, setMode);
    await expect(banner(page)).toBeVisible({ timeout: 10_000 });

    // 오프라인에서 「다시 시도」 → 조회가 paused 가 돼도 낡은 행이 최신처럼 보이지 않게 배너가 남고 버튼은 잠긴다
    await page.context().setOffline(true);
    const retry = banner(page).getByRole('button', { name: '다시 시도' });
    await retry.click();
    await expect(retry).toHaveAttribute('aria-disabled', 'true');
    await expect(banner(page)).toBeVisible();
    await expect(page.getByRole('cell', { name: '소방 데이터', exact: true })).toBeVisible();

    // 연결이 돌아오면 멈춘 조회가 이어진다 — 이번엔 성공시켜 GET 횟수가 늘고 배너가 사라지는지 확인
    const before = getCount();
    setMode('ok');
    await page.context().setOffline(false);
    await expect.poll(getCount, { timeout: 10_000 }).toBeGreaterThan(before);
    await expect(banner(page)).toHaveCount(0, { timeout: 10_000 });
  });
});

/**
 * 데이터셋 목록 — 쪽 이동 placeholder 를 쓰는 화면에서도 같은 배너 규칙이 적용되는지 확인한다(WD-1393).
 * 연결을 껐다 켜면(다시 연결 refetch) 보이는 목록이 재조회되므로, 그 GET 만 실패시킨다.
 */
test.describe('낡은 목록 배너 — 데이터셋 목록 (WD-1393)', () => {
  /** 15건(size 10 → 2쪽) 목록을 돌려주되, failPages 에 든 쪽은 500 으로 실패시킨다 */
  async function mockDatasets(page: Page) {
    const all = Array.from({ length: 15 }, (_, i) =>
      createDataset({ id: i + 1, name: `데이터셋 ${i + 1}`, tableName: `dataset_${i + 1}` }),
    );
    const failPages = new Set<number>();
    await page.route(
      (url) => url.pathname === '/api/v1/datasets',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const p = Number(new URL(route.request().url()).searchParams.get('page') ?? '0');
        if (failPages.has(p)) {
          return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: '실패' }) });
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(createPageResponse(all.slice(p * 10, p * 10 + 10), { page: p, totalElements: 15, totalPages: 2 })),
        });
      },
    );
    await page.route((url) => url.pathname === '/api/v1/dataset-categories', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createCategories()) }),
    );
    await page.route((url) => url.pathname === '/api/v1/datasets/tags', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
    );
    return failPages;
  }

  test('보이는 목록의 재조회가 실패하면 배너가 뜨고 행은 남는다', async ({ authenticatedPage: page }) => {
    // 기본 staleTime(30초)이 지나야 다시 연결 refetch 가 일어나므로 시계를 앞당긴다
    await page.clock.install();
    const failPages = await mockDatasets(page);
    await page.goto('/data/datasets');
    await expect(page.getByText('데이터셋 1', { exact: true })).toBeVisible();

    failPages.add(0);
    await page.clock.fastForward(31_000);
    // 연결을 껐다 켜면 다시 연결 refetch 가 일어난다 — 이 GET 이 500 으로 끝난 뒤 배너를 확인한다
    await page.context().setOffline(true);
    await page.context().setOffline(false);

    await expect(banner(page)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('데이터셋 1', { exact: true })).toBeVisible();
  });

  test('쪽 이동 중 실패(placeholder)는 배너 없이 기존 오류 처리를 보인다', async ({ authenticatedPage: page }) => {
    const failPages = await mockDatasets(page);
    await page.goto('/data/datasets');
    await expect(page.getByText('데이터셋 1', { exact: true })).toBeVisible();

    failPages.add(1);
    await page.getByRole('navigation').getByRole('button', { name: '다음 페이지' }).click();

    // 다음 쪽 조회가 재시도 끝에 실패해 오류 행(다시 시도)이 뜰 때까지 배너는 한 번도 없어야 한다
    await expectTableErrorAlert(page, '실패', { action: '다시 시도' });
    await expect(banner(page)).toHaveCount(0);
  });
});
