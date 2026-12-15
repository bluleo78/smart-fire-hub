/**
 * 로그인 화면 시험(WD-1440) — e2e/pages/auth/login.spec.ts·deep-link-redirect.spec.ts 에서 브라우저가 필요 없는 검증을 옮겼다.
 * 실제 AuthProvider 위에 올려 로그인 요청(axios → MSW)이 화면의 안내·이동으로 이어지는 것까지 본다.
 * E2E 에 남긴 것: 대표 로그인 성공 흐름(@wiring), 포커스 이동을 보는 WD-572 3건(@input).
 */
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AuthProvider } from '@/hooks/AuthContext';
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage';

import { createTokenResponse } from '../../e2e/factories/auth.factory';
import {
  API,
  captureRequests,
  createGate,
  errorResponse,
  expectNoRequest,
  expectQueriesSettled,
  fill,
  renderCommon, resetAuthGlobals } from './commonTest.test-helpers';
import LoginPage from './LoginPage';

/** 로그인 화면 + 로그인 성공 뒤 이동 자리(홈 대역)를 실제 AuthProvider 위에 올린다 */
function renderLogin(handlers: RequestHandler[] = []) {
  return renderCommon(
    <AuthProvider>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<p>가입 화면</p>} />
        <Route path="*" element={<p>홈 화면</p>} />
      </Routes>
    </AuthProvider>,
    { path: '/login', handlers },
  );
}

/** 아이디·비밀번호를 채우고 로그인 버튼을 누른다 */
async function submitLogin(view: ReturnType<typeof renderLogin>, username: string, password: string) {
  await fill(view.user, await screen.findByLabelText('아이디 (이메일)'), username);
  await fill(view.user, screen.getByLabelText('비밀번호', { exact: true }), password);
  await view.user.click(screen.getByRole('button', { name: '로그인' }));
}

beforeEach(() => {
  localStorage.removeItem('hasSession');
});
afterEach(() => {
  // 모듈 전역 토큰·갱신 대기가 다음 시험으로 새지 않게 비운다
  resetAuthGlobals();
});

describe('로그인 화면 렌더링', () => {
  it('제목·입력·버튼·가입 링크(공개 가입 열림)가 보인다', async () => {
    renderLogin([http.get(`${API}/auth/signup-status`, () => HttpResponse.json({ open: true }))]);
    expect(await screen.findByText('Smart Fire Hub')).toBeInTheDocument();
    expect(screen.getByLabelText('아이디 (이메일)')).toBeInTheDocument();
    expect(screen.getByLabelText('비밀번호', { exact: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '로그인' })).toBeInTheDocument();
    expect(await screen.findByText('계정이 없으신가요? 회원가입')).toBeInTheDocument();
  });

  it('제목이 h1 heading 하나로 렌더된다 (#433)', async () => {
    renderLogin();
    const h1 = await screen.findAllByRole('heading', { level: 1 });
    expect(h1).toHaveLength(1);
    expect(h1[0]).toHaveTextContent('Smart Fire Hub');
  });

  it('아이디·비밀번호 칸에 autocomplete 속성이 있다 (#77)', async () => {
    renderLogin();
    expect(await screen.findByLabelText('아이디 (이메일)')).toHaveAttribute('autocomplete', 'username');
    expect(screen.getByLabelText('비밀번호', { exact: true })).toHaveAttribute('autocomplete', 'current-password');
  });

  it('아이디 칸은 자동 대문자·자동 수정·맞춤법 검사를 끈다 (WD-269)', async () => {
    renderLogin();
    const username = await screen.findByLabelText('아이디 (이메일)');
    expect(username).toHaveAttribute('autocapitalize', 'none');
    expect(username).toHaveAttribute('autocorrect', 'off');
    expect(username).toHaveAttribute('spellcheck', 'false');
  });

  it('비밀번호 보기/숨기기 버튼이 type 을 password ↔ text 로 전환한다 (#78)', async () => {
    const view = renderLogin();
    const pw = await screen.findByLabelText('비밀번호', { exact: true });
    await fill(view.user, pw, 'mypassword');
    expect(pw).toHaveAttribute('type', 'password');
    await view.user.click(screen.getByRole('button', { name: '비밀번호 보기' }));
    expect(pw).toHaveAttribute('type', 'text');
    await view.user.click(screen.getByRole('button', { name: '비밀번호 숨기기' }));
    expect(pw).toHaveAttribute('type', 'password');
  });
});

