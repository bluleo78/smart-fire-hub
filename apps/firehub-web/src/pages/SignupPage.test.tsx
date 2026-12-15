/**
 * 회원가입 화면 시험(WD-1440) — e2e/pages/auth/signup.spec.ts 에서 브라우저가 필요 없는 검증을 옮겼다.
 * 실제 AuthProvider 위에 올려 가입 요청 → 자동 로그인 → 홈 이동까지 본다.
 * E2E 에 남긴 것: Enter 제출 중 포커스가 버튼에 남는지 보는 1건(@input).
 */
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AuthProvider } from '@/hooks/AuthContext';

import { createUser } from '../../e2e/factories/auth.factory';
import {
  API,
  captureRequests,
  errorResponse,
  expectNoRequest,
  fill,
  renderCommon, resetAuthGlobals } from './commonTest.test-helpers';
import SignupPage from './SignupPage';

const CLOSED_MESSAGE = '계정은 워크스페이스 관리자가 추가합니다. 관리자에게 계정 발급을 요청하세요.';

/** 공개 가입 열림/닫힘 응답 */
const signupStatus = (open: boolean) => http.get(`${API}/auth/signup-status`, () => HttpResponse.json({ open }));

/** 가입 화면 + 이동 자리(로그인·홈 대역)를 실제 AuthProvider 위에 올린다 */
function renderSignup(handlers: RequestHandler[] = [], open = true) {
  return renderCommon(
    <AuthProvider>
      <Routes>
        <Route path="/signup" element={<SignupPage />} />
        <Route path="/login" element={<p>로그인 화면</p>} />
        <Route path="*" element={<p>홈 화면</p>} />
      </Routes>
    </AuthProvider>,
    { path: '/signup', handlers: [...handlers, signupStatus(open)] },
  );
}

type View = ReturnType<typeof renderSignup>;

/** 가입 양식을 채운다 — 비밀번호 확인 기본은 비밀번호와 같다 */
async function fillForm(
  view: View,
  v: { username?: string; password?: string; confirm?: string; name?: string } = {},
) {
  const password = v.password ?? 'Password123';
  await fill(view.user, await screen.findByLabelText('아이디 (이메일)'), v.username ?? 'user@example.com');
  await fill(view.user, screen.getByLabelText('비밀번호', { exact: true }), password);
  await fill(view.user, screen.getByLabelText('비밀번호 확인'), v.confirm ?? password);
  await fill(view.user, screen.getByLabelText('이름'), v.name ?? '테스트');
}

const submit = (view: View) => view.user.click(screen.getByRole('button', { name: '회원가입' }));

beforeEach(() => {
  localStorage.removeItem('hasSession');
});
afterEach(() => {
  resetAuthGlobals();
});

describe('가입 화면 렌더링', () => {
  it('제목·입력 칸·버튼이 보인다', async () => {
    renderSignup();
    expect(await screen.findByLabelText('아이디 (이메일)')).toBeInTheDocument();
    expect(screen.getByLabelText('비밀번호', { exact: true })).toBeInTheDocument();
    expect(screen.getByLabelText('비밀번호 확인')).toBeInTheDocument();
    expect(screen.getByLabelText('이름')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '회원가입' })).toBeInTheDocument();
  });

  it('제목이 h1 heading 하나로 렌더된다 (#433)', async () => {
    renderSignup();
    const h1 = await screen.findAllByRole('heading', { level: 1 });
    expect(h1).toHaveLength(1);
    expect(h1[0]).toHaveTextContent('회원가입');
  });

  it('모든 입력 칸에 autocomplete 속성이 있다 (#77)', async () => {
    renderSignup();
    expect(await screen.findByLabelText('아이디 (이메일)')).toHaveAttribute('autocomplete', 'username');
    expect(screen.getByLabelText('비밀번호', { exact: true })).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByLabelText('비밀번호 확인')).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByLabelText('이름')).toHaveAttribute('autocomplete', 'name');
    expect(screen.getByLabelText('이메일 (선택)')).toHaveAttribute('autocomplete', 'email');
  });

  it('비밀번호 보기/숨기기 버튼이 type 을 전환한다 (#78)', async () => {
    const view = renderSignup();
    const pw = await screen.findByLabelText('비밀번호', { exact: true });
    await fill(view.user, pw, 'Secret123');
    expect(pw).toHaveAttribute('type', 'password');
    await view.user.click(screen.getAllByRole('button', { name: '비밀번호 보기' })[0]);
    expect(pw).toHaveAttribute('type', 'text');
    await view.user.click(screen.getAllByRole('button', { name: '비밀번호 숨기기' })[0]);
    expect(pw).toHaveAttribute('type', 'password');
  });

  it('로그인 링크가 /login 으로 이동한다', async () => {
    const view = renderSignup();
    await view.user.click(await screen.findByText('이미 계정이 있으신가요? 로그인'));
    expect(view.location()).toBe('/login');
  });
});

