/**
 * 워크스페이스 선택 화면 시험(WD-1440) — e2e/pages/select-tenant.spec.ts 에서 브라우저가 필요 없는 검증을 옮겼다.
 * 화면 단위(실제 AuthProvider 부팅 갱신 응답 위)와, 게이트(ProtectedRoute)·로그인·세션 중 강등처럼 앱 전체가 필요한 경우(renderPage)를 나눠 본다.
 * E2E 에 남긴 것: 선택 → 하드 리로드 → 앱 진입 전 구간(ST-02, @platform @wiring), 리로드 뒤 열리는 주소(ST-14)와
 * 로그아웃 뒤 다시 로그인하면 홈(ST-15).
 */
import { screen, waitFor } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider } from '@/hooks/AuthContext';
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage';
import type { TokenResponse } from '@/types/auth';
import type { UnavailableWorkspace } from '@/types/tenant';

import { createTokenResponse } from '../../e2e/factories/auth.factory';
import { AfterBoot, API, captureRequests, errorResponse, fill, findToast, renderCommon, resetAuthGlobals,TENANT_A, TENANT_B } from './commonTest.test-helpers';
import { SelectTenantPage } from './SelectTenantPage';

const MEMBERSHIP_SUSPENDED: UnavailableWorkspace = { tenantName: '감마 워크스페이스', reason: 'MEMBERSHIP_SUSPENDED' };
const WORKSPACE_SUSPENDED: UnavailableWorkspace = { tenantName: '델타 워크스페이스', reason: 'WORKSPACE_SUSPENDED' };
const MEMBERSHIP_SUSPENDED_MESSAGE = '워크스페이스 「감마 워크스페이스」에서 이용이 정지되었습니다. 워크스페이스 관리자에게 문의하세요.';
const WORKSPACE_SUSPENDED_MESSAGE = '워크스페이스 「델타 워크스페이스」 전체가 정지되었습니다. 운영자에게 문의하세요.';
const HEADING = { name: '워크스페이스 선택' };

/** 테넌트 미선택(강등) 토큰 */
function tenantLess(memberships = [TENANT_A, TENANT_B], unavailableWorkspaces: UnavailableWorkspace[] = []): TokenResponse {
  return createTokenResponse({ activeTenantId: null, memberships, unavailableWorkspaces });
}

const refreshWith = (token: TokenResponse) => http.post(`${API}/auth/refresh`, () => HttpResponse.json(token));
const membershipsWith = (list: unknown[]) => http.get(`${API}/auth/memberships`, () => HttpResponse.json(list));

/** 부팅 갱신이 token 을 주는 상태로 선택 화면 하나를 올린다 */
function renderSelect(token: TokenResponse, extra: RequestHandler[] = []) {
  localStorage.setItem('hasSession', 'true');
  return renderCommon(
    <AuthProvider>
      <AfterBoot>
        <SelectTenantPage />
      </AfterBoot>
    </AuthProvider>,
    { path: '/', handlers: [refreshWith(token), ...extra] },
  );
}

/** 하드 이동 두 갈래(홈으로 이동·지금 주소 다시 읽기)를 막고 불렸는지 본다 */
function spyNavigation() {
  return {
    assign: vi.spyOn(window.location, 'assign').mockImplementation(() => {}),
    reload: vi.spyOn(window.location, 'reload').mockImplementation(() => {}),
  };
}

/** 선택 요청을 받아 TENANT_B 로 확정된 토큰을 준다 — 실제 서버처럼 memberships 는 비운다 */
const captureSelectTenant = () =>
  captureRequests('post', '/auth/select-tenant', () => createTokenResponse({ activeTenantId: TENANT_B.tenantId, memberships: [] }));

/** 선택 화면이 뜨기를 기다려 TENANT_B 를 고른다 */
async function pickTenantB(user: UserEvent) {
  await user.click(await screen.findByRole('button', { name: `${TENANT_B.tenantName} 워크스페이스 선택` }, { timeout: PAGE_LOAD_TIMEOUT }));
}

