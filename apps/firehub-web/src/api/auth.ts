import axios from 'axios';

import type { LoginRequest, SignupRequest, TokenResponse, UserResponse } from '../types/auth';
import type { MembershipResponse } from '../types/tenant';
import { client, postRefresh } from './client';

/** 내 권한 조회 제한 시간 — 넘으면 실패로 보고 다시 시도를 준다 */
export const MY_PERMISSIONS_TIMEOUT_MS = 15_000;

export const authApi = {
  signup: (data: SignupRequest) => client.post<UserResponse>('/auth/signup', data),
  login: (data: LoginRequest) => client.post<TokenResponse>('/auth/login', data),
  // 탭 사이 잠금 안에서 갱신해 여러 탭이 동시에 부팅해도 회전된 쿠키로 차례로 갱신하고(WD-438),
  // 잠금 없는 환경의 401 은 회전 표식을 확인한 재확인을 거친 뒤에만 세션 종료로 넘긴다(WD-1141).
  refresh: () => postRefresh(),
  logout: () => client.post<void>('/auth/logout'),
  /**
   * 이 브라우저의 세션(리프레시 토큰 패밀리)만 서버에서 끝낸다(WD-1176). 다른 기기는 건드리지 않는다.
   * HttpOnly 리프레시 쿠키로 인증하므로 액세스 토큰이 필요 없다 — 공용 `client` 가 아닌 bare axios 를 써서
   * Bearer 주입·401→갱신 인터셉터를 타지 않게 한다(postRefreshOnce 와 같은 이유). 호출부는 실패를 삼킨다.
   * expectedUserId 는 화면이 아는 현재 사용자 — 공유 쿠키가 다른 사용자 것이면 서버가 아무것도 끊지 않는다.
   * 응답이 매달려도 로그인 화면 이동이 늦어지지 않게 5초에서 끊는다(호출부가 await 하므로).
   */
  logoutSession: (expectedUserId: number) =>
    axios
      .post('/api/v1/auth/logout/session', { expectedUserId }, { withCredentials: true, timeout: 5000 })
      .then(() => undefined),
  me: () => client.get<UserResponse>('/auth/me'),
  /**
   * 전환 UI 용 테넌트 목록. 테넌트 미선택 토큰으로도 호출할 수 있는 두 엔드포인트 중 하나다.
   */
  memberships: () => client.get<MembershipResponse[]>('/auth/memberships'),
  /**
   * 실행 테넌트를 확정한다. **최초 선택과 전환이 같은 엔드포인트**다.
   *
   * <p>응답의 `memberships` 는 빈 배열이므로 호출부는 기존 목록을 유지해야 한다.
   * 접근할 수 없는 테넌트를 넘기면 401 이 아니라 **403** 이라, `client.ts` 의 refresh 인터셉터를
   * 타지 않고 그대로 에러가 올라온다.
   */
  selectTenant: (tenantId: number) =>
    client.post<TokenResponse>('/auth/select-tenant', { tenantId }),
  /** 공개 가입 열림 여부 — 사용자 0명일 때만 true(WD-2). 로그인 전 화면이 부른다. */
  signupStatus: () => client.get<{ open: boolean }>('/auth/signup-status'),
  /** 내 권한 코드 목록(현재 테넌트). '멤버 추가' 버튼 노출(user:write)·역할 선택(role:assign) 판단용. */
  // timeout: 응답 없이 매달린 요청이 「다시 불러오는 중…」(꺼진 다시 시도)을 영영 붙잡지 않게 끊는다(WD-1238 리뷰 후속).
  // 끊기면 실패로 끝나 다시 시도가 다시 켜진다.
  myPermissions: () => client.get<string[]>('/auth/me/permissions', { timeout: MY_PERMISSIONS_TIMEOUT_MS }),
};
