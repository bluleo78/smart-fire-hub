/**
 * 「차트 추가」 다이얼로그 접근성 E2E 테스트 (WD-1266)
 *
 * 검색 결과 변화(건수·0건)가 스크린리더에 낭독되도록 role="status" 영역이 있는지,
 * 고른 차트가 배경색만이 아니라 aria-pressed 로 노출되는지 검증한다.
 */
import { createChartListItem, createWidget } from '../../factories/analytics.factory';
import { enterDashboardEditMode, setupDashboardEditorMocks } from '../../fixtures/analytics.fixture';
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
  await enterDashboardEditMode(page);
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

  // (c) 검색어가 걸린 0건은 공용 SearchNoResult 가 안내·낭독한다(WD-1521) — 늘 마운트된 건수 status 는 문구를 비워
  // 같은 안내를 두 번 읽지 않는다. 검색어 없는 0건은 여전히 그 status 가 「표시할 차트가 0건입니다.」 로 말한다.
  await search.fill('없는이름');
  await expect(dialog.getByText(`'없는이름'에 대한 결과가 없습니다.`)).toBeVisible();
  await expect(dialog.getByRole('button', { name: '검색 초기화' })).toBeVisible();
  await expect(dialog.getByRole('status').filter({ hasText: '표시할 차트가 0건입니다.' })).toHaveCount(0);
  await expect(dialog.getByRole('status').filter({ hasText: `'없는이름'에 대한 결과가 없습니다.` })).toBeVisible();
});

// ─── WD-1267: 첫 조회 실패를 빈 목록과 가른다 ───

/** 편집 모드 → 「차트 추가」 대화상자까지 연다 (라우트는 호출 전에 등록해 둔다) */
async function openAddWidgetDialog(page: import('@playwright/test').Page) {
  await page.goto('/analytics/dashboards/1');
  await enterDashboardEditMode(page);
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
  // 누른 「다시 시도」가 실패 블록과 함께 사라져도 초점이 body 로 떨어지지 않고 첫 차트로 옮겨진다(WCAG 2.4.3, #1603 리뷰)
  await expect(dialog.getByRole('button', { name: /알파/ })).toBeFocused();
});