beforeEach(() => {
  // 워크스페이스에 들어간 기록(sessionStorage)이 앞 시험에서 넘어오지 않게 비운다(WD-2064)
  sessionStorage.clear();
  localStorage.removeItem('hasSession');
});
afterEach(() => {
  resetAuthGlobals();
  vi.restoreAllMocks();
});

describe('워크스페이스 목록 (ST-01·03·04)', () => {
  it('멤버십이 여럿이면 이름과 한국어 역할 라벨로 모두 보인다 (WD-15)', async () => {
    renderSelect(tenantLess());
    expect(await screen.findByRole('heading', HEADING)).toBeInTheDocument();
    expect(screen.getByText(TENANT_A.tenantName)).toBeInTheDocument();
    expect(screen.getByText(TENANT_B.tenantName)).toBeInTheDocument();
    expect(screen.getByText('소유자')).toBeInTheDocument();
    expect(screen.getByText('멤버')).toBeInTheDocument();
    expect(screen.queryByText('MEMBER')).not.toBeInTheDocument();
  });

  it('참여 중인 워크스페이스가 없으면 초대 안내와 로그아웃 버튼을 보인다', async () => {
    renderSelect(tenantLess([]), [membershipsWith([])]);
    expect(await screen.findByText('참여 중인 워크스페이스가 없습니다')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '로그아웃' })).toBeInTheDocument();
  });

  it('토큰 응답에 목록이 없으면 memberships API 로 조회해 보인다', async () => {
    renderSelect(tenantLess([]), [membershipsWith([TENANT_A, TENANT_B])]);
    expect(await screen.findByText(TENANT_A.tenantName)).toBeInTheDocument();
    expect(screen.getByText(TENANT_B.tenantName)).toBeInTheDocument();
  });
});

describe('워크스페이스 선택 (ST-05)', () => {
  it('처음 고르면 tenantId 를 보내고 지금 주소를 다시 읽는다 (WD-2064)', async () => {
    const { assign, reload } = spyNavigation();
    const select = captureSelectTenant();
    const view = renderSelect(tenantLess(), [select.handler]);
    await pickTenantB(view.user);
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(assign).not.toHaveBeenCalled();
    expect(select.calls).toHaveLength(1);
    expect(select.calls[0].body).toEqual({ tenantId: TENANT_B.tenantId });
  });

  it('선택이 거부되면(403) 에러를 보이고 선택 화면에 머문다', async () => {
    const view = renderSelect(tenantLess(), [
      http.post(`${API}/auth/select-tenant`, () => errorResponse(403, '해당 워크스페이스에 접근할 수 없습니다.')),
    ]);
    await view.user.click(await screen.findByRole('button', { name: `${TENANT_A.tenantName} 워크스페이스 선택` }));
    await findToast('해당 워크스페이스에 접근할 수 없습니다.');
    expect(screen.getByRole('heading', HEADING)).toBeInTheDocument();
  });
});

