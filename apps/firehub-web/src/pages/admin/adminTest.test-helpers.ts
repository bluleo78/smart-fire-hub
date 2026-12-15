/**
 * 관리 화면 테스트 공용 도구(WD-1434) — E2E admin.fixture 의 모킹을 MSW 핸들러로 옮긴 것과,
 * 권한 조회 응답·연결 상태(오프라인·탭 숨김)를 시험이 쥐고 흔드는 도구.
 * (admin.fixture 는 playwright 를 런타임에 import 하므로 vitest 에서는 쓰지 않는다 — 응답 모양만 같게 맞춘다.)
 */
import { focusManager, onlineManager, type QueryClient } from '@tanstack/react-query';
import { waitFor } from '@testing-library/react';
import { http, type HttpHandler, HttpResponse } from 'msw';
import { afterEach, expect } from 'vitest';

import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage';
import type { ScreenResult } from '@/test/renderScreen';

import {
  createAiClassifyCredential,
  createAiCredential,
  createAiSettings,
  createApiConnectionReferences,
  createApiConnections,
  createAuditLogs,
  createEmbeddingConfig,
  createEmbeddingStatus,
  createPermissions,
  createRoleDetail,
  createSmtpSettings,
} from '../../../e2e/factories/admin.factory';
import { createAdminUserDetail, createUser, createUserDetail } from '../../../e2e/factories/auth.factory';
import { createLevels, createLevelUsage, createMyClearance } from '../../../e2e/factories/security-level.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { createGate, ROLE_ADMIN, ROLE_EDITOR, ROLE_USER, sleep } from './adminShared.test-helpers';

const API = '/api/v1';

/**
 * findBy*·waitFor 에 주는 페이지 로드 대기 옵션 — lazy 라우트 첫 로드가 느려 넉넉히 준다.
 * (앱 전체를 끌어오는 renderPage 를 이미 import 하는 이 파일에 둔다 — 공용 잎 파일에 두면 모든 헬퍼가 App 을 끌어온다)
 */
export const LOAD = { timeout: PAGE_LOAD_TIMEOUT };

/** ADMIN 역할 — renderPage 의 roles 옵션에 넘기면 앱이 ADMIN 으로 부팅한다 */
export const ADMIN_ROLES = createAdminUserDetail().roles;

/** 시스템 USER·ADMIN 과 사용자 정의 EDITOR — 사용자 상세·멤버 추가가 고르는 역할 목록 */
export const ROLES_WITH_EDITOR = [ROLE_USER, ROLE_ADMIN, ROLE_EDITOR];

/** 사용자 목록 — E2E setupUserListMocks 와 같은 응답(사용자 1~count) */
export function userListHandlers(count = 3): HttpHandler[] {
  const users = Array.from({ length: count }, (_, i) =>
    createUser({ id: i + 1, name: `사용자 ${i + 1}`, username: `user${i + 1}`, email: `user${i + 1}@example.com` }),
  );
  return [
    http.get(`${API}/users`, () => HttpResponse.json(createPageResponse(users))),
    // 멤버 추가 창이 이메일 칸을 벗어날 때 부르는 확인 — 기본은 새 계정
    http.post(`${API}/users/member-lookup`, () => HttpResponse.json({ status: 'NEW', userId: null, name: null })),
  ];
}

/** 사용자 상세 + 역할 목록 — E2E setupUserDetailMocks 와 같은 응답 */
export function userDetailRolesHandlers(userId = 1, roles = ROLES_WITH_EDITOR.slice(0, 2)): HttpHandler[] {
  return [
    http.get(`${API}/users/${userId}`, () =>
      HttpResponse.json(
        createUserDetail({ id: userId, name: '테스트 사용자', username: `user${userId}`, email: `user${userId}@example.com` }),
      ),
    ),
    http.get(`${API}/roles`, () => HttpResponse.json(roles)),
  ];
}

/** 역할 목록 + 삭제 확인 창용 사용자 수 — E2E setupRoleListMocks 와 같은 응답 */
export function roleListHandlers(): HttpHandler[] {
  return [
    http.get(`${API}/roles`, () => HttpResponse.json(ROLES_WITH_EDITOR)),
    http.get(`${API}/roles/3/clearance`, () =>
      HttpResponse.json({ roleId: 3, securityLevelId: 1, userCount: 0, fixed: false }),
    ),
  ];
}

