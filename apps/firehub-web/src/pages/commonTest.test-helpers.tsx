/* eslint-disable react-refresh/only-export-components -- 시험 도구 파일이라 빠른 새로고침과 무관 */
/**
 * 공통·인증 영역 화면 시험 공용 도구(WD-1440) — 로그인·가입·워크스페이스 선택/전환 등 셸 바깥 공통 화면 시험이 같이 쓴다.
 * 왜 따로 두나: 화면마다 「내 정보·내 권한·토큰 갱신·가입 열림」 핸들러와 「라우터·인증·MSW 위에 화면 올리기」가 같은 모양으로 복제되기 쉽다.
 * 핸들러가 없는 요청은 MSW 받이가 시험을 실패시키므로(src/test/msw/server.ts) 화면이 늘 부르는 조회는 commonBaseHandlers 한 곳에 모은다.
 * 페이지 모듈은 import 하지 않는다 — 화면은 호출한 시험이 넘긴다(영역이 묶이고 모듈 로딩이 무거워지는 것을 막는다).
 * 요청 붙잡기·「요청 없음」·토스트 단언 같은 범용 도구는 src/test/screenAssertions, 입력 도우미는 admin 공용 잎에서 다시 내보낸다.
 */
import { type RequestHandler } from 'msw';
import { http, HttpResponse } from 'msw';
import type { ReactElement, ReactNode } from 'react';

import type { ChannelSetting } from '@/api/channels';
import { resetClientStateForTest, resetSessionUserForTest } from '@/api/client';
import type { AuthContextValue } from '@/hooks/auth-context-value';
import { resetPendingRefreshForTest } from '@/hooks/AuthContext';
import { useAuth } from '@/hooks/useAuth';
import { renderScreen, type ScreenResult } from '@/test/renderScreen';
import type { MembershipResponse } from '@/types/tenant';

import { createTokenResponse, createUserDetail } from '../../e2e/factories/auth.factory';
import { createDashboardHealth, createDashboardStats } from '../../e2e/factories/dashboard.factory';
import { createPageResponse } from '../../e2e/fixtures/api-mock';
import { permissionsHandler } from './admin/adminShared.test-helpers';

export { chooseOption, createGate, fill, permissionsHandler } from './admin/adminShared.test-helpers';
export {
  type CapturedCall,
  captureRequests,
  expectNoRequest,
  expectNoToast,
  expectQueriesSettled,
  findToast,
  sleep,
} from '@/test/screenAssertions';

/** API 기본 경로 */
export const API = '/api/v1';

/** 알파 워크스페이스(소유자) — 워크스페이스 선택·전환 시험이 같은 id·이름으로 쓴다(E2E select-tenant·tenant-switcher 의 TENANT_A 와 같다) */
export const TENANT_A: MembershipResponse = { tenantId: 11, tenantSlug: 'alpha', tenantName: '알파 워크스페이스', role: 'OWNER' };
/** 베타 워크스페이스(멤버) */
export const TENANT_B: MembershipResponse = { tenantId: 22, tenantSlug: 'beta', tenantName: '베타 워크스페이스', role: 'MEMBER' };

/** 서버 오류 응답 — ErrorResponse 모양({ status, message, code? })과 같은 HTTP 상태로 돌려준다 */
export function errorResponse(status: number, message: string, code?: string): Response {
  return HttpResponse.json({ status, message, code }, { status });
}

/**
 * 화면이 늘 부르는 조회의 기본 응답 — 내 권한·내 정보·토큰 갱신·가입 열림(기본 닫힘, E2E setupAuthMocks 와 같다).
 * 시험 핸들러는 이 목록보다 앞에 둔다(MSW 는 앞이 이긴다).
 */
export function commonBaseHandlers(opts: { permissions?: string[] } = {}): RequestHandler[] {
  return [
    permissionsHandler(opts.permissions ?? []),
    http.get(`${API}/users/me`, () => HttpResponse.json(createUserDetail())),
    http.post(`${API}/auth/refresh`, () => HttpResponse.json(createTokenResponse())),
    // 가입 직후 자동 로그인·로그인 성공 기본 응답
    http.post(`${API}/auth/login`, () => HttpResponse.json(createTokenResponse())),
    http.get(`${API}/auth/signup-status`, () => HttpResponse.json({ open: false })),
  ];
}

/**
 * 채널 설정 기본 목록(WD-1440) — E2E channels-page.spec 의 MOCK_CHANNEL_SETTINGS 와 같은 값(서버 순서 CHAT·EMAIL·KAKAO·SLACK).
 * displayAddress 는 서버처럼 모든 채널에 채운다(WD-896). 상태를 바꾼 목록은 시험이 map 으로 덮어 만든다.
 */
