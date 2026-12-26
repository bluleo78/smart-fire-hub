/**
 * 비밀번호 변경 강제 화면 시험(WD-1440) — e2e/pages/auth/change-password.spec.ts(WD-2·WD-270·WD-572·WD-1122·WD-1141) 에서 브라우저가 필요 없는 검증을 옮겼다.
 * 실제 AuthProvider·클라이언트(갱신 큐) 위에 올려, 서버가 준 mustChangePassword 표식이 화면 이동·변경 요청·갱신으로 이어지는 것까지 본다.
 * E2E 에 남긴 것: 하드 이동이 낀 시험(403 PASSWORD_CHANGE_REQUIRED 이동·갱신 실패 뒤 로그아웃·다른 사용자 감지·로그아웃 링크 — @platform),
 * 포커스·Tab 순서(@input), 대표 변경 성공 흐름(@wiring), 임시 비밀번호 로그인 → 변경 화면 흐름(@flow).
 */
import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { Navigate, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ProtectedRoute } from '@/components/ProtectedRoute';
import { AuthProvider } from '@/hooks/AuthContext';
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage';

import { createTokenResponse, createUser } from '../../e2e/factories/auth.factory';
import ChangePasswordPage from './ChangePasswordPage';
import {
  API,
  captureRequests,
  errorResponse,
  expectNoRequest,
  fill,
  renderCommon,
  resetAuthGlobals,
  TENANT_A,
  TENANT_B } from './commonTest.test-helpers';
import LoginPage from './LoginPage';

/** 임시 비밀번호가 남은(변경 강제) 토큰·사용자 — 서버가 로그인·갱신 응답에 mustChangePassword 를 싣는다 */
const PWC_TOKEN = createTokenResponse({ mustChangePassword: true });
const PWC_ME = createUser({ mustChangePassword: true });

// 필드 라벨 — FormField required 가 라벨 끝에 `*` 를 붙이므로 고정 정규식으로 "새 비밀번호"·"새 비밀번호 확인"을 구분한다
const CURRENT_PASSWORD = /^현재\(임시\) 비밀번호\*?$/;
const NEW_PASSWORD = /^새 비밀번호\*?$/;
const CONFIRM_PASSWORD = /^새 비밀번호 확인\*?$/;

/** 변경 강제 상태의 부팅 응답 — state.changed 가 켜지면 갱신이 표식이 꺼진 토큰을 준다(변경 직후 갱신을 흉내) */
function pwcBootHandlers(state: { changed: boolean }, overrides: Partial<Parameters<typeof createTokenResponse>[0]> = {}) {
  return [
    http.post(`${API}/auth/refresh`, () =>
      HttpResponse.json(createTokenResponse({ mustChangePassword: !state.changed, ...overrides })),
    ),
    http.get(`${API}/auth/me`, () => HttpResponse.json(PWC_ME)),
  ];
}

/** 비밀번호 변경 요청을 받아들이고 state.changed 를 켠다 — 뒤따르는 갱신이 표식이 꺼진 토큰을 준다 */
function changePasswordHandler(state: { changed: boolean }) {
  return http.put(`${API}/users/me/password`, () => {
    state.changed = true;
    return new HttpResponse(null, { status: 204 });
  });
}

/** 변경 화면 + 변경 뒤 이동 자리(홈·로그인 대역)를 실제 AuthProvider 위에 올린다 */
function renderChangePassword(handlers: RequestHandler[] = [], state = { changed: false }) {
  localStorage.setItem('hasSession', 'true');
  return renderCommon(
    <AuthProvider>
      <Routes>
        <Route path="/change-password" element={<ChangePasswordPage />} />
        <Route path="/login" element={<p>로그인 화면</p>} />
        <Route path="*" element={<p>홈 화면</p>} />
      </Routes>
    </AuthProvider>,
    { path: '/change-password', handlers: [...handlers, ...pwcBootHandlers(state)] },
  );
}

