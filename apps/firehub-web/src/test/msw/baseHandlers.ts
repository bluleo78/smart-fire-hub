/**
 * MSW 기본 핸들러(WD-1429) — E2E 의 setupAuthMocks + setupHomeMocks 와 같은 목록을 MSW 로 옮긴 것.
 * 데이터는 E2E 팩토리를 그대로 써서 두 계층의 응답 모양이 어긋나지 않게 한다.
 * (auth.fixture·cron-preview.fixture 는 playwright 를 런타임에 import 하므로 쓰지 않는다.)
 */
import { http, type HttpHandler, HttpResponse } from 'msw';

import type { UserResponse } from '@/types/auth';
import type { RoleResponse } from '@/types/role';

import {
  createRole,
  createTokenResponse,
  createUser,
  createUserDetail,
} from '../../../e2e/factories/auth.factory';
import { createCronPreview, JOB_CRON_PREVIEW_PATH, TRIGGER_CRON_PREVIEW_PATH } from '../../../e2e/factories/cron-preview.factory';
import { createDashboardHealth, createDashboardStats } from '../../../e2e/factories/dashboard.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';

const API = '/api/v1';

/**
 * 인증 핸들러 — 로그인·갱신·내 정보·내 권한.
 * @param opts.permissions 사이드바(useMyPermissions)와 AdminOrPermissionRoute 가 읽는 권한 목록
 */
export function authHandlers(
  opts: { user?: UserResponse; roles?: RoleResponse[]; permissions?: string[] } = {},
): HttpHandler[] {
  const { user = createUser(), roles = [createRole()], permissions = [] } = opts;
  return [
    http.post(`${API}/auth/refresh`, () => HttpResponse.json(createTokenResponse())),
    http.post(`${API}/auth/login`, () => HttpResponse.json(createTokenResponse())),
    http.get(`${API}/users/me`, () => HttpResponse.json(createUserDetail({ ...user, roles }))),
    http.get(`${API}/auth/me/permissions`, () => HttpResponse.json(permissions)),
  ];
}

/**
 * 열린 채 유지되는 스트림 응답 — request.signal 이 abort 될 때 닫는다.
 * 유한한 본문을 주면 알림 스트림 구독이 끝났다고 보고 재연결 루프를 돌기 때문이다.
 */
function holdStream(request: Request): Response {
  const stream = new ReadableStream({
    start(controller) {
      request.signal.addEventListener('abort', () => {
        try {
          controller.close();
        } catch {
          // 이미 닫힌 스트림이면 무시
        }
      });
    },
  });
  return new HttpResponse(stream, {
    headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' },
  });
}

/** 앱 셸(사이드바·헤더·홈)이 어느 화면에서나 부르는 API 의 기본 응답. */
export const shellHandlers: HttpHandler[] = [
  http.get(`${API}/auth/signup-status`, () => HttpResponse.json({ open: false })),
  ...[TRIGGER_CRON_PREVIEW_PATH, JOB_CRON_PREVIEW_PATH].map((p) =>
    http.get(p, () => HttpResponse.json(createCronPreview())),
  ),
  // 홈 대시보드 — E2E setupHomeMocks 와 같은 응답
  http.get(`${API}/dashboard/stats`, () => HttpResponse.json(createDashboardStats())),
  http.get(`${API}/dashboard/health`, () => HttpResponse.json(createDashboardHealth())),
  http.get(`${API}/dashboard/attention`, () => HttpResponse.json([])),
  http.get(`${API}/dashboard/activity`, () => HttpResponse.json({ items: [], totalCount: 0, hasMore: false })),
  http.get(`${API}/analytics/dashboards`, () => HttpResponse.json(createPageResponse([], { size: 5 }))),
  http.get(`${API}/datasets`, () => HttpResponse.json(createPageResponse([], { size: 5 }))),
  http.get(`${API}/proactive/messages/unread-count`, () => HttpResponse.json({ count: 0 })),
  // E2E 의 route.abort() 와 같다 — 성공 응답을 주면 AppLayout 이 리렌더되어 흔들린다.
  http.get(`${API}/ai/sessions`, () => HttpResponse.error()),
  http.get(`${API}/notifications/stream`, ({ request }) => holdStream(request)),
];