test('차트 추가 — 첫 조회 실패 뒤 닫았다 다시 열면 옛 실패 대신 새로 불러온 목록이 뜬다 (WD-1267)', async ({
  authenticatedPage: page,
}) => {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  let fail = true;
  let calls = 0;
  await page.route(
    (url) => url.pathname === '/api/v1/analytics/charts',
    async (route) => {
      calls += 1;
      if (fail) return route.fulfill(jsonBody(500, { message: '일시 오류' }));
      await new Promise((r) => setTimeout(r, 300));
      return route.fulfill(jsonBody(200, createPageResponse([createChartListItem({ id: 1, name: '알파' })])));
    },
  );
  const dialog = await openAddWidgetDialog(page);
  await expect(dialog.getByRole('alert')).toContainText('일시 오류');
  const failedCalls = calls;

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  fail = false;
  await page.getByRole('button', { name: '차트 추가' }).click();
  await expect(dialog).toBeVisible();

  // 다시 여는 순간(새 조회는 300ms 지연 중) 옛 실패 블록·「다시 시도」를 보이지 않는다 — 재시도 없는 즉시 판정으로 한 번 깜빡임도 잡는다
  expect(await dialog.getByRole('alert').count()).toBe(0);
  expect(await dialog.getByRole('button', { name: '다시 시도' }).count()).toBe(0);
  await expect(dialog.getByRole('button', { name: /알파/ })).toBeVisible();
  expect(calls).toBeGreaterThan(failedCalls);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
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

// ─── WD-1277: 「더 보기」(다음 페이지) 실패를 알린다 ───

/**
 * 첫 페이지(21건 중 1건 — 다음 페이지 있음)는 늘 성공, 다음 페이지(page=1)는 next 가 정한 응답을 준다.
 * 검색어(search)가 있으면 새 쿼리 키라 별도 응답(searchItems)을 준다.
 */
async function mockPagedCharts(
  page: import('@playwright/test').Page,
  next: { current: { status: number; body: object } },
) {
  let page0Calls = 0;
  await page.route(
    (url) => url.pathname === '/api/v1/analytics/charts',
    async (route) => {
      const params = new URL(route.request().url()).searchParams;
      if (params.get('search')) {
        return route.fulfill(
          jsonBody(200, createPageResponse([createChartListItem({ id: 3, name: '감마' })], { page: 0, size: 20 })),
        );
      }
      if (params.get('page') === '1') {
        await new Promise((r) => setTimeout(r, 800));
        return route.fulfill(jsonBody(next.current.status, next.current.body));
      }
      // 첫 응답 뒤의 첫 페이지 재조회(재연결·무효화)는 느리게 — 재조회 중 상태를 단언할 틈을 준다
      page0Calls += 1;
      if (page0Calls > 1) await new Promise((r) => setTimeout(r, 800));
      return route.fulfill(
        jsonBody(
          200,
          createPageResponse([createChartListItem({ id: 1, name: '알파' })], {
            page: 0,
            size: 20,
            totalElements: 21,
            totalPages: 2,
          }),
        ),
      );
    },
  );
}

test('차트 추가 — 「더 보기」 다음 페이지가 500 이면 사유·다시 시도를 보이고 목록은 유지, 다시 시도하면 이어 붙는다 (WD-1277)', async ({
  authenticatedPage: page,
}) => {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  const next = { current: { status: 500, body: { message: '다음 페이지 점검 중' } as object } };
  await mockPagedCharts(page, next);
  const dialog = await openAddWidgetDialog(page);
  await expect(dialog.getByRole('button', { name: /알파/ })).toBeVisible();

  await dialog.getByRole('button', { name: '더 보기' }).click();
  await expect(dialog.getByRole('alert')).toContainText('다음 페이지 점검 중');
  const retry = dialog.getByRole('button', { name: '다시 시도' });
  await expect(retry).toBeVisible();
  // 첫 실패 직후 — 누른 「더 보기」가 사라져도 초점이 body 로 떨어지지 않고 새 「다시 시도」로 옮겨진다(WCAG 2.4.3)
  await expect(retry).toBeFocused();
  await expect(dialog.getByRole('button', { name: /알파/ })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '더 보기' })).toHaveCount(0);

  next.current = {
    status: 200,
    body: createPageResponse([createChartListItem({ id: 2, name: '베타' })], { page: 1, size: 20, totalElements: 21, totalPages: 2 }),
  };
  await retry.click();
  // 재시도 중에도 버튼이 남아 초점을 지키고 aria-disabled 로 잠긴다
  await expect(retry).toHaveAttribute('aria-disabled', 'true');
  await expect(retry).toBeFocused();

  await expect(dialog.getByRole('button', { name: /베타/ })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /알파/ })).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
  // 재시도 성공 뒤 — 실패 블록이 사라져도 초점이 body 로 떨어지지 않고 새로 붙은 첫 차트로 옮겨진다
  await expect(dialog.getByRole('button', { name: /베타/ })).toBeFocused();
});

test('차트 추가 — 「더 보기」 다시 시도가 또 500 이면 알림과 버튼이 남고 초점을 지킨다 (WD-1277)', async ({
  authenticatedPage: page,
}) => {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  const next = { current: { status: 500, body: { message: '계속 실패' } as object } };
  await mockPagedCharts(page, next);
  const dialog = await openAddWidgetDialog(page);
  await dialog.getByRole('button', { name: '더 보기' }).click();
  const retry = dialog.getByRole('button', { name: '다시 시도' });
  await expect(retry).toBeVisible();

  await retry.click();
  await expect(retry).toHaveAttribute('aria-disabled', 'true');
  await expect(retry).not.toHaveAttribute('aria-disabled', 'true');
  await expect(dialog.getByRole('alert')).toContainText('계속 실패');
  await expect(retry).toBeVisible();
  await expect(retry).toBeFocused();
});

test('차트 추가 — 「더 보기」 다음 페이지가 400 이면 사유만 보이고 다시 시도는 없으며 「더 보기」는 남는다 (WD-1277)', async ({
  authenticatedPage: page,
}) => {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  const next = { current: { status: 400, body: { message: '잘못된 요청' } as object } };
  await mockPagedCharts(page, next);
  const dialog = await openAddWidgetDialog(page);
  await dialog.getByRole('button', { name: '더 보기' }).click();

  await expect(dialog.getByRole('alert')).toContainText('잘못된 요청');
  await expect(dialog.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '더 보기' })).toBeVisible();
});