describe('가입 입력 검증(요청을 보내지 않는다)', () => {
  it('빈 필드로 제출하면 유효성 메시지를 모두 보인다', async () => {
    const signup = captureRequests('post', '/auth/signup');
    const view = renderSignup([signup.handler]);
    await view.user.click(await screen.findByRole('button', { name: '회원가입' }));
    expect(await screen.findByText('유효한 이메일 형식의 아이디를 입력하세요')).toBeInTheDocument();
    expect(screen.getByText('비밀번호는 8자 이상이어야 합니다')).toBeInTheDocument();
    expect(screen.getByText('이름을 입력하세요')).toBeInTheDocument();
    await expectNoRequest(signup.calls);
  });

  it('비밀번호가 8자 미만이면 최소 길이 오류를 보인다', async () => {
    const view = renderSignup();
    await fill(view.user, await screen.findByLabelText('비밀번호', { exact: true }), 'short');
    await submit(view);
    expect(await screen.findByText('비밀번호는 8자 이상이어야 합니다')).toBeInTheDocument();
  });

  it('대문자·숫자가 없는 비밀번호는 형식 오류를 보이고 요청하지 않는다', async () => {
    const signup = captureRequests('post', '/auth/signup');
    const view = renderSignup([signup.handler]);
    await fillForm(view, { password: 'alllowercase' });
    await submit(view);
    expect(await screen.findByText('비밀번호는 영문 대문자, 소문자, 숫자를 각각 하나 이상 포함해야 합니다')).toBeInTheDocument();
    await expectNoRequest(signup.calls);
    expect(view.location()).toBe('/signup');
  });

  it('이름이 50자를 넘으면 오류를 보이고 요청하지 않는다 (WD-125)', async () => {
    const signup = captureRequests('post', '/auth/signup');
    const view = renderSignup([signup.handler]);
    await fillForm(view, { username: 'newtest2@example.com', password: 'Password1a' });
    const name = screen.getByLabelText('이름');
    // maxlength 속성이 입력을 50자로 자르므로 먼저 떼고 51자를 넣는다
    name.removeAttribute('maxlength');
    await fill(view.user, name, '가'.repeat(51));
    await submit(view);
    expect(await screen.findByText('이름은 50자 이하여야 합니다')).toBeInTheDocument();
    await expectNoRequest(signup.calls);
  });

  it('비밀번호가 한글 포함 75바이트면 72바이트 상한 오류를 비밀번호 아래에 보이고 요청하지 않는다 (WD-605)', async () => {
    const signup = captureRequests('post', '/auth/signup');
    const view = renderSignup([signup.handler]);
    const tooLong = 'Aa1' + '가'.repeat(24);
    await fillForm(view, { username: 'newtest3@example.com', password: tooLong });
    await submit(view);
    await waitFor(() => expect(document.getElementById('password-error')).toHaveTextContent(
      '비밀번호는 72바이트(영문·숫자 72자, 한글 24자) 이하여야 합니다',
    ));
    await expectNoRequest(signup.calls);
    expect(view.location()).toBe('/signup');
  });

  it('비밀번호 확인이 다르면 인라인 오류를 보이고 요청하지 않는다 (#79)', async () => {
    const signup = captureRequests('post', '/auth/signup');
    const view = renderSignup([signup.handler]);
    await fillForm(view, { confirm: 'Password999' });
    await submit(view);
    expect(await screen.findByText('비밀번호가 일치하지 않습니다')).toBeInTheDocument();
    await expectNoRequest(signup.calls);
    expect(view.location()).toBe('/signup');
  });
});