/** 역할 상세 + 전체 권한 목록 — E2E setupRoleDetailMocks 와 같은 응답 */
export function roleDetailHandlers(roleId = 3, isSystem = false): HttpHandler[] {
  const detail = createRoleDetail({
    id: roleId,
    name: isSystem ? 'USER' : 'EDITOR',
    description: isSystem ? '일반 사용자 역할' : '편집자 역할',
    isSystem,
  });
  return [
    http.get(`${API}/roles/${roleId}`, () => HttpResponse.json(detail)),
    http.get(`${API}/permissions`, () => HttpResponse.json(createPermissions())),
  ];
}

/** 감사 로그 목록 + 사용자 필터용 사용자 목록 — E2E setupAuditLogMocks 와 같은 응답 */
export function auditLogHandlers(count = 5): HttpHandler[] {
  return [
    http.get(`${API}/admin/audit-logs`, () => HttpResponse.json(createPageResponse(createAuditLogs(count)))),
    http.get(`${API}/users`, () =>
      HttpResponse.json(
        createPageResponse([
          createUser({ id: 1, name: '관리자', username: 'admin', email: 'admin@example.com' }),
          createUser({ id: 2, name: '테스트 사용자', username: 'testuser', email: 'test@example.com' }),
        ]),
      ),
    ),
  ];
}

/** API 연결 목록 — E2E setupApiConnectionListMocks 와 같은 응답 */
export function apiConnectionListHandlers(): HttpHandler[] {
  const connections = createApiConnections();
  return [
    // 목록은 쪽 나눔 응답(PageResponse, WD-1557)
    http.get(`${API}/api-connections`, () => HttpResponse.json(createPageResponse(connections, { size: 20 }))),
    http.get(`${API}/api-connections/selectable`, () =>
      HttpResponse.json(connections.map(({ id, name, authType, baseUrl }) => ({ id, name, authType, baseUrl }))),
    ),
    ...connections.map(({ id }) =>
      http.get(`${API}/api-connections/${id}/references`, () =>
        HttpResponse.json(createApiConnectionReferences([], { apiConnectionId: id })),
      ),
    ),
  ];
}

/** API 연결 상세 + 연결 확인 — E2E setupApiConnectionDetailMocks 와 같은 응답. testCalls 에 확인 요청 횟수가 쌓인다 */
export function apiConnectionDetailHandlers(connectionId = 1, testCalls: string[] = []): HttpHandler[] {
  const connection = createApiConnections()[0];
  return [
    http.get(`${API}/api-connections/${connectionId}`, () => HttpResponse.json({ ...connection, id: connectionId })),
    http.post(`${API}/api-connections/${connectionId}/test`, () => {
      testCalls.push('test');
      return HttpResponse.json({
        ok: true,
        status: 200,
        latencyMs: 120,
        errorMessage: null,
        requestUrl: 'https://api.example.com/health',
        responseBodyPreview: '{"status":"ok"}',
        responseHeaders: { 'content-type': 'application/json' },
        responseContentType: 'application/json',
      });
    }),
    http.get(`${API}/api-connections/${connectionId}/references`, () =>
      HttpResponse.json(createApiConnectionReferences([], { apiConnectionId: connectionId })),
    ),
  ];
}

/** 서버 오류 본문 — 4xx/5xx 응답 모양(ErrorResponse). 403 이면 error 가 Forbidden, code 는 있을 때만 싣는다 */
export function adminErrorBody(status: number, message: string, code?: string) {
  return { status, error: status === 403 ? 'Forbidden' : 'Error', message, ...(code ? { code } : {}) };
}

/**
 * 권한 조회(GET /auth/me/permissions)를 시험이 쥐고 흔드는 모킹.
 * - mode 'ok' = 200, 'fail' = 500, 'hold' = 풀어 줄 때까지 응답을 붙잡아 둔다.
 * - hits() = 서버에 닿은 요청 수 — 오프라인으로 멈춘 동안 늘지 않아야 한다.
 * handler 를 renderPage 의 handlers 맨 앞에 넣어 기본 권한 핸들러를 이긴다.
 * 주의 — 붙잡는 문(gate)은 한 번만 열린다: release()/dropHeld() 뒤에 'hold' 모드로 들어오는 요청은 setMode('hold') 로 문을 다시 걸지 않으면
 * 붙잡히지 않고 200 으로 그냥 통과한다. setMode('hold') 는 문이 이미 열렸을 때만 새로 건다 — 아직 닫힌(붙잡힌 요청이 남은) 문을
 * 새것으로 갈아 끼우면 옛 문에 남은 요청이 release()·dropHeld() 로 풀리지 않고 시험이 타임아웃까지 멈춘다.
 * dropHeld() 는 붙잡힌 첫 요청만 연결 오류로 끊는다(그 뒤 요청은 정상 응답).
 * 호출하는 시험은 heldCount()===1·hits()===1 같은 단언으로 이 전제를 직접 확인한다.
 */
