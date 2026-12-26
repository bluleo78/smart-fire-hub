import type { ReactNode } from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { matchPath } from 'react-router-dom';

import { authApi } from '../api/auth';
// refreshSession 은 아래 컨텍스트 메서드(소유권 이전 뒤 멤버십 재읽기, WD-1132)와 같은 이름이라 별명을 쓴다 —
// client.refreshSession 은 비밀번호 변경 직후 갱신용이라 두 개가 다르다(WD-1141).
import { abandonForSwitchedUser, AUTH_FLAG_KEY, claimSessionEndRenavigation, claimUserLogout, clearSessionExpiredError, endSessionAndReloadToLogin, getAccessToken, hasSessionEndedMarker, hasSessionEndStarted, isOtherSessionUser, refreshAccessTokenBestEffort, refreshSession as refreshSessionAfterPasswordChange, setAccessToken } from '../api/client';
import type { TenantSessionState } from '../api/tenant-session';
import { subscribeTenantSession } from '../api/tenant-session';
import { usersApi } from '../api/users';
import { isUnauthorizedError } from '../lib/api-error';
import { clearLoginNotice, SESSION_EXPIRED_NOTICE, setLoginNotice } from '../lib/login-notice';
import type { LoginFormData, SignupFormData } from '../lib/validations/auth';
import type { TokenResponse, UserResponse } from '../types/auth';
import type { RoleResponse } from '../types/role';
import type { MembershipResponse, UnavailableWorkspace } from '../types/tenant';
import { AuthContext } from './auth-context-value';

// React StrictMode(dev)에서 useEffect가 두 번 실행되어 refresh API가 중복 호출되는 것을 방지.
// 동시 호출 시 동일한 Promise를 반환하여 실제 HTTP 요청은 한 번만 발생한다.
// 부팅(initAuth)에서만 쓴다 — 비밀번호 변경 직후 갱신은 같은 탭 갱신 큐를 거치는 client.refreshSession 으로 보낸다(WD-1141).
let pendingRefresh: Promise<{ data: TokenResponse }> | null = null;
function deduplicatedRefresh() {
  if (!pendingRefresh) {
    // 끝난 갱신이 **자기 자리일 때만** 비운다 — E2E 이어 쓰기(WD-1431)에서 앞 테스트의 부팅 갱신이 다시 띄우기 뒤에 끝나면
    // 새 테스트가 이미 넣어 둔 부팅 갱신을 지워 중복 요청을 만든다. 운영에서는 늘 자기 자리라 동작이 같다.
    const refresh: Promise<{ data: TokenResponse }> = authApi.refresh().finally(() => {
      if (pendingRefresh === refresh) pendingRefresh = null;
    });
    pendingRefresh = refresh;
  }
  return pendingRefresh;
}

/** E2E 앱 이어 쓰기 전용(WD-1431) — 앞 테스트의 부팅 refresh 가 모듈 변수에 남아 다음 테스트의 부팅이 그 결과를 재사용하지 않게 비운다. */
// 시험·E2E 전용 비컴포넌트 export — 컴포넌트 파일에 모듈 변수가 있어 같은 파일에 둔다(fast refresh 는 개발 중 편의일 뿐).
// eslint-disable-next-line react-refresh/only-export-components
export function resetPendingRefreshForTest(): void {
  pendingRefresh = null;
}

/**
 * 이 탭이 이번 로그인 뒤 워크스페이스에 들어간 적이 있는가 — selectTenant 가 어디로 갈지 가른다(WD-2064).
 *
 * <p>sessionStorage 에 두는 이유: 강등된 뒤 새로고침하면 메모리 값은 사라져, 앞 워크스페이스의 화면 주소를 「링크로 열려던
 * 주소」로 잘못 본다. 지우는 곳은 {@link AuthProvider} 의 login 하나다 — 로그아웃·만료·부팅 실패 뒤에는 모두 로그인을 거친다.
 */
