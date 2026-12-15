import { createAccount, createAccountPage, createPlatformUser, createTenant } from './factories/platform.factory';
import { mockApi } from './fixtures/api-mock';
import { expect, loginAs, test } from './fixtures/auth.fixture';

/** 생성 응답 — 서버는 username = 소문자 이메일, 활성·비운영자로 준다. */
const CREATED = createAccount({ id: 77, username: 'new@example.com', email: 'new@example.com', name: '신규자', active: true });

/** 서버 비밀번호 정책(소문자·대문자·숫자 각 1자 이상, 8자 이상). */
const POLICY = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{8,}$/;

test.describe('계정 생성 (WD-46)', () => {
  test('계정 화면: 자동 생성 비밀번호로 만들고 결과 화면에서 1회 보여 준다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([]));
    const capture = await mockApi(page, 'POST', '/api/platform/accounts', CREATED, { status: 201, capture: true });
    await page.goto('/accounts');

    await page.getByRole('button', { name: '계정 생성' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading', { name: '계정 생성' })).toBeVisible();
    await expect(
      dialog.getByText(
        '이 계정은 아직 어느 워크스페이스에도 속하지 않습니다. 테넌트 Owner로 지정하거나 워크스페이스 관리자가 멤버로 추가해야 사용할 수 있습니다.',
      ),
    ).toBeVisible();
    // 열 때 비밀번호가 이미 정책을 만족하는 값으로 채워져 있고, 기본은 가려져 있다.
    const password = dialog.getByLabel('임시 비밀번호');
    await expect(password).toHaveAttribute('type', 'password');
    const generated = await password.inputValue();
    expect(generated).toMatch(POLICY);
    await dialog.getByRole('button', { name: '비밀번호 보기' }).click();
    await expect(password).toHaveAttribute('type', 'text');
    // 재생성은 다른 값을 만든다.
    await dialog.getByRole('button', { name: '재생성' }).click();
    const regenerated = await password.inputValue();
    expect(regenerated).toMatch(POLICY);
    expect(regenerated).not.toBe(generated);

    await dialog.getByLabel('이메일(로그인 아이디)').fill('New@Example.com');
    await dialog.getByLabel('이름').fill('신규자');
    await dialog.getByRole('button', { name: '계정 생성' }).click();

    const request = await capture.waitForRequest();
    expect(request.payload).toEqual({ email: 'New@Example.com', name: '신규자', temporaryPassword: regenerated });

    // 결과 화면: 경고·아이디·비밀번호·함께 복사. X 닫기가 없고 Esc 로도 닫히지 않는다.
    await expect(dialog.getByText('이 화면을 닫으면 비밀번호를 다시 볼 수 없습니다.')).toBeVisible();
    await expect(dialog.getByText('지금 복사해 본인에게 직접 전달하세요.', { exact: false })).toBeVisible();
    await expect(dialog.getByText('new@example.com', { exact: true })).toBeVisible();
    await expect(dialog.getByText(regenerated, { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '아이디·비밀번호 함께 복사' })).toBeFocused();
    await expect(dialog.getByRole('button', { name: '닫기' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeVisible();

    await dialog.getByRole('button', { name: '확인' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // 다시 열면 이전 입력·비밀번호가 남지 않는다(새 비밀번호).
    await page.getByRole('button', { name: '계정 생성' }).click();
    await expect(page.getByRole('dialog').getByLabel('이메일(로그인 아이디)')).toHaveValue('');
    await expect(page.getByRole('dialog').getByLabel('임시 비밀번호')).not.toHaveValue(regenerated);
  });

  /** WD-1559: 열기를 전환 업데이트로, 첫 초점을 페인트 뒤(rAF→setTimeout)로 미뤄도 이메일 칸에 초점이 가야 한다. */
  test('계정 목록에서 열면 이메일 칸에 초점이 간다 (WD-1559)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([]));
    await page.goto('/accounts');
    await page.getByRole('button', { name: '계정 생성' }).click();
    await expect(page.getByRole('dialog').getByLabel('이메일(로그인 아이디)')).toBeFocused();
  });

  /** WD-1559: 지연된 초점 콜백이 남은 채 언마운트돼도 오류가 없고, 초점은 여는 버튼으로 돌아온다. */
  test('열자마자 Esc 로 닫아도 오류 없이 트리거로 초점이 돌아간다 (WD-1559)', async ({ authenticatedPage: page }) => {
    const errors: Error[] = [];
    page.on('pageerror', (e) => errors.push(e));
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([]));
    await page.goto('/accounts');
    const trigger = page.getByRole('button', { name: '계정 생성' });
    await trigger.click();
    // 전환 업데이트라 클릭 직후엔 아직 안 떠 있을 수 있다 — 뜨자마자(지연 초점이 남은 채) 닫는다.
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    // 취소돼야 할 지연 초점이 뒤늦게 실행될 시간을 준다.
    await page.waitForTimeout(300);
    expect(errors).toHaveLength(0);
    await expect(trigger).toBeFocused();
  });

  test('필수 칸은 별표 없이 라벨 그대로 불리고 aria-required 가 있다 (WD-1254)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([]));
    await page.goto('/accounts');
    await page.getByRole('button', { name: '계정 생성' }).click();
    const dialog = page.getByRole('dialog');

    const email = dialog.getByRole('textbox', { name: '이메일(로그인 아이디)', exact: true });
    const name = dialog.getByRole('textbox', { name: '이름', exact: true });
    await expect(email).toHaveAttribute('aria-required', 'true');
    await expect(name).toHaveAttribute('aria-required', 'true');
    await expect(dialog.getByLabel('임시 비밀번호')).toHaveAttribute('aria-required', 'true');

    // 오류가 나도 aria-invalid·aria-describedby 가 남고 aria-required 도 유지된다.
    await dialog.getByRole('button', { name: '계정 생성' }).click();
    await expect(email).toHaveAttribute('aria-invalid', 'true');
    await expect(email).toHaveAttribute('aria-describedby', /account-email-error/);
    await expect(email).toHaveAttribute('aria-required', 'true');
  });

  test('409 ACCOUNT_ALREADY_EXISTS 는 이메일 입력 아래에 서버 문구로 보인다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([]));
    await mockApi(
      page,
      'POST',
      '/api/platform/accounts',
      { status: 409, error: 'Conflict', message: '이미 이 이메일을 아이디로 쓰는 계정이 있습니다', code: 'ACCOUNT_ALREADY_EXISTS' },
      { status: 409 },
    );
    await page.goto('/accounts');
    await page.getByRole('button', { name: '계정 생성' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('이메일(로그인 아이디)').fill('kim@example.com');
    await dialog.getByLabel('이름').fill('김중복');
    await dialog.getByRole('button', { name: '계정 생성' }).click();

    const email = dialog.getByLabel('이메일(로그인 아이디)');
    await expect(dialog.getByText('이미 이 이메일을 아이디로 쓰는 계정이 있습니다')).toBeVisible();
    await expect(email).toHaveAttribute('aria-invalid', 'true');
    await expect(email).toHaveAttribute('aria-describedby', 'account-email-error');
    await expect(email).toBeFocused();
    // 결과 화면으로 넘어가지 않는다.
    await expect(dialog.getByRole('heading', { name: '계정 생성' })).toBeVisible();
  });

  /**
   * WD-605: 서버는 BCrypt 가 실제로 쓰는 UTF-8 72바이트까지만 받는다 — 한글은 1자 3바이트라 27자('Aa1'+한글 24자)도
   * 75바이트로 넘친다. 제출 전에 비밀번호 아래에서 막고 POST 를 보내지 않는다. 72바이트는 그대로 보낸다.
   */
  test('임시 비밀번호가 72바이트를 넘으면(한글 포함) 바이트 상한 문구를 보이고 요청하지 않는다 (WD-605)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([]));
    const capture = await mockApi(page, 'POST', '/api/platform/accounts', CREATED, { status: 201, capture: true });
    await page.goto('/accounts');
    await page.getByRole('button', { name: '계정 생성' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('8자 이상·72바이트 이하(한글 1자는 3바이트), 대·소문자·숫자 포함. 열 때마다 자동으로 만들어집니다.')).toBeVisible();
    await dialog.getByLabel('이메일(로그인 아이디)').fill('new@example.com');
    await dialog.getByLabel('이름').fill('신규자');
    await dialog.getByLabel('임시 비밀번호').fill('Aa1' + '가'.repeat(24));
    await dialog.getByRole('button', { name: '계정 생성' }).click();
    await expect(dialog.getByText('비밀번호는 72바이트(영문·숫자 72자, 한글 24자) 이하여야 합니다')).toBeVisible();
    expect(capture.requests).toHaveLength(0);

    await dialog.getByLabel('임시 비밀번호').fill('Aa1' + '가'.repeat(23));
    await dialog.getByRole('button', { name: '계정 생성' }).click();
    const sent = await capture.waitForRequest();
    expect(sent.payload).toMatchObject({ temporaryPassword: 'Aa1' + '가'.repeat(23) });
  });

  test('서버 Bean Validation 400 은 필드 아래로 돌려 준다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([]));
    await mockApi(
      page,
      'POST',
      '/api/platform/accounts',
      { status: 400, error: 'Bad Request', message: 'Validation failed', errors: { name: '이름은 50자 이하여야 합니다' } },
      { status: 400 },
    );
    await page.goto('/accounts');
    await page.getByRole('button', { name: '계정 생성' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('이메일(로그인 아이디)').fill('x@example.com');
    await dialog.getByLabel('이름').fill('이름');
    await dialog.getByRole('button', { name: '계정 생성' }).click();
    await expect(dialog.getByText('이름은 50자 이하여야 합니다')).toBeVisible();
  });

  /** WD-640: 서버는 Bean Validation 400 에 code VALIDATION_FAILED 를 싣는다 — 코드가 있어도 기계용 details 로 보지 않고 필드 아래로 돌려 준다. */
  test('검증 실패 코드(VALIDATION_FAILED)가 실린 400 도 필드 아래로 돌려 준다 (WD-640)', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([]));
    await mockApi(
      page,
      'POST',
      '/api/platform/accounts',
      {
        status: 400,
        error: 'Bad Request',
        code: 'VALIDATION_FAILED',
        message: '입력값이 올바르지 않습니다.',
        errors: { name: '이름은 50자 이하여야 합니다' },
      },
      { status: 400 },
    );
    await page.goto('/accounts');
    await page.getByRole('button', { name: '계정 생성' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('이메일(로그인 아이디)').fill('x@example.com');
    await dialog.getByLabel('이름').fill('이름');
    await dialog.getByRole('button', { name: '계정 생성' }).click();
    await expect(dialog.getByText('이름은 50자 이하여야 합니다')).toBeVisible();
  });

  /**
   * WD-654: 폼 칸이 없는 키만 담긴 검증 400(클래스 단위 제약 `_global`, 모르는 필드)도 다이얼로그 안에 문구를 보인다.
   * 예전에는 세 칸(email·name·temporaryPassword) 외 키를 버리고 끝나 아무 안내도 없었다.
   */
  for (const [label, errors] of [
    ['_global', { _global: '이 조합으로는 계정을 만들 수 없습니다.' }],
    ['모르는 필드', { tenantHint: '이 조합으로는 계정을 만들 수 없습니다.' }],
  ] as const) {
    test(`폼 칸이 없는 검증 오류(${label})만 오면 다이얼로그 상단에 서버 문구를 보인다 (WD-654)`, async ({
      authenticatedPage: page,
    }) => {
      await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([]));
      await mockApi(
        page,
        'POST',
        '/api/platform/accounts',
        {
          status: 400,
          error: 'Bad Request',
          code: 'VALIDATION_FAILED',
          message: '입력값이 올바르지 않습니다.',
          errors,
        },
        { status: 400 },
      );
      await page.goto('/accounts');
      await page.getByRole('button', { name: '계정 생성' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByLabel('이메일(로그인 아이디)').fill('x@example.com');
      await dialog.getByLabel('이름').fill('이름');
      await dialog.getByRole('button', { name: '계정 생성' }).click();
      // 폼 상단 오류(role=alert)로 보이고, 다이얼로그는 입력 화면에 머문다(결과 화면으로 넘어가지 않는다).
      await expect(dialog.getByRole('alert')).toHaveText('이 조합으로는 계정을 만들 수 없습니다.');
      await expect(dialog.getByLabel('이름')).toBeVisible();
    });
  }

  test('platform:tenant:create 가 없으면 계정 생성 버튼이 없다', async ({ page }) => {
    await loginAs(page, ['platform:tenant:read', 'platform:member:read', 'platform:tenant:suspend']);
    await mockApi(page, 'GET', '/api/platform/accounts', createAccountPage([]));
    await page.goto('/accounts');
    await expect(page.getByRole('heading', { name: '계정', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '계정 생성' })).toHaveCount(0);
  });

  test('테넌트 생성: 검색 결과 없음 → 이메일 prefill 다이얼로그 → 완료하면 Owner 로 선택된다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/users', []);
    const accountCapture = await mockApi(page, 'POST', '/api/platform/accounts', CREATED, { status: 201, capture: true });
    const tenantCapture = await mockApi(page, 'POST', '/api/platform/tenants', createTenant({ id: 9 }), { capture: true });
    await page.goto('/tenants/new');

    await expect(page.getByText('찾는 사용자가 없으면 검색 후 새 계정을 만들 수 있습니다.')).toBeVisible();
    await page.getByLabel('초기 Owner').fill('new@example.com');
    await expect(page.getByText('검색 결과가 없습니다.')).toBeVisible();
    await page.getByRole('button', { name: '"new@example.com"으로 새 계정 만들기' }).click();

    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('이메일(로그인 아이디)')).toHaveValue('new@example.com');
    // 이메일이 채워져 있으면 이름부터 입력한다.
    await expect(dialog.getByLabel('이름')).toBeFocused();
    await dialog.getByLabel('이름').fill('신규자');
    await dialog.getByRole('button', { name: '계정 생성' }).click();
    await accountCapture.waitForRequest();

    // 바깥 테넌트 폼이 함께 제출되지 않는다(포털이어도 React submit 이벤트는 트리를 타고 올라간다).
    await expect(page.getByText('이름을 입력하세요.')).toHaveCount(0);
    expect(tenantCapture.requests).toHaveLength(0);

    await dialog.getByRole('button', { name: 'Owner로 선택하고 닫기' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('group', { name: '초기 Owner' })).toContainText('신규자 · new@example.com');
    // 닫힌 뒤 포커스가 사라진 행 대신 선택 해제 버튼으로 돌아온다.
    await expect(page.getByRole('button', { name: 'Owner 선택 해제' })).toBeFocused();

    // 선택된 새 계정으로 테넌트가 실제로 만들어진다.
    await page.getByLabel('이름').fill('한빛소방서');
    await page.getByLabel('식별자').fill('hanbit');
    await page.getByRole('button', { name: '테넌트 생성' }).click();
    expect((await tenantCapture.waitForRequest()).payload).toEqual({ name: '한빛소방서', slug: 'hanbit', ownerUserId: 77 });
  });

  test('테넌트 생성: 이메일이 아닌 검색어면 prefill 없이 "새 계정 만들기"', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/users', []);
    await page.goto('/tenants/new');
    await page.getByLabel('초기 Owner').fill('홍길');
    await page.getByRole('button', { name: '새 계정 만들기', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('이메일(로그인 아이디)')).toHaveValue('');
    await expect(dialog.getByLabel('이메일(로그인 아이디)')).toBeFocused();
    await dialog.getByRole('button', { name: '취소' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('테넌트 생성: 검색 결과가 있으면 새 계정 만들기 행이 없다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/platform/users', [createPlatformUser()]);
    await page.goto('/tenants/new');
    await page.getByLabel('초기 Owner').fill('박소');
    await expect(page.getByRole('option', { name: /박소유/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /새 계정 만들기/ })).toHaveCount(0);
  });
});