export const MOCK_CHANNEL_SETTINGS: ChannelSetting[] = [
  { channel: 'CHAT', enabled: true, connected: true, needsReauth: false, displayAddress: '웹 인박스', oauthStartUrl: null, workspaceId: null, slackLink: null },
  { channel: 'EMAIL', enabled: true, connected: true, needsReauth: false, displayAddress: 'test@example.com', oauthStartUrl: null, workspaceId: null, slackLink: null },
  {
    channel: 'KAKAO',
    enabled: false,
    connected: false,
    needsReauth: false,
    displayAddress: '카카오톡',
    oauthStartUrl: 'https://kauth.kakao.com/oauth/authorize?client_id=test',
    workspaceId: null,
    slackLink: null,
  },
  {
    channel: 'SLACK',
    enabled: false,
    connected: true,
    needsReauth: true,
    displayAddress: 'workspace.slack.com',
    oauthStartUrl: 'https://slack.com/oauth/v2/authorize?client_id=test',
    workspaceId: null,
    slackLink: null,
  },
];

/**
 * 채널 설정 목록 조회 핸들러 — 호출마다 read 를 불러 응답을 정한다(재조회가 다른 값·오류·붙잡힘을 돌려주게 하려는 시험용).
 * @param read 목록 또는 Response(오류·붙잡은 응답). async 가능
 */
export function channelSettingsHandler(
  read: () => ChannelSetting[] | Response | Promise<ChannelSetting[] | Response>,
): RequestHandler {
  return http.get(`${API}/channels/settings`, async () => {
    const result = await read();
    return result instanceof Response ? result : HttpResponse.json(result);
  });
}

/** 홈 대시보드 조회 응답 덮어쓰기 — 주지 않은 것은 E2E setupHomeMocks 와 같은 기본 응답이다 */
export interface HomeOverrides {
  stats?: unknown;
  health?: unknown;
  attention?: unknown;
  activity?: unknown;
  dashboards?: unknown;
  datasets?: unknown;
}

/**
 * 홈 화면이 마운트 때 부르는 대시보드 조회(통계·건강·주의·활동·최근 대시보드·최근 데이터셋)의 기본 응답(WD-1440) —
 * E2E base.fixture 의 setupHomeMocks 와 같은 값이라 두 계층의 응답 모양이 어긋나지 않는다. 일부만 바꾸려면 over 로 넘긴다.
 * 주소·응답 순서를 시험이 붙잡아야 하면 시험 핸들러를 앞에 두어 이 핸들러를 가린다.
 */
export function homeHandlers(over: HomeOverrides = {}): RequestHandler[] {
  return [
    http.get(`${API}/dashboard/stats`, () => HttpResponse.json(over.stats ?? createDashboardStats())),
    http.get(`${API}/dashboard/health`, () => HttpResponse.json(over.health ?? createDashboardHealth())),
    http.get(`${API}/dashboard/attention`, () => HttpResponse.json(over.attention ?? [])),
    http.get(`${API}/dashboard/activity`, () =>
      HttpResponse.json(over.activity ?? { items: [], totalCount: 0, hasMore: false }),
    ),
    http.get(`${API}/analytics/dashboards`, () =>
      HttpResponse.json(over.dashboards ?? createPageResponse([], { size: 5 })),
    ),
    http.get(`${API}/datasets`, () => HttpResponse.json(over.datasets ?? createPageResponse([], { size: 5 }))),
  ];
}

/**
 * 공통 화면 하나를 올린다 — 실제 라우터·React Query·MSW 위에서 이동·대화상자까지 본다.
 * @param ui 올릴 화면(시험이 import 한 페이지 요소)
 * @param opts.path 시작 주소(쿼리 포함)
 * @param opts.route 주면 `<Route path>` 로 감싼다(useParams 가 필요한 화면)
 * @param opts.handlers 이 시험의 핸들러(기본 조회보다 우선)
 * @param opts.permissions 내 권한 코드 — 기본은 빈 목록
 * @param opts.auth 인증 컨텍스트 덮어쓰기
 */
export function renderCommon(
  ui: ReactElement,
  opts: { path: string; route?: string; handlers?: RequestHandler[]; permissions?: string[]; auth?: Partial<AuthContextValue> },
): ScreenResult {
  const { path, route, handlers = [], permissions, auth } = opts;
  return renderScreen(ui, {
    path,
    route,
    auth,
    // 시험 핸들러가 앞에 오도록 기본 조회를 뒤에 둔다(MSW 는 server.use 순서대로 본다)
    handlers: [...handlers, ...commonBaseHandlers({ permissions })],
  });
}

/**
 * 부팅(토큰 갱신) 인증이 끝난 뒤에만 자식을 그린다 — AuthProvider 안에서 쓴다.
 * 왜: 부팅 전에는 멤버십 목록이 비어 있어, 화면이 그 순간 보조 조회(memberships)를 따로 내는 등 시험이 흔들린다.
 */
export function AfterBoot({ children }: { children: ReactNode }) {
  const { isLoading } = useAuth();
  return isLoading ? null : <>{children}</>;
}

/**
 * 모듈 전역 인증 상태(토큰·세션 사용자·갱신 대기·hasSession 표식)를 비운다 — afterEach 에서 부른다.
 * 왜: 이 전역들은 시험 사이에 그대로 남아 다음 시험의 부팅 인증을 흔들기 때문이다(전역 setup 이 아니라 필요한 파일만 부른다).
 */
export function resetAuthGlobals(): void {
  resetClientStateForTest();
  resetSessionUserForTest();
  resetPendingRefreshForTest();
  localStorage.removeItem('hasSession');
}
