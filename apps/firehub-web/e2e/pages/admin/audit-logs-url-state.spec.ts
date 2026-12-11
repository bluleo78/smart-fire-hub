import type { Page } from '@playwright/test';

import { createAuditLogs } from '../../factories/admin.factory';
import { createUserDetail } from '../../factories/auth.factory';
import { setupAdminAuth, setupAuditLogMocks } from '../../fixtures/admin.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { fillInOneTask } from '../../fixtures/fill-in-one-task';
import { PAUSE_SETTLE_MS, pausePermissionsQuery } from '../../fixtures/permissions-offline.fixture';

/**
 * 감사 로그 필터·페이지를 주소(쿼리)에 담는 동작 검증 (WD-1252)
 * - 필터가 주소에 담기고 기본값은 빠지는지, 주소로 들어오면(새로고침) 칸과 API 파라미터가 복원되는지,
 *   잘못된 값은 기본으로 읽는지, 필터 변경 시 page 가 지워지는지, 초기화가 필터 키만 지우고 size 는 남기는지.
 */

/** 시작·종료 날짜 칸을 한 작업 안에서 연달아 바꾼다 — 첫 변경이 다시 그려지기 전에 둘째 변경 핸들러가 불린다 */
function fillDatesInOneTask(page: Page, from: string, to: string) {
  return fillInOneTask(page, [
    [page.getByLabel('시작 날짜'), from],
    [page.getByLabel('종료 날짜'), to],
  ]);
}

/** 감사 로그 GET 요청의 쿼리를 모은다 — 마지막 요소가 가장 최근 요청 */
async function captureAuditQueries(page: Page): Promise<URLSearchParams[]> {
  const queries: URLSearchParams[] = [];
  await page.route(
    (url) => url.pathname === '/api/v1/admin/audit-logs',
    (route) => {
      queries.push(new URL(route.request().url()).searchParams);
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        // 여러 쪽(총 200건/크기 50 → 4쪽)으로 응답해 page=1 이 범위 밖으로 되돌려지지 않게 한다
        body: JSON.stringify(createPageResponse(createAuditLogs(5), { totalElements: 200, totalPages: 4 })),
      });
    },
  );
  return queries;
}

/** WD-1386: 검색어 foo 의 3쪽(page=2)으로 들어가 첫 요청을 확인하고 요청 기록을 돌려준다 */
async function openAuditPage3WithFoo(page: Page): Promise<URLSearchParams[]> {
  const queries = await captureAuditQueries(page);
  await page.goto('/admin/audit-logs?q=foo&page=2');
  await expect.poll(() => queries.at(-1)?.get('page')).toBe('2');
  expect(queries.at(-1)?.get('search')).toBe('foo');
  return queries;
}

/** WD-1386: 검색칸의 기존 검색어 뒤에 글자를 덧붙인다 */
async function appendToSearch(page: Page, key: string) {
  const input = page.getByPlaceholder('설명으로 검색...');
  await input.press('End');
  await input.press(key);
}