test('차트 추가 — 「더 보기」 실패 알림이 뜬 뒤 검색어를 바꾸면 알림이 사라지고 새 목록이 뜬다 (WD-1277)', async ({
  authenticatedPage: page,
}) => {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  const next = { current: { status: 500, body: { message: '다음 페이지 점검 중' } as object } };
  await mockPagedCharts(page, next);
  const dialog = await openAddWidgetDialog(page);
  await dialog.getByRole('button', { name: '더 보기' }).click();
  await expect(dialog.getByRole('alert')).toContainText('다음 페이지 점검 중');

  await dialog.getByPlaceholder('차트 검색...').fill('x');
  await expect(dialog.getByRole('button', { name: /감마/ })).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
});

test('차트 추가 — 「더 보기」 오프라인에서 다시 시도하면 진행 중으로 잠기고 초점이 남으며, 연결되면 이어 붙는다 (WD-1277)', async ({
  authenticatedPage: page,
}) => {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  const next = { current: { status: 500, body: { message: '다음 페이지 점검 중' } as object } };
  await mockPagedCharts(page, next);
  const dialog = await openAddWidgetDialog(page);
  await dialog.getByRole('button', { name: '더 보기' }).click();
  const retry = dialog.getByRole('button', { name: '다시 시도' });
  await expect(retry).toBeVisible();

  next.current = {
    status: 200,
    body: createPageResponse([createChartListItem({ id: 2, name: '베타' })], { page: 1, size: 20, totalElements: 21, totalPages: 2 }),
  };
  await page.context().setOffline(true);
  await retry.click();
  // 멈춘(paused) 재시도도 진행 중으로 보여 거듭 눌리지 않는다
  await expect(retry).toHaveAttribute('aria-disabled', 'true');
  await expect(retry).toBeFocused();

  await page.context().setOffline(false);
  await expect(dialog.getByRole('button', { name: /베타/ })).toBeFocused();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
});

test('차트 추가 — 「더 보기」 실패 뒤 대화상자를 닫았다 다시 열면 옛 실패 알림을 다시 읽지 않는다 (WD-1277)', async ({
  authenticatedPage: page,
}) => {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  const next = { current: { status: 500, body: { message: '다음 페이지 점검 중' } as object } };
  await mockPagedCharts(page, next);
  const dialog = await openAddWidgetDialog(page);
  await dialog.getByRole('button', { name: '더 보기' }).click();
  await expect(dialog.getByRole('alert')).toContainText('다음 페이지 점검 중');

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: '차트 추가' }).click();
  await expect(dialog).toBeVisible();

  await expect(dialog.getByRole('button', { name: /알파/ })).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '다시 시도' })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '더 보기' })).toBeVisible();
});

test('차트 추가 — 「더 보기」 불러오는 동안 사용자가 옮긴 초점은 응답이 와도 빼앗기지 않는다 (WD-1277)', async ({
  authenticatedPage: page,
}) => {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  const next = { current: { status: 500, body: { message: '다음 페이지 점검 중' } as object } };
  await mockPagedCharts(page, next);
  const dialog = await openAddWidgetDialog(page);
  await dialog.getByRole('button', { name: '더 보기' }).click();
  const input = dialog.getByPlaceholder('차트 검색...');
  await input.focus();

  await expect(dialog.getByRole('alert')).toContainText('다음 페이지 점검 중');
  await expect(input).toBeFocused();
});

test('차트 추가 — 「추가됨」 차트가 섞인 목록에서 다시 시도가 성공하면 첫 새 차트로 초점이 간다 (WD-1277)', async ({
  authenticatedPage: page,
}) => {
  // 알파(id 1)는 이미 위젯이라 비활성 — 새로 붙는 베타가 첫 활성 차트다
  await setupDashboardEditorMocks(page, 1, {
    widgets: [createWidget({ id: 11, chartId: 1, chartName: '알파' })],
  });
  const next = { current: { status: 500, body: { message: '다음 페이지 점검 중' } as object } };
  await mockPagedCharts(page, next);
  const dialog = await openAddWidgetDialog(page);
  await expect(dialog.getByRole('button', { name: /알파/ })).toBeDisabled();
  await dialog.getByRole('button', { name: '더 보기' }).click();
  const retry = dialog.getByRole('button', { name: '다시 시도' });
  await expect(retry).toBeFocused();

  next.current = {
    status: 200,
    body: createPageResponse([createChartListItem({ id: 2, name: '베타' })], { page: 1, size: 20, totalElements: 21, totalPages: 2 }),
  };
  await retry.click();
  await expect(dialog.getByRole('button', { name: /베타/ })).toBeFocused();
});

