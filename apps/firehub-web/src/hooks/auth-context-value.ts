import { createContext } from 'react';

import type { LoginFormData, SignupFormData } from '../lib/validations/auth';
import type { UserResponse } from '../types/auth';
import type { RoleResponse } from '../types/role';
import type { MembershipResponse, UnavailableWorkspace } from '../types/tenant';

export interface AuthContextValue {
  user: UserResponse | null;
  roles: RoleResponse[];
  isLoading: boolean;
  isAuthenticated: boolean;
  login: (data: LoginFormData) => Promise<void>;
  signup: (data: SignupFormData) => Promise<void>;
  /**
   * 세션을 끝내고 /login 으로 하드 리로드한다(WD-276). `notice` 는 리로드 뒤 로그인 화면에서 한 번 보일 안내다 —
   * 리로드 전에 띄운 토스트는 사라지므로 로그아웃 이유를 알려야 할 때 쓴다(WD-830).
   *
   * <p>`serverLogout: false` 를 주면 서버 로그아웃(`POST /auth/logout`)을 보내지 않고 이 브라우저 정리만 한다(WD-1141 반려 2차 2) —
   * 비밀번호 변경 갱신 실패처럼 서버 세션을 끊어도 이득이 없는 자리에서 쓴다. 기본은 true 다.
   */
  logout: (options?: { notice?: string; serverLogout?: boolean }) => Promise<void>;
  hasRole: (roleName: string) => boolean;
  isAdmin: boolean;
  refreshUser: () => Promise<void>;
  /** 토큰을 갱신해 멤버십 목록(전환기 역할 라벨)과 사용자·역할을 다시 읽는다 — 서버가 내 멤버십 역할을 바꾼 뒤(소유권 이전, WD-1132) 쓴다. */
  refreshSession: () => Promise<void>;
  /**
   * 서버 저장이 끝난 프로필 값(이름·이메일)을 현재 사용자 상태에 바로 반영한다(WD-665).
   * 저장 뒤 다시 읽기(refreshUser)가 실패해도 헤더·아바타가 예전 이름에 머물지 않게 하려는 것 — 서버를 다시 부르지 않는다.
   */
  applySavedProfile: (saved: Pick<UserResponse, 'name' | 'email'>) => void;
  /**
   * 현재 토큰이 가리키는 테넌트. `null` 이면 **미선택** — 워크스페이스 선택 화면으로 보내야 한다.
   * 표시 목적일 뿐이고 격리는 서버측 JWT + RLS 가 한다.
   */
  activeTenantId: number | null;
  /** 선택/전환 UI 가 그릴 목록. */
  tenantOptions: MembershipResponse[];
  /**
   * 멤버십은 있지만 정지돼 들어갈 수 없는 워크스페이스(WD-281). 선택 화면이 정지 사유를 안내하는 데
   * 쓴다 — 선택 목록에서 조용히 사라지면 「초대받은 적 없음」과 구분되지 않는다.
   */
  unavailableWorkspaces: UnavailableWorkspace[];
  /**
   * 실행 테넌트를 확정한다. 최초 선택과 전환이 같은 함수다.
   *
   * <p>성공하면 **되돌아오지 않는다** — 하드 리로드를 걸기 때문이다.
   *
   * <p>어디로 가는가(WD-2064): 로그인한 뒤 처음 들어갈 때는 지금 주소를 다시 읽고(링크로 열려던 화면), 이미 워크스페이스에
   * 들어간 적이 있으면(전환·강등 뒤 다시 고르기) 홈으로 간다.
   */
  selectTenant: (tenantId: number) => Promise<void>;
  /** 임시 비밀번호 계정이 아직 비밀번호를 바꾸지 않았다 — ProtectedRoute 가 /change-password 로 보낸다(WD-2). */
  mustChangePassword: boolean;
  /** 비밀번호 변경 성공 후 호출: refresh 로 표식이 꺼진 토큰을 받고 사용자·역할을 다시 읽는다. */
  completePasswordChange: () => Promise<void>;
}

export const AuthContext = createContext<AuthContextValue | null>(null);