export function permissionsServer(granted: string[], initial: 'ok' | 'fail' | 'hold' = 'ok') {
  let mode = initial;
  let hits = 0;
  let heldCount = 0;
  let dropOnRelease = false;
  // 붙잡는 문 — newGate() 로 다시 걸 수 있고, release/dropHeld 는 그 시점의 문을 연다
  let gate = createGate();
  // 지금 문이 열렸는지 — 열린 뒤에만 새 문을 건다(닫힌 문에 붙잡힌 요청을 버리지 않게)
  let gateOpened = false;
  const newGate = () => {
    if (!gateOpened) return;
    gate = createGate();
    gateOpened = false;
  };
  const openGate = () => {
    gateOpened = true;
    gate.release();
  };
  const handler = http.get(`${API}/auth/me/permissions`, async () => {
    hits += 1;
    if (mode === 'hold') {
      heldCount += 1;
      await gate.promise;
      // 붙잡았다가 연결 오류로 끊는다 — 요청이 실패해 react-query 의 재시도(오프라인이면 멈춤)로 넘어가게 한다
      if (dropOnRelease) {
        dropOnRelease = false;
        return HttpResponse.error();
      }
    }
    if (mode === 'fail') return HttpResponse.json({ status: 500, message: 'boom' }, { status: 500 });
    return HttpResponse.json(granted);
  });
  return {
    handler,
    hits: () => hits,
    /** 지금까지 붙잡힌 적이 있는 요청의 누적 수 — 풀려도 줄지 않는다(「아직 응답 못 받은 수」가 아니다) */
    heldCount: () => heldCount,
    setMode: (next: 'ok' | 'fail' | 'hold') => {
      mode = next;
      if (next === 'hold') newGate();
    },
    /** 붙잡힌 요청에 연결 오류를 준다 — 재시도 대기(오프라인·탭 숨김이면 멈춤)로 들어가게 한다 */
    dropHeld: () => {
      dropOnRelease = true;
      openGate();
    },
    /** 붙잡힌 요청을 풀어 준다(그 시점의 mode 로 응답) */
    release: () => {
      openGate();
    },
  };
}

/** 권한 서버의 응답 상태 */
type PermissionsServer = ReturnType<typeof permissionsServer>;

/**
 * 연결 상태를 시험이 바꾼다 — 브라우저 오프라인·탭 숨김은 TanStack Query 의 onlineManager·focusManager 가 따르는 상태다.
 * 여기서는 두 매니저를 직접 정해 브라우저 이벤트 연결은 건너뛴다. E2E(e2e/fixtures/permissions-offline.fixture.ts)는 navigator.onLine·
 * document.visibilityState 를 덮어쓰고 online/offline/visibilitychange 이벤트를 쏴 TanStack 의 리스너가 돌게 하며,
 * 그 실제 이벤트 경로는 admin-permission-offline.spec.ts(@platform)가 남긴다. 시험이 끝나면 되돌린다.
 */
export function setOnline(online: boolean) {
  onlineManager.setOnline(online);
}
export function setTabVisible(visible: boolean) {
  focusManager.setFocused(visible);
}

/** 연결 상태를 시험마다 원래대로 — 오프라인·숨김이 다음 시험으로 새지 않게 한다 */
export function resetConnectionAfterEach() {
  afterEach(() => {
    onlineManager.setOnline(true);
    focusManager.setFocused(undefined);
  });
}