test('차트 추가 — 검색어를 바꾼 채 닫았다 다시 열어도 빈 검색어 목록의 옛 「더 보기」 실패 알림을 다시 읽지 않는다 (WD-1277)', async ({
  authenticatedPage: page,
}) => {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  const next = { current: { status: 500, body: { message: '다음 페이지 점검 중' } as object } };
  await mockPagedCharts(page, next);
  const dialog = await openAddWidgetDialog(page);
  await dialog.getByRole('button', { name: '더 보기' }).click();
  await expect(dialog.getByRole('alert')).toContainText('다음 페이지 점검 중');

  // 검색어를 바꿔 다른 쿼리로 간 채 닫는다 — 다시 열면 검색어가 비워져 실패했던 쿼리로 돌아온다
  await dialog.getByPlaceholder('차트 검색...').fill('x');
  await expect(dialog.getByRole('button', { name: /감마/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: '차트 추가' }).click();
  await expect(dialog).toBeVisible();

  await expect(dialog.getByRole('button', { name: /알파/ })).toBeVisible();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '더 보기' })).toBeVisible();
});

test('차트 추가 — 「더 보기」 실패 뒤 재연결 재조회가 도는 동안에도 실패 블록이 남고, 끝나면 초점이 「더 보기」로 간다 (WD-1277)', async ({
  authenticatedPage: page,
}) => {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  const next = { current: { status: 500, body: { message: '다음 페이지 점검 중' } as object } };
  await mockPagedCharts(page, next);
  const dialog = await openAddWidgetDialog(page);
  await dialog.getByRole('button', { name: '더 보기' }).click();
  const retry = dialog.getByRole('button', { name: '다시 시도' });
  await expect(retry).toBeFocused();

  // 연결이 끊겼다 돌아와 전체 재조회가 시작된다 — 실패 블록과 「다시 시도」가 사라지지 않는다
  await page.context().setOffline(true);
  await page.context().setOffline(false);
  await expect(dialog.getByRole('alert')).toContainText('다음 페이지 점검 중');
  await expect(retry).toBeVisible();

  // 재조회가 끝나 블록이 빠지면 초점이 body 로 떨어지지 않고 남은 「더 보기」로 간다
  await expect(dialog.getByRole('button', { name: '더 보기' })).toBeFocused();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
});