describe('가입 요청과 서버 응답', () => {
  it('성공하면 입력값이 payload 로 가고(confirmPassword 제외) 자동 로그인으로 홈에 간다', async () => {
    const signup = captureRequests('post', '/auth/signup', () => createUser());
    const view = renderSignup([signup.handler]);
    await fillForm(view, { username: 'newuser@example.com', name: '새 사용자' });
    await submit(view);
    expect(await screen.findByText('홈 화면')).toBeInTheDocument();
    expect(signup.calls).toHaveLength(1);
    expect(signup.calls[0].body).toMatchObject({ username: 'newuser@example.com', password: 'Password123', name: '새 사용자' });
    expect(signup.calls[0].body).not.toHaveProperty('confirmPassword');
    expect(view.location()).toBe('/');
  });

  it('중복 아이디(409)면 서버 문구를 보이고 가입 화면에 머문다', async () => {
    const view = renderSignup([http.post(`${API}/auth/signup`, () => errorResponse(409, '이미 사용 중인 아이디입니다.'))]);
    await fillForm(view, { username: 'existing@example.com', name: '기존 사용자' });
    await submit(view);
    expect(await screen.findByText('이미 사용 중인 아이디입니다.')).toBeInTheDocument();
    expect(view.location()).toBe('/signup');
  });

  it('서버 errors.password(400)는 비밀번호 칸 아래 인라인 오류로 보인다', async () => {
    const msg = '비밀번호는 영문 대문자, 소문자, 숫자를 각각 하나 이상 포함해야 합니다';
    const view = renderSignup([
      http.post(`${API}/auth/signup`, () =>
        HttpResponse.json({ status: 400, error: 'Bad Request', message: 'Validation failed', errors: { password: msg } }, { status: 400 }),
      ),
    ]);
    await fillForm(view);
    await submit(view);
    await waitFor(() => expect(document.getElementById('password-error')).toHaveTextContent(msg));
    expect(view.location()).toBe('/signup');
  });
});

describe('공개 가입 폐쇄', () => {
  it('닫혀 있으면 안내와 로그인 링크만 보인다', async () => {
    const view = renderSignup([], false);
    expect(await screen.findByRole('heading', { level: 1, name: '회원가입' })).toBeInTheDocument();
    expect(screen.getByText(CLOSED_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByLabelText('아이디 (이메일)')).not.toBeInTheDocument();
    await view.user.click(screen.getByRole('link', { name: '로그인으로 이동' }));
    expect(view.location()).toBe('/login');
  });

  it('상태 조회가 실패하면 닫힘으로 취급한다', async () => {
    renderSignup([http.get(`${API}/auth/signup-status`, () => errorResponse(500, 'boom'))]);
    expect(await screen.findByText(CLOSED_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByLabelText('아이디 (이메일)')).not.toBeInTheDocument();
  });

  it('열림으로 보고 제출했는데 그 사이 닫혔다면(403 SIGNUP_DISABLED) 안내로 바뀐다', async () => {
    const view = renderSignup([
      http.post(`${API}/auth/signup`, () =>
        HttpResponse.json({ status: 403, error: 'Forbidden', message: '계정은 워크스페이스 관리자가 추가합니다', code: 'SIGNUP_DISABLED' }, { status: 403 }),
      ),
    ]);
    await fillForm(view, { username: 'late@example.com', name: '늦은 사용자' });
    await submit(view);
    expect(await screen.findByText(CLOSED_MESSAGE)).toBeInTheDocument();
  });

  it('SIGNUP_DISABLED 뒤 상태 재조회가 실패해도 닫힘 안내로 바뀐다(폼에 갇히지 않음)', async () => {
    // 첫 조회만 열림, 그 뒤 조회는 전부 500 — 재조회 성공에 기대면 폼이 안내 없이 남는다
    let statusCalls = 0;
    const view = renderSignup([
      http.get(`${API}/auth/signup-status`, () => {
        statusCalls += 1;
        return statusCalls === 1 ? HttpResponse.json({ open: true }) : errorResponse(500, 'boom');
      }),
      http.post(`${API}/auth/signup`, () =>
        HttpResponse.json({ status: 403, error: 'Forbidden', message: '계정은 워크스페이스 관리자가 추가합니다', code: 'SIGNUP_DISABLED' }, { status: 403 }),
      ),
    ]);
    await fillForm(view, { username: 'late@example.com', name: '늦은 사용자' });
    await submit(view);
    expect(await screen.findByText(CLOSED_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '로그인으로 이동' })).toBeInTheDocument();
  });
});
