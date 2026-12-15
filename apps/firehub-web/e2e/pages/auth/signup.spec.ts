import { createUser } from '../../factories/auth.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

/**
 * 회원가입 페이지 E2E 테스트
 * - WD-1440: 렌더링·유효성·서버 오류·공개 가입 폐쇄 등 브라우저가 필요 없는 검증은 src/pages/SignupPage.test.tsx(vitest)로 옮겼다.
 *   여기에는 대표 가입 성공 흐름(@wiring)과 Enter 제출 중 포커스를 보는 WD-572 회귀(@input)만 남긴다.
 */
/** 대표 가입 흐름 — 가입 → 자동 로그인 → 홈 */
test.describe('회원가입 대표 흐름', () => {
  // 공개 가입은 시스템 첫 사용자에게만 열린다(WD-2) — "열림" 상태로 모킹한다
  test.beforeEach(async ({ authMockedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/auth/signup-status', { open: true });
  });

  test('회원가입 성공 시 홈 페이지로 이동한다', { tag: ['@wiring'] }, async ({ authMockedPage: page }) => {
    // 회원가입 API 성공 응답 모킹 — capture: true로 요청 payload를 캡처한다
    // signup()은 내부적으로 login()을 자동 호출하므로 회원가입 성공 시 '/'로 이동한다
    const capture = await mockApi(page, 'POST', '/api/v1/auth/signup', createUser(), { capture: true });

    await page.goto('/signup');

    // 필드 채우기
    await page.getByLabel('아이디 (이메일)').fill('newuser@example.com');
    await page.getByLabel('비밀번호', { exact: true }).fill('Password123');
    await page.getByLabel('비밀번호 확인').fill('Password123');
    await page.getByLabel('이름').fill('새 사용자');

    // 회원가입 버튼 클릭
    await page.getByRole('button', { name: '회원가입' }).click();

    // 회원가입 API에 전달된 payload 검증 — 폼 입력값이 정확히 전달되는지 확인
    const req = await capture.waitForRequest();
    expect(req.payload).toMatchObject({
      username: 'newuser@example.com',
      password: 'Password123',
      name: '새 사용자',
    });

    // signup() 내부에서 login()이 자동 호출되어 홈('/')으로 이동 확인
    await page.waitForURL('/');
    await expect(page).toHaveURL('/');
  });
});

/** 회귀 테스트 (WD-572): 제출 중 버튼을 disabled 로 잠가 Enter 로 제출하면 포커스가 body 로 떨어지던 결함. */
test.describe('회원가입 제출 중 포커스 (WD-572)', () => {
  test.beforeEach(async ({ authMockedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/auth/signup-status', { open: true });
  });

  test('Enter 로 제출해 실패해도 포커스가 버튼에 남고 요청은 한 번만 나간다 (WD-572)', { tag: '@input' }, async ({ authMockedPage: page }) => {
    const signup = await mockApi(page, 'POST', '/api/v1/auth/signup',
      { status: 409, message: '이미 사용 중인 아이디입니다.' }, { status: 409, delayMs: 500, capture: true });
    await page.goto('/signup');

    await page.getByLabel('아이디 (이메일)').fill('existing@example.com');
    await page.getByLabel('비밀번호', { exact: true }).fill('Password123');
    await page.getByLabel('비밀번호 확인').fill('Password123');
    await page.getByLabel('이름').fill('기존 사용자');
    await page.getByRole('button', { name: '회원가입' }).focus();
    await page.keyboard.press('Enter');

    // 제출 중: aria-disabled 로 잠기지만 포커스는 버튼에 남고, 다시 Enter 를 눌러도 요청이 또 나가지 않는다
    const pending = page.getByRole('button', { name: '회원가입 중...' });
    await expect(pending).toHaveAttribute('aria-disabled', 'true');
    await expect(pending).toBeFocused();
    await page.keyboard.press('Enter');

    await expect(page.getByText('이미 사용 중인 아이디입니다.')).toBeVisible();
    await expect(page.getByRole('button', { name: '회원가입' })).toBeFocused();
    expect(signup.requests.length).toBe(1);
  });
});
