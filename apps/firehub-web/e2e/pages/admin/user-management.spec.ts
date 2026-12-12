import { createUser } from '../../factories/auth.factory';
import {
  setupAdminAuth,
  setupUserDetailMocks,
  setupUserListMocks,
} from '../../fixtures/admin.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectSingleHeldRequest, holdApi } from '../../fixtures/hold-api';
import {
  expectLongValueTruncated,
  expectTableFits,
  expectValueNotTruncated,
  TABLE_LAYOUT_WIDTHS,
} from '../../fixtures/table-layout';

/**
 * 사용자 관리 페이지 E2E 테스트 — 브라우저에서만 재는 부분과 대표 흐름
 * - 목록 렌더·검색·페이지 쿼리·조회 실패 안내, 상세의 정지·역할 저장·오류 안내 같은 화면 동작은 vitest
 *   (UserListPage.test.tsx·UserDetailPage.test.tsx)가 맡는다. 여기에는 라우트 대표 흐름(@wiring), 글자 굵기·표 폭(@layout),
 *   초점·키보드·확인 창 닫힘 애니메이션 중 더블클릭(@input), 실제 브라우저 기록 이동(@flow)만 남긴다.
 * - 관리 화면 권한 가드(AdminOrPermissionRoute) 통과와 화면 안 버튼 노출을 위해 ADMIN 역할·관리 권한 코드로 users/me를 오버라이드한다.
 */
const SEARCH_PLACEHOLDER = '이름 또는 아이디로 검색...';

/** 10명짜리 목록(총 23명) — 쪽 이동·검색 복원 시험용 */
function tenUsers() {
  return Array.from({ length: 10 }, (_, i) =>
    createUser({ id: i + 1, name: `사용자 ${i + 1}`, username: `user${i + 1}`, email: `user${i + 1}@example.com` }),
  );
}