describe('공개 가입 링크', () => {
  it('열려 있으면 가입 링크가 /signup 으로 이동한다', async () => {
    const view = renderLogin([http.get(`${API}/auth/signup-status`, () => HttpResponse.json({ open: true }))]);
    await view.user.click(await screen.findByText('계정이 없으신가요? 회원가입'));
    expect(view.location()).toBe('/signup');
  });

  it('닫혀 있으면 링크를 숨긴다', async () => {
    const status = captureRequests('get', '/auth/signup-status', () => ({ open: false }));
    const view = renderLogin([status.handler]);
    await screen.findByRole('button', { name: '로그인' });
    await waitFor(() => expect(status.calls).toHaveLength(1));
    await expectQueriesSettled(view.queryClient);
    expect(screen.queryByText('계정이 없으신가요? 회원가입')).not.toBeInTheDocument();
  });
});

describe('로그인 입력 검증', () => {
  it('빈 필드로 제출하면 유효성 메시지를 보이고 요청을 보내지 않는다', async () => {
    const login = captureRequests('post', '/auth/login', () => createTokenResponse());
    const view = renderLogin([login.handler]);
    await view.user.click(await screen.findByRole('button', { name: '로그인' }));
    expect(await screen.findByText('유효한 이메일 형식의 아이디를 입력하세요')).toBeInTheDocument();
    expect(screen.getByText('비밀번호를 입력하세요')).toBeInTheDocument();
    await expectNoRequest(login.calls);
  });
});