type View = ReturnType<typeof renderChangePassword>;

/** 로그인 화면이 뜨길 기다려 임시 비밀번호로 로그인한다 */
async function loginWithTempPassword(view: Pick<View, 'user'>) {
  await fill(view.user, await screen.findByLabelText('아이디 (이메일)', {}, { timeout: PAGE_LOAD_TIMEOUT }), 'test@example.com');
  await fill(view.user, screen.getByLabelText('비밀번호', { exact: true }), 'TempPass1x');
  await view.user.click(screen.getByRole('button', { name: '로그인' }));
}

/** 세 칸을 채운다 — 부팅(갱신 → 내 정보)이 끝나 폼이 그려질 때까지 기다린다 */
async function fillForm(view: View, current: string, next: string, confirm: string) {
  await fill(view.user, await screen.findByLabelText(CURRENT_PASSWORD), current);
  await fill(view.user, screen.getByLabelText(NEW_PASSWORD), next);
  await fill(view.user, screen.getByLabelText(CONFIRM_PASSWORD), confirm);
}

/** 세 칸을 채우고 「변경하고 계속」을 누른다 */
async function submitChange(view: View, current: string, next: string, confirm = next) {
  await fillForm(view, current, next, confirm);
  await view.user.click(screen.getByRole('button', { name: '변경하고 계속' }));
}

beforeEach(() => {
  localStorage.removeItem('hasSession');
});
afterEach(() => {
  // 모듈 전역 토큰·갱신 대기가 다음 시험으로 새지 않게 비운다
  resetAuthGlobals();
});