test.describe('사용자 관리 페이지', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    // 관리 화면 권한 가드(AdminOrPermissionRoute) 통과와 화면 안 버튼 노출을 위해 ADMIN 역할·관리 권한 코드로 오버라이드
    await setupAdminAuth(page);
  });

  test('사용자 행 클릭 시 상세 페이지로 이동해 사용자 정보를 보인다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    await setupUserListMocks(page, 3);
    // 상세 페이지 API 미리 모킹
    await setupUserDetailMocks(page, 1);

    await page.goto('/admin/users');
    // 목록이 라우트 → 페이지 → API → 표로 그려진다
    await expect(page.getByRole('heading', { name: '사용자 관리' })).toBeVisible();
    await expect(page.getByRole('cell', { name: '사용자 3', exact: true })).toBeVisible();

    // 아이디 칸(링크 없는 칸)을 눌러 행 onClick 이동 경로를 늘 검증한다 — 이름 칸은 링크라 클릭 위치에 따라 링크 경로가 탈 수 있다(WD-816)
    await page.getByRole('cell', { name: 'user1', exact: true }).click();

    // 상세 페이지로 이동 확인 — 이름과 아이디가 렌더링되어야 한다
    await expect(page).toHaveURL(/\/admin\/users\/1/);
    await expect(page.getByRole('heading', { name: '사용자 상세' })).toBeVisible();
    // setupUserDetailMocks는 name='테스트 사용자', username='user1'을 반환한다 (exact: true 로 'user1@example.com' 과의 strict 충돌 방지)
    await expect(page.getByText('user1', { exact: true })).toBeVisible();
  });

  test('목록의 이름이 아이디보다 굵다 — 보조 식별자가 주 식별자를 이기지 않는다 (WD-15)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupUserListMocks(page, 3);
    await page.goto('/admin/users');
    // setupUserListMocks(3): 첫 행 name='사용자 1', username='user1'
    await expect(page.getByRole('cell', { name: '사용자 1', exact: true })).toHaveCSS('font-weight', '500');
    await expect(page.getByRole('cell', { name: 'user1', exact: true })).toHaveCSS('font-weight', '400');
  });

  test('검색 초기화를 Enter 로 누르면 초점이 검색 입력으로 간다 (WD-985)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // 목록이 비어 있으면 어떤 검색어든 0건 → 검색 빈 상태의 「검색 초기화」가 보인다
    await mockApi(page, 'GET', '/api/v1/users', createPageResponse([]));
    await page.goto('/admin/users');

    const input = page.getByPlaceholder(SEARCH_PLACEHOLDER);
    await input.fill('없는말');
    const reset = page.getByRole('button', { name: '검색 초기화' });
    await expect(reset).toBeVisible();
    // 키보드로 누르면 버튼이 사라져도 초점이 body 로 떨어지지 않고 검색 입력으로 가야 한다
    await reset.focus();
    await page.keyboard.press('Enter');
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();
  });

  /** WD-283: 2페이지에서 상세에 다녀와도(브라우저 뒤로) 2페이지로 돌아온다 — 페이지가 주소 쿼리에 남는다. */
  test('2페이지에서 사용자 상세에 다녀오면(뒤로) 2페이지로 돌아온다 (WD-283)', { tag: '@flow' }, async ({ authenticatedPage: page }) => {
    const capture = await mockApi(page, 'GET', '/api/v1/users', createPageResponse(tenUsers(), { totalElements: 23 }), { capture: true });
    await setupUserDetailMocks(page, 1);

    await page.goto('/admin/users');
    await page.getByRole('button', { name: '2 페이지' }).click();
    await expect(page).toHaveURL(/[?&]page=1(&|$)/);
    await expect.poll(() => capture.lastRequest()?.searchParams.get('page')).toBe('1');

    await page.getByRole('cell', { name: '사용자 1', exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/users\/1$/);
    await page.goBack();

    // 돌아온 목록은 다시 2페이지(page=1)를 요청하고 페이지 버튼도 2페이지다
    await expect(page).toHaveURL(/\/admin\/users\?page=1$/);
    await expect.poll(() => capture.lastRequest()?.searchParams.get('page')).toBe('1');
    await expect(page.getByRole('button', { name: '2 페이지' })).toHaveAttribute('aria-current', 'page');
  });

  /** WD-283: 검색 결과에서 상세에 다녀와도(브라우저 뒤로) 검색어와 결과가 남는다. */
  test('검색 결과에서 사용자 상세에 다녀오면(뒤로) 검색어가 그대로 남는다 (WD-283)', { tag: '@flow' }, async ({ authenticatedPage: page }) => {
    const capture = await mockApi(
      page,
      'GET',
      '/api/v1/users',
      createPageResponse([createUser({ id: 1, name: '사용자 1', username: 'user1', email: 'user1@example.com' })]),
      { capture: true },
    );
    await setupUserDetailMocks(page, 1);

    await page.goto('/admin/users');
    const searchInput = page.getByPlaceholder(SEARCH_PLACEHOLDER);
    await searchInput.fill('더블');
    await expect(page).toHaveURL(/[?&]q=%EB%8D%94%EB%B8%94/);
    await expect.poll(() => capture.lastRequest()?.searchParams.get('search')).toBe('더블');

    await page.getByRole('cell', { name: '사용자 1', exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/users\/1$/);
    await page.goBack();

    await expect(searchInput).toHaveValue('더블');
    await expect.poll(() => capture.lastRequest()?.searchParams.get('search')).toBe('더블');
    // 복원된 검색어가 페이지를 첫 페이지로 되돌리는 재검색을 일으키지 않는다(page 파라미터 없음 = 0)
    await expect(page).toHaveURL(/\/admin\/users\?q=%EB%8D%94%EB%B8%94$/);
  });

  // WD-522: 멤버십 정지 확인 창의 「정지」를 더블클릭하면 PUT 이 두 번 나가고 토스트도 두 개 떴다.
  // 닫힘 애니메이션 동안 버튼이 남아 두 번째 클릭이 들어오는 것은 실제 브라우저에서만 재현된다.
  test('멤버십 정지 확인 창의 「정지」를 더블클릭해도 PUT 은 한 번만 나간다 (WD-522)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupUserDetailMocks(page, 1);
    const held = await holdApi(page, 'PUT', '/api/v1/users/1/active', 200, { id: 1, isActive: false });

    await page.goto('/admin/users/1');
    await page.getByRole('switch').click();
    await page.getByRole('alertdialog').getByRole('button', { name: '정지' }).dblclick();

    await expectSingleHeldRequest(() => held.requests.length, '더블클릭이 정지 요청을 두 번 만들었다 (WD-522)');
    expect(JSON.parse(held.requests[0] ?? '{}')).toMatchObject({ active: false });
    held.release();
  });

  // WD-816: 이름 링크가 키보드 진입점이다 — 포커스한 뒤 Enter 로 상세에 간다(행이 포커스 대상이 아님은 vitest 의 tabindex 단언이 본다)
  test('이름 링크에 포커스하고 Enter 로 상세로 간다 (WD-816)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupUserListMocks(page, 3);
    await setupUserDetailMocks(page, 1);
    await page.goto('/admin/users');

    const link = page.getByRole('link', { name: '사용자 1', exact: true });
    await link.focus();
    await expect(link).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/admin\/users\/1$/);
  });

  // WD-816: 링크 클릭이 행 onClick 으로 번지지 않아 브라우저 기록이 한 번만 쌓인다
  test('이름 링크 클릭은 한 번만 이동한다 — 뒤로 한 번이면 목록 (WD-816)', { tag: '@flow' }, async ({ authenticatedPage: page }) => {
    await setupUserListMocks(page, 3);
    await setupUserDetailMocks(page, 1);
    await page.goto('/admin/users');

    await page.getByRole('link', { name: '사용자 1', exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/users\/1$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/admin\/users$/);
  });
});

