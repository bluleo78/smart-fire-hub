import type { Locator, Page } from '@playwright/test';

import { createAccount, createAccountPage, createTenant } from './factories/platform.factory';
import { mockApi } from './fixtures/api-mock';
import { expect, test } from './fixtures/auth.fixture';
import { expectInsideViewport, expectNoOverflow, expectTruncatedWithin, VIEWPORT_WIDTH } from './fixtures/layout';

/**
 * WD-1628: 공백 없는 긴 이름(테넌트 150자·계정 80자)이 목록의 이름 열을 밀어
 * 상태·멤버·생성일 열이 화면 밖으로 나가던 회귀를 막는 E2E.
 * 이름 칸의 max-w·truncate·title 자체는 단위 테스트가 요소 단위로 고정하므로,
 * 여기서는 (1) 이름이 실제로 폭 제한 안에서 잘리는지,
 * (2) 비이름 열이 표 가시 영역(뷰포트) 안에 남는지를 본다.
 */
const LONG_TENANT_NAME = '가'.repeat(150);
const LONG_ACCOUNT_NAME = '가'.repeat(80);

test.describe('목록 긴 이름 — 이름 열에 머무르고 다른 열이 표 안에 남는다 (WD-1628)', () => {
  // 레이아웃 단언(expectInsideViewport)의 기준 폭과 같은 뷰포트로 고정한다(긴 이름 spec 공통).
  test.use({ viewport: { width: VIEWPORT_WIDTH, height: 900 } });

  test('150자 테넌트 이름이 이름 열을 밀지 않고 상태·멤버·생성일 열이 화면 안에 남는다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', [
      createTenant({ id: 1, name: LONG_TENANT_NAME, slug: 'longname', status: 'ACTIVE', memberCount: 12, createdAt: '2026-03-04T00:21:14Z' }),
    ]);
    await page.goto('/tenants');

    // 이름 링크는 콘텐츠(전문) 기준 접근 이름으로 찾는다 — title 로 찾으면 title 단언이 헛통과가 된다.
    const nameLink = page.getByRole('link', { name: LONG_TENANT_NAME, exact: true });
    await expect(nameLink).toHaveCount(1);
    await expect(nameLink).toHaveClass(/max-w-\[20rem\]/);
    await expect(nameLink).toHaveClass(/truncate/);
    // 잘린 이름의 전문이 호버 title 로 남는다.
    await expect(nameLink).toHaveAttribute('title', LONG_TENANT_NAME);

    // 폭 제한이 실제로 먹는지 — 상자는 20rem(320px)+1px 안에, 내용(전문)은 상자보다 넓어 잘려야 한다.
    await expectTruncatedWithin(nameLink, 320, '이름 링크');

    // 상태 열 머리글이 표 가시 영역(뷰포트) 안에 보인다 — 긴 이름이 오른쪽 열을 밀어내지 않는지.
    const statusHeader = page.getByRole('columnheader', { name: '상태' });
    await expect(statusHeader).toBeVisible();
    await expectInsideViewport(statusHeader);

    // 비이름 열(식별자·상태·멤버·생성일)이 모두 뷰포트 안에 남는다 — 행은 이 표에서만 찾는다(계정 쪽과 같게).
    const table = page.getByRole('table', { name: '테넌트 목록' });
    const row = table.locator('tbody tr');
    await expect(row).toHaveCount(1);
    const cells = row.getByRole('cell');
    for (const [nth, label] of [[1, '식별자'], [2, '상태'], [3, '멤버'], [4, '생성일']] as const) {
      await expect(cells.nth(nth), `${label} 칸이 보인다`).toBeVisible();
      await expectInsideViewport(cells.nth(nth));
    }
    // 칸 안의 내용(활성 배지·멤버 수)이 실제로 그려졌는지도 본다.
    await expect(row.getByRole('cell', { name: '활성', exact: true })).toBeVisible();
    await expect(row.getByRole('cell', { name: '12', exact: true })).toBeVisible();

    // 표 스크롤 래퍼와 페이지 전체가 가로로 부풀지 않는다 — 긴 이름이 가로 스크롤의 원인이 되지 않는지.
    const wrap = await table.locator('..').evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    expect(wrap.scrollWidth, '표 래퍼의 가로 넘침').toBeLessThanOrEqual(wrap.clientWidth);
    await expectNoOverflow(page.locator('html'));
  });

  test('80자 계정 이름이 이름 열을 밀지 않고 아이디·소속·상태·생성일·작업 열이 화면 안에 남는다', async ({ authenticatedPage: page }) => {
    const longAccount = createAccount({
      id: 10,
      name: LONG_ACCOUNT_NAME,
      username: 'long@example.com',
      email: 'long@example.com',
      active: true,
    });
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([longAccount]));
    await page.goto('/accounts');

    const table = page.getByRole('table', { name: '계정 목록' });
    const row = table.locator('tbody tr');
    await expect(row).toHaveCount(1);

    // 이름 칸(첫 셀) 안의 이름 텍스트 span — 래퍼 span(inline-flex)과 텍스트 span 중 뒤쪽(텍스트 쪽)을 잡는다.
    // 접근 이름·title 이 아닌 텍스트로 찾는 이유는 위 테넌트 쪽과 같다(title 단언 헛통과 방지).
    const nameCell = row.getByRole('cell').first();
    const nameSpan = nameCell.locator('span').filter({ hasText: LONG_ACCOUNT_NAME }).last();
    await expect(nameSpan).toHaveCount(1);
    await expect(nameSpan).toHaveClass(/max-w-\[16rem\]/);
    await expect(nameSpan).toHaveClass(/truncate/);
    // 이름 전문과 userId 가 합쳐진 title 이 남는다 — 칸 title 은 두 title 이 겹치지 않게 없앴다(WD-1628 리뷰 지적 5).
    await expect(nameSpan).toHaveAttribute('title', `${LONG_ACCOUNT_NAME} (userId: 10)`);

    // 폭 제한이 실제로 먹는지 — 상자는 16rem(256px)+1px 안에, 내용은 상자보다 넓어 잘려야 한다.
    await expectTruncatedWithin(nameSpan, 256, '이름 span');

    // 상태 열 머리글이 표 가시 영역(뷰포트) 안에 보인다.
    const statusHeader = page.getByRole('columnheader', { name: '상태' });
    await expect(statusHeader).toBeVisible();
    await expectInsideViewport(statusHeader);

    // 비이름 열(아이디·소속·상태·생성일·작업)이 모두 뷰포트 안에 남는다.
    const cells = row.getByRole('cell');
    for (const [nth, label] of [[1, '아이디'], [2, '소속'], [3, '상태'], [4, '생성일'], [5, '작업']] as const) {
      await expect(cells.nth(nth), `${label} 칸이 보인다`).toBeVisible();
      await expectInsideViewport(cells.nth(nth));
    }
    // 칸 안의 내용(활성 배지)이 실제로 그려졌는지도 본다.
    await expect(row.getByRole('cell', { name: '활성', exact: true })).toBeVisible();

    // 표 스크롤 래퍼와 페이지 전체가 가로로 부풀지 않는다.
    const wrap = await table.locator('..').evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    expect(wrap.scrollWidth, '표 래퍼의 가로 넘침').toBeLessThanOrEqual(wrap.clientWidth);
    await expectNoOverflow(page.locator('html'));
  });
});