describe('정지된 워크스페이스 안내 (ST-09~11, WD-281)', () => {
  it('정지된 곳만 있으면 초대 안내 대신 사유별 정지 안내를 응답 순서대로 보인다', async () => {
    renderSelect(tenantLess([], [MEMBERSHIP_SUSPENDED, WORKSPACE_SUSPENDED]), [membershipsWith([])]);
    expect(await screen.findByRole('heading', HEADING)).toBeInTheDocument();
    const notices = await screen.findByTestId('unavailable-workspaces');
    const banners = Array.from(notices.querySelectorAll('[data-slot="inline-banner"]')).map((b) => b.textContent);
    expect(banners).toEqual([MEMBERSHIP_SUSPENDED_MESSAGE, WORKSPACE_SUSPENDED_MESSAGE]);
    expect(screen.queryByText('참여 중인 워크스페이스가 없습니다')).not.toBeInTheDocument();
    expect(screen.queryByText(/초대를 요청하세요/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '로그아웃' })).toBeInTheDocument();
  });

  it('선택 가능한 곳이 있으면 카드는 그대로 두고 정지된 곳은 목록 아래 메모로만 알린다', async () => {
    renderSelect(tenantLess([TENANT_A, TENANT_B], [WORKSPACE_SUSPENDED]));
    expect(await screen.findByRole('button', { name: `${TENANT_A.tenantName} 워크스페이스 선택` })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: `${TENANT_B.tenantName} 워크스페이스 선택` })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: `${WORKSPACE_SUSPENDED.tenantName} 워크스페이스 선택` })).not.toBeInTheDocument();
    const note = await screen.findByTestId('unavailable-workspaces-note');
    expect(note).toHaveTextContent('이용할 수 없는 워크스페이스');
    expect(Array.from(note.querySelectorAll('li')).map((li) => li.textContent)).toEqual([WORKSPACE_SUSPENDED_MESSAGE]);
  });

  it('정지된 곳이 없으면 안내 메모를 그리지 않는다', async () => {
    renderSelect(tenantLess());
    expect(await screen.findByText(TENANT_A.tenantName)).toBeInTheDocument();
    expect(screen.queryByTestId('unavailable-workspaces-note')).not.toBeInTheDocument();
    expect(screen.queryByTestId('unavailable-workspaces')).not.toBeInTheDocument();
  });
});

