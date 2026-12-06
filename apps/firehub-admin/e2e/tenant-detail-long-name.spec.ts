import { createMember, createTenant } from './factories/platform.factory';
import { mockApi } from './fixtures/api-mock';
import { expect, test } from './fixtures/auth.fixture';
import { expectInsideViewport, expectNoOverflow, VIEWPORT_WIDTH } from './fixtures/layout';

/**
 * WD-1204: 공백 없는 긴 테넌트 이름이 상세 페이지 제목(flex 자식 min-width:auto)과
 * 기본 정보 그리드(1fr 은 min-content 아래로 줄지 않음)를 가로로 넓히던 것.
 * 제목·값이 줄바꿈되고 페이지에 가로 스크롤이 생기지 않으며 버튼이 뷰포트 안에 남는지 검증한다.
 */
const LONG_NAME = 'a'.repeat(255);
const MEMBERS = [
  createMember({
    userId: 10,
    username: 'kimsb',
    email: 'kim@example.com',
    role: 'OWNER',
  }),
  createMember({
    userId: 11,
    username: 'leead',
    email: 'lee@example.com',
    role: 'ADMIN',
  }),
];

test.describe('테넌트 상세 — 공백 없는 긴 이름 (WD-1204)', () => {
  test.use({ viewport: { width: VIEWPORT_WIDTH, height: 900 } });

  test('긴 이름이 페이지를 가로로 넓히지 않고 제목·기본 정보에서 줄바꿈된다', async ({ authenticatedPage: page }) => {
    const tenant = createTenant({
      id: 1,
      name: LONG_NAME,
      slug: 'hanbit',
      status: 'ACTIVE',
      memberCount: 2,
    });
    await mockApi(page, 'GET', '/api/platform/tenants/1', tenant);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
    await page.goto('/tenants/1');
    await expect(page.getByRole('cell', { name: 'kim@example.com' })).toBeVisible();

    // 페이지 전체에 가로 스크롤이 없다.
    await expectNoOverflow(page.locator('html'));

    // 제목은 전체 이름이 보이고(잘리지 않음) 뷰포트 안에서 끝난다.
    const heading = page.getByRole('heading', { level: 1 });
    await expect(heading).toHaveText(LONG_NAME);
    await expectInsideViewport(heading);

    // 기본 정보 카드의 이름 값도 뷰포트 안에서 끝나고 넘침이 없다.
    const card = page.locator('[data-slot="card"]').filter({ hasText: '기본 정보' });
    const value = card.getByText(LONG_NAME, { exact: true });
    await expectInsideViewport(value);
    await expectNoOverflow(value);

    // 뒤로가기·정지 버튼이 뷰포트 안에 남고 찌그러지지 않는다.
    await expectInsideViewport(page.getByRole('button', { name: '목록으로 돌아가기' }));
    const suspend = await expectInsideViewport(page.getByRole('button', { name: '테넌트 정지' }));
    // 줄어들어 글자가 두 줄로 꺾이지 않았는지 높이로 한 줄(기본 버튼 36px)인지 본다.
    expect(suspend.height).toBeLessThanOrEqual(40);
  });

  test('짧은 이름은 제목 한 줄·정지 버튼 오른쪽 끝', async ({ authenticatedPage: page }) => {
    const tenant = createTenant({
      id: 1,
      name: '한빛소방',
      slug: 'hanbit',
      status: 'ACTIVE',
      memberCount: 2,
    });
    await mockApi(page, 'GET', '/api/platform/tenants/1', tenant);
    await mockApi(page, 'GET', '/api/platform/tenants/1/members', MEMBERS);
    await page.goto('/tenants/1');
    await expect(page.getByRole('cell', { name: 'kim@example.com' })).toBeVisible();

    const heading = page.getByRole('heading', { level: 1 });
    const headingBox = await expectInsideViewport(heading);
    expect(headingBox.height).toBeLessThanOrEqual(40);

    // expectInsideViewport 가 상자 없음을 분명한 단언 실패로 막고 상자를 돌려준다.
    const row = await expectInsideViewport(heading.locator('..'));
    const suspend = await expectInsideViewport(page.getByRole('button', { name: '테넌트 정지' }));
    expect(Math.abs(suspend.x + suspend.width - (row.x + row.width))).toBeLessThanOrEqual(2);
  });
});