/**
 * 사용자 목록 — 띄어쓰기 없는 긴 이름·아이디·이메일 (WD-559, WD-634)
 * - 긴 값이 칸을 늘려 상태 칸이 화면 밖으로 밀렸다. 1280·1024 두 폭에서 표가 들어맞고 말줄임된다.
 */
test.describe('사용자 목록 긴 값 말줄임 (WD-559)', { tag: '@layout' }, () => {
  const LONG_NAME = '이'.repeat(50);
  const LONG_USERNAME = 'u'.repeat(60);
  const LONG_EMAIL = `${'e'.repeat(40)}@example.com`;

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
  });

  for (const width of TABLE_LAYOUT_WIDTHS) {
    test(`${width}px 에서 긴 이름·아이디·이메일이 있어도 표가 넘치지 않고 상태 칸까지 보인다`, async ({
      authenticatedPage: page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      await mockApi(page, 'GET', '/api/v1/users', createPageResponse([
        createUser({ id: 1, name: LONG_NAME, username: LONG_USERNAME, email: LONG_EMAIL }),
        createUser({ id: 2, name: '김지수', username: 'jisu@acme.io' }),
      ]));
      await page.goto('/admin/users');

      const row = page.getByRole('row').filter({ hasText: LONG_NAME });
      await expectTableFits(row.getByText('활성', { exact: true }));
      await expectLongValueTruncated(row.getByText(LONG_NAME, { exact: true }), LONG_NAME);
      await expectLongValueTruncated(row.getByText(LONG_USERNAME, { exact: true }), LONG_USERNAME);
      await expectLongValueTruncated(row.getByText(LONG_EMAIL, { exact: true }), LONG_EMAIL);
    });

    // 폭 상한이 좁으면 보통 이메일까지 잘린다. 둘째 행(짧은 이름·아이디 + 40자 이메일)은 WD-634 리뷰 사례 —
    // 칸을 고정 비율로 묶으면 옆 칸이 비어도 이메일이 잘렸다.
    test(`${width}px 에서 평범한 길이의 이름·아이디·이메일은 잘리지 않는다`, async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width, height: 800 });
      const NAME = '김수한무거북이와두루미';
      const USERNAME = 'firstname.lastname';
      const EMAIL = 'firstname.lastname@company.co.kr';
      const SHORT_NAME = '김지수';
      const EMAIL_40 = 'jisoo.kim.dataplatform@firehub-sample.kr';
      await mockApi(
        page,
        'GET',
        '/api/v1/users',
        createPageResponse([
          createUser({ id: 1, name: NAME, username: USERNAME, email: EMAIL }),
          createUser({ id: 2, name: SHORT_NAME, username: 'jisoo', email: EMAIL_40 }),
        ]),
      );
      await page.goto('/admin/users');

      const row = page.getByRole('row').filter({ hasText: NAME });
      await expectTableFits(row.getByText('활성', { exact: true }));
      await expectValueNotTruncated(row.getByText(NAME, { exact: true }));
      await expectValueNotTruncated(row.getByText(USERNAME, { exact: true }));
      await expectValueNotTruncated(row.getByText(EMAIL, { exact: true }));
      const row2 = page.getByRole('row').filter({ hasText: SHORT_NAME });
      await expectValueNotTruncated(row2.getByText(EMAIL_40, { exact: true }));
    });
  }
});