test('차트 추가 — 새로 붙은 페이지가 모두 「추가됨」이면 초점이 검색 입력으로 물러선다 (WD-1277)', async ({
  authenticatedPage: page,
}) => {
  // 알파·베타 모두 이미 위젯 — 재시도가 성공해도 「더 보기」도 활성 차트도 없다
  await setupDashboardEditorMocks(page, 1, {
    widgets: [createWidget({ id: 11, chartId: 1, chartName: '알파' }), createWidget({ id: 12, chartId: 2, chartName: '베타' })],
  });
  const next = { current: { status: 500, body: { message: '다음 페이지 점검 중' } as object } };
  await mockPagedCharts(page, next);
  const dialog = await openAddWidgetDialog(page);
  await dialog.getByRole('button', { name: '더 보기' }).click();
  const retry = dialog.getByRole('button', { name: '다시 시도' });
  await expect(retry).toBeFocused();

  next.current = {
    status: 200,
    body: createPageResponse([createChartListItem({ id: 2, name: '베타' })], { page: 1, size: 20, totalElements: 21, totalPages: 2 }),
  };
  await retry.click();
  await expect(dialog.getByRole('button', { name: /베타/ })).toBeDisabled();
  await expect(dialog.getByPlaceholder('차트 검색...')).toBeFocused();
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

test('차트 추가 — 오프라인 paused 배경 재조회 중 다음 페이지를 눌러도 최신 첫 페이지를 보존한다 (WD-1289)', async ({
  authenticatedPage: page,
}) => {
  await setupDashboardEditorMocks(page, 1, { widgets: [] });
  const pagination = { size: 20, totalElements: 21, totalPages: 2 };
  const initialPage = Array.from({ length: 20 }, (_, i) =>
    createChartListItem({ id: i + 1, name: `차트 ${i + 1}` }),
  );
  const refreshedPage = initialPage.map((chart, i) =>
    i === 0 ? { ...chart, name: '갱신된 차트 1' } : chart,
  );
  const pageZeroRequests: URL[] = [];
  const nextPageRequests: URL[] = [];
  let announceRefetchStarted = () => {};
  const refetchStarted = new Promise<void>((resolve) => {
    announceRefetchStarted = resolve;
  });
  let failRefetch = () => {};
  const refetchFailure = new Promise<void>((resolve) => {
    failRefetch = resolve;
  });
  await page.route(
    (url) => url.pathname === '/api/v1/analytics/charts',
    async (route) => {
      const url = new URL(route.request().url());
      const requestedPage = url.searchParams.get('page');
      if (requestedPage === '0') {
        pageZeroRequests.push(url);
        // 1번째는 첫 조회, 2번째는 대화상자를 열 때의 재조회(WD-1532) — 둘 다 그대로 응답한다. 알림이 시작하는 3번째만 멈춘다.
        if (pageZeroRequests.length <= 2) {
          return route.fulfill(jsonBody(200, createPageResponse(initialPage, { ...pagination, page: 0 })));
        }
        if (pageZeroRequests.length === 3) {
          announceRefetchStarted();
          await refetchFailure;
          return route.abort('failed');
        }
        return route.fulfill(jsonBody(200, createPageResponse(refreshedPage, { ...pagination, page: 0 })));
      }
      if (requestedPage === '1') {
        nextPageRequests.push(url);
        const nextChart = createChartListItem({ id: 21, name: '다음 페이지 차트' });
        return route.fulfill(jsonBody(200, createPageResponse([nextChart], { ...pagination, page: 1 })));
      }
      return route.fallback();
    },
  );

  let announceStreamConnected = () => {};
  const streamConnected = new Promise<void>((resolve) => {
    announceStreamConnected = resolve;
  });
  let sendDatasetChanged = () => {};
  const datasetChanged = new Promise<void>((resolve) => {
    sendDatasetChanged = resolve;
  });
  await page.route(
    (url) => url.pathname === '/api/v1/notifications/stream',
    async (route) => {
      announceStreamConnected();
      await datasetChanged;
      const event = {
        id: 'wd-1289-refetch',
        eventType: 'DATASET_CHANGED',
        severity: 'WARNING',
        title: 'WD-1289 데이터 변경',
        description: '',
        entityType: 'DATASET',
        entityId: 1,
        metadata: {},
        occurredAt: new Date().toISOString(),
      };
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: `event: notification\ndata: ${JSON.stringify(event)}\n\n`,
      });
    },
  );

  const dialog = await openAddWidgetDialog(page);
  const loadMore = dialog.getByRole('button', { name: /^(더 보기|불러오는 중…)$/ });
  await expect(dialog.getByRole('button', { name: /차트 1 / })).toBeVisible();
  await streamConnected;
  // 열 때의 재조회가 끝난 뒤 알림을 보낸다 — 앞 재조회와 알림 재조회가 한 요청으로 합쳐지지 않게
  await expect.poll(() => pageZeroRequests.length).toBe(2);
  await expect(loadMore).toBeVisible();

  // 스트림 요청은 온라인에서 먼저 도달한 것을 확인한다. 알림으로 실제 1쪽 배경 재조회를 시작한 뒤 네트워크를 끊는다.
  sendDatasetChanged();
  await expect(page.getByText('WD-1289 데이터 변경')).toBeVisible();
  await refetchStarted;
  await loadMore.click();
  await expect(loadMore).toHaveText('불러오는 중…');
  await expect(loadMore).toHaveAttribute('aria-disabled', 'true');
  expect(nextPageRequests).toHaveLength(0);
  const refetchFailed = page.waitForEvent('requestfailed', (request) => {
    const url = new URL(request.url());
    return url.pathname === '/api/v1/analytics/charts' && url.searchParams.get('page') === '0';
  });
  await page.context().setOffline(true);
  try {
    failRefetch();
    await refetchFailed;
    // 먼저 큐에 둔 다음 페이지 요청은 첫 페이지 재조회가 오프라인에서 멈춰도 대기 상태로 보인다.
    await expect(loadMore).toHaveText('불러오는 중…');
    await expect(loadMore).toHaveAttribute('aria-disabled', 'true');
    await expect(
      dialog.getByText('인터넷 연결이 없어 차트 목록을 불러오지 못하고 있습니다. 연결되면 자동으로 다시 불러옵니다.'),
    ).toBeVisible();
    expect(pageZeroRequests).toHaveLength(3);
  } finally {
    await page.context().setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
  }

  await expect(dialog.getByRole('button', { name: /갱신된 차트 1/ })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /다음 페이지 차트/ })).toBeVisible();
  expect(pageZeroRequests.length).toBeGreaterThanOrEqual(4);
  expect(pageZeroRequests.every((url) => url.searchParams.get('page') === '0')).toBe(true);
  expect(nextPageRequests).toHaveLength(1);
  expect(nextPageRequests.map((url) => url.searchParams.get('page'))).toEqual(['1']);
});

