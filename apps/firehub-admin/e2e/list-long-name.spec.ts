import { createAccount, createAccountPage, createTenant } from './factories/platform.factory';
import { mockApi } from './fixtures/api-mock';
import { expect, test } from './fixtures/auth.fixture';
import { expectInsideViewport, expectNoOverflow, VIEWPORT_WIDTH } from './fixtures/layout';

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
    const nameBox = await nameLink.boundingBox();
    expect(nameBox, '이름 링크가 측정된다').not.toBeNull();
    expect(nameBox!.width, '이름 링크 폭 ≤ max-w-[20rem]').toBeLessThanOrEqual(321);
    const clip = await nameLink.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    expect(clip.scrollWidth, '이름 전문이 상자 폭을 넘어 잘린다').toBeGreaterThan(clip.clientWidth);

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
    const nameBox = await nameSpan.boundingBox();
    expect(nameBox, '이름 span 이 측정된다').not.toBeNull();
    expect(nameBox!.width, '이름 span 폭 ≤ max-w-[16rem]').toBeLessThanOrEqual(257);
    const clip = await nameSpan.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    expect(clip.scrollWidth, '이름 전문이 상자 폭을 넘어 잘린다').toBeGreaterThan(clip.clientWidth);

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