const ENTERED_TENANT_KEY = 'enteredTenant';

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserResponse | null>(null);
  const [roles, setRoles] = useState<RoleResponse[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  // 테넌트 상태는 토큰이 말해 주는 것을 그대로 반영한다. localStorage 미러링을 두지 않는 이유:
  // 격리는 서버측 JWT + RLS 가 하고, 미러를 두면 "화면은 A, 토큰은 B" 상태를 만들 수 있다.
  const [activeTenantId, setActiveTenantId] = useState<number | null>(null);
  const [tenantOptions, setTenantOptions] = useState<MembershipResponse[]>([]);
  // 정지돼 들어갈 수 없는 워크스페이스(WD-281). tenantOptions 와 같은 경로·같은 규칙(빈 배열도 그대로)으로 반영한다.
  const [unavailableWorkspaces, setUnavailableWorkspaces] = useState<UnavailableWorkspace[]>([]);
  // 첫 로그인 비밀번호 변경 강제 표식(WD-2). 토큰 응답의 mustChangePassword 를 그대로 반영한다.
  const [mustChangePassword, setMustChangePassword] = useState(false);

  const isAuthenticated = user !== null;

  /**
   * 토큰이 말해 주는 테넌트 상태를 반영한다. 유입 경로는 셋뿐이다 — 부팅 시 `refresh`, `login`,
   * 그리고 백그라운드 refresh 가 보내는 통지(`subscribeTenantSession`). 세 경로가 같은 함수를
   * 쓰는 이유: 반영 규칙이 갈라지면 그중 하나만 아래의 빈 목록 규칙을 잃어도 알아채기 어렵다.
   * 인자를 `TokenResponse` 가 아니라 {@link TenantSessionState} 로 받는 것도 그래서다(토큰 응답은
   * 구조적으로 이 타입에 대입된다).
   *
   * <p>세 경로 모두 **현재 멤버십 목록을 그대로** 준다(정지·해제로 목록이 비는 경우까지 포함).
   * 그래서 빈 배열도 그대로 반영한다 — "비었으면 덮지 않는다" 로 막으면 멤버십이 전부 해제된
   * 사용자에게 낡은 목록이 남고, 이제는 속하지도 않은 워크스페이스 카드를 눌러 403 만 받는
   * 데드엔드가 된다.
   *
   * <p>`select-tenant` 응답은 `memberships` 를 빈 배열로 주지만 이 함수에 오지 않는다 —
   * {@link selectTenant} 는 상태를 갱신하지 않고 하드 리로드만 걸기 때문이다.
   */
  const applyTenantState = useCallback((state: TenantSessionState) => {
    // `!= null` 로 undefined 까지 거른다 — 필드가 빠진 응답을 「들어간 적 있음」으로 세지 않게(WD-2064).
    if (state.activeTenantId != null) sessionStorage.setItem(ENTERED_TENANT_KEY, 'true');
    setActiveTenantId(state.activeTenantId ?? null);
    setTenantOptions(state.memberships ?? []);
    setUnavailableWorkspaces(state.unavailableWorkspaces ?? []);
  }, []);

  const fetchUserWithRoles = useCallback(async () => {
    const { data: userDetail } = await usersApi.getMe();
    const userResponse: UserResponse = {
      id: userDetail.id,
      username: userDetail.username,
      email: userDetail.email,
      name: userDetail.name,
      isActive: userDetail.isActive,
      createdAt: userDetail.createdAt,
    };
    setUser(userResponse);
    setRoles(userDetail.roles);
    return userDetail;
  }, []);

  /**
   * 토큰 응답 하나로 세션 상태를 세운다(부팅·로그인·변경 완료 공용).
   *
   * <p>표식이 켜져 있으면 `/users/me` 를 부르지 않는다 — 서버 게이트의 허용 목록에 없어 403 이 난다.
   * 대신 허용된 `/auth/me` 로 최소 사용자 정보만 읽고 역할은 비워 둔다(관리 메뉴가 그려지지 않게).
   *
   * <p>상태 반영 순서가 중요하다. 표식 ON 은 `setUser` **보다 먼저** 켠다 — 반대면 LoginPage 가
   * "인증됨"을 먼저 보고 `/` 로 보내 AppLayout 이 그려지고, 레이아웃의 API 들이 403 을 연달아 받는다.
   * 표식 OFF 는 사용자·역할을 다 읽은 **뒤에** 끈다 — 먼저 끄면 변경 화면이 역할이 빈 채로 `/` 로 넘어간다.
   */
  const applySession = useCallback(async (tokens: TokenResponse) => {
    setAccessToken(tokens.accessToken);
    applyTenantState(tokens);
    if (tokens.mustChangePassword) {
      setMustChangePassword(true);
      const { data: me } = await authApi.me();
      setUser(me);
      setRoles([]);
      return;
    }
    await fetchUserWithRoles();
    // 리터럴 false — 필드가 빠진 낡은 응답(구버전 서버·목)이 boolean 상태에 undefined 를 넣지 않게.
    setMustChangePassword(false);
  }, [applyTenantState, fetchUserWithRoles]);

  useEffect(() => {
    let ignore = false;

    const initAuth = async () => {
      if (!localStorage.getItem(AUTH_FLAG_KEY)) {
        setIsLoading(false);
        return;
      }

      try {
        const { data: tokens } = await deduplicatedRefresh().catch((e) => {
          // WD-830: refresh 401 만 만료 안내(근거는 login-notice.ts). /signup 은 로그인 화면으로 이어지지 않아 건너뛴다 —
          // 라우터와 같은 규칙(끝 슬래시·대소문자 무시)으로 맞춰 /signup/ 에서도 안내가 저장만 되고 엉뚱한 때 보이지 않게(WD-830 리뷰).
          if (!ignore && isUnauthorizedError(e) && !matchPath('/signup', window.location.pathname)) {
            setLoginNotice(SESSION_EXPIRED_NOTICE);
          }
          throw e;
        });
        if (ignore) return;
        // 테넌트 미선택(강등 포함) 상태에서도 `/users/me` 는 통과한다(권한 요구 없음) — 그래서
        // "인증됐지만 테넌트가 없다" 를 표현할 수 있고, 게이트가 로그인 화면 대신 워크스페이스
        // 선택 화면으로 보낼 수 있다. 이때 roles 는 RLS 때문에 자연히 빈 배열이 된다.
        // 비밀번호 변경 강제 상태면 applySession 이 `/users/me` 대신 `/auth/me` 를 읽는다(WD-2).
        await applySession(tokens);
        // 부팅이 성공했으면 만료 안내는 없다 — /login 에서 성공하면 LoginPage 가 안내를 꺼내기 전에 리다이렉트돼
        // 맡겨진 안내가 남을 수 있어 여기서 비운다(WD-830).
        clearLoginNotice();
      } catch {
        if (ignore) return;
        setAccessToken(null);
        localStorage.removeItem(AUTH_FLAG_KEY);
      } finally {
        if (!ignore) setIsLoading(false);
      }
    };

    initAuth();
    return () => { ignore = true; };
  }, [applySession]);

  // 백그라운드 refresh(401 재시도 인터셉터)가 토큰을 강등시킬 수 있으므로 그 통지를 구독한다.
  // 구독하지 않으면 강등 후 UI 가 이유 없는 전 API 403 루프에 빠진다(api/tenant-session.ts 참조).
  useEffect(() => subscribeTenantSession(applyTenantState), [applyTenantState]);

  // 다른 탭에서의 로그인·로그아웃을 감지해 이 탭도 같은 세션을 반영한다(#565).
  // `storage` 이벤트는 변경을 일으킨 탭 자신에게는 발생하지 않고 다른 탭에서만 발생하므로,
  // 여기서 일어나는 일의 원인은 항상 "다른 탭의 로그인·로그아웃"이다. 액세스 토큰은
  // 탭마다 별도의 JS 메모리에 있어 이 통지 없이는 만료(최대 30분) 전까지 계속 인증된 것처럼
  // 동작한다. 로그아웃은 토큰을 버리고 로그인 화면으로 하드 리로드한다 — 상태만 비우면 ProtectedRoute 가
  // 지금 주소를 딥링크로 남기고 캐시도 그대로라, 이 탭에서 다음 사람이 로그인하면 앞 사람 화면이 보인다(WD-276).
  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== AUTH_FLAG_KEY) return;
      // 다른 탭이 다시 로그인하면 이 탭의 만료 표식부터 비운다 — 표식이 남으면 이 탭은 HTTP 갱신을 다시
      // 시도하지 못해, 공유 refresh 쿠키로 되살릴 수 있는 세션까지 죽은 채로 둔다(WD-1082 반려).
      if (event.newValue !== null) {
        // 다른 사용자 감지 표식은 남긴다(WD-1122) — 이 탭은 앞 사용자의 캐시·폼을 들고 있어 새 사용자로 되살아나면 안 된다.
        clearSessionExpiredError({ keepSwitched: true });
        return;
      }
      // 다른 탭의 로그아웃도 로그아웃이다 — 이 탭의 캐시·돌아갈 주소도 남기지 않는다(WD-276).
      // 토큰이 없는 탭(로그인·가입 화면 등)은 버릴 것이 없으니 리로드하지 않는다 — 입력 중인 폼을 지우지 않게.
      // 토큰이 null 이어도 세션 끝 표식이 있으면 리로드한다 — 이유는 hasSessionEndedMarker JSDoc 참조(WD-1142).
      // 표식만으로 리로드하는 경우는 갱신 거절과 같은 규칙(claimSessionEndRenavigation)을 따른다(WD-1160) —
      // 같은 화면에서 이미 이동을 걸었다 떠나기 확인을 취소한 탭에 확인 창을 또 띄우지 않고 미룬다.
      // 미뤄도 화면을 옮기거나 가드가 풀린 뒤 다음 요청의 갱신 거절이 로그인으로 보낸다.
      if (getAccessToken() !== null || (hasSessionEndedMarker() && claimSessionEndRenavigation())) endSessionAndReloadToLogin();
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  const login = useCallback(async (data: LoginFormData) => {
    const { data: tokens } = await authApi.login(data);
    localStorage.setItem(AUTH_FLAG_KEY, 'true');
    // 소비되지 않고 남은 만료 안내를 비운다 — 로그인에 성공했으니 나중에 엉뚱하게 보이면 안 된다(WD-830)
    clearLoginNotice();
    // 새 로그인은 아직 어느 워크스페이스에도 들어가지 않았다 — 앞 세션의 기록이 남으면 열려던 주소를 잃는다(WD-2064)
    sessionStorage.removeItem(ENTERED_TENANT_KEY);
    await applySession(tokens);
  }, [applySession]);

  /**
   * 비밀번호 변경 성공 직후 호출한다(WD-2).
   *
   * <p>서버 DB 의 표식은 이미 꺼졌지만 **지금 쥔 access token 에는 pwc 가 남아 있다** — 그대로 두면
   * 다른 API 가 계속 403 이다. refresh 로 표식이 꺼진 새 토큰을 받아 세션을 다시 세운다.
   *
   * <p>WD-1141: 갱신은 client.ts 의 refreshSession — 같은 탭의 401 재시도 갱신·대기 큐(refreshAccessToken)를
   * 거치므로 authApi.refresh 로 따로 보낼 때의 큐 우회 경쟁에 들어가지 않고, 그 갱신의 응답 전체
   * (memberships·mustChangePassword 포함)를 그대로 받아 applySession 이 반영한다.
   *
   * <p>WD-1122: 갱신 결과의 토큰이 이 탭의 사용자가 아닌 다른 사용자의 것일 수 있으므로 isOtherSessionUser 로 확인하고,
   * 다른 사용자면 이 세션을 세우지 않고 `/` 로 하드 이동해 앞 사용자의 캐시·폼을 폐기한다.
   */
  const completePasswordChange = useCallback(async () => {
    const tokens = await refreshSessionAfterPasswordChange();
    // 같은 사용자 판정은 refreshSessionAfterPasswordChange 안의 doRefresh(WD-1122)가 이미 마친 뒤 — 실전에서는 이 검사가 걸리는
    // 일이 없다. 남겨 두는 이유는 방어선이기 때문: 갱신 경로가 바뀌어도 다른 사용자로 세션을 세우지 못하게 한다.
    if (isOtherSessionUser(tokens.accessToken)) {
      // doRefresh 와 같은 처리(토큰 비움·사용자 바뀜 표식·하드 이동) — 이후 요청이 옛 토큰으로 나가거나 재갱신하지 않게 한다(WD-1122)
      // 정상 반환하면 호출자(ChangePasswordPage)가 성공 토스트·navigate 로 이동을 덮는다 — 사용자 바뀜 오류로 끝내 알린다
      throw abandonForSwitchedUser();
    }
    await applySession(tokens);
  }, [applySession]);

  /**
   * 실행 테넌트를 확정하고 **하드 리로드**한다.
   *
   * <p>왜 상태만 갱신하지 않고 리로드하는가: 전환은 이전 테넌트의 데이터가 화면·캐시·열린 스트림에
   * 남아 있으면 안 되는 사건이다. react-query 캐시 전량 폐기 + `client.ts` 의 401 재시도 큐 초기화 +
   * 인터셉터를 우회하는 손수 만든 SSE 3곳(알림·AI 챗·잡 진행률)의 구 토큰 연결 종료를 리로드 한
   * 번이 전부 처리한다. 선택적 무효화로 같은 보장을 만들려면 그 목록을 영구히 최신으로 유지해야
   * 하고, 새 스트림이 추가될 때마다 조용히 새는 곳이 생긴다.
   *
   * <p>어디로 가는가(WD-2064): 로그인한 뒤 처음 들어가는 선택은 **지금 주소를 다시 읽어** 링크로 열려던
   * 화면을 연다. 선택 화면은 게이트가 그 주소 위에 그리므로 주소가 곧 열려던 곳이다. `assign(지금 주소)` 를 쓰지 않는
   * 이유: 주소에 해시가 있으면 브라우저가 해시 이동으로만 보고 문서를 다시 읽지 않는다. 이미 들어간 적이 있으면
   * (앱 안 전환, 강등 뒤 다시 고르기 — 새로고침했어도) 지금 주소는 앞 워크스페이스의 화면이라 홈으로 간다. 로그아웃은
   * `/login` 하드 이동으로 주소를 버리므로 다음 사람은 앞 사람이 열려던 화면에 가지 않는다(WD-276).
   */
  const selectTenant = useCallback(async (tenantId: number) => {
    const { data: tokens } = await authApi.selectTenant(tenantId);
    setAccessToken(tokens.accessToken);
    localStorage.setItem(AUTH_FLAG_KEY, 'true');
    if (sessionStorage.getItem(ENTERED_TENANT_KEY)) window.location.assign('/');
    else window.location.reload();
  }, []);

  const signup = useCallback(async (data: SignupFormData) => {
    // confirmPassword는 클라이언트 검증 전용이므로 서버 페이로드에서 제외
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { confirmPassword, ...payload } = data;
    await authApi.signup({
      ...payload,
      email: payload.email || undefined,
    });
    await login({ username: data.username, password: data.password });
  }, [login]);

  const logout = useCallback(async (options?: { notice?: string; serverLogout?: boolean }) => {
    // 서버 응답을 기다리는 동안 다른 요청의 401 이 「만료」로 먼저 이동해 이 안내를 덮지 않게 먼저 맡긴다(WD-830 리뷰)
    claimUserLogout(options?.notice);
    // 세션 종료를 이미 시작한 자리(예: 비밀번호 변경 갱신 실패로 doRefresh 가 먼저 로그인 화면을 연 뒤)에는
    // 보낼 서버 로그아웃도 없고 이동 중 POST 가 잘릴 수 있다 — 안내만 남기고 건너뛴다(WD-1141 반려 2차 4).
    // 「끝냈는지」는 다른 탭이 지울 수 있는 공유 표식(hasSession)이 아니라, 이 탭이 종료를 시작할 때 세운 명시 표식으로
    // 가른다(WD-1141 반려 2차 4) — 공유 표식은 이 탭의 세션 종료 원인을 나타내지 못하기 때문이다.
    // 그 표식은 **갱신 실패로 세션을 끝내는 자리에서는 401 만료일 때만** 켜진다(WD-1141 반려 3차 3) — 401 이 아닌 갱신 실패(네트워크·5xx)로는
    // 서버 세션이 아직 살아 있고, 그 자리를 지나간 표식이 떠나기 확인 취소로 남아 있으면 나중의 진짜 로그아웃까지
    // POST 를 건너뛰어 공용 PC 에서 리프레시 토큰이 살아남는다(WD-276). 로그아웃처럼 서버 세션이 이미 끝난 자리는 표식을 켠다.
    // serverLogout: false 는 호출자가 「서버 세션은 신경 쓰지 말고 이 브라우저 정리만」 하겠다는 뜻이다 —
    // 비밀번호 변경 갱신 실패(ChangePasswordPage)가 그곳이고, 그 시점의 액세스 토큰은 이미 비어 POST 가 401 이 나
    // 리프레시 토큰도 지우지 못하며, 되려 다른 기기의 세션까지 한꺼번에 끊을 수 있다(WD-1141 반려 2차 2).
    if (options?.serverLogout !== false && !hasSessionEndStarted()) {
      try {
        await authApi.logout();
      } catch {
        // 서버 로그아웃이 실패해도(네트워크 등) 이 브라우저의 세션은 끝낸다 — 리로드가 곧 화면을 바꾸므로 오류를 다시 던지지 않는다
      }
    }
    // 앞 사람의 캐시·돌아갈 주소를 다음 사람에게 남기지 않는다(WD-276). 사용자·테넌트 상태는 비우지 않는다 —
    // 비우면 리로드 전에 ProtectedRoute 가 지금 주소를 딥링크로 실어 /login 으로 먼저 보내, 화면이 두 번 바뀐다.
    // 사용자가 누른 로그아웃 — 종료 중이어도(떠나기 확인 취소 뒤) 다시 이동하고 안내를 정한다(WD-830 리뷰)
    endSessionAndReloadToLogin(options?.notice, { userInitiated: true });
  }, []);

  const hasRole = useCallback((roleName: string) => {
    return roles.some(r => r.name === roleName);
  }, [roles]);

  const isAdmin = useMemo(() => {
    return roles.some(r => r.name === 'ADMIN');
  }, [roles]);

  const refreshUser = useCallback(async () => {
    await fetchUserWithRoles();
  }, [fetchUserWithRoles]);

  // 소유권 이전처럼 서버가 내 멤버십 역할을 바꾼 뒤(WD-1132) 전환기 라벨·프로필을 새로 읽는다 — refresh 응답이 현재 멤버십 목록을 싣는다.
  // 실패해도 이미 성공한 작업을 막지 않도록 호출처가 무시한다(리로드하면 어차피 갱신된다).
  // WD-1132: refreshAccessTokenBestEffort 는 공유 갱신 잠금·대기열 아래에서 (진행 중인 갱신이 있으면 끝나길 기다린 뒤) 새로 갱신하고,
  // 새 토큰 저장과 테넌트·멤버십 통지(publishTenantSession → applyTenantState)까지 한다 — 전환기 라벨이 서버 변경 뒤 상태로 갱신된다.
  // 일시 장애(401 아님)는 세션을 끝내지 않고 거절만 한다(호출처가 무시). 강등({ demoted })이면 역할을 읽어도 소용없고 403 이라 건너뛴다.
  const refreshSession = useCallback(async () => {
    const result = await refreshAccessTokenBestEffort();
    if (result.demoted) return;
    await fetchUserWithRoles();
  }, [fetchUserWithRoles]);

  // 저장이 끝난 프로필 값을 사용자 상태에 덮어쓴다(WD-665) — 다시 읽기가 실패해도 헤더·아바타가 새 이름을 보이게 한다.
  // 로그인 전(user 없음)이면 덮어쓸 대상이 없으므로 그대로 둔다.
  const applySavedProfile = useCallback((saved: Pick<UserResponse, 'name' | 'email'>) => {
    setUser(prev => (prev ? { ...prev, name: saved.name, email: saved.email } : prev));
  }, []);

  const ctxValue = useMemo(
    () => ({ user, roles, isLoading, isAuthenticated, login, signup, logout, hasRole, isAdmin, refreshUser, refreshSession, applySavedProfile, activeTenantId, tenantOptions, unavailableWorkspaces, selectTenant, mustChangePassword, completePasswordChange }),
    [user, roles, isLoading, isAuthenticated, login, signup, logout, hasRole, isAdmin, refreshUser, refreshSession, applySavedProfile, activeTenantId, tenantOptions, unavailableWorkspaces, selectTenant, mustChangePassword, completePasswordChange]
  );

  return (
    <AuthContext value={ctxValue}>
      {children}
    </AuthContext>
  );
}
