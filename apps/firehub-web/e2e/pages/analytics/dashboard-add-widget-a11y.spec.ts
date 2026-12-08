/**
 * 「차트 추가」 다이얼로그 접근성 E2E 테스트 (WD-1266)
 *
 * 검색 결과 변화(건수·0건)가 스크린리더에 낭독되도록 role="status" 영역이 있는지,
 * 고른 차트가 배경색만이 아니라 aria-pressed 로 노출되는지 검증한다.
 */
import { createChartListItem } from '../../factories/analytics.factory';
import { setupDashboardEditorMocks } from '../../fixtures/analytics.fixture';
import { createPageResponse } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

const ALL = [
  createChartListItem({ id: 1, name: '알파' }),
  createChartListItem({ id: 2, name: '베타' }),
  createChartListItem({ id: 3, name: '감마' }),
];

test('차트 추가 다이얼로그 — 검색 결과 안내가 status 로 낭독되고 선택 상태가 aria-pressed 로 노출된다 (WD-1266)', async ({
  authenticatedPage: page,
}) => {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  // 검색은 서버 쿼리(search)라 요청의 search 값에 따라 응답을 달리한다 (나중에 등록한 라우트가 우선)
  const searches: string[] = [];
  await page.route(
    (url) => url.pathname === '/api/v1/analytics/charts',
    (route) => {
      const search = new URL(route.request().url()).searchParams.get('search') ?? '';
      searches.push(search);
      const items = ALL.filter((c) => c.name.includes(search));
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createPageResponse(items)) });
    },
  );

  await page.goto('/analytics/dashboards/1');
  await page.getByRole('button', { name: '편집 모드' }).click();
  await page.getByRole('button', { name: '차트 추가' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  const search = dialog.getByPlaceholder('차트 검색...');

  // (a) 열면 건수 안내가 status 로 있다
  await expect(dialog.getByRole('status').filter({ hasText: '전체 3건 중 3건 표시' })).toBeVisible();

  // (d) 선택 상태 — 고른 버튼만 true, 옮기면 따라 이동
  const alpha = dialog.getByRole('button', { name: /알파/ });
  const beta = dialog.getByRole('button', { name: /베타/ });
  await expect(alpha).toHaveAttribute('aria-pressed', 'false');
  await alpha.click();
  await expect(alpha).toHaveAttribute('aria-pressed', 'true');
  await expect(beta).toHaveAttribute('aria-pressed', 'false');
  await beta.click();
  await expect(beta).toHaveAttribute('aria-pressed', 'true');
  await expect(alpha).toHaveAttribute('aria-pressed', 'false');

  // 검색어를 바꾸면 선택이 풀린다
  await search.fill('알');
  await search.fill('');
  for (const b of [alpha, beta, dialog.getByRole('button', { name: /감마/ })]) {
    await expect(b).toHaveAttribute('aria-pressed', 'false');
  }

  // (b) 검색 결과가 1건이면 안내 문구가 바뀐다
  await search.fill('알파');
  await expect(dialog.getByRole('status').filter({ hasText: '전체 1건 중 1건 표시' })).toBeVisible();
  // 입력한 검색어가 서버 쿼리(search)로 그대로 나갔다
  expect(searches).toContain('알파');

  // (c) 0건이면 같은 status(늘 마운트된 하나)의 문구가 「표시할 차트가 0건입니다.」 로 바뀌고 건수 문구는 사라진다
  await search.fill('없는이름');
  await expect(dialog.getByRole('status')).toHaveText('표시할 차트가 0건입니다.');
});

// ─── WD-1267: 첫 조회 실패를 빈 목록과 가른다 ───