/**
 * WD-1644: 공백 없는 긴 아이디·이메일(120자)·식별자(64자)가 칸을 넓혀
 * 오른쪽 열이 화면 밖으로 나가던 회귀를 막는 E2E. 클래스는 단위 테스트가 고정하고,
 * 여기서는 실제로 폭 제한(식별자 16rem·아이디/이메일 13rem) 안에서 잘리는지와 다른 열이 뷰포트 안에 남는지를 본다.
 */
const LONG_SLUG = 'a'.repeat(64);
const LONG_USERNAME = 'a'.repeat(108) + '@example.com';
const LONG_EMAIL = 'b'.repeat(108) + '@example.com';

/** 행의 지정 칸이 보이고 뷰포트 안에 있으며, 표 래퍼·페이지 전체가 가로로 넘치지 않는지 — 세 시험 공통 단언. */
async function expectRowFits(page: Page, table: Locator, row: Locator, cols: ReadonlyArray<readonly [number, string]>) {
  const cells = row.getByRole('cell');
  for (const [nth, label] of cols) {
    await expect(cells.nth(nth), `${label} 칸이 보인다`).toBeVisible();
    await expectInsideViewport(cells.nth(nth));
  }
  await expectNoOverflow(table.locator('..'));
  await expectNoOverflow(page.locator('html'));
}