describe('게이트·로그인·세션 중 강등 (앱 전체)', () => {
  it('ST-01: 테넌트 미선택 상태로 홈에 진입하면 앱 대신 선택 화면이 뜬다', async () => {
    renderPage('/', { handlers: [refreshWith(tenantLess())] });
    expect(await screen.findByRole('heading', HEADING, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    expect(screen.getByText(TENANT_A.tenantName)).toBeInTheDocument();
  }, PAGE_LOAD_TIMEOUT + 5000);

  it('ST-06: 테넌트가 선택돼 있으면 선택 화면이 나오지 않고 앱이 열린다', async () => {
    const view = renderPage('/');
    // 선택 화면이 아니라 앱 셸이 떴음을 먼저 확인한 뒤(로딩 전의 숨김이 아니게) 선택 화면 부재를 본다
    expect(await screen.findByRole('navigation', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    expect(screen.queryByRole('heading', HEADING)).not.toBeInTheDocument();
    expect(view.location()).toBe('/');
  }, PAGE_LOAD_TIMEOUT + 5000);

  /** 첫 갱신(부팅)은 정상 테넌트, 대시보드 401 이 부른 두 번째 갱신부터는 강등 토큰을 준다 */
  function demoteOnSecondRefresh(demoted: TokenResponse) {
    let count = 0;
    return [
      http.post(`${API}/auth/refresh`, () => {
        count += 1;
        return HttpResponse.json(count > 1 ? demoted : createTokenResponse({ activeTenantId: TENANT_A.tenantId, memberships: [TENANT_A, TENANT_B] }));
      }),
      http.get(`${API}/dashboard/stats`, () => HttpResponse.json({ message: 'Unauthorized' }, { status: 401 })),
    ];
  }

  it('ST-07: 세션 중 테넌트가 강등되면 선택 화면으로 돌아가고 응답이 준 목록으로 다시 고를 수 있다', async () => {
    renderPage('/', { handlers: demoteOnSecondRefresh(tenantLess()) });
    expect(await screen.findByRole('heading', HEADING, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    expect(screen.getByText(TENANT_A.tenantName)).toBeInTheDocument();
  }, PAGE_LOAD_TIMEOUT + 5000);

  it('ST-13: 세션 중 강등된 뒤 다시 고르면 앞 워크스페이스 화면이 아니라 홈으로 간다 (WD-2064)', async () => {
    const { assign, reload } = spyNavigation();
    const select = captureSelectTenant();
    const view = renderPage('/', { handlers: [...demoteOnSecondRefresh(tenantLess()), select.handler] });
    await pickTenantB(view.user);
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/'));
    expect(reload).not.toHaveBeenCalled();
  }, PAGE_LOAD_TIMEOUT + 5000);

  it('ST-17: 강등된 뒤 새로고침해도 다시 고르면 앞 워크스페이스 화면이 아니라 홈으로 간다 (WD-2064)', async () => {
    const { assign, reload } = spyNavigation();
    const select = captureSelectTenant();
    // 첫 문서 — 워크스페이스에 들어가 화면을 본다
    const first = renderPage('/data/datasets', {
      handlers: [refreshWith(createTokenResponse({ activeTenantId: TENANT_A.tenantId, memberships: [TENANT_A, TENANT_B] }))],
    });
    expect(await screen.findByRole('navigation', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    first.unmount();
    // 새로고침 — 부팅 갱신이 처음부터 강등 토큰을 준다
    const view = renderPage('/data/datasets', { handlers: [refreshWith(tenantLess()), select.handler] });
    await pickTenantB(view.user);
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/'));
    expect(reload).not.toHaveBeenCalled();
  }, PAGE_LOAD_TIMEOUT * 2 + 5000);

  it('ST-16: 부팅 중 사용자 조회가 실패해 다시 로그인한 뒤 고르면 홈이 아니라 지금 주소를 다시 읽는다 (WD-2064)', async () => {
    const { assign, reload } = spyNavigation();
    let failMe = true;
    const select = captureSelectTenant();
    const view = renderPage('/data/datasets?search=abc', {
      handlers: [
        refreshWith(createTokenResponse({ activeTenantId: TENANT_A.tenantId, memberships: [TENANT_A, TENANT_B] })),
        // 첫 조회(부팅)만 실패하고 로그인 뒤에는 기본 목으로 넘긴다
        http.get(`${API}/users/me`, () => {
          if (!failMe) return undefined;
          failMe = false;
          return errorResponse(500, '서버 오류');
        }),
        http.post(`${API}/auth/login`, () => HttpResponse.json(tenantLess())),
        select.handler,
      ],
    });
    await fill(view.user, await screen.findByLabelText('아이디 (이메일)', {}, { timeout: PAGE_LOAD_TIMEOUT }), 'test@example.com');
    await fill(view.user, screen.getByLabelText('비밀번호', { exact: true }), 'testpassword123');
    await view.user.click(screen.getByRole('button', { name: '로그인' }));
    await pickTenantB(view.user);
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(assign).not.toHaveBeenCalled();
    expect(view.location()).toBe('/data/datasets?search=abc');
  }, PAGE_LOAD_TIMEOUT + 5000);

  it('ST-08: 멤버십이 전부 해제되며 강등되면 낡은 목록 없이 초대 안내로 떨어진다', async () => {
    renderPage('/', { handlers: [...demoteOnSecondRefresh(tenantLess([])), membershipsWith([])] });
    expect(await screen.findByText('참여 중인 워크스페이스가 없습니다', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: `${TENANT_A.tenantName} 워크스페이스 선택` })).not.toBeInTheDocument();
  }, PAGE_LOAD_TIMEOUT + 5000);

  it('ST-12: 로그인 응답에 정지된 멤버십만 있으면 로그인 직후 정지 안내가 보인다 (WD-281)', async () => {
    const view = renderPage('/login', {
      handlers: [
        http.post(`${API}/auth/refresh`, () => errorResponse(403, 'no session')),
        http.post(`${API}/auth/login`, () => HttpResponse.json(tenantLess([], [MEMBERSHIP_SUSPENDED]))),
        membershipsWith([]),
      ],
    });
    await fill(view.user, await screen.findByLabelText('아이디 (이메일)', {}, { timeout: PAGE_LOAD_TIMEOUT }), 'test@example.com');
    await fill(view.user, screen.getByLabelText('비밀번호', { exact: true }), 'testpassword123');
    await view.user.click(screen.getByRole('button', { name: '로그인' }));
    expect(await screen.findByRole('heading', HEADING, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    expect(await screen.findByTestId('unavailable-workspaces')).toHaveTextContent(MEMBERSHIP_SUSPENDED_MESSAGE);
    expect(screen.queryByText('참여 중인 워크스페이스가 없습니다')).not.toBeInTheDocument();
  }, PAGE_LOAD_TIMEOUT + 5000);
});
