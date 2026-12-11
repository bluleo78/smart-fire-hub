/* eslint-disable react-refresh/only-export-components -- 시험 보조 파일이라 빠른 새로고침과 무관 */
/**
 * 사용자·멤버 화면 테스트 공용 도구 (WD-1434) — UserListPage·UserDetailPage·멤버 추가 대화상자 테스트가 같이 쓴다.
 * E2E 의 setupAdminAuth·setupUserListMocks·setupUserDetailMocks 와 같은 응답을 MSW 로 옮긴 것이라
 * 두 계층의 응답 모양이 어긋나지 않는다. 공용 시험 도구(src/test/**)는 바꾸지 않고 이 화면들만의 보조를 여기에 둔다.
 */
import { http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';

import type { AuthContextValue } from '@/hooks/auth-context-value';
import type { UserDetailResponse } from '@/types/user';

import { createAdminUserDetail, createUser, createUserDetail } from '../../../e2e/factories/auth.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { ROLE_ADMIN, ROLE_USER, sleep } from './adminShared.test-helpers';
import UserDetailPage from './UserDetailPage';
import UserListPage from './UserListPage';

export const API = '/api/v1';

/** 현재 로그인 사용자 = ADMIN 역할의 id 2(E2E createAdminUserDetail) — renderScreen 의 auth 옵션에 넘긴다 */
export const ADMIN_AUTH: Partial<AuthContextValue> = {
  user: createAdminUserDetail(),
  roles: [ROLE_ADMIN],
  isAdmin: true,
};

/** 서버 오류 응답 본문 + 상태 — 401 은 토큰 갱신 흐름을 타므로 쓰지 않는다 */
export function errorResponse(status: number, body: Record<string, unknown>) {
  return HttpResponse.json(body, { status });
}

/** 부정 단언 전에 잠깐 기다린다 — 늦게 올 수 있는 응답·디바운스가 지나가게(E2E waitForTimeout 의 대응) */
export const settle = (ms = 100) => sleep(ms);

/** E2E setupUserListMocks 와 같은 n 명(사용자 1.., user1.., user1@example.com) */
export function sampleUsers(count = 3) {
  return Array.from({ length: count }, (_, i) =>
    createUser({ id: i + 1, name: `사용자 ${i + 1}`, username: `user${i + 1}`, email: `user${i + 1}@example.com` }),
  );
}

/** 사용자 목록 GET — 요청마다 쿼리(searchParams)를 requests 에 쌓고 body(url) 로 응답한다 */
export function usersListHandler(
  body: (url: URL) => unknown | Response = () => createPageResponse(sampleUsers(3)),
  requests: URL[] = [],
) {
  return http.get(`${API}/users`, ({ request }) => {
    const url = new URL(request.url);
    requests.push(url);
    const out = body(url);
    return out instanceof Response ? out : HttpResponse.json(out as object);
  });
}

/** E2E setupUserDetailMocks 와 같은 사용자 상세 + 역할 목록(USER·ADMIN) */
export function userDetailHandlers(
  userId = 1,
  detail: Partial<UserDetailResponse> = {},
  roles = [ROLE_USER, ROLE_ADMIN],
) {
  return [
    http.get(`${API}/users/${userId}`, () =>
      HttpResponse.json(
        createUserDetail({
          id: userId, name: '테스트 사용자', username: `user${userId}`, email: `user${userId}@example.com`, ...detail,
        }),
      ),
    ),
    http.get(`${API}/roles`, () => HttpResponse.json(roles)),
  ];
}

/** 목록·상세를 한 라우터에 올린 화면 — 목록에서 상세로, 상세에서 목록으로 오가는 흐름 시험용(앱 셸·가드 없이) */
export function UserScreens() {
  return (
    <Routes>
      <Route path="/admin/users" element={<UserListPage />} />
      <Route path="/admin/users/:id" element={<UserDetailPage />} />
    </Routes>
  );
}