describe('로그인 요청과 이동', () => {
  it('대소문자를 섞은 아이디도 입력 그대로 실리고 홈으로 이동한다 (WD-269)', async () => {
    const login = captureRequests('post', '/auth/login', () => createTokenResponse());
    const view = renderLogin([login.handler]);
    await submitLogin(view, 'QA267.Kim@Example.com', 'testpassword123');
    await waitFor(() => expect(login.calls).toHaveLength(1));
    expect(login.calls[0].body).toEqual({ username: 'QA267.Kim@Example.com', password: 'testpassword123' });
    expect(await screen.findByText('홈 화면')).toBeInTheDocument();
    expect(view.location()).toBe('/');
  });

  it('이미 로그인된 상태(부팅 갱신 성공)로 /login 에 오면 홈으로 보낸다', async () => {
    localStorage.setItem('hasSession', 'true');
    const view = renderLogin();
    expect(await screen.findByText('홈 화면')).toBeInTheDocument();
    expect(view.location()).toBe('/');
  });

  it('비활성화된 계정은 서버 안내 문구를 그대로 보이고 고정 문구는 보이지 않는다 (WD-278)', async () => {
    const login = captureRequests('post', '/auth/login', () =>
      HttpResponse.json(
        { status: 401, error: 'Unauthorized', message: '비활성화된 계정입니다. 관리자에게 문의하세요.', code: 'ACCOUNT_DEACTIVATED' },
        { status: 401 },
      ),
    );
    const view = renderLogin([login.handler]);
    await submitLogin(view, 'deactivated@example.com', 'CorrectPass123');
    expect(await screen.findByText('비활성화된 계정입니다. 관리자에게 문의하세요.')).toBeInTheDocument();
    expect(login.calls[0].body).toEqual({ username: 'deactivated@example.com', password: 'CorrectPass123' });
    expect(screen.queryByText('이메일 또는 비밀번호가 올바르지 않습니다.')).not.toBeInTheDocument();
    expect(view.location()).toBe('/login');
  });

  it('401 의 서버 문구를 그대로 보이고 로그인 화면에 머문다', async () => {
    const view = renderLogin([
      http.post(`${API}/auth/login`, () => errorResponse(401, '아이디 또는 비밀번호가 올바르지 않습니다.')),
    ]);
    await submitLogin(view, 'wrong@example.com', 'wrongpassword');
    expect(await screen.findByText('아이디 또는 비밀번호가 올바르지 않습니다.')).toBeInTheDocument();
    expect(view.location()).toBe('/login');
  });

  it('문구 없는 401 이면 기본 자격증명 오류 문구를 보인다', async () => {
    const view = renderLogin([http.post(`${API}/auth/login`, () => HttpResponse.json({ status: 401 }, { status: 401 }))]);
    await submitLogin(view, 'wrong@example.com', 'wrongpassword');
    expect(await screen.findByText('이메일 또는 비밀번호가 올바르지 않습니다.')).toBeInTheDocument();
  });

  it('본문이 아예 없는 401 도 기본 자격증명 오류 문구를 보인다 (WD-572)', async () => {
    const view = renderLogin([http.post(`${API}/auth/login`, () => new HttpResponse(null, { status: 401 }))]);
    await submitLogin(view, 'wrong@example.com', 'wrongpassword');
    expect(await screen.findByRole('alert')).toHaveTextContent('이메일 또는 비밀번호가 올바르지 않습니다.');
  });

  it('서버 오류(500)면 일반 실패 문구를 보이고 로그인 화면에 머문다', async () => {
    const view = renderLogin([http.post(`${API}/auth/login`, () => HttpResponse.json({}, { status: 500 }))]);
    await submitLogin(view, 'test@example.com', 'testpassword123');
    expect(await screen.findByText('로그인에 실패했습니다.')).toBeInTheDocument();
    expect(view.location()).toBe('/login');
  });

  it('로그인 중에는 버튼이 「로그인 중...」으로 바뀌어 잠긴다 (중복 제출 방지)', async () => {
    const gate = createGate();
    const view = renderLogin([
      http.post(`${API}/auth/login`, async () => {
        await gate.promise;
        return HttpResponse.json(createTokenResponse());
      }),
    ]);
    await submitLogin(view, 'test@example.com', 'testpassword123');
    const pending = await screen.findByRole('button', { name: '로그인 중...' });
    expect(pending).toHaveAttribute('aria-disabled', 'true');
    gate.release();
    expect(await screen.findByText('홈 화면')).toBeInTheDocument();
  });

  it('제출 중 Enter·클릭을 연타해도 로그인 요청은 한 번만 나간다 (WD-572)', async () => {
    const gate = createGate();
    const login = captureRequests('post', '/auth/login', async () => {
      await gate.promise;
      return errorResponse(401, '');
    });
    const view = renderLogin([login.handler]);
    await fill(view.user, await screen.findByLabelText('아이디 (이메일)'), 'wrong@example.com');
    const password = screen.getByLabelText('비밀번호', { exact: true });
    await fill(view.user, password, 'wrongpassword');
    // 비밀번호 칸에서 Enter 두 번(암묵적 제출) + 잠긴 버튼 클릭 두 번 + 네이티브 click
    await view.user.type(password, '{Enter}{Enter}');
    const pending = await screen.findByRole('button', { name: '로그인 중...' });
    await view.user.click(pending);
    await view.user.click(pending);
    pending.click();
    gate.release();
    expect(await screen.findByText('이메일 또는 비밀번호가 올바르지 않습니다.')).toBeInTheDocument();
    expect(login.calls).toHaveLength(1);
  });
});