/**
 * 관리 화면을 앱 전체(가드·사이드바 포함)로 올린다 — 권한 조회는 perms 가 쥔다.
 * @param opts.admin ADMIN 역할로 부팅할지(아니면 USER)
 * @param opts.retryPermissions 권한 조회에 재시도 1회를 켠다 — 오프라인·탭 숨김 때 재시도가 멈추는(paused) 상태를 만들려면 필요하다
 *   (시험용 QueryClient 는 재시도를 꺼 두므로, 권한 조회 키에만 짧은 재시도를 준다)
 */
export function renderGuardedPage(
  path: string,
  perms: PermissionsServer,
  opts: { admin?: boolean; handlers?: HttpHandler[]; retryPermissions?: boolean } = {},
): ScreenResult {
  const { admin = false, handlers = [], retryPermissions = false } = opts;
  // 앞 시험의 QueryClient 가 남아 있으면 pausePermissionsQuery 의 재시도 설정 단언이 그것을 보고 거짓 통과한다 — 그릴 때마다 비운다
  retryClient = null;
  const view = renderPage(path, {
    ...(admin ? { user: createAdminUserDetail(), roles: ADMIN_ROLES } : {}),
    handlers: [perms.handler, ...handlers],
  });
  // 권한 쿼리는 로그인 정보를 받은 뒤에야 만들어지므로, 렌더 직후 키 기본값을 심으면 첫 조회부터 적용된다
  if (retryPermissions) {
    setPermissionRetry(view.queryClient);
    retryClient = view.queryClient;
  }
  return view;
}

/** retryPermissions 로 마지막에 그린 화면의 QueryClient — 재시도 설정이 실제 권한 쿼리에 걸렸는지 단언하는 데 쓴다 */
let retryClient: QueryClient | null = null;

/** 권한 조회 키에만 재시도 1회(20ms 뒤)를 준다 */
function setPermissionRetry(queryClient: QueryClient) {
  queryClient.setQueryDefaults(['auth', 'me', 'permissions'], { retry: 1, retryDelay: 20 });
}

/** 재시도 간격(20ms)이 지나 재시도가 나가거나 멈출 만큼 기다린다 */
const PAUSE_SETTLE_MS = 300;
export const settlePermissions = () => sleep(PAUSE_SETTLE_MS);

/**
 * 권한 조회 요청이 끝없이 이어지지 않음을 단언한다 — 요청 수가 멎을 때까지(100ms 간격 3번 같을 때) 기다린 뒤 watchMs 더 지켜봐 늘지 않음을 본다.
 * 왜: 끝없는 재요청(가드 골격 ↔ 화면 재마운트 루프)은 몇 백 ms 간격으로 한 번씩 나가기도 해, 짧게 두 번 읽는 것으로는 더 느린 루프를 놓친다.
 * 지운 E2E(admin-permission-load-error)도 수가 멈출 때까지 폴링한 뒤 1.5초를 더 지켜봤다.
 */
export async function expectRequestsStop(perms: PermissionsServer, watchMs = 1500) {
  const POLL_MS = 100;
  const STABLE_POLLS = 3;
  const MAX_WAIT_MS = 10_000;
  const startedAt = Date.now();
  let last = perms.hits();
  let stable = 0;
  while (stable < STABLE_POLLS) {
    if (Date.now() - startedAt > MAX_WAIT_MS) {
      throw new Error(`권한 조회 요청이 ${MAX_WAIT_MS}ms 안에 멎지 않았다 (지금까지 ${perms.hits()}건)`);
    }
    await sleep(POLL_MS);
    const now = perms.hits();
    stable = now === last ? stable + 1 : 0;
    last = now;
  }
  await sleep(watchMs);
  expect(perms.hits()).toBe(last);
}

/**
 * 권한 조회를 「오프라인으로 멈춘(pending + paused)」 상태로 만든다 — E2E pausePermissionsQuery 와 같은 순서.
 * 왜: 응답을 붙잡아 둔 채로는 fetching 이라 「멈춤」 결함이 드러나지 않는다. 그래서 요청을 붙잡았다가 연결 오류로 끊고,
 * 곧바로 오프라인(또는 탭 숨김)으로 바꿔 재시도가 멈추게 한다. perms 는 permissionsServer(.., 'hold') 여야 하고,
 * renderGuardedPage 에 retryPermissions 를 켜 두어야 한다.
 * @param opts.goOffline 끊은 뒤 오프라인으로 바꿀지 — false 면 온라인 그대로(탭 숨김으로만 멈추게 할 때)
 * @param opts.beforeDrop 요청을 끊기 전에 할 일(탭 숨기기 등)
 */