test('차트 추가 — 검색을 바꿨다 돌아와도 오프라인 다음 페이지 대기를 유지한다 (WD-1289)', async ({
  authenticatedPage: page,
}) => {
  const nextPageRequests = await mockPaginatedCharts(page);
  const dialog = await openAddWidgetDialog(page);
  const search = dialog.getByPlaceholder('차트 검색...');
  const loadMore = dialog.getByRole('button', { name: /^(더 보기|불러오는 중…)$/ });

  await page.context().setOffline(true);
  try {
    await loadMore.focus();
    await page.keyboard.press('Enter');
    await expect(loadMore).toHaveText('불러오는 중…');
    await page.keyboard.press('Enter');
    await expect(loadMore).toHaveAttribute('aria-disabled', 'true');
    await search.fill('새 검색');
    await expect(
      dialog.getByText('인터넷 연결이 없어 차트 목록을 불러오지 못하고 있습니다. 연결되면 자동으로 다시 불러옵니다.'),
    ).toBeVisible();
    await search.fill('');
    await expect(loadMore).toHaveText('불러오는 중…');
    await expect(
      dialog.getByText('인터넷 연결이 없어 차트 목록을 불러오지 못하고 있습니다. 연결되면 자동으로 다시 불러옵니다.'),
    ).toBeVisible();
  } finally {
    await page.context().setOffline(false);
  }

  await expect(dialog.getByRole('button', { name: /다음 페이지 차트/ })).toBeVisible();
  expect(nextPageRequests).toHaveLength(1);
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
    await expect(
      dialog.getByText('인터넷 연결이 없어 차트 목록을 불러오지 못하고 있습니다. 연결되면 자동으로 다시 불러옵니다.'),
    ).toBeVisible();

    // 네트워크가 끊긴 동안에는 route에 요청이 도착하지 않을 수 있으므로, 중복 여부는 재연결 뒤 요청 수로 확인한다.
    await page.keyboard.press('Enter');
  } finally {
    await page.context().setOffline(false);
  }

  const nextChart = dialog.getByRole('button', { name: /다음 페이지 차트/ });
  await expect(nextChart).toBeVisible();
  await expect(nextChart).toHaveCount(1);
  await expect(loadMore).toHaveCount(0);
  expect(nextPageRequests).toHaveLength(1);
  expect(nextPageRequests.map((url) => url.searchParams.get('size'))).toEqual(['20']);
});

test('차트 추가 — 대화상자를 닫으면 오프라인 다음 페이지 대기를 지운다 (WD-1289)', async ({
  authenticatedPage: page,
}) => {
  const nextPageRequests = await mockPaginatedCharts(page);
  const firstDialog = await openAddWidgetDialog(page);
  const firstLoadMore = firstDialog.getByRole('button', { name: /^(더 보기|불러오는 중…)$/ });

  await page.context().setOffline(true);
  try {
    await firstLoadMore.click();
    await expect(firstLoadMore).toHaveText('불러오는 중…');
    await expect(
      firstDialog.getByText('인터넷 연결이 없어 차트 목록을 불러오지 못하고 있습니다. 연결되면 자동으로 다시 불러옵니다.'),
    ).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(firstDialog).toHaveCount(0);
    await page.getByRole('button', { name: '차트 추가' }).click();
    const reopenedDialog = page.getByRole('dialog', { name: '차트 추가' });
    const reopenedLoadMore = reopenedDialog.getByRole('button', { name: /^(더 보기|불러오는 중…)$/ });
    await expect(reopenedLoadMore).toHaveText('더 보기');
    await expect(reopenedLoadMore).not.toHaveAttribute('aria-disabled', 'true');
    await expect(
      reopenedDialog.getByText('인터넷 연결이 없어 차트 목록을 불러오지 못하고 있습니다. 연결되면 자동으로 다시 불러옵니다.'),
    ).toHaveCount(0);
  } finally {
    await page.context().setOffline(false);
  }
  await expect(page.getByRole('button', { name: /다음 페이지 차트/ })).toBeVisible();
  expect(nextPageRequests).toHaveLength(1);
});