describe('딥링크 보존 로그인 리다이렉트 (#675)', () => {
  /** 부팅 갱신이 거절되면 미인증이라 ProtectedRoute 가 /login 으로 보낸다 */
  const signedOut = http.post(`${API}/auth/refresh`, () => errorResponse(403, 'no session'));

  it('보호된 딥링크 → 로그인 → 성공하면 원래 경로(/profile)로 돌아간다', async () => {
    const view = renderPage('/profile', { handlers: [signedOut] });
    await submitLoginApp(view);
    expect(await screen.findByRole('heading', { name: '내 프로필' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    expect(view.location()).toBe('/profile');
  }, PAGE_LOAD_TIMEOUT + 5000);

  it('딥링크 없이 /login 에서 로그인하면 홈으로 이동한다', async () => {
    const view = renderPage('/login', { handlers: [signedOut] });
    await submitLoginApp(view);
    await waitFor(() => expect(view.location()).toBe('/'), { timeout: PAGE_LOAD_TIMEOUT });
  }, PAGE_LOAD_TIMEOUT + 5000);

  async function submitLoginApp(view: ReturnType<typeof renderPage>) {
    await waitFor(() => expect(view.location()).toBe('/login'), { timeout: PAGE_LOAD_TIMEOUT });
    await fill(view.user, await screen.findByLabelText('아이디 (이메일)', {}, { timeout: PAGE_LOAD_TIMEOUT }), 'test@example.com');
    await fill(view.user, screen.getByLabelText('비밀번호', { exact: true }), 'testpassword123');
    await view.user.click(screen.getByRole('button', { name: '로그인' }));
  }
});

/**
 * 폼 오류 문구의 접근성 연결 (WD-515) — e2e/pages/form-error-a11y.spec.ts 의 로그인 2건을 옮긴 것이다.
 * 오류 문구는 id 를 갖고 role=alert 로 알려지며, 입력은 aria-invalid + aria-describedby 로 그 문구를 가리킨다.
 */
describe('로그인 폼 오류 접근성 연결 (WD-515)', () => {
  it('빈 제출 시 두 칸의 오류가 입력과 연결되고 alert 로 알려지며, 고치면 연결이 풀린다', async () => {
    const login = captureRequests('post', '/auth/login', () => createTokenResponse());
    const view = renderLogin([login.handler]);
    await view.user.click(await screen.findByRole('button', { name: '로그인' }));

    const username = screen.getByLabelText('아이디 (이메일)');
    const password = screen.getByLabelText('비밀번호', { exact: true });
    // 입력 → 오류 문구 연결: 접근 가능한 설명이 오류 문구 그 자체다
    await waitFor(() => expect(username).toHaveAttribute('aria-invalid', 'true'));
    expect(username).toHaveAccessibleDescription('유효한 이메일 형식의 아이디를 입력하세요');
    expect(password).toHaveAttribute('aria-invalid', 'true');
    expect(password).toHaveAccessibleDescription('비밀번호를 입력하세요');
    // 오류 문구는 alert 로 알려진다(두 개)
    expect(screen.getAllByRole('alert').map((a) => a.textContent)).toEqual([
      '유효한 이메일 형식의 아이디를 입력하세요',
      '비밀번호를 입력하세요',
    ]);
    await expectNoRequest(login.calls);

    // 고치면(제출 뒤에는 입력마다 다시 검사한다) 연결이 풀린다 — 오류가 없는 칸은 invalid 가 아니고 설명도 없다
    await fill(view.user, username, 'user@example.com');
    await fill(view.user, password, 'secret');
    await waitFor(() => expect(username).toHaveAttribute('aria-invalid', 'false'));
    expect(username).not.toHaveAttribute('aria-describedby');
    expect(password).toHaveAttribute('aria-invalid', 'false');
    expect(screen.queryAllByRole('alert')).toHaveLength(0);
  });

  it('서버 자격증명 오류도 alert 로 알려진다', async () => {
    const view = renderLogin([
      http.post(`${API}/auth/login`, () => errorResponse(403, '아이디 또는 비밀번호가 올바르지 않습니다.')),
    ]);
    await submitLogin(view, 'wrong@example.com', 'wrongpassword');
    expect(await screen.findByRole('alert')).toHaveTextContent('아이디 또는 비밀번호가 올바르지 않습니다.');
  });
});