describe('변경 화면으로 보내기', () => {
  it('임시 비밀번호로 로그인하면 변경 화면으로 간다', async () => {
    const view = renderPage('/login', {
      handlers: [
        // 로그인 전: 부팅 갱신이 거절돼 로그인 화면이 선다
        http.post(`${API}/auth/refresh`, () => errorResponse(403, 'no session')),
        http.post(`${API}/auth/login`, () => HttpResponse.json(PWC_TOKEN)),
        http.get(`${API}/auth/me`, () => HttpResponse.json(PWC_ME)),
      ],
    });
    await loginWithTempPassword(view);

    expect(await screen.findByRole('heading', { level: 1, name: '비밀번호 변경' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    expect(view.location()).toBe('/change-password');
    // location() 은 렌더 전에 바뀐다(WD-1659) — 화면은 기다려 읽는다 (WD-1663)
    expect(await screen.findByText('관리자가 발급한 임시 비밀번호입니다. 계속하려면 새 비밀번호를 설정하세요.', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
  }, PAGE_LOAD_TIMEOUT + 5000);

  it('변경 전에는 다른 주소로 들어가도 변경 화면으로 돌아온다', async () => {
    const view = renderPage('/data/datasets', {
      handlers: [
        http.post(`${API}/auth/refresh`, () => HttpResponse.json(PWC_TOKEN)),
        http.get(`${API}/auth/me`, () => HttpResponse.json(PWC_ME)),
      ],
    });
    expect(await screen.findByRole('heading', { level: 1, name: '비밀번호 변경' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    expect(view.location()).toBe('/change-password');
  }, PAGE_LOAD_TIMEOUT + 5000);
});

describe('앱 셸 배제', () => {
  it('실제 앱 라우트에서 변경 화면은 사이드바·헤더(AppLayout) 없이 그려진다', async () => {
    // 변경 전에는 셸이 부르는 API 가 전부 403 이라, 라우트가 AppLayout 안으로 옮겨지면 강제 변경 화면이 깨진다 — 라우트 배선 자체를 지킨다
    renderPage('/change-password', {
      handlers: [
        http.post(`${API}/auth/refresh`, () => HttpResponse.json(PWC_TOKEN)),
        http.get(`${API}/auth/me`, () => HttpResponse.json(PWC_ME)),
      ],
    });
    expect(await screen.findByRole('heading', { level: 1, name: '비밀번호 변경' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    // 폼이 뜬 뒤라 숨김·로딩 전이 아니다
    expect(await screen.findByLabelText(CURRENT_PASSWORD)).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByRole('banner')).not.toBeInTheDocument();
  }, PAGE_LOAD_TIMEOUT + 5000);
});

describe('변경 성공', () => {
  it('멤버십 1개: 변경 요청이 나가고 갱신으로 표식이 꺼진 토큰을 받아 홈으로 바로 진입한다', async () => {
    const state = { changed: false };
    const change = captureRequests('put', '/users/me/password', () => {
      state.changed = true;
      return new HttpResponse(null, { status: 204 });
    });
    const view = renderChangePassword([change.handler], state);
    await submitChange(view, 'TempPass1x', 'NewPass1x');

    await waitFor(() => expect(change.calls).toHaveLength(1));
    expect(change.calls[0].body).toEqual({ currentPassword: 'TempPass1x', newPassword: 'NewPass1x' });
    expect(await screen.findByText('홈 화면')).toBeInTheDocument();
    expect(view.location()).toBe('/');
  });

  it('멤버십 여러 개(테넌트 미선택): 변경 화면이 먼저, 성공 후 워크스페이스 선택 화면', async () => {
    const state = { changed: false };
    const memberships = [
      { ...TENANT_A, tenantId: 1, tenantSlug: 'a', tenantName: 'A 워크스페이스', role: 'MEMBER' as const },
      { ...TENANT_B, tenantId: 2, tenantSlug: 'b', tenantName: 'B 워크스페이스' },
    ];
    const view = renderPage('/', {
      handlers: [
        http.post(`${API}/auth/refresh`, () =>
          HttpResponse.json(createTokenResponse({ activeTenantId: null, memberships, mustChangePassword: !state.changed })),
        ),
        http.get(`${API}/auth/me`, () => HttpResponse.json(PWC_ME)),
        changePasswordHandler(state),
      ],
    });
    // 테넌트 선택보다 비밀번호 변경이 먼저(스펙 순서)
    await fill(view.user, await screen.findByLabelText(CURRENT_PASSWORD, {}, { timeout: PAGE_LOAD_TIMEOUT }), 'TempPass1x');
    expect(view.location()).toBe('/change-password');
    await fill(view.user, screen.getByLabelText(NEW_PASSWORD), 'NewPass1x');
    await fill(view.user, screen.getByLabelText(CONFIRM_PASSWORD), 'NewPass1x');
    await view.user.click(screen.getByRole('button', { name: '변경하고 계속' }));

    expect(await screen.findByRole('heading', { name: '워크스페이스 선택' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'A 워크스페이스 워크스페이스 선택' })).toBeInTheDocument();
  }, PAGE_LOAD_TIMEOUT + 5000);
});

describe('변경 입력 검증', () => {
  it('확인 불일치·정책 위반·임시 비밀번호 재사용을 막고 요청을 보내지 않는다', async () => {
    const change = captureRequests('put', '/users/me/password');
    const view = renderChangePassword([change.handler]);
    await submitChange(view, 'TempPass1x', 'weak', 'different');
    expect(await screen.findByText('새 비밀번호는 8자 이상이어야 합니다')).toBeInTheDocument();
    expect(screen.getByText('비밀번호가 일치하지 않습니다')).toBeInTheDocument();

    await fill(view.user, screen.getByLabelText(NEW_PASSWORD), 'TempPass1x');
    await fill(view.user, screen.getByLabelText(CONFIRM_PASSWORD), 'TempPass1x');
    await view.user.click(screen.getByRole('button', { name: '변경하고 계속' }));
    expect(await screen.findByText('새 비밀번호는 임시 비밀번호와 달라야 합니다')).toBeInTheDocument();
    await expectNoRequest(change.calls);
  });

  it('입력 속성: 자동완성 값·도움말 연결·레이아웃 없음·오류 칸의 aria-invalid', async () => {
    const view = renderChangePassword();
    const current = await screen.findByLabelText(CURRENT_PASSWORD);
    const next = screen.getByLabelText(NEW_PASSWORD);
    expect(current).toHaveAttribute('autocomplete', 'current-password');
    expect(next).toHaveAttribute('autocomplete', 'new-password');
    expect(screen.getByLabelText(CONFIRM_PASSWORD)).toHaveAttribute('autocomplete', 'new-password');
    // 도움말이 먼저 읽힌다. 칸 오류가 생기면 도움말 뒤에 이어 읽힌다(WD-515 — FormField 가 오류 문구를 연결)
    expect(next).toHaveAccessibleDescription(/^8자 이상·72바이트 이하\(한글 1자는 3바이트\), 대·소문자·숫자 포함( 새 비밀번호는 .+)?$/);

    // 필드 오류는 aria-invalid 로 표시된다
    await view.user.click(screen.getByRole('button', { name: '변경하고 계속' }));
    await waitFor(() => expect(current).toHaveAttribute('aria-invalid', 'true'));
  });
});

describe('변경 실패 안내', () => {
  it('현재 비밀번호가 틀리면 폼 상단에 서버 메시지를 보여 주고 화면에 머문다', async () => {
    const view = renderChangePassword([
      http.put(`${API}/users/me/password`, () =>
        HttpResponse.json(
          { status: 400, error: 'Bad Request', code: 'WRONG_CURRENT_PASSWORD', message: '현재 비밀번호가 올바르지 않습니다' },
          { status: 400 },
        ),
      ),
    ]);
    await submitChange(view, 'Wrong1Pass', 'NewPass1x');
    expect(await screen.findByRole('alert')).toHaveTextContent('현재 비밀번호가 올바르지 않습니다');
    expect(view.location()).toBe('/change-password');
  });

  /** 회귀 테스트 (WD-270): 서버 필드 errors 400 은 폼 상단이 아니라 해당 입력 아래에 표시한다 */
  it('서버 필드 검증 오류(errors.newPassword)는 새 비밀번호 아래에 보여 준다 (WD-270)', async () => {
    const message = '새 비밀번호는 72바이트(영문·숫자 72자, 한글 24자) 이하여야 합니다';
    const view = renderChangePassword([
      http.put(`${API}/users/me/password`, () =>
        HttpResponse.json({ status: 400, error: 'Bad Request', message: 'Validation failed', errors: { newPassword: message } }, { status: 400 }),
      ),
    ]);
    await submitChange(view, 'TempPass1x', 'NewPass1x');
    const fieldError = await waitFor(() => {
      const el = document.getElementById('new-password-error');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(fieldError).toHaveTextContent(message);
    // 폼 상단 alert 로 떨어지지 않는다 — 알려지는 alert 는 칸 아래 오류 문구 하나뿐이다(WD-515 로 칸 오류도 alert)
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent(message);
    expect(fieldError).toHaveAttribute('role', 'alert');
    expect(view.location()).toBe('/change-password');
  });

  it('서버 오류(500)면 현재 비밀번호 탓이 아닌 일반 실패 문구를 보여 준다 (WD-572)', async () => {
    const view = renderChangePassword([http.put(`${API}/users/me/password`, () => HttpResponse.json({}, { status: 500 }))]);
    await submitChange(view, 'TempPass1x', 'NewPass1x');
    expect(await screen.findByRole('alert')).toHaveTextContent('비밀번호를 변경하지 못했습니다. 잠시 후 다시 시도하세요');
  });

  it('새 비밀번호가 현재와 같다는 400(SAME_AS_CURRENT_PASSWORD)이면 서버 문구를 보여 준다 (WD-572)', async () => {
    const view = renderChangePassword([
      http.put(`${API}/users/me/password`, () =>
        HttpResponse.json(
          { status: 400, error: 'Bad Request', code: 'SAME_AS_CURRENT_PASSWORD', message: '새 비밀번호는 현재 비밀번호와 달라야 합니다' },
          { status: 400 },
        ),
      ),
    ]);
    await submitChange(view, 'TempPass1x', 'NewPass1x');
    expect(await screen.findByRole('alert')).toHaveTextContent('새 비밀번호는 현재 비밀번호와 달라야 합니다');
  });
});

/** 회귀 테스트 (WD-2094): 링크로 열려던 주소가 비밀번호 변경을 거쳐도 남는다. 다른 사용자에게는 넘기지 않는다(WD-276). */
describe('변경 뒤 열려던 주소 (WD-2094)', () => {
  const DEEP_LINK = '/data/datasets/1?tab=data#row-3';
  /** 해시까지 본다 — view.location() 은 해시를 빼고 돌려준다 */
  const fullPath = () => window.location.pathname + window.location.search + window.location.hash;

  /** 실제 ProtectedRoute·LoginPage·ChangePasswordPage 를 올리고 보호 화면만 대역으로 둔다. staleState 는 /stale 에서 변경 화면에 실어 보낼 state */
  function renderApp(path: string, handlers: RequestHandler[], staleState?: unknown) {
    return renderCommon(
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/change-password" element={<ChangePasswordPage />} />
          <Route path="/stale" element={<Navigate to="/change-password" state={staleState} replace />} />
          <Route element={<ProtectedRoute />}>
            <Route path="*" element={<p>열려던 화면</p>} />
          </Route>
        </Routes>
      </AuthProvider>,
      { path, handlers },
    );
  }

  /** 로그인 전 상태에서 DEEP_LINK 를 열고 임시 비밀번호로 로그인해 비밀번호를 바꾼다. tenant 는 로그인·갱신 응답의 테넌트 상태 */
  async function changeViaDeepLink(tenant: Partial<Parameters<typeof createTokenResponse>[0]> = {}) {
    const state = { changed: false };
    const view = renderApp(DEEP_LINK, [
      http.post(`${API}/auth/login`, () => HttpResponse.json(createTokenResponse({ mustChangePassword: true, ...tenant }))),
      changePasswordHandler(state),
      ...pwcBootHandlers(state, tenant),
    ]);
    await loginWithTempPassword(view);
    await submitChange(view, 'TempPass1x', 'NewPass1x');
  }

  it('링크로 들어와 임시 비밀번호로 로그인하고 바꾸면 열려던 주소가 쿼리·해시까지 그대로 열린다', async () => {
    await changeViaDeepLink();
    expect(await screen.findByText('열려던 화면')).toBeInTheDocument();
    expect(fullPath()).toBe(DEEP_LINK);
  });

  it('워크스페이스가 여러 개면 열려던 주소 위에 선택 화면이 나온다', async () => {
    await changeViaDeepLink({ activeTenantId: null, memberships: [TENANT_A, TENANT_B] });
    expect(await screen.findByRole('heading', { name: '워크스페이스 선택' })).toBeInTheDocument();
    expect(fullPath()).toBe(DEEP_LINK);
  });

  it.each([false, true])('다른 사용자의 세션으로 열린 변경 화면은 앞 사람이 열려던 주소로 가지 않는다 (표식 %s)', async (marked) => {
    localStorage.setItem('hasSession', 'true');
    const state = { changed: !marked };
    // 지금 사용자(PWC_ME·createUserDetail 의 id)와 다른 id 로 실린 state
    const staleState = {
      from: { pathname: '/data/datasets/1', search: '?tab=data', hash: '#row-3' },
      userId: PWC_ME.id + 1,
    };
    const view = renderApp(
      '/stale',
      [
        changePasswordHandler(state),
        ...pwcBootHandlers(state),
      ],
      staleState,
    );
    if (marked) await submitChange(view, 'TempPass1x', 'NewPass1x');
    expect(await screen.findByText('열려던 화면')).toBeInTheDocument();
    expect(fullPath()).toBe('/');
  });
});
