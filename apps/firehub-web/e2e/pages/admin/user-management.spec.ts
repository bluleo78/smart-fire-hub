import { MEMBER_GONE_MESSAGE, USER_NOT_IN_WORKSPACE_CODE } from '../../../src/lib/api-error';
import { createRole, createUser, createUserDetail } from '../../factories/auth.factory';
import {
  setupAdminAuth,
  setupUserDetailMocks,
  setupUserListMocks,
} from '../../fixtures/admin.fixture';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { clickInOneTask } from '../../fixtures/click-in-one-task';
import { expectSingleHeldRequest, holdApi } from '../../fixtures/hold-api';
import { expectTableErrorAlert } from '../../fixtures/table-error-alert';
import {
  expectLongValueTruncated,
  expectTableFits,
  expectValueNotTruncated,
  TABLE_LAYOUT_WIDTHS,
} from '../../fixtures/table-layout';

/**
 * 사용자 관리 페이지 E2E 테스트
 * - 사용자 목록 및 상세 페이지 UI를 검증한다.
 * - 관리 화면 권한 가드(AdminOrPermissionRoute) 통과와 화면 안 버튼 노출을 위해 ADMIN 역할·관리 권한 코드로 users/me를 오버라이드한다.
 */
test.describe('사용자 관리 페이지', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    // 관리 화면 권한 가드(AdminOrPermissionRoute) 통과와 화면 안 버튼 노출을 위해 ADMIN 역할·관리 권한 코드로 오버라이드
    await setupAdminAuth(page);
  });

  test('목록: 운영자가 비활성화한 계정은 멤버십 배지 옆에 계정 배지가 붙는다 (WD-3)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/users', createPageResponse([
      createUser({ id: 1, name: '양동희', username: 'dh@acme.io', accountActive: true }),
      createUser({ id: 5, name: '김지수', username: 'jisu@acme.io', accountActive: false }),
      createUser({ id: 6, name: '박정지', username: 'park@acme.io', isActive: false, accountActive: false }),
    ]));
    await page.goto('/admin/users');

    const jisu = page.getByRole('row').filter({ hasText: '김지수' });
    await expect(jisu).toBeVisible();
    await expect(jisu.getByText('활성', { exact: true })).toBeVisible();
    await expect(jisu.getByText('계정 비활성(운영자)', { exact: true })).toHaveAttribute('data-status', 'warning');

    // 멤버십 정지 + 전역 비활성: 두 배지가 같은 행에서 서로를 가리지 않는다.
    const park = page.getByRole('row').filter({ hasText: '박정지' });
    await expect(park).toBeVisible();
    await expect(park.getByText('정지', { exact: true })).toBeVisible();
    await expect(park.getByText('계정 비활성(운영자)', { exact: true })).toBeVisible();

    // 음성 대조: 행이 그려졌음을 먼저 확인한 뒤 배지가 없음을 단언한다.
    const dh = page.getByRole('row').filter({ hasText: '양동희' });
    await expect(dh).toBeVisible();
    await expect(dh.getByText('계정 비활성(운영자)')).toHaveCount(0);
  });

  test('사용자 목록이 올바르게 렌더링된다', { tag: '@smoke' }, async ({ authenticatedPage: page }) => {
    // 3명의 사용자 목록 모킹
    await setupUserListMocks(page, 3);
    await page.goto('/admin/users');

    // 페이지 제목 확인
    await expect(page.getByRole('heading', { name: '사용자 관리' })).toBeVisible();

    // 테이블 헤더 컬럼 확인
    await expect(page.getByRole('columnheader', { name: '이름' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '아이디' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '이메일' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '상태' })).toBeVisible();

    // 행 개수 확인: 헤더 row 1개 + 데이터 row 3개 (데이터 행은 표 행 의미를 지켜 role="button" 이 아니다, WD-816)
    await expect(page.getByRole('row')).toHaveCount(4);

    // 첫 번째 데이터 행의 셀 내용 확인 — 아이디(username), 이메일이 올바르게 렌더링되는지 검증
    await expect(page.getByRole('cell', { name: 'user1', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: 'user1@example.com', exact: true })).toBeVisible();

    // 사용자 행이 렌더링되는지 확인
    await expect(page.getByRole('cell', { name: '사용자 1', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '사용자 3', exact: true })).toBeVisible();
  });

  test('목록의 이름이 아이디보다 굵다 — 보조 식별자가 주 식별자를 이기지 않는다 (WD-15)', async ({ authenticatedPage: page }) => {
    await setupUserListMocks(page, 3);
    await page.goto('/admin/users');
    // setupUserListMocks(3): 첫 행 name='사용자 1', username='user1'
    await expect(page.getByRole('cell', { name: '사용자 1', exact: true })).toHaveCSS('font-weight', '500');
    await expect(page.getByRole('cell', { name: 'user1', exact: true })).toHaveCSS('font-weight', '400');
  });

  test('빈 목록일 때 빈 상태 메시지를 표시한다', async ({ authenticatedPage: page }) => {
    // 빈 목록 응답 모킹
    await mockApi(page, 'GET', '/api/v1/users', createPageResponse([]));
    await page.goto('/admin/users');

    // 빈 상태 메시지 확인
    await expect(page.getByText('사용자가 없습니다.')).toBeVisible();
  });

  test('검색 입력 필드가 렌더링된다', async ({ authenticatedPage: page }) => {
    // 검색 요청 캡처를 위해 goto 이전에 mockApi capture 설정
    const capture = await mockApi(page, 'GET', '/api/v1/users', createPageResponse(
      Array.from({ length: 3 }, (_, i) => ({
        id: i + 1,
        name: `사용자 ${i + 1}`,
        username: `user${i + 1}`,
        email: `user${i + 1}@example.com`,
        active: true,
        roles: [],
      })),
    ), { capture: true });

    await page.goto('/admin/users');

    // 검색 입력 필드 확인
    const searchInput = page.getByPlaceholder('이름 또는 아이디로 검색...');
    await expect(searchInput).toBeVisible();

    // 검색어 입력 → 디바운스 뒤 검색 파라미터로 재호출될 때까지 기다린다(고정 대기·if 가드 제거 — WD-257)
    await searchInput.fill('사용자');
    await expect.poll(() => capture.lastRequest()?.searchParams.get('search')).toBe('사용자');

    // 검색 필드에 입력값 유지 확인
    await expect(searchInput).toHaveValue('사용자');
  });

  test('검색 초기화를 Enter 로 누르면 초점이 검색 입력으로 간다 (WD-985)', async ({ authenticatedPage: page }) => {
    // 목록이 비어 있으면 어떤 검색어든 0건 → 검색 빈 상태의 「검색 초기화」가 보인다
    await mockApi(page, 'GET', '/api/v1/users', createPageResponse([]));
    await page.goto('/admin/users');

    const input = page.getByPlaceholder('이름 또는 아이디로 검색...');
    await input.fill('없는말');
    const reset = page.getByRole('button', { name: '검색 초기화' });
    await expect(reset).toBeVisible();
    // 키보드로 누르면 버튼이 사라져도 초점이 body 로 떨어지지 않고 검색 입력으로 가야 한다
    await reset.focus();
    await page.keyboard.press('Enter');
    await expect(input).toHaveValue('');
    await expect(input).toBeFocused();
  });

  /** WD-283: 2페이지에서 상세에 다녀와도(뒤로) 2페이지로 돌아온다 — 페이지가 주소 쿼리에 남는다. */
  test('2페이지에서 사용자 상세에 다녀오면 2페이지로 돌아온다 (WD-283)', async ({ authenticatedPage: page }) => {
    const users = Array.from({ length: 10 }, (_, i) =>
      createUser({ id: i + 1, name: `사용자 ${i + 1}`, username: `user${i + 1}`, email: `user${i + 1}@example.com` }),
    );
    const capture = await mockApi(page, 'GET', '/api/v1/users', createPageResponse(users, { totalElements: 23 }), { capture: true });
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

  /** WD-283: 상세 화면의 「목록으로 돌아가기」 버튼도 보던 페이지·검색어로 돌아간다. */
  test('상세의 목록으로 돌아가기 버튼도 보던 페이지·검색어로 돌아간다 (WD-283)', async ({ authenticatedPage: page }) => {
    const users = Array.from({ length: 10 }, (_, i) =>
      createUser({ id: i + 1, name: `사용자 ${i + 1}`, username: `user${i + 1}`, email: `user${i + 1}@example.com` }),
    );
    const capture = await mockApi(page, 'GET', '/api/v1/users', createPageResponse(users, { totalElements: 23 }), { capture: true });
    await setupUserDetailMocks(page, 1);

    await page.goto('/admin/users?q=%EC%82%AC%EC%9A%A9%EC%9E%90&page=1');
    await expect(page.getByPlaceholder('이름 또는 아이디로 검색...')).toHaveValue('사용자');
    await page.getByRole('cell', { name: '사용자 1', exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/users\/1$/);

    await page.getByRole('button', { name: '목록으로 돌아가기' }).click();
    await expect(page).toHaveURL(/\/admin\/users\?q=%EC%82%AC%EC%9A%A9%EC%9E%90&page=1$/);
    await expect.poll(() => capture.lastRequest()?.searchParams.get('page')).toBe('1');
    await expect.poll(() => capture.lastRequest()?.searchParams.get('search')).toBe('사용자');
  });

  /** WD-283: 범위 밖 페이지 주소(멤버가 줄어든 뒤 돌아옴)는 빈 목록 대신 마지막 페이지로 옮긴다. */
  test('범위 밖 페이지 주소는 마지막 페이지로 옮겨진다 (WD-283)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/users', createPageResponse(
      [createUser({ id: 1, name: '사용자 1', username: 'user1', email: 'user1@example.com' })],
      { totalElements: 1 },
    ));

    await page.goto('/admin/users?page=4');
    await expect(page).toHaveURL(/\/admin\/users$/);
    await expect(page.getByRole('cell', { name: '사용자 1', exact: true })).toBeVisible();
  });

  /** WD-283: 검색 결과에서 상세에 다녀와도 검색어와 결과가 남는다. */
  test('검색 결과에서 사용자 상세에 다녀오면 검색어가 그대로 남는다 (WD-283)', async ({ authenticatedPage: page }) => {
    const capture = await mockApi(
      page,
      'GET',
      '/api/v1/users',
      createPageResponse([createUser({ id: 1, name: '사용자 1', username: 'user1', email: 'user1@example.com' })]),
      { capture: true },
    );
    await setupUserDetailMocks(page, 1);

    await page.goto('/admin/users');
    const searchInput = page.getByPlaceholder('이름 또는 아이디로 검색...');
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

  test('사용자 행 클릭 시 상세 페이지로 이동한다', async ({ authenticatedPage: page }) => {
    await setupUserListMocks(page, 3);
    // 상세 페이지 API 미리 모킹
    await setupUserDetailMocks(page, 1);

    await page.goto('/admin/users');

    // 아이디 칸(링크 없는 칸)을 눌러 행 onClick 이동 경로를 늘 검증한다 — 이름 칸은 링크라 클릭 위치에 따라 링크 경로가 탈 수 있다(WD-816)
    await page.getByRole('cell', { name: 'user1', exact: true }).click();

    // 상세 페이지로 이동 확인
    await expect(page).toHaveURL(/\/admin\/users\/1/);

    // 상세 페이지에 사용자 정보가 표시되는지 확인 — 이름과 아이디가 렌더링되어야 한다
    await expect(page.getByRole('heading', { name: '사용자 상세' })).toBeVisible();
    // setupUserDetailMocks는 name='테스트 사용자', username='user1'을 반환한다
    // exact: true로 'user1@example.com'과의 strict 충돌 방지
    await expect(page.getByText('user1', { exact: true })).toBeVisible();
  });

  test('사용자 상세 페이지에서 기본 정보가 표시된다', async ({ authenticatedPage: page }) => {
    await setupUserDetailMocks(page, 1);
    await page.goto('/admin/users/1');

    // 상세 페이지 제목 및 기본 정보 카드 확인
    await expect(page.getByRole('heading', { name: '사용자 상세' })).toBeVisible();
    await expect(page.getByText('기본 정보')).toBeVisible();

    // 팩토리 데이터 검증 — setupUserDetailMocks(1): username='user1', email='user1@example.com'
    // exact: true로 'user1@example.com'과의 strict 충돌 방지
    await expect(page.getByText('user1', { exact: true })).toBeVisible();
    await expect(page.getByText('user1@example.com')).toBeVisible();
  });

  test('사용자 상세 페이지에서 역할 할당 섹션이 표시된다', async ({ authenticatedPage: page }) => {
    await setupUserDetailMocks(page, 1);
    await page.goto('/admin/users/1');

    // 역할 할당 카드 확인
    await expect(page.getByText('역할 할당')).toBeVisible();

    // 역할 저장 버튼 확인
    await expect(page.getByRole('button', { name: '역할 저장' })).toBeVisible();

    // setupUserDetailMocks는 USER, ADMIN 역할 2개를 반환한다 — 역할 체크박스로 확인
    // 역할 이름은 <Label htmlFor="role-N">에 포함되어 있어 체크박스 accessible name으로 검색한다
    await expect(page.getByRole('checkbox', { name: /USER/ })).toBeVisible();
    await expect(page.getByRole('checkbox', { name: /ADMIN/ })).toBeVisible();
  });

  test('사용자 상세 페이지에서 뒤로 가기 버튼이 동작한다', async ({ authenticatedPage: page }) => {
    await setupUserDetailMocks(page, 1);
    // 뒤로 이동 시 목록 API도 모킹
    await setupUserListMocks(page, 3);

    await page.goto('/admin/users/1');

    // 상세 페이지 로드 완료 대기
    await expect(page.getByRole('heading', { name: '사용자 상세' })).toBeVisible();

    // 뒤로 가기 버튼 클릭 — 제목 행의 첫 번째 버튼 (ArrowLeft ghost icon 버튼)
    // 제목("사용자 상세")과 같은 flex 행에 있는 버튼을 찾는다
    const headingRow = page.locator('.flex.items-center.gap-4').first();
    await headingRow.getByRole('button').click();

    // 목록 페이지로 이동 확인
    await expect(page).toHaveURL('/admin/users');
  });

  test('활성 상태 토글 스위치가 렌더링된다', async ({ authenticatedPage: page }) => {
    await setupUserDetailMocks(page, 1);
    await page.goto('/admin/users/1');

    // 활성 상태 카드 확인
    await expect(page.getByText('이 워크스페이스에서 활성', { exact: true })).toBeVisible();

    // Switch 컴포넌트가 렌더링되는지 확인 (role="switch")
    const toggle = page.getByRole('switch');
    await expect(toggle).toBeVisible();
  });

  // #50: 활성→비활성 방향 토글 시 AlertDialog 확인 다이얼로그가 표시되어야 한다
  test('활성→비활성 토글 시 확인 다이얼로그가 표시된다 (#50)', async ({ authenticatedPage: page }) => {
    await setupUserDetailMocks(page, 1);

    // 활성 상태 변경 PUT API 캡처 설정 — goto 이전에 등록해야 한다
    const capture = await mockApi(
      page,
      'PUT',
      '/api/v1/users/1/active',
      { id: 1, isActive: false },
      { capture: true },
    );

    await page.goto('/admin/users/1');

    // 활성 상태 스위치 클릭 — 현재 active=true 이므로 비활성화 방향
    const toggle = page.getByRole('switch');
    await expect(toggle).toBeVisible();
    await toggle.click();

    // AlertDialog가 열려야 한다 — 즉시 API가 호출되면 안 된다
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await expect(page.getByText('이 워크스페이스에서만 접근이 막힙니다. 다른 워크스페이스와 계정은 영향이 없습니다. 계속하시겠습니까?')).toBeVisible();

    // 확인 버튼 클릭 → PUT /api/v1/users/1/active 호출 확인
    await page.getByRole('button', { name: '정지' }).click();
    const req = await capture.waitForRequest();
    expect(req.payload).toMatchObject({ active: false });
  });

  // WD-522: 멤버십 정지 확인 창의 「정지」를 더블클릭하면 PUT 이 두 번 나가고 토스트도 두 개 떴다.
  test('멤버십 정지 확인 창의 「정지」를 더블클릭해도 PUT 은 한 번만 나간다 (WD-522)', async ({ authenticatedPage: page }) => {
    await setupUserDetailMocks(page, 1);
    const capture = await mockApi(page, 'PUT', '/api/v1/users/1/active', { id: 1, isActive: false }, { capture: true });

    await page.goto('/admin/users/1');
    await page.getByRole('switch').click();
    await page.getByRole('alertdialog').getByRole('button', { name: '정지' }).dblclick();

    await capture.waitForRequest();
    await page.waitForTimeout(300);
    expect(capture.requests).toHaveLength(1);
    expect(capture.requests[0].payload).toMatchObject({ active: false });
  });

  // #50: 확인 다이얼로그에서 취소 시 API 호출 없이 닫혀야 한다
  test('활성→비활성 토글 확인 다이얼로그에서 취소 시 API 호출되지 않는다 (#50)', async ({ authenticatedPage: page }) => {
    await setupUserDetailMocks(page, 1);

    // API 캡처 — 취소 시 호출되지 않아야 한다
    const capture = await mockApi(
      page,
      'PUT',
      '/api/v1/users/1/active',
      { id: 1, isActive: false },
      { capture: true },
    );

    await page.goto('/admin/users/1');

    // 스위치 클릭 → AlertDialog 열림
    const toggle = page.getByRole('switch');
    await toggle.click();
    await expect(page.getByRole('alertdialog')).toBeVisible();

    // 취소 버튼 클릭 → 다이얼로그 닫힘, API 미호출
    await page.getByRole('button', { name: '취소' }).click();
    await expect(page.getByRole('alertdialog')).not.toBeVisible();

    // API가 호출되지 않았는지 확인 — 짧은 대기 후에도 요청 없어야 한다 (lastRequest()는 요청 없을 때 undefined 반환)
    await page.waitForTimeout(300);
    expect(capture.lastRequest()).toBeUndefined();

    // 스위치 상태가 변경되지 않았는지 확인 (여전히 checked)
    await expect(toggle).toBeChecked();
  });

  // #50: 비활성→활성 방향 토글 시 확인 다이얼로그 없이 즉시 API 호출되어야 한다
  test('비활성→활성 토글 시 즉시 API가 호출된다 (#50)', async ({ authenticatedPage: page }) => {
    // 비활성 사용자로 모킹
    const inactiveUser = {
      id: 1,
      name: '테스트 사용자',
      username: 'user1',
      email: 'user1@example.com',
      isActive: false,
      createdAt: '2024-01-01T00:00:00Z',
      roles: [
        { id: 1, name: 'USER', description: '일반 사용자', isSystem: true },
        { id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true },
      ],
    };
    await mockApi(page, 'GET', '/api/v1/users/1', inactiveUser);
    await mockApi(page, 'GET', '/api/v1/roles', [
      { id: 1, name: 'USER', description: '일반 사용자', isSystem: true },
      { id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true },
    ]);

    // PUT 활성화 응답 캡처
    const capture = await mockApi(
      page,
      'PUT',
      '/api/v1/users/1/active',
      { id: 1, isActive: true },
      { capture: true },
    );

    await page.goto('/admin/users/1');

    // 스위치 클릭 — 비활성→활성 방향이므로 다이얼로그 없이 즉시 API 호출
    const toggle = page.getByRole('switch');
    await expect(toggle).not.toBeChecked();
    await toggle.click();

    // AlertDialog가 열리지 않아야 한다
    await expect(page.getByRole('alertdialog')).not.toBeVisible();

    // PUT API payload 검증 — active: true 가 전달되어야 한다
    const req = await capture.waitForRequest();
    expect(req.payload).toMatchObject({ active: true });
  });

  test('사용자 활성 상태 토글 — PUT payload 검증', async ({ authenticatedPage: page }) => {
    await setupUserDetailMocks(page, 1);

    // PUT /api/v1/users/1/active 캡처 설정 — goto 이전에 등록해야 한다
    const capture = await mockApi(
      page,
      'PUT',
      '/api/v1/users/1/active',
      { id: 1, isActive: false },
      { capture: true },
    );

    await page.goto('/admin/users/1');

    // 활성 상태 스위치 클릭 — 현재 active=true 이므로 비활성화로 전환
    // #50: 비활성화 방향이므로 AlertDialog 확인이 필요하다
    const toggle = page.getByRole('switch');
    await expect(toggle).toBeVisible();
    await toggle.click();

    // AlertDialog 확인
    await expect(page.getByRole('alertdialog')).toBeVisible();
    await page.getByRole('button', { name: '정지' }).click();

    // PUT API payload 검증 — active: false 가 전달되어야 한다 (현재 isActive=true → 반전)
    const req = await capture.waitForRequest();
    expect(req.payload).toMatchObject({ active: false });
  });

  // WD-1168: 요청 중 스위치는 disabled 가 아니라 busy 다 — 고대비에서 GrayText 로 깜빡이지 않고
  // 토글을 무시해 요청은 한 번만 나간다(WD-1150·WD-511 과 같은 방식).
  test('요청 중인 활성 스위치는 disabled 가 아니고 aria-busy 이며 토글을 무시한다 (WD-1168)', async ({ authenticatedPage: page }) => {
    await setupUserDetailMocks(page, 1);
    const held = await holdApi(page, 'PUT', '/api/v1/users/1/active', 200, { id: 1, isActive: false });
    await page.goto('/admin/users/1');

    const toggle = page.getByRole('switch');
    // 옆 라벨은 Label 요소로 찾는다 — 「정지」라는 글자는 닫히는 확인 창의 「정지」 버튼과 겹쳐 strict-mode 충돌을 낸다
    const statusLabel = page.locator('label').filter({ hasText: /^(활성|정지)$/ });
    await expect(toggle).toBeChecked();
    await expect(statusLabel).toHaveText('활성');
    await toggle.click();
    await page.getByRole('alertdialog').getByRole('button', { name: '정지' }).click();
    // 확인 창이 사라질 때까지 기다린다 — 닫힘 오버레이(z-50, 200ms)가 남아 있으면 아래 스위치 클릭이 오버레이에 먹힌다
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    // 요청 중: busy 속성만 있고 disabled 는 없다
    await expect(toggle).toHaveAttribute('aria-busy', 'true');
    await expect(toggle).toHaveAttribute('aria-disabled', 'true');
    await expect(toggle, '요청 중 스위치가 disabled 로 바뀌었다 (WD-1168)').not.toHaveAttribute('disabled');
    // 요청한 값을 바로 보인다(낙관) — 스위치와 옆 라벨이 같은 값을 가리킨다
    await expect(toggle).toHaveAttribute('data-state', 'unchecked');
    await expect(statusLabel).toHaveText('정지');

    // 토글 무시 — 클릭·Enter 둘 다 요청을 더 만들지 않는다(핸들러 조기 return 이 막는다).
    // aria-disabled=true 를 Playwright 이 「비활성」으로 보므로 보통 click() 은 enabled 대기에서 멈춘다 — force 로 보낸다.
    await toggle.click({ force: true });
    await toggle.press('Enter');
    await page.waitForTimeout(300);
    expect(held.requests, '요청 중 토글이 요청을 더 만들었다 (WD-1168)').toHaveLength(1);
    // 두 번 누른 뒤에도 확인 창이 다시 뜨지 않았다
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    held.release();
    await expect(toggle).not.toHaveAttribute('aria-busy');
    // 서버가 응답한 값(비활성)이 화면에 반영됐다
    await expect(toggle).toHaveAttribute('data-state', 'unchecked');
  });

  // WD-1168: 요청이 실패하면 낙관 값이 남지 않고 원래(서버) 상태로 돌아온다.
  test('활성 스위치 요청이 실패하면 원래 상태로 돌아온다 (WD-1168)', async ({ authenticatedPage: page }) => {
    await setupUserDetailMocks(page, 1);
    const held = await holdApi(page, 'PUT', '/api/v1/users/1/active', 500, { message: 'boom' });
    await page.goto('/admin/users/1');

    const toggle = page.getByRole('switch');
    const statusLabel = page.locator('label').filter({ hasText: /^(활성|정지)$/ });
    await toggle.click();
    await page.getByRole('alertdialog').getByRole('button', { name: '정지' }).click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(toggle).toHaveAttribute('data-state', 'unchecked'); // 요청한 값(낙관)
    await expect(statusLabel, '요청 중 라벨이 스위치와 갈렸다 (WD-1168)').toHaveText('정지');

    held.release();
    await expect(toggle, '실패 후 낙관 값이 화면에 남았다 (WD-1168)').toHaveAttribute('data-state', 'checked');
    await expect(statusLabel).toHaveText('활성');
    await expect(toggle).not.toHaveAttribute('aria-busy');
  });

  // WD-1168 리뷰 후속: 정지→활성 방향(확인 창 없음)에서 같은 순간에 들어온 두 번째 토글도 PUT 은 하나만 만든다 —
  // 가드가 렌더 값(isTogglingActive) 하나뿐이면 다시 그려지기 전의 두 번째 트리거가 통과할 수 있다(동기 깃발이 함께 막는다).
  test('정지→활성 방향에서 같은 순간의 두 번째 토글도 PUT 은 한 번만 나간다 (WD-1168 리뷰 후속)', async ({
    authenticatedPage: page,
  }) => {
    await setupUserDetailMocks(page, 1);
    // 확인 창 없이 즉시 토글되는 방향을 쓰므로 정지 상태(isActive false) 사용자로 덮어쓴다
    await mockApi(page, 'GET', '/api/v1/users/1', createUserDetail({
      id: 1,
      name: '테스트 사용자',
      username: 'user1',
      email: 'user1@example.com',
      isActive: false,
    }));
    const held = await holdApi(page, 'PUT', '/api/v1/users/1/active', 200, { id: 1, isActive: true });
    await page.goto('/admin/users/1');

    const toggle = page.getByRole('switch');
    await expect(toggle).not.toBeChecked();

    // 같은 자바스크립트 작업 안에서 두 번 눌린다 — 두 번째는 첫 요청의 결과가 아직 그려지기 전에 들어온다(WD-950 공용 헬퍼)
    await clickInOneTask(page, [toggle, toggle]);
    await expectSingleHeldRequest(() => held.requests.length, '같은 순간의 두 번째 토글이 PUT 을 더 만들었다 (WD-1168 리뷰 후속)');
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    held.release();
    await expect(toggle).toHaveAttribute('data-state', 'checked');
    await expect(toggle).not.toHaveAttribute('aria-busy');
  });

  // WD-816: 행에서 button 역할을 빼고(표 행 의미 유지) 이름 칸 링크가 키보드·보조기기 진입점이 된다
  test('데이터 행은 표 행 의미를 지키고 이름 링크가 상세로 간다 (WD-816)', async ({ authenticatedPage: page }) => {
    await setupUserListMocks(page, 3);
    await page.goto('/admin/users');

    // 로딩 중에는 TableSkeletonRows 의 스켈레톤 행이 먼저 그려진다 — 그 행에도 role·tabindex 가 없어 부정 단언이
    // 데이터가 오기 전에 바로 통과해 버린다(리뷰 후속). 그래서 user1 칸이 있는 데이터 행이 보일 때까지 먼저 기다린다.
    const firstRow = page.getByRole('row').filter({ has: page.getByRole('cell', { name: 'user1', exact: true }) });
    await expect(firstRow).toBeVisible();
    await expect(firstRow).not.toHaveAttribute('role', /.+/);
    await expect(firstRow).not.toHaveAttribute('tabindex', /.+/);
    await expect(page.getByRole('button', { name: /상세 보기/ })).toHaveCount(0);
    const link = page.getByRole('link', { name: '사용자 1', exact: true });
    await expect(link).toHaveAttribute('href', '/admin/users/1');
    // 행 안의 칸이 버튼의 자식이 아니라 행(row)의 칸(cell)으로 드러난다 — 머리글 연동 자체는 브라우저 표 의미에 맡긴다
    await expect(firstRow.getByRole('cell', { name: 'user1', exact: true })).toBeVisible();
  });

  // WD-816: 이름 링크에 포커스한 뒤 Enter 로 상세에 간다(행이 포커스 대상이 아님은 위 시험의 tabindex 단언이 본다)
  test('이름 링크에 포커스하고 Enter 로 상세로 간다 (WD-816)', async ({ authenticatedPage: page }) => {
    await setupUserListMocks(page, 3);
    await setupUserDetailMocks(page, 1);
    await page.goto('/admin/users');

    const link = page.getByRole('link', { name: '사용자 1', exact: true });
    await link.focus();
    await expect(link).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/admin\/users\/1$/);
  });

  // WD-816: 링크로 가도 행 onClick 과 같은 state 를 넘겨 「목록으로 돌아가기」가 보던 위치로 돌아온다
  test('이름 링크로 상세에 가도 목록으로 돌아가기가 보던 페이지·검색어로 돌아간다 (WD-816)', async ({ authenticatedPage: page }) => {
    const users = Array.from({ length: 10 }, (_, i) =>
      createUser({ id: i + 1, name: `사용자 ${i + 1}`, username: `user${i + 1}`, email: `user${i + 1}@example.com` }),
    );
    await mockApi(page, 'GET', '/api/v1/users', createPageResponse(users, { totalElements: 23 }));
    await setupUserDetailMocks(page, 1);

    await page.goto('/admin/users?q=%EC%82%AC%EC%9A%A9%EC%9E%90&page=1');
    await expect(page.getByPlaceholder('이름 또는 아이디로 검색...')).toHaveValue('사용자');
    await page.getByRole('link', { name: '사용자 1', exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/users\/1$/);

    await page.getByRole('button', { name: '목록으로 돌아가기' }).click();
    await expect(page).toHaveURL(/\/admin\/users\?q=%EC%82%AC%EC%9A%A9%EC%9E%90&page=1$/);
  });

  // WD-816: 링크 클릭이 행 onClick 으로 번지지 않아 기록이 한 번만 쌓인다
  test('이름 링크 클릭은 한 번만 이동한다 — 뒤로 한 번이면 목록 (WD-816)', async ({ authenticatedPage: page }) => {
    await setupUserListMocks(page, 3);
    await setupUserDetailMocks(page, 1);
    await page.goto('/admin/users');

    await page.getByRole('link', { name: '사용자 1', exact: true }).click();
    await expect(page).toHaveURL(/\/admin\/users\/1$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/admin\/users$/);
  });

  // #30 회귀: SearchInput에 aria-label이 있어야 스크린리더가 접근 가능하다
  test('SearchInput에 aria-label이 설정된다 (#30)', async ({ authenticatedPage: page }) => {
    await setupUserListMocks(page, 3);
    await page.goto('/admin/users');

    // 검색 입력창에 aria-label이 설정되어 있는지 확인
    const searchInput = page.getByPlaceholder('이름 또는 아이디로 검색...');
    await expect(searchInput).toBeVisible();

    // placeholder가 aria-label로 사용되는지 확인
    const ariaLabel = await searchInput.getAttribute('aria-label');
    expect(ariaLabel).not.toBeNull();
    expect(ariaLabel).toBe('이름 또는 아이디로 검색...');
  });

  test('사용자 역할 저장 — PUT payload 검증', async ({ authenticatedPage: page }) => {
    await setupUserDetailMocks(page, 1);

    // PUT /api/v1/users/1/roles 캡처 설정 — goto 이전에 등록해야 한다
    const saveCapture = await mockApi(
      page,
      'PUT',
      '/api/v1/users/1/roles',
      { id: 1, roles: [{ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true }] },
      { capture: true },
    );
    // 저장 후 사용자 재조회 모킹
    await setupUserDetailMocks(page, 1);

    await page.goto('/admin/users/1');

    // USER 는 기본 역할이라 잠겨 있다(WD-1197) — ADMIN 체크박스만 선택한다. 확인 다이얼로그 없이 바로 저장되어야 한다.
    const userRoleCheckbox = page.getByRole('checkbox', { name: /USER/ });
    const adminRoleCheckbox = page.getByRole('checkbox', { name: /ADMIN/ });
    await expect(userRoleCheckbox).toBeDisabled();
    await adminRoleCheckbox.click();

    // 역할 저장 버튼 클릭 → 확인 다이얼로그 없이 바로 PUT /api/v1/users/1/roles 호출
    await page.getByRole('button', { name: '역할 저장' }).click();
    await expect(page.getByRole('alertdialog')).not.toBeVisible();

    // API payload 검증 — roleIds 배열이 전달되어야 한다
    const req = await saveCapture.waitForRequest();
    expect(req.payload).toHaveProperty('roleIds');
    // USER(1) 는 잠겨 있어도 payload 에 남고 ADMIN(2) 이 더해진다
    expect([...(req.payload as { roleIds: number[] }).roleIds].sort((a, b) => a - b)).toEqual([1, 2]);
  });

  // WD-1197: USER 는 기본 역할 — 체크·비활성이고 이유가 체크박스 설명으로 연결된다
  test('USER 역할은 체크·비활성이고 이유가 aria-describedby 로 연결된다 (WD-1197)', async ({ authenticatedPage: page }) => {
    await setupUserDetailMocks(page, 1);
    await page.goto('/admin/users/1');

    const userRoleCheckbox = page.getByRole('checkbox', { name: /USER/ });
    await expect(userRoleCheckbox).toBeChecked();
    await expect(userRoleCheckbox).toBeDisabled();
    await expect(userRoleCheckbox).toHaveAccessibleDescription('기본 역할이라 뺄 수 없습니다');
    // ADMIN 줄에는 USER 문구가 섞이지 않는다
    await expect(page.getByRole('checkbox', { name: /ADMIN/ })).not.toHaveAccessibleDescription('기본 역할이라 뺄 수 없습니다');
  });

  test('USER 외 역할을 모두 빼고 저장하면 확인 창 없이 USER 만 담아 저장된다 (WD-1197)', async ({ authenticatedPage: page }) => {
    const user = createUserDetail({
      id: 1, name: '테스트 사용자', username: 'user1', email: 'user1@example.com',
      roles: [
        createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true }),
        createRole({ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true }),
      ],
    });
    await mockApi(page, 'GET', '/api/v1/users/1', user);
    await mockApi(page, 'GET', '/api/v1/roles', [
      createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true }),
      createRole({ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true }),
    ]);
    const saveCapture = await mockApi(page, 'PUT', '/api/v1/users/1/roles', {}, { capture: true });

    await page.goto('/admin/users/1');
    const adminRoleCheckbox = page.getByRole('checkbox', { name: /ADMIN/ });
    await expect(adminRoleCheckbox).toBeChecked();
    await adminRoleCheckbox.click();
    await expect(adminRoleCheckbox).not.toBeChecked();

    await page.getByRole('button', { name: '역할 저장' }).click();
    await expect(page.getByRole('alertdialog')).toHaveCount(0);

    const req = await saveCapture.waitForRequest();
    expect((req.payload as { roleIds: number[] }).roleIds).toEqual([1]);
    await expect(page.getByText('역할이 저장되었습니다.')).toBeVisible();
  });

  test('USER 가 빠진 회원도 USER 를 체크로 보이고 저장 payload 에 넣는다 (WD-1197)', async ({ authenticatedPage: page }) => {
    // 옛 회원 — roles 에 USER 가 없다
    await mockApi(page, 'GET', '/api/v1/users/1', createUserDetail({
      id: 1, name: '테스트 사용자', username: 'user1', email: 'user1@example.com',
      roles: [createRole({ id: 3, name: 'EDITOR', description: '편집자', isSystem: false })],
    }));
    await mockApi(page, 'GET', '/api/v1/roles', [
      createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true }),
      createRole({ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true }),
      createRole({ id: 3, name: 'EDITOR', description: '편집자', isSystem: false }),
    ]);
    const saveCapture = await mockApi(page, 'PUT', '/api/v1/users/1/roles', {}, { capture: true });

    await page.goto('/admin/users/1');
    await expect(page.getByRole('checkbox', { name: /USER/ })).toBeChecked();
    await page.getByRole('checkbox', { name: /ADMIN/ }).click();
    await page.getByRole('button', { name: '역할 저장' }).click();

    const req = await saveCapture.waitForRequest();
    expect([...(req.payload as { roleIds: number[] }).roleIds].sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });

  /**
   * 이슈 #636 회귀 방지 — 사용자 상세 페이지는 useUnsavedChangesGuard 자체를 호출하지 않고
   * 역할 체크박스 dirty 계산도 없어, "목록으로 돌아가기" 버튼이 경고 없이 즉시 이동하던 결함.
   */
  test.describe('이슈 #636 — 미저장 변경 가드', () => {
    test('역할 체크박스 dirty 상태에서 "목록으로 돌아가기" 버튼 클릭 시 이탈 다이얼로그가 표시된다', async ({
      authenticatedPage: page,
    }) => {
      await setupUserDetailMocks(page, 1);
      await page.goto('/admin/users/1');
      await expect(page.getByRole('heading', { name: '사용자 상세' })).toBeVisible();

      // setupUserDetailMocks(1)은 USER 역할만 부여 — ADMIN 체크박스를 토글해 dirty 상태로 만든다 (저장 버튼은 누르지 않음)
      const adminRoleCheckbox = page.getByRole('checkbox', { name: /ADMIN/ });
      await adminRoleCheckbox.click();
      await expect(adminRoleCheckbox).toBeChecked();

      await page.getByRole('button', { name: '목록으로 돌아가기' }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await expect(
        page.getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?'),
      ).toBeVisible();

      // 아직 사용자 상세 페이지에 머물러 있어야 한다
      await expect(page).toHaveURL(/\/admin\/users\/1$/);
    });

    test('이탈 다이얼로그에서 취소 클릭 시 페이지에 머무르고 체크박스 상태가 보존된다', async ({
      authenticatedPage: page,
    }) => {
      await setupUserDetailMocks(page, 1);
      await page.goto('/admin/users/1');

      const adminRoleCheckbox = page.getByRole('checkbox', { name: /ADMIN/ });
      await adminRoleCheckbox.click();

      await page.getByRole('button', { name: '목록으로 돌아가기' }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();
      await page.getByRole('button', { name: '취소' }).click();
      await expect(page.getByRole('alertdialog')).not.toBeVisible();

      // 체크박스 변경값이 그대로 보존되어야 한다
      await expect(adminRoleCheckbox).toBeChecked();
      await expect(page).toHaveURL(/\/admin\/users\/1$/);
    });

    test('이탈 다이얼로그에서 이탈 클릭 시 사용자 목록 페이지로 이동한다', async ({
      authenticatedPage: page,
    }) => {
      await setupUserDetailMocks(page, 1);
      await page.goto('/admin/users/1');

      const adminRoleCheckbox = page.getByRole('checkbox', { name: /ADMIN/ });
      await adminRoleCheckbox.click();

      await page.getByRole('button', { name: '목록으로 돌아가기' }).click();
      await expect(page.getByRole('alertdialog')).toBeVisible();

      await setupUserListMocks(page, 3);
      await page.getByRole('button', { name: '이탈' }).click();

      await expect(page).toHaveURL(/\/admin\/users$/);
    });

    test('역할 저장 성공 후에는 목록으로 돌아가기 클릭 시 다이얼로그 없이 즉시 이동한다', async ({
      authenticatedPage: page,
    }) => {
      await setupUserDetailMocks(page, 1);
      await mockApi(
        page,
        'PUT',
        '/api/v1/users/1/roles',
        { id: 1, roles: [{ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true }] },
      );
      await setupUserDetailMocks(page, 1);

      await page.goto('/admin/users/1');

      const adminRoleCheckbox = page.getByRole('checkbox', { name: /ADMIN/ });
      await adminRoleCheckbox.click();
      await page.getByRole('button', { name: '역할 저장' }).click();
      await expect(page.getByText('역할이 저장되었습니다.')).toBeVisible({ timeout: 3000 });

      await setupUserListMocks(page, 3);
      await page.getByRole('button', { name: '목록으로 돌아가기' }).click();

      await expect(page.getByRole('alertdialog')).not.toBeVisible();
      await expect(page).toHaveURL(/\/admin\/users$/);
    });
  });

  // WD-288: 열어 둔 사이 다른 관리자가 멤버를 제거하면 저장·정지 요청이 404 가 된다 — 영어 「User not found: N」 대신 서버의 한국어 안내를 띄우고 목록으로 돌아간다
  test.describe('WD-288 — 그사이 제거된 멤버', () => {
    // 서버 UserNotFoundException.notInWorkspace() 응답 — code 로 다른 404 와 가린다
    const memberGoneBody = { status: 404, error: 'Not Found', message: MEMBER_GONE_MESSAGE, code: USER_NOT_IN_WORKSPACE_CODE };

    test('역할 저장이 404 면 안내 토스트를 띄우고 사용자 목록으로 이동한다', async ({ authenticatedPage: page }) => {
      await setupUserDetailMocks(page, 1);
      await setupUserListMocks(page);
      const saveCapture = await mockApi(page, 'PUT', '/api/v1/users/1/roles', memberGoneBody, {
        status: 404,
        capture: true,
      });

      await page.goto('/admin/users/1');
      await page.getByRole('checkbox', { name: /ADMIN/ }).click();
      await page.getByRole('button', { name: '역할 저장' }).click();

      // 고른 역할(USER·ADMIN)이 그대로 요청에 실렸다
      const req = await saveCapture.waitForRequest();
      expect([...(req.payload as { roleIds: number[] }).roleIds].sort((a, b) => a - b)).toEqual([1, 2]);
      await expect(page.getByText(MEMBER_GONE_MESSAGE)).toBeVisible();
      await expect(page).toHaveURL(/\/admin\/users$/);
      // 역할을 바꾼 채였지만 제거된 멤버라 이탈 확인 창은 띄우지 않는다
      await expect(page.getByRole('alertdialog')).not.toBeVisible();
    });

    test('정지·재활성 요청이 404 면 안내 토스트를 띄우고 사용자 목록으로 이동한다', async ({ authenticatedPage: page }) => {
      await setupUserDetailMocks(page, 1);
      await setupUserListMocks(page);
      // 비활성 사용자로 덮어 재활성(확인 창 없이 바로 요청) 경로를 탄다
      await mockApi(page, 'GET', '/api/v1/users/1', createUserDetail({ id: 1, isActive: false }));
      const activeCapture = await mockApi(page, 'PUT', '/api/v1/users/1/active', memberGoneBody, {
        status: 404,
        capture: true,
      });

      await page.goto('/admin/users/1');
      await page.getByRole('switch').click();

      const req = await activeCapture.waitForRequest();
      expect(req.payload).toEqual({ active: true });
      await expect(page.getByText(MEMBER_GONE_MESSAGE)).toBeVisible();
      await expect(page).toHaveURL(/\/admin\/users$/);
    });

    // WD-581: 진입 때의 404 는 토스트 + 목록 이동 대신 주소를 그대로 두고 화면 안에 안내와 「목록으로」를 보인다
    test('상세 진입 때 이미 제거된 멤버면 주소를 그대로 두고 화면 안에 제거 안내를 보이며 토스트는 없다', async ({
      authenticatedPage: page,
    }) => {
      await setupUserDetailMocks(page, 1);
      await setupUserListMocks(page);
      await mockApi(page, 'GET', '/api/v1/users/1', memberGoneBody, { status: 404 });

      await page.goto('/admin/users/1');

      await expect(page.getByRole('heading', { name: MEMBER_GONE_MESSAGE })).toBeVisible();
      await expect(page).toHaveURL(/\/admin\/users\/1$/);
      await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
      await expect(page.getByText('사용자 정보를 불러오는 데 실패했습니다.')).toHaveCount(0);

      // 「목록으로」로 사용자 목록에 간다
      await page.getByRole('button', { name: '목록으로' }).click();
      await expect(page).toHaveURL(/\/admin\/users$/);
      await expect(page.getByRole('heading', { name: MEMBER_GONE_MESSAGE })).toHaveCount(0);
    });

    test('상세 진입 때 코드 없는 404 면 일반 「사용자를 찾을 수 없습니다.」 안내를 화면 안에 보인다 (WD-581)', async ({
      authenticatedPage: page,
    }) => {
      // 목록에서 보던 위치(2페이지·검색어)에서 상세로 들어갔는데 그 사용자가 없다(코드 없는 404)
      const users = Array.from({ length: 10 }, (_, i) =>
        createUser({ id: i + 1, name: `사용자 ${i + 1}`, username: `user${i + 1}`, email: `user${i + 1}@example.com` }),
      );
      const listCapture = await mockApi(page, 'GET', '/api/v1/users', createPageResponse(users, { totalElements: 23 }), {
        capture: true,
      });
      await setupUserDetailMocks(page, 1);
      await mockApi(page, 'GET', '/api/v1/users/1', { status: 404, error: 'Not Found', message: 'Not Found' }, { status: 404 });

      await page.goto('/admin/users?q=%EC%82%AC%EC%9A%A9%EC%9E%90&page=1');
      await expect.poll(() => listCapture.requests.length).toBe(1);
      await page.getByRole('cell', { name: '사용자 1', exact: true }).click();

      await expect(page.getByRole('heading', { name: '사용자를 찾을 수 없습니다.' })).toBeVisible();
      await expect(page).toHaveURL(/\/admin\/users\/1$/);
      await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);

      // 「목록으로」는 들어온 목록 위치(listPath, WD-283)로 돌아간다
      await page.getByRole('button', { name: '목록으로' }).click();
      await expect(page).toHaveURL(/\/admin\/users\?q=%EC%82%AC%EC%9A%A9%EC%9E%90&page=1$/);
      // 목록 캐시(staleTime 30초)를 무효화해 목록을 다시 받는다 — 없는 사용자 행이 남아 보이지 않게 (WD-581)
      await expect.poll(() => listCapture.requests.length).toBeGreaterThan(1);
    });

    // WD-581: 주소의 id 가 양의 정수가 아니면 400 요청 + 토스트 + 목록 이동 대신, 요청 없이 곧바로 화면 안 안내를 보인다
    for (const rawId of ['abc', '1.5', '0']) {
      test(`양의 정수가 아닌 ID(/admin/users/${rawId})는 요청 없이 화면 안 안내를 보인다`, async ({ authenticatedPage: page }) => {
        await setupUserListMocks(page);
        await mockApi(page, 'GET', '/api/v1/roles', []);
        // 상세 조회(/api/v1/users/<rawId>)가 나가지 않아야 한다 — 내 정보(/api/v1/users/me)는 그대로 둔다
        const detailRequests: string[] = [];
        await page.route(
          (url) => url.pathname === `/api/v1/users/${rawId}` || url.pathname === '/api/v1/users/NaN',
          (route) => {
            detailRequests.push(new URL(route.request().url()).pathname);
            return route.fulfill({ status: 400, contentType: 'application/json', body: '{}' });
          },
        );

        await page.goto(`/admin/users/${rawId}`);

        await expect(page.getByRole('heading', { name: '사용자를 찾을 수 없습니다.' })).toBeVisible();
        expect(new URL(page.url()).pathname).toBe(`/admin/users/${rawId}`);
        await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
        expect(detailRequests).toEqual([]);

        await page.getByRole('button', { name: '목록으로' }).click();
        await expect(page).toHaveURL(/\/admin\/users$/);
      });
    }

    test('상세 진입 조회가 404 가 아닌 실패(500)면 예전처럼 토스트 후 목록으로 이동한다', async ({ authenticatedPage: page }) => {
      await setupUserDetailMocks(page, 1);
      await setupUserListMocks(page);
      await mockApi(page, 'GET', '/api/v1/users/1', { status: 500, error: 'Internal Server Error', message: '서버 오류' }, { status: 500 });

      await page.goto('/admin/users/1');

      await expect(page.locator('[data-sonner-toast]').filter({ hasText: '사용자 정보를 불러오는 데 실패했습니다.' })).toBeVisible();
      await expect(page).toHaveURL(/\/admin\/users$/);
    });

    test('멤버 제거 코드가 없는 다른 404 는 제거된 멤버로 보지 않고 화면에 머문다', async ({ authenticatedPage: page }) => {
      await setupUserDetailMocks(page, 1);
      await mockApi(
        page,
        'PUT',
        '/api/v1/users/1/roles',
        { status: 404, error: 'Not Found', message: '역할을 찾을 수 없습니다' },
        { status: 404 },
      );

      await page.goto('/admin/users/1');
      await page.getByRole('checkbox', { name: /ADMIN/ }).click();
      await page.getByRole('button', { name: '역할 저장' }).click();

      await expect(page.getByText('역할을 찾을 수 없습니다')).toBeVisible();
      await expect(page).toHaveURL(/\/admin\/users\/1$/);
    });
  });
});