/** 편집 모드 → 「차트 추가」 대화상자까지 연다 (라우트는 호출 전에 등록해 둔다) */
async function openAddWidgetDialog(page: import('@playwright/test').Page) {
  await page.goto('/analytics/dashboards/1');
  await page.getByRole('button', { name: '편집 모드' }).click();
  await page.getByRole('button', { name: '차트 추가' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

/** 차트 목록 라우트의 JSON 응답(성공·실패 공통) */
const jsonBody = (status: number, body: object) => ({
  status,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

test('차트 추가 — 목록 조회 500 이면 사유와 다시 시도를 보이고 0건이라 말하지 않는다 (WD-1267)', async ({
  authenticatedPage: page,
}) => {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  let reason: object = { message: '차트 저장소 점검 중' };
  await page.route(
    (url) => url.pathname === '/api/v1/analytics/charts',
    (route) => route.fulfill(jsonBody(500, reason)),
  );
  const dialog = await openAddWidgetDialog(page);

  await expect(dialog.getByRole('alert')).toContainText('차트 저장소 점검 중');
  await expect(dialog.getByRole('button', { name: '다시 시도' })).toBeVisible();
  await expect(dialog.getByText('차트가 없습니다.')).toHaveCount(0);
  await expect(dialog.getByText('표시할 차트가 0건입니다.')).toHaveCount(0);

  // 사유 없는 500 — 기본 문구. 검색어로 새 쿼리 키를 만들어 확인한다
  reason = {};
  await dialog.getByPlaceholder('차트 검색...').fill('y');
  await expect(dialog.getByRole('alert')).toContainText('차트 목록을 불러오지 못했습니다.');
});

test('차트 추가 — 다시 시도에 성공하면 목록이 뜬다 (WD-1267)', async ({ authenticatedPage: page }) => {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  let fail = true;
  await page.route(
    (url) => url.pathname === '/api/v1/analytics/charts',
    async (route) => {
      if (fail) return route.fulfill(jsonBody(500, { message: '일시 오류' }));
      await new Promise((r) => setTimeout(r, 300));
      return route.fulfill(
        jsonBody(
          200,
          createPageResponse([createChartListItem({ id: 1, name: '알파' }), createChartListItem({ id: 2, name: '베타' })]),
        ),
      );
    },
  );
  const dialog = await openAddWidgetDialog(page);
  const retry = dialog.getByRole('button', { name: '다시 시도' });
  await expect(retry).toBeVisible();

  fail = false;
  await retry.click();
  // 재시도 중에도 버튼이 남아 초점을 지키고 aria-disabled 로 잠긴다
  await expect(retry).toHaveAttribute('aria-disabled', 'true');
  await expect(retry).toBeFocused();

  await expect(dialog.getByRole('button', { name: /알파/ })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /베타/ })).toBeVisible();
  await expect(dialog.getByRole('status').filter({ hasText: '전체 2건 중 2건 표시' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
});

test('차트 추가 — 403 은 권한 안내만, 400 은 다시 시도 없이 사유만 (WD-1267)', async ({
  authenticatedPage: page,
}) => {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  let mode: 403 | 400 = 403;
  await page.route(
    (url) => url.pathname === '/api/v1/analytics/charts',
    (route) =>
      route.fulfill(
        mode === 403 ? jsonBody(403, { message: '금지' }) : jsonBody(400, { message: '잘못된 검색 조건' }),
      ),
  );
  const dialog = await openAddWidgetDialog(page);

  await expect(
    dialog.getByRole('status').filter({ hasText: '차트 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.' }),
  ).toBeVisible();
  await expect(dialog.getByRole('button', { name: '다시 시도' })).toHaveCount(0);

  await dialog.getByRole('button', { name: '취소' }).click();
  await expect(dialog).toBeHidden();
  mode = 400;
  await page.getByRole('button', { name: '차트 추가' }).click();
  // 같은 쿼리 키(403)가 캐시돼 있을 수 있어 검색어로 새 키를 만든다
  await page.getByRole('dialog').getByPlaceholder('차트 검색...').fill('x');
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('잘못된 검색 조건');
  await expect(page.getByRole('dialog').getByRole('button', { name: '다시 시도' })).toHaveCount(0);
});

test('차트 추가 — 목록을 받은 뒤 검색이 실패하면 앞 목록 대신 실패 안내 (WD-1267)', async ({
  authenticatedPage: page,
}) => {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  await page.route(
    (url) => url.pathname === '/api/v1/analytics/charts',
    (route) => {
      const search = new URL(route.request().url()).searchParams.get('search') ?? '';
      if (search) return route.fulfill(jsonBody(500, { message: '검색 실패' }));
      return route.fulfill(jsonBody(200, createPageResponse(ALL)));
    },
  );
  const dialog = await openAddWidgetDialog(page);
  await expect(dialog.getByRole('status').filter({ hasText: '전체 3건 중 3건 표시' })).toBeVisible();

  await dialog.getByPlaceholder('차트 검색...').fill('알');
  await expect(dialog.getByRole('alert')).toContainText('검색 실패');
  await expect(dialog.getByRole('button', { name: /알파/ })).toHaveCount(0);
  await expect(dialog.getByText('표시할 차트가 0건입니다.')).toHaveCount(0);
});

test('차트 추가 — 다시 시도가 같은 사유로 또 실패해도 블록과 버튼이 남고 초점을 지킨다 (WD-1267)', async ({
  authenticatedPage: page,
}) => {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  await page.route(
    (url) => url.pathname === '/api/v1/analytics/charts',
    async (route) => {
      await new Promise((r) => setTimeout(r, 300));
      return route.fulfill(jsonBody(500, { message: '계속 실패' }));
    },
  );
  const dialog = await openAddWidgetDialog(page);
  const retry = dialog.getByRole('button', { name: '다시 시도' });
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(retry).toHaveAttribute('aria-disabled', 'true');
  await expect(retry).toBeFocused();
  // 다시 실패 — 블록·alert·버튼이 그대로이고 초점도 버튼에 있다
  await expect(retry).not.toHaveAttribute('aria-disabled', 'true');
  await expect(dialog.getByRole('alert')).toContainText('계속 실패');
  await expect(retry).toBeFocused();
  await expect(dialog.getByText('표시할 차트가 0건입니다.')).toHaveCount(0);
});

test('차트 추가 — 오프라인에서 다시 시도해도 0건이라 말하지 않고 버튼이 남으며, 연결되면 목록이 뜬다 (WD-1267)', async ({
  authenticatedPage: page,
}) => {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  let fail = true;
  await page.route(
    (url) => url.pathname === '/api/v1/analytics/charts',
    (route) =>
      fail
        ? route.fulfill(jsonBody(500, { message: '일시 오류' }))
        : route.fulfill(jsonBody(200, createPageResponse([createChartListItem({ id: 1, name: '알파' })]))),
  );
  const dialog = await openAddWidgetDialog(page);
  const retry = dialog.getByRole('button', { name: '다시 시도' });
  await expect(retry).toBeVisible();

  await page.context().setOffline(true);
  await retry.click();
  // 멈춘 재시도 — 버튼이 남아 초점을 지키고, 빈 목록·0건을 말하지 않는다
  await expect(retry).toHaveAttribute('aria-disabled', 'true');
  await expect(retry).toBeFocused();
  await expect(dialog.getByText('차트가 없습니다.')).toHaveCount(0);
  await expect(dialog.getByText('표시할 차트가 0건입니다.')).toHaveCount(0);

  fail = false;
  await page.context().setOffline(false);
  await expect(dialog.getByRole('button', { name: /알파/ })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
});

// ─── WD-1289: 더 보기 요청 중 초점과 진행 상태를 지킨다 ───

/** 첫 20건과 마지막 1건을 나누고, 필요하면 두 번째 응답을 보류한다. */
async function mockPaginatedCharts(page: import('@playwright/test').Page, beforeNextPage?: () => Promise<void>) {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  const pagination = { size: 20, totalElements: 21, totalPages: 2 };
  const firstPage = Array.from({ length: 20 }, (_, i) =>
    createChartListItem({ id: i + 1, name: `차트 ${i + 1}` }),
  );
  const nextChart = createChartListItem({ id: 21, name: '다음 페이지 차트' });
  const nextPageRequests: URL[] = [];

  await page.route(
    (url) => url.pathname === '/api/v1/analytics/charts',
    async (route) => {
      const url = new URL(route.request().url());
      const requestedPage = url.searchParams.get('page');
      if (requestedPage === '0') {
        return route.fulfill(jsonBody(200, createPageResponse(firstPage, { ...pagination, page: 0 })));
      }
      if (requestedPage === '1') {
        nextPageRequests.push(url);
        await beforeNextPage?.();
        return route.fulfill(jsonBody(200, createPageResponse([nextChart], { ...pagination, page: 1 })));
      }
      return route.fallback();
    },
  );

  return nextPageRequests;
}

test('차트 추가 — 다음 페이지 요청 중 초점을 유지하고 진행 표시를 한다 (WD-1289)', async ({
  authenticatedPage: page,
}) => {
  let releaseNextPage = () => {};
  const pendingResponse = new Promise<void>((resolve) => {
    releaseNextPage = resolve;
  });
  await mockPaginatedCharts(page, () => pendingResponse);
  const dialog = await openAddWidgetDialog(page);
  const loadMore = dialog.getByRole('button', { name: /^(더 보기|불러오는 중…)$/ });

  await expect(loadMore).toHaveText('더 보기');
  await loadMore.focus();
  try {
    await page.keyboard.press('Enter');
    await expect(loadMore).toHaveText('불러오는 중…');
    await expect(loadMore).toBeFocused();
    await expect(loadMore).toHaveAttribute('aria-disabled', 'true');
  } finally {
    // 실패하더라도 라우트의 대기 응답을 풀어 브라우저를 정리할 수 있게 한다.
    releaseNextPage();
  }

  await expect(dialog.getByRole('button', { name: /다음 페이지 차트/ })).toBeVisible();
  await expect(loadMore).toHaveCount(0);
});

test('차트 추가 — 오프라인 대기 중 다음 페이지 버튼을 잠그고 연결 뒤 이어 받는다 (WD-1289)', async ({
  authenticatedPage: page,
}) => {
  const nextPageRequests = await mockPaginatedCharts(page);
  const dialog = await openAddWidgetDialog(page);
  const loadMore = dialog.getByRole('button', { name: /^(더 보기|불러오는 중…)$/ });

  await expect(loadMore).toHaveText('더 보기');
  await loadMore.focus();
  await page.context().setOffline(true);
  try {
    await page.keyboard.press('Enter');
    await expect(loadMore).toHaveAttribute('aria-disabled', 'true');
    await expect(loadMore).toBeFocused();
    await expect(loadMore).toHaveText('불러오는 중…');

    // 대기 중 Enter를 다시 눌러도 다음 페이지 요청을 보내지 않는다.
    await page.keyboard.press('Enter');
    expect(nextPageRequests).toHaveLength(0);
  } finally {
    await page.context().setOffline(false);
  }

  const nextChart = dialog.getByRole('button', { name: /다음 페이지 차트/ });
  await expect(nextChart).toBeVisible();
  await expect(nextChart).toHaveCount(1);
  await expect(loadMore).toHaveCount(0);
  expect(nextPageRequests.map((url) => url.searchParams.get('size'))).toEqual(['20']);
});
