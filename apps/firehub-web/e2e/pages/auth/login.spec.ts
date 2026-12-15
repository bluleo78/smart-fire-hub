import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 로그인 페이지 E2E 테스트
 * - API 모킹 기반으로 백엔드 없이 프론트엔드 로그인 플로우를 검증한다.
 * - WD-1440: 렌더링·유효성·오류 문구·중복 제출·딥링크 등 브라우저가 필요 없는 검증은 src/pages/LoginPage.test.tsx(vitest)로 옮겼다.
 *   여기에는 대표 로그인 성공 흐름(@wiring)과 포커스 이동을 보는 WD-572 회귀(@input)만 남긴다.
 */
test.describe('로그인 페이지', () => {
  test('로그인 성공 시 홈 페이지로 이동한다', { tag: ['@wiring', '@smoke'] }, async ({ authMockedPage: page }) => {
    await page.goto('/login');

    // fixture가 이미 POST /api/v1/auth/login을 모킹하고 있으므로,
    // goto() 이후에 capture: true로 재등록하여 fixture 모킹을 덮어쓴다 (나중에 등록된 route가 우선 적용됨)
    const capture = await mockApi(
      page,
      'POST',
      '/api/v1/auth/login',
      { accessToken: 'mock-jwt-access-token', tokenType: 'Bearer', expiresIn: 3600 },
      { capture: true },
    );

    // 자격증명 입력
    await page.getByLabel('아이디 (이메일)').fill('test@example.com');
    await page.getByLabel('비밀번호', { exact: true }).fill('testpassword123');

    // 로그인 버튼 클릭
    await page.getByRole('button', { name: '로그인' }).click();

    // 로그인 API에 전달된 payload 검증 — username/password가 정확히 전달되는지 확인
    const req = await capture.waitForRequest();
    expect(req.payload).toMatchObject({
      username: 'test@example.com',
      password: 'testpassword123',
    });

    // 홈 페이지('/')로 리다이렉트 확인
    await page.waitForURL('/');
    await expect(page).toHaveURL('/');
  });

  /**
   * 회귀 테스트 (WD-572): 키보드(Enter)로 제출하면 제출 버튼이 disabled 로 바뀌어 포커스가 body 로 떨어지고
   * 실패 뒤에도 돌아오지 않았다. 제출 중에는 버튼에 포커스가 남고, 401 이면 다시 입력할 비밀번호 칸으로 옮긴다.
   */
  test('Enter 로 제출해 401 이 오면 포커스가 비밀번호 칸으로 간다 (WD-572)', { tag: '@input' }, async ({ page }) => {
    // 응답을 늦춰 제출 중 상태를 관찰한다 — 그동안 포커스가 버튼에 남아야 한다
    await mockApi(page, 'POST', '/api/v1/auth/login',
      { status: 401, message: '아이디 또는 비밀번호가 올바르지 않습니다.' }, { status: 401, delayMs: 500 });
    await mockApi(page, 'POST', '/api/v1/auth/refresh', {}, { status: 401 });

    await page.goto('/login');
    await page.getByLabel('아이디 (이메일)').fill('wrong@example.com');
    await page.getByLabel('비밀번호', { exact: true }).fill('wrongpassword');
    await page.getByRole('button', { name: '로그인' }).focus();
    await page.keyboard.press('Enter');

    // 제출 중: 버튼은 잠겨 있지만(aria-disabled) 포커스를 잃지 않는다
    const pending = page.getByRole('button', { name: '로그인 중...' });
    await expect(pending).toHaveAttribute('aria-disabled', 'true');
    await expect(pending).toBeFocused();

    await expect(page.getByRole('alert')).toHaveText('아이디 또는 비밀번호가 올바르지 않습니다.');
    // 실패 뒤 포커스는 body 가 아니라 다시 입력할 비밀번호 칸이다
    await expect(page.getByLabel('비밀번호', { exact: true })).toBeFocused();
  });

  /** 회귀 테스트 (WD-572): 비활성 계정 401(code ACCOUNT_DEACTIVATED, WD-278)은 비밀번호 문제가 아니므로 포커스를 비밀번호 칸으로 옮기지 않는다. */
  test('비활성 계정 401 이면 포커스가 비밀번호 칸이 아니라 버튼에 남는다 (WD-572)', { tag: '@input' }, async ({ page }) => {
    await mockApi(page, 'POST', '/api/v1/auth/login', {
      status: 401,
      error: 'Unauthorized',
      message: '비활성화된 계정입니다. 관리자에게 문의하세요.',
      code: 'ACCOUNT_DEACTIVATED',
    }, { status: 401 });
    await mockApi(page, 'POST', '/api/v1/auth/refresh', {}, { status: 401 });

    await page.goto('/login');
    await page.getByLabel('아이디 (이메일)').fill('deactivated@example.com');
    await page.getByLabel('비밀번호', { exact: true }).fill('CorrectPass123');
    await page.getByRole('button', { name: '로그인' }).focus();
    await page.keyboard.press('Enter');

    await expect(page.getByRole('alert')).toHaveText('비활성화된 계정입니다. 관리자에게 문의하세요.');
    await expect(page.getByRole('button', { name: '로그인' })).toBeFocused();
  });

  /** 회귀 테스트 (WD-572): 본문 없는 401 도 자격 증명 오류다 — 기본 문구를 보이고 비밀번호 칸으로 포커스를 옮긴다. */
  test('본문 없는 401 이면 기본 문구와 함께 포커스가 비밀번호 칸으로 간다 (WD-572)', { tag: '@input' }, async ({ page }) => {
    // mockApi 는 본문을 JSON 으로 감싸므로 완전히 빈 본문은 직접 응답한다
    await page.route('**/api/v1/auth/login', (route) => route.fulfill({ status: 401, body: '' }));
    await mockApi(page, 'POST', '/api/v1/auth/refresh', {}, { status: 401 });

    await page.goto('/login');
    await page.getByLabel('아이디 (이메일)').fill('wrong@example.com');
    await page.getByLabel('비밀번호', { exact: true }).fill('wrongpassword');
    await page.getByRole('button', { name: '로그인' }).focus();
    await page.keyboard.press('Enter');

    await expect(page.getByRole('alert')).toHaveText('이메일 또는 비밀번호가 올바르지 않습니다.');
    await expect(page.getByLabel('비밀번호', { exact: true })).toBeFocused();
  });
});