export async function pausePermissionsQuery(
  perms: PermissionsServer,
  opts: { goOffline?: boolean; beforeDrop?: () => void } = {},
) {
  const { goOffline = true, beforeDrop } = opts;
  // 요청이 실제로 서버에 닿아 붙잡힌 뒤에만 끊는다 — 비어 있으면 끊을 것이 없어 멈춤 상태가 만들어지지 않는다
  await waitFor(() => expect(perms.heldCount()).toBe(1), { timeout: PAGE_LOAD_TIMEOUT });
  // 재시도 설정(1회·20ms)이 실제로 만들어진 권한 쿼리에 걸렸는지 본다 — 안 걸렸으면 「재시도가 나가지 않고 멈췄다」는 아래 단언이
  // 멈춤이 아니라 재시도 없음 때문에 통과하는 거짓 통과가 된다
  const permissionQuery = retryClient?.getQueryCache().findAll({ queryKey: ['auth', 'me', 'permissions'] })[0];
  expect(permissionQuery?.options.retry).toBe(1);
  expect(permissionQuery?.options.retryDelay).toBe(20);
  beforeDrop?.();
  if (goOffline) setOnline(false);
  perms.dropHeld();
  // 재시도 간격이 지나 재시도가 멈출 시간을 준다
  await settlePermissions();
  // 재시도가 나가지 않고 멈췄다는 증거 — 서버에 닿은 요청은 처음 하나뿐이어야 한다
  expect(perms.hits()).toBe(1);
}

/** 연결을 되살리고 이후 권한 요청을 200 으로 준다 */
export function openConnection(perms: PermissionsServer) {
  perms.setMode('ok');
  setOnline(true);
}

/** 보안 등급 목록·사용량·내 자격 — E2E setupSecurityLevelMocks 와 같은 응답(내 등급 기본 4) */
export function securityLevelHandlers(myRank = 4): HttpHandler[] {
  return [
    http.get(`${API}/security-levels`, () => HttpResponse.json(createLevels())),
    http.get(`${API}/security-levels/usage`, () => HttpResponse.json(createLevelUsage())),
    http.get(`${API}/security-levels/my-clearance`, () => HttpResponse.json(createMyClearance(myRank))),
  ];
}

/** 역할 3 의 열람 등급(내부, 사용자 14명) */
export function roleClearanceHandlers(): HttpHandler[] {
  return [
    http.get(`${API}/roles/3/clearance`, () =>
      HttpResponse.json({ roleId: 3, securityLevelId: 2, userCount: 14, fixed: false }),
    ),
  ];
}

/**
 * 설정 화면(/admin/settings)이 어느 탭에서나 부르는 API 의 기본 응답 — E2E setupSettingsMocks·mockAiCredential 과 같은 모양.
 * 설정 화면은 탭 폼 훅을 페이지에서 항상 호출하므로(WD-1252 이전부터) 보이는 탭과 무관하게 모두 필요하다.
 */
export function settingsHandlers(): HttpHandler[] {
  return [
    http.get(`${API}/settings`, ({ request }) => {
      const prefix = new URL(request.url).searchParams.get('prefix') ?? '';
      if (prefix === 'ai') return HttpResponse.json(createAiSettings());
      if (prefix === 'smtp') return HttpResponse.json(createSmtpSettings());
      return HttpResponse.json({ message: `설정 모킹에 등록되지 않은 prefix: "${prefix}"` }, { status: 500 });
    }),
    http.get(`${API}/settings/ai-credential`, () => HttpResponse.json(createAiCredential())),
    http.get(`${API}/settings/ai-classify-credential`, () => HttpResponse.json(createAiClassifyCredential())),
    http.get(`${API}/settings/embedding`, () => HttpResponse.json(createEmbeddingConfig())),
    // 플랫폼 DB 기능 상태(WD-495) — 임베딩 탭이 벡터 검색 지원 여부를 본다. 기본은 PostgreSQL 설치본(둘 다 켜짐)
    http.get(`${API}/platform-db/capabilities`, () =>
      HttpResponse.json({ vectorSearch: true, trigramSearch: true, vectorStoreAvailable: true }),
    ),
    http.get(`${API}/admin/embedding/status`, () => HttpResponse.json(createEmbeddingStatus())),
  ];
}
