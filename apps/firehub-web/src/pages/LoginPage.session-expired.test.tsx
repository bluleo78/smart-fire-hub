/**
 * 세션 만료 안내 시험(WD-1440) — e2e/pages/auth/session-expired-notice.spec.ts(WD-830) 의 「부팅 인증」 쪽을 옮겼다.
 * 세션 표식(hasSession)이 있는데 부팅 갱신이 401 로 거절되면 로그인 화면에 「세션 만료」 경고를 한 번 보이고,
 * 5xx·네트워크 오류·첫 방문·내 정보 실패·가입 화면에서는 안내하지 않는다. 실제 AuthProvider·ProtectedRoute·LoginPage 위에서 본다.
 * E2E 에 남긴 것(@platform): 새로고침 뒤 안내 재등장 없음, 사용 중 만료(하드 이동)·직접 로그아웃(하드 이동), 떠나기 확인 창·다른 탭 storage 이벤트가 낀 시험 전부.
 */
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ProtectedRoute } from '@/components/ProtectedRoute';
import { AuthProvider } from '@/hooks/AuthContext';

import {
  API,
  createGate,
  errorResponse,
  expectNoToast,
  findToast,
  renderCommon, resetAuthGlobals } from './commonTest.test-helpers';
import LoginPage from './LoginPage';
import SignupPage from './SignupPage';

const EXPIRED_TEXT = '세션이 만료되어 다시 로그인해 주세요';

/** 화면에 떠 있는 만료 안내 토스트 수 */
function expiredToastCount(): number {
  return Array.from(document.querySelectorAll('[data-sonner-toast]')).filter((t) => (t.textContent ?? '').includes(EXPIRED_TEXT)).length;
}

/** 갱신(refresh) 요청 수를 세는 핸들러 — respond 가 응답을 정한다 */
function countingRefresh(respond: () => Response | Promise<Response>) {
  const state = { requested: 0, settled: 0 };
  const handler = http.post(`${API}/auth/refresh`, async () => {
    state.requested += 1;
    try {
      return await respond();
    } finally {
      state.settled += 1;
    }
  });
  return { state, handler };
}

/** 로그인·가입·보호된 홈을 실제 AuthProvider 위에 올린다 */
function renderApp(path: string, handlers: RequestHandler[] = []) {
  return renderCommon(
    <AuthProvider>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/signup" element={<SignupPage />} />
        <Route element={<ProtectedRoute />}>
          <Route path="/" element={<p>홈 화면</p>} />
        </Route>
      </Routes>
    </AuthProvider>,
    { path, handlers },
  );
}

beforeEach(() => {
  localStorage.setItem('hasSession', 'true');
  sessionStorage.clear();
});
afterEach(() => {
  resetAuthGlobals();
  sessionStorage.clear();
});

describe('부팅 갱신이 401 이면 만료 안내 (WD-830)', () => {
  it('부팅 refresh 가 401 이면 로그인 화면에 만료 안내가 한 번 보이고 갱신은 한 번만 요청한다', async () => {
    const refresh = countingRefresh(() => errorResponse(401, '만료'));
    const view = renderApp('/', [refresh.handler]);
    await findToast(EXPIRED_TEXT);
    expect(view.location()).toBe('/login');
    expect(expiredToastCount()).toBe(1);
    expect(refresh.state.requested).toBe(1);
  });

  it('세션 표식이 남은 채 /login 으로 바로 들어와 refresh 가 401 이면 안내가 한 번 보인다', async () => {
    // 갱신 응답을 늦춰 LoginPage 마운트가 부팅 인증 완료보다 먼저 오게 한다 — 실제 네트워크에서 흔한 순서
    const gate = createGate();
    const refresh = countingRefresh(async () => {
      await gate.promise;
      return errorResponse(401, '만료');
    });
    renderApp('/login', [refresh.handler]);
    await screen.findByLabelText('아이디 (이메일)');
    // 부팅이 끝나기 전에는 안내가 없다(안내를 먼저 꺼내 버리면 뒤늦게 맡겨진 안내가 남는다)
    expect(expiredToastCount()).toBe(0);
    gate.release();
    await findToast(EXPIRED_TEXT);
    expect(expiredToastCount()).toBe(1);
  });
});

describe('만료가 아니면 안내하지 않는다 (WD-830)', () => {
  it('첫 방문(세션 표식 없음)은 안내가 없고 갱신을 요청하지 않는다', async () => {
    localStorage.removeItem('hasSession');
    const refresh = countingRefresh(() => errorResponse(401, '만료'));
    renderApp('/login', [refresh.handler]);
    await screen.findByLabelText('아이디 (이메일)');
    await expectNoToast();
    expect(refresh.state.requested).toBe(0);
  });

  it('부팅 refresh 가 500 이면 로그인 화면으로 가지만 안내가 없다', async () => {
    const refresh = countingRefresh(() => errorResponse(500, '서버 오류'));
    const view = renderApp('/', [refresh.handler]);
    await screen.findByLabelText('아이디 (이메일)');
    await waitFor(() => expect(refresh.state.settled).toBeGreaterThanOrEqual(1));
    expect(view.location()).toBe('/login');
    await expectNoToast();
  });

  it('refresh 는 됐지만 /users/me 가 실패하면 만료 안내가 없다', async () => {
    const refresh = countingRefresh(() => HttpResponse.json({ accessToken: 'mock-access-token-12345', tokenType: 'Bearer', expiresIn: 3600, activeTenantId: 1, memberships: [] }));
    const view = renderApp('/', [refresh.handler, http.get(`${API}/users/me`, () => errorResponse(500, '서버 오류'))]);
    await screen.findByLabelText('아이디 (이메일)');
    await waitFor(() => expect(refresh.state.settled).toBeGreaterThanOrEqual(1));
    expect(view.location()).toBe('/login');
    await expectNoToast();
  });

  // 끝 슬래시도 라우터는 같은 가입 화면으로 그린다 — 안내를 맡아 두지 않아야 한다(WD-830 리뷰)
  for (const path of ['/signup', '/signup/']) {
    it(`${path} 에서 부팅 refresh 가 401 이어도 이후 로그인 화면에 안내가 없다`, async () => {
      const refresh = countingRefresh(() => errorResponse(401, '만료'));
      const view = renderApp(path, [refresh.handler]);
      await waitFor(() => expect(refresh.state.settled).toBeGreaterThanOrEqual(1));
      // 앱 안에서 로그인 링크로 이동 — 안내를 맡아 두지 않았으니 보이지 않는다
      // 갱신 거절 처리(세션 표식 정리)가 끝난 뒤에 이동해야 안내 저장 여부가 이동 뒤 주소에 흔들리지 않는다
      await waitFor(() => expect(localStorage.getItem('hasSession')).toBeNull(), { timeout: 3000 });
      await view.user.click((await screen.findAllByRole('link', { name: /로그인/ }))[0]);
      await screen.findByLabelText('아이디 (이메일)');
      await expectNoToast();
    });
  }
});