/**
 * 사용자 목록 — 띄어쓰기 없는 긴 이름·아이디·이메일 (WD-559, WD-634)
 * - 긴 값이 칸을 늘려 상태 칸이 화면 밖으로 밀렸다. 1280·1024 두 폭에서 표가 들어맞고 말줄임된다.
 */
test.describe('사용자 목록 긴 값 말줄임 (WD-559)', () => {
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

/**
 * 조회 실패 안내 role=alert 회귀 (WD-930)
 * - 사용자 목록 조회가 500 이면 표 안 실패 문구를 alert 라이브 리전으로 알려 스크린리더가 실패를 알게 한다.
 * - 문구가 든 셀은 td 의 cell 역할을 그대로 유지한다(표 구조 보존).
 */
test.describe('사용자 목록 조회 실패 안내 (WD-930)', () => {
  test('조회 실패 시 안내 문구가 role=alert 로 노출되고 셀 역할을 유지한다', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await mockApi(page, 'GET', '/api/v1/users', { message: '서버 오류 테스트' }, { status: 500 });
    await page.goto('/admin/users');

    // 5xx 라 「다시 시도」 버튼이 함께 노출된다 (WD-1348)
    await expectTableErrorAlert(page, '서버 오류 테스트', { action: '다시 시도' });
  });

  test('사용자 목록 403 은 권한 안내 (WD-990)', async ({ authenticatedPage: page }) => {
    await setupAdminAuth(page);
    await mockApi(page, 'GET', '/api/v1/users', { message: 'Access denied' }, { status: 403 });
    await page.goto('/admin/users');

    await expectTableErrorAlert(page, '사용자 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.', { tone: 'muted' });
  });
});