test.describe('감사 로그 주소 상태 (WD-1252)', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await setupAuditLogMocks(page);
  });

  test('필터를 걸면 주소에 담기고 기본값은 빠진다', async ({ authenticatedPage: page }) => {
    await captureAuditQueries(page);
    await page.goto('/admin/audit-logs');

    const search = page.getByPlaceholder('설명으로 검색...');
    // 한 글자씩 입력해 연속 주소 쓰기에서도 값·포커스가 유지되는지 본다(fill 은 한 번에 넣어 이를 검증하지 못한다)
    await search.pressSequentially('로그인abc', { delay: 20 });
    await expect(search).toHaveValue('로그인abc');
    await expect(search).toBeFocused();
    await expect(page).toHaveURL(/[?&]q=%EB%A1%9C%EA%B7%B8%EC%9D%B8abc(&|$)/);

    await page.getByRole('combobox', { name: '결과 필터' }).click();
    await page.getByRole('option', { name: '실패' }).click();
    await expect(page).toHaveURL(/[?&]result=FAILURE(&|$)/);

    await page.getByRole('combobox', { name: '결과 필터' }).click();
    await page.getByRole('option', { name: '전체 결과' }).click();
    await expect(page).not.toHaveURL(/[?&]result=/);
  });

  test('주소로 들어오면(새로고침) 필터 칸과 API 파라미터가 살아 있다', async ({ authenticatedPage: page }) => {
    const queries = await captureAuditQueries(page);
    await page.goto('/admin/audit-logs?q=abc&result=FAILURE&from=2026-04-01&to=2026-04-30&page=1&size=50');

    const verify = async () => {
      await expect(page.getByPlaceholder('설명으로 검색...')).toHaveValue('abc');
      await expect(page.getByLabel('시작 날짜')).toHaveValue('2026-04-01');
      await expect(page.getByLabel('종료 날짜')).toHaveValue('2026-04-30');
      await expect.poll(() => queries.at(-1)?.get('search')).toBe('abc');
      const last = queries.at(-1)!;
      expect(last.get('result')).toBe('FAILURE');
      expect(last.get('page')).toBe('1');
      expect(last.get('size')).toBe('50');
      expect(last.get('startDate')).toMatch(/^2026-0(3-31|4-01)T/);
    };
    await verify();
    await page.reload();
    await verify();
  });

  // 자체 리뷰: 다시 그려지기 전에 서로 다른 키를 연달아 써도(종료일 → 시작일) 앞선 쓰기를 잃지 않는다
  test('서로 다른 필터를 연달아 바꿔도 둘 다 주소에 남는다', async ({ authenticatedPage: page }) => {
    await captureAuditQueries(page);
    await page.goto('/admin/audit-logs');

    await page.getByLabel('종료 날짜').fill('2026-04-30');
    await page.getByLabel('시작 날짜').fill('2026-04-01');

    await expect(page).toHaveURL(/[?&]to=2026-04-30(&|$)/);
    await expect(page).toHaveURL(/[?&]from=2026-04-01(&|$)/);
  });

  // 자체 리뷰: 불러온 사용자 목록(최대 100명) 밖의 userId 는 빈 칸 대신 「사용자 #<id>」로 보여 걸린 필터를 알 수 있다
  test('목록에 없는 사용자 userId 는 「사용자 #id」로 보인다', async ({ authenticatedPage: page }) => {
    const queries = await captureAuditQueries(page);
    await page.goto('/admin/audit-logs?userId=250');

    await expect(page.getByRole('combobox', { name: '사용자 필터' })).toHaveText('사용자 #250');
    await expect.poll(() => queries.at(-1)?.get('userId')).toBe('250');
  });

  // WD-1404 리뷰 후속: 숨은 글자 표기로 서로 다른 두 사용자의 라벨이 같아져도 고른 사용자 한 행만 강조된다(항목 값=사용자 id)
  test('라벨이 같은 두 사용자 중 고른 사용자만 강조된다 (WD-1404 리뷰 후속)', async ({ authenticatedPage: page }) => {
    // 7번 이름의 숨은 글자(U+200B)는 「\u200B」 로 보이므로 8번 이름(글자 그대로 \u200B)과 라벨이 같다
    const twins = [
      createUserDetail({ id: 7, name: 'kim\u200b', username: 'kim@example.com' }),
      createUserDetail({ id: 8, name: 'kim\\u200B', username: 'kim@example.com' }),
    ];
    await mockApi(page, 'GET', '/api/v1/users', createPageResponse(twins));
    const queries = await captureAuditQueries(page);
    await page.goto('/admin/audit-logs?userId=8');
    await expect.poll(() => queries.at(-1)?.get('userId')).toBe('8');

    await page.getByRole('combobox', { name: '사용자 필터' }).click();
    const twinOptions = page.getByRole('option', { name: 'kim\\u200B (kim@example.com)' });
    await expect(twinOptions).toHaveCount(2);
    await expect(twinOptions.nth(0)).toHaveAttribute('aria-selected', 'false');
    await expect(twinOptions.nth(1)).toHaveAttribute('aria-selected', 'true');

    // 강조되지 않은 7번을 고르면 7번으로 필터가 바뀐다 — 같은 라벨이어도 값으로 고른다
    await twinOptions.nth(0).click();
    await expect.poll(() => queries.at(-1)?.get('userId')).toBe('7');
  });

  test('필터를 바꾸면 page 가 지워진다', async ({ authenticatedPage: page }) => {
    await captureAuditQueries(page);
    await page.goto('/admin/audit-logs?page=1');
    await expect(page).toHaveURL(/[?&]page=1/);

    await page.getByRole('combobox', { name: '결과 필터' }).click();
    await page.getByRole('option', { name: '성공' }).click();
    await expect(page).toHaveURL(/[?&]result=SUCCESS(&|$)/);
    await expect(page).not.toHaveURL(/[?&]page=/);
  });

  test('잘못된 주소 값은 기본으로 읽는다', async ({ authenticatedPage: page }) => {
    const queries = await captureAuditQueries(page);
    await page.goto('/admin/audit-logs?action=NOPE&userId=abc&from=2026-13-40&size=7&page=x');

    await expect(page.getByRole('table', { name: '감사 로그' })).toBeVisible();
    await expect.poll(() => queries.length).toBeGreaterThan(0);
    const last = queries.at(-1)!;
    expect(last.has('actionType')).toBe(false);
    expect(last.has('userId')).toBe(false);
    expect(last.has('startDate')).toBe(false);
    expect(last.get('size')).toBe('20');
    expect(last.get('page')).toBe('0');
    await expect(page.locator('[data-sonner-toast][data-type="error"]')).toHaveCount(0);
  });

  test('필터 초기화는 필터 키만 지우고 size 는 남긴다', async ({ authenticatedPage: page }) => {
    // 필터가 걸린 빈 결과여야 「필터 초기화」 버튼이 나온다. 페이지 크기(size)는 필터가 아니라 초기화 대상이 아니다
    await page.route(
      (url) => url.pathname === '/api/v1/admin/audit-logs',
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(createPageResponse([])),
        }),
    );
    await page.goto('/admin/audit-logs?q=abc&result=FAILURE&from=2026-04-01&to=2026-04-30&page=2&size=50');
    await page.getByRole('button', { name: '필터 초기화' }).click();
    // 초기화 뒤 남는 키는 size 하나뿐이어야 한다
    await expect(page).toHaveURL(/\/admin\/audit-logs\?size=50$/);
  });

  test('권한을 아직 모르는 채 들어온 ADMIN 도 주소의 userId 필터가 모든 요청에 걸린다 (리뷰 후속)', async ({ authenticatedPage: page }) => {
    // 가드는 권한을 받을 때까지 골격이라, 권한을 모른 채 화면이 그려지는 것은 오프라인으로 들어온 ADMIN 뿐이다(WD-1234).
    // 그때 userId 를 빈 값으로 읽으면 연결되는 순간 거르지 않은 목록 요청이 먼저 나갔다.
    const queries = await captureAuditQueries(page);
    const permissions = await pausePermissionsQuery(page, '/admin/audit-logs?userId=5', ['audit:read', 'user:read']);

    await expect(page.getByRole('heading', { level: 1, name: '감사 로그' })).toBeVisible();
    await permissions.open();

    await expect(page.getByRole('combobox', { name: '사용자 필터' })).toBeVisible();
    await expect.poll(() => queries.length).toBeGreaterThan(0);
    await page.waitForTimeout(PAUSE_SETTLE_MS);
    expect(queries.map((q) => q.get('userId'))).toEqual(queries.map(() => '5'));
  });

  test('주소의 시작일이 종료일보다 늦으면 기본(날짜 미지정)으로 읽는다 (리뷰 후속)', async ({ authenticatedPage: page }) => {
    const queries = await captureAuditQueries(page);
    await page.goto('/admin/audit-logs?from=2026-05-01&to=2026-04-01');

    await expect(page.getByRole('table', { name: '감사 로그' })).toBeVisible();
    await expect.poll(() => queries.length).toBeGreaterThan(0);
    for (const q of queries) {
      expect(q.has('startDate')).toBe(false);
      expect(q.has('endDate')).toBe(false);
    }
    await expect(page.getByLabel('시작 날짜')).toHaveValue('');
    await expect(page.getByLabel('종료 날짜')).toHaveValue('');
    await expect(page.getByText('날짜 범위가 올바르지 않습니다')).toHaveCount(0);

    // 날짜를 고치면 주소에 남아 있던 반대쪽 값이 되살아나지 않는다
    await page.getByLabel('시작 날짜').fill('2026-03-01');
    await expect(page).toHaveURL(/[?&]from=2026-03-01(&|$)/);
    await expect(page).not.toHaveURL(/[?&]to=/);
    await expect(page.getByLabel('종료 날짜')).toHaveValue('');
  });

  test('화면에서 시작일을 종료일보다 늦게 고치면 칸은 그대로 두고 안내를 보인다 (#541 유지)', async ({ authenticatedPage: page }) => {
    await captureAuditQueries(page);
    await page.goto('/admin/audit-logs?to=2026-04-01');
    await page.getByLabel('시작 날짜').fill('2026-05-01');

    await expect(page.getByLabel('시작 날짜')).toHaveValue('2026-05-01');
    await expect(page.getByLabel('종료 날짜')).toHaveValue('2026-04-01');
    await expect(page.getByText('날짜 범위가 올바르지 않습니다').first()).toBeVisible();
  });

  test('다시 그려지기 전에 두 날짜 칸을 연달아 고쳐도 두 값이 모두 남는다 (리뷰 후속)', async ({ authenticatedPage: page }) => {
    const queries = await captureAuditQueries(page);
    await page.goto('/admin/audit-logs');
    await expect(page.getByLabel('시작 날짜')).toBeVisible();

    await fillDatesInOneTask(page, '2026-03-01', '2026-04-01');

    await expect(page).toHaveURL(/[?&]from=2026-03-01(&|$)/);
    await expect(page).toHaveURL(/[?&]to=2026-04-01(&|$)/);
    await expect(page.getByLabel('시작 날짜')).toHaveValue('2026-03-01');
    await expect(page.getByLabel('종료 날짜')).toHaveValue('2026-04-01');
    // 마지막 목록 요청에 두 날짜가 모두 실린다(어느 쪽도 옛 값·빈 값으로 되돌아가지 않음)
    await expect
      .poll(() => {
        const last = queries.at(-1);
        return Boolean(last?.has('startDate') && last.has('endDate'));
      })
      .toBe(true);
  });

  test('연달아 고쳐 만든 역전 범위는 칸에 남고 안내를 보인다 (리뷰 후속, #541)', async ({ authenticatedPage: page }) => {
    const queries = await captureAuditQueries(page);
    await page.goto('/admin/audit-logs');
    await expect(page.getByLabel('시작 날짜')).toBeVisible();

    await fillDatesInOneTask(page, '2026-05-01', '2026-04-01');

    await expect(page).toHaveURL(/[?&]from=2026-05-01(&|$)/);
    await expect(page).toHaveURL(/[?&]to=2026-04-01(&|$)/);
    await expect(page.getByLabel('시작 날짜')).toHaveValue('2026-05-01');
    await expect(page.getByLabel('종료 날짜')).toHaveValue('2026-04-01');
    await expect(page.getByText('날짜 범위가 올바르지 않습니다').first()).toBeVisible();
    // 역전된 동안 요청은 보류된다 — 두 날짜가 함께 실린 요청은 하나도 없다
    await page.waitForTimeout(PAUSE_SETTLE_MS);
    expect(queries.filter((q) => q.has('startDate') && q.has('endDate'))).toHaveLength(0);
  });

  test('형식이 틀린 반대쪽 날짜는 날짜를 고칠 때 주소에서 지운다 (리뷰 후속)', async ({ authenticatedPage: page }) => {
    await captureAuditQueries(page);
    await page.goto('/admin/audit-logs?to=2026-13-40');
    await expect(page.getByLabel('종료 날짜')).toHaveValue('');

    await page.getByLabel('시작 날짜').fill('2026-03-01');
    await expect(page).toHaveURL(/[?&]from=2026-03-01(&|$)/);
    await expect(page).not.toHaveURL(/[?&]to=/);
  });

  test('사용자 조회 권한이 없으면 주소의 userId 필터를 API 에 걸지 않는다', async ({ authenticatedPage: page }) => {
    // 드롭다운이 숨겨져 풀 수 없는 필터가 걸리지 않아야 한다 — 비 ADMIN 에게 user:read 없이 audit:read 만 부여
    // (ADMIN 은 권한 코드와 상관없이 사용자를 읽는다 — 리뷰 후속)
    await mockApi(page, 'GET', '/api/v1/users/me', createUserDetail());
    await mockApi(page, 'GET', '/api/v1/auth/me/permissions', ['audit:read']);
    const queries = await captureAuditQueries(page);
    await page.goto('/admin/audit-logs?userId=5');

    await expect(page.getByRole('table', { name: '감사 로그' })).toBeVisible();
    await expect.poll(() => queries.length).toBeGreaterThan(0);
    await expect(page.getByRole('combobox', { name: '사용자 필터' })).toHaveCount(0);
    for (const q of queries) {
      expect(q.has('userId')).toBe(false);
    }
  });
  // WD-1386: 디바운스(300ms) 중에는 주소가 이미 page 없음(0쪽)이지만 조회는 아직 옛 검색어 — 옛 검색어의 첫 쪽 낭비 요청이 나가면 안 된다
  test('3쪽에서 검색어를 입력하면 옛 검색어 첫 쪽 요청 없이 새 검색어 첫 쪽만 요청한다 (WD-1386)', async ({ authenticatedPage: page }) => {
    const queries = await openAuditPage3WithFoo(page);
    const before = queries.length;
    await appendToSearch(page, 'x');
    await expect(page).toHaveURL(/[?&]q=foox(&|$)/);
    await expect(page).not.toHaveURL(/[?&]page=/);
    await expect.poll(() => queries.at(-1)?.get('search')).toBe('foox');
    expect(queries.at(-1)?.get('page')).toBe('0');

    await page.waitForTimeout(500);
    const after = queries.slice(before);
    expect(after).toHaveLength(1);
    expect(after[0].get('search')).toBe('foox');
    expect(after[0].get('page')).toBe('0');
  });

  // WD-1386 자체 리뷰: 디바운스 중 다른 필터를 바꾸면 옛 쪽(2)을 붙잡지 않는다 — 새 필터에 없는 쪽을 받아 빈 목록이 깜빡이지 않게.
  // 300ms 안에 필터를 바꾸는 순서를 확실히 만들려고 브라우저 시계를 멈춰 디바운스가 끝나지 않게 둔다.
  test('디바운스 중 결과 필터를 바꾸면 옛 쪽이 아니라 첫 쪽으로 조회한다 (WD-1386)', async ({ authenticatedPage: page }) => {
    await page.clock.install();
    const queries = await openAuditPage3WithFoo(page);
    // 브라우저 지금 시각 바로 뒤에 멈춘다 — 크게 앞당기면 그 사이 쌓인 타이머(조회 재시도 등)가 한꺼번에 돌아 요청이 섞인다
    const now = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(now + 100);

    const before = queries.length;
    await appendToSearch(page, 'x');
    await page.getByRole('combobox', { name: '결과 필터' }).click();
    await page.getByRole('option', { name: '성공' }).click();
    await expect(page).toHaveURL(/[?&]result=SUCCESS(&|$)/);
    // 디바운스 중(검색어 미확정) 새 필터 요청은 첫 쪽이어야 한다
    await expect.poll(() => queries.at(-1)?.get('result')).toBe('SUCCESS');
    expect(queries.at(-1)?.get('search')).toBe('foo');
    expect(queries.at(-1)?.get('page')).toBe('0');

    // 시계를 다시 돌려 디바운스를 끝내면 새 검색어 첫 쪽으로 조회한다
    await page.clock.resume();
    await expect.poll(() => queries.at(-1)?.get('search')).toBe('foox');
    expect(queries.at(-1)?.get('page')).toBe('0');
    expect(queries.slice(before).some((q) => q.get('page') === '2')).toBe(false);
  });
});
