/**
 * 앱 전체 렌더 헬퍼(WD-1429) — 실제 App(라우터·AuthProvider·사이드바 포함)을 MSW 위에 띄운다.
 * 세션 표식(hasSession)을 심어 두므로 앱은 토큰 갱신(MSW)으로 로그인된 채 부팅한다.
 */
import type { RequestHandler } from 'msw';

import { setAccessToken } from '@/api/client';
import App from '@/App';
import type { UserResponse } from '@/types/auth';
import type { RoleResponse } from '@/types/role';

import { authHandlers, shellHandlers } from './msw/baseHandlers';
import { startMswServer } from './msw/server';
import { mountWithQueryClient, type ScreenResult } from './renderScreen';

/** lazy 라우트 첫 로드가 느려 첫 findBy* 에 넉넉한 시간을 준다. */
export const PAGE_LOAD_TIMEOUT = 20_000;

/**
 * @param path 시작 주소
 * @param opts.permissions 내 권한 목록(기본 빈 목록 — 사이드바·권한 라우트가 읽는다)
 * @param opts.handlers 이 시험의 핸들러 — 인증·셸 기본 핸들러보다 앞에 둔다(앞이 이긴다)
 */
export function renderPage(
  path: string,
  opts: {
    user?: UserResponse;
    roles?: RoleResponse[];
    permissions?: string[];
    handlers?: RequestHandler[];
  } = {},
): ScreenResult {
  const { handlers = [], ...auth } = opts;
  startMswServer();
  // 같은 파일 안 시험 사이에 모듈 전역 토큰이 남지 않게 비운다.
  setAccessToken(null);
  localStorage.setItem('hasSession', 'true');
  const view = mountWithQueryClient(<App />, path, [...handlers, ...authHandlers(auth), ...shellHandlers]);
  return {
    ...view,
    // App 밖에서는 useLocation 을 쓸 수 없어 브라우저 주소를 직접 읽는다.
    location: () => window.location.pathname + window.location.search,
  };
}