/**
 * 계정 행의 아이디 줄과 이메일 보조 줄이 각각 하나씩 있고 13rem(208px) 안에서 잘리는지 단언한다.
 * 일반·운영자 행 모두 같은 폭 제한을 받아야 하므로 두 시험이 함께 쓴다(WD-1644).
 */
async function expectAccountIdLinesTruncated(row: Locator) {
  for (const [text, label] of [[LONG_USERNAME, '아이디 줄'], [`이메일 ${LONG_EMAIL}`, '이메일 줄']] as const) {
    const line = row.getByText(text, { exact: true });
    await expect(line, `${label} 이 하나`).toHaveCount(1);
    await expectTruncatedWithin(line, 208, label);
  }
}

const ACCOUNT_COLS = [[2, '소속'], [3, '상태'], [4, '생성일'], [5, '작업']] as const;

test.describe('목록 긴 식별자·아이디 — 칸에 머무르고 다른 열이 표 안에 남는다 (WD-1644)', { tag: '@layout' }, () => {
  test.use({ viewport: { width: VIEWPORT_WIDTH, height: 900 } });

  // 가장 넓은 행(150자 이름 20rem + 64자 slug 16rem)으로 잰다 — 두 칸 폭 제한이 함께 1440 에 들어가는지.
  test('150자 이름·64자 slug 가 각 칸에서 잘리고 상태·멤버·생성일 열이 화면 안에 남는다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/tenants', [
      createTenant({ id: 1, name: LONG_TENANT_NAME, slug: LONG_SLUG, status: 'ACTIVE', memberCount: 12, createdAt: '2026-03-04T00:21:14Z' }),
    ]);
    await page.goto('/tenants');

    const table = page.getByRole('table', { name: '테넌트 목록' });
    const row = table.locator('tbody tr');
    await expect(row).toHaveCount(1);

    // 폭 제한이 실제로 먹는지 — 16rem(256px) 안에서 잘린다.
    const slugSpan = row.getByText(LONG_SLUG, { exact: true });
    await expect(slugSpan).toHaveCount(1);
    await expectTruncatedWithin(slugSpan, 256, 'slug span');

    await expectRowFits(page, table, row, [[2, '상태'], [3, '멤버'], [4, '생성일']]);
  });

  test('120자 아이디·이메일이 각각 잘리고 소속·상태·생성일·작업 열이 화면 안에 남는다', async ({ authenticatedPage: page }) => {
    const account = createAccount({ id: 10, name: '짧은이름', username: LONG_USERNAME, email: LONG_EMAIL, active: true });
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([account]));
    await page.goto('/accounts');

    const table = page.getByRole('table', { name: '계정 목록' });
    const row = table.locator('tbody tr');
    await expect(row).toHaveCount(1);

    await expectAccountIdLinesTruncated(row);

    await expectRowFits(page, table, row, ACCOUNT_COLS);
  });

  test('운영자 계정(80자 이름·120자 아이디·다른 120자 이메일)도 아이디·이메일이 잘리고 소속·상태·생성일·작업 열이 화면 안에 남고 가로 넘침이 없다', async ({ authenticatedPage: page }) => {
    // 가장 넓은 행 — 운영자 배지(이름 칸)와 작업 칸의 운영자 안내까지 겹쳐도 1440 뷰포트 안에 들어와야 한다.
    const account = createAccount({ id: 10, name: LONG_ACCOUNT_NAME, username: LONG_USERNAME, email: LONG_EMAIL, operator: true, active: true });
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([account]));
    await page.goto('/accounts');

    const table = page.getByRole('table', { name: '계정 목록' });
    const row = table.locator('tbody tr');
    await expect(row).toHaveCount(1);
    // 이름 칸의 배지만 정확히 잡는다 — 부분 일치면 작업 칸 「운영자 계정은 …」 안내도 걸려 배지가 빠져도 통과한다.
    await expect(row.getByRole('cell').first().getByText('운영자', { exact: true })).toBeVisible();
    // 운영자 행에서만 폭 클래스가 빠지는 회귀를 잡는다 — 아이디·이메일 줄도 208px 안에서 잘려야 한다.
    await expectAccountIdLinesTruncated(row);

    await expectRowFits(page, table, row, ACCOUNT_COLS);
  });
});
