import { type Page } from '@playwright/test';
import MCR from 'monocart-coverage-reports';

import type { TokenResponse, UserResponse } from '../../src/types/auth';
import type { RoleResponse } from '../../src/types/role';
import type { MembershipResponse } from '../../src/types/tenant';
import type { UserDetailResponse } from '../../src/types/user';
import { coverageOptions } from '../coverage-config';
import { mockApi } from './api-mock';
import { base, setupHomeMocks } from './base.fixture';
import { JOB_CRON_PREVIEW_PATH, mockCronPreview, TRIGGER_CRON_PREVIEW_PATH } from './cron-preview.fixture';
import { isReusedPage, setReusedStorage } from './reuse-app';

/**
 * 인증 모킹 테스트 fixture
 * - 로그인 API 응답을 모킹하여 인증된 상태의 page를 제공한다.
 * - 백엔드 없이 로그인이 필요한 페이지 테스트가 가능하다.
 * - src/types의 타입을 적용하여 API 스펙 변경 시 컴파일 에러로 감지한다.
 */

/** 모킹용 사용자 정보 — UserResponse 타입으로 API 스펙 정합성 보장 */
export const MOCK_USER: UserResponse = {
  id: 1,
  username: 'test@example.com',
  email: 'test@example.com',
  name: '테스트 사용자',
  isActive: true,
  createdAt: '2026-01-01T00:00:00',
};

/** 모킹용 멤버십 — 전환 UI 와 워크스페이스 선택 화면이 읽는 목록의 기본값 */
export const MOCK_MEMBERSHIP: MembershipResponse = {
  tenantId: 1,
  tenantSlug: 'test-workspace',
  tenantName: '테스트 워크스페이스',
  role: 'OWNER',
};

/**
 * 모킹용 토큰 응답 — TokenResponse 타입으로 API 스펙 정합성 보장 / 다른 테스트에서 재사용 가능하도록 export
 *
 * <p>`activeTenantId` 는 **반드시 non-null** 이어야 한다. null 이면 `ProtectedRoute` 가 테넌트
 * 미선택으로 판단해 워크스페이스 선택 화면을 그리므로, 인증을 전제로 한 모든 spec 이 대상 화면에
 * 도달하지 못한다. 멤버십을 1개만 두는 것도 의도적이다 — 2개 이상이면 전환 UI 가 드롭다운으로
 * 바뀌어 사이드바 스냅샷·클릭 대상이 달라진다.
 */
export const MOCK_TOKEN_RESPONSE: TokenResponse = {
  accessToken: 'mock-jwt-access-token',
  tokenType: 'Bearer',
  expiresIn: 3600,
  activeTenantId: MOCK_MEMBERSHIP.tenantId,
  memberships: [MOCK_MEMBERSHIP],
  // 비밀번호 변경 강제(WD-2) 꺼짐 — true 면 ProtectedRoute 가 /change-password 로 보낸다.
  mustChangePassword: false,
  // 정지된 워크스페이스 없음(WD-281) — 정지 안내 화면은 select-tenant.spec 이 override 로 검증한다.
  unavailableWorkspaces: [],
};

/**
 * 시험용 JWT — client.ts 의 readTokenSubject 가 읽는 모양(`헤더.base64url({"sub":"<id>"}).서명`)이다 (WD-1122·WD-1142).
 * 사용자 바뀜 시험에서 refresh 응답의 사용자를 구분하는 데 쓴다.
 */
export function jwtFor(sub: string): string {
  const payload = Buffer.from(JSON.stringify({ sub })).toString('base64url');
  return `header.${payload}.sig`;
}

/** 모킹용 역할 정보 */
const MOCK_ROLE: RoleResponse = {
  id: 1,
  name: 'USER',
  description: '일반 사용자',
  isSystem: true,
};

/** 모킹용 사용자 상세 정보 (roles 포함) — UserDetailResponse 타입으로 API 스펙 정합성 보장 / 다른 테스트에서 재사용 가능하도록 export */
export const MOCK_USER_DETAIL: UserDetailResponse = {
  ...MOCK_USER,
  roles: [MOCK_ROLE],
};

/**
 * 인증 관련 API를 모킹하는 헬퍼
 * - POST /api/v1/auth/login → 토큰 응답
 * - POST /api/v1/auth/refresh → 토큰 갱신 응답
 * - GET /api/v1/users/me → 사용자 상세 정보
 * - 홈 대시보드 API도 함께 모킹 — 로그인 성공 후 '/'로 리다이렉트 시 필요
 */
async function setupAuthMocks(page: Page) {
  await mockApi(page, 'POST', '/api/v1/auth/login', MOCK_TOKEN_RESPONSE);
  await mockApi(page, 'POST', '/api/v1/auth/refresh', MOCK_TOKEN_RESPONSE);
  await mockApi(page, 'GET', '/api/v1/users/me', MOCK_USER_DETAIL);
  // 공개 가입은 기본 "닫힘"(운영 현실과 동일). 가입 화면 테스트는 { open: true } 로 덮어쓴다(WD-2).
  await mockApi(page, 'GET', '/api/v1/auth/signup-status', { open: false });
  // 권한 코드 기본값 — 사이드바(AppLayout)가 모든 사용자에 대해 조회한다(보안 등급 S1). 관리자 테스트는 setupAdminAuth 가 덮어쓴다.
  await mockApi(page, 'GET', '/api/v1/auth/me/permissions', []);
  // 로그인 후 홈으로 리다이렉트될 때 대시보드 API 호출을 모킹
  await setupHomeMocks(page);
  // cron 미리보기 기본 응답(WD-391) — 트리거 편집 창 「다음 5회」·스마트 작업 「다음 실행」이 서버 값을 보이므로, 어떤 spec 이
  // 그 화면을 열어도 실제 백엔드로 요청이 새지 않게 전역으로 깐다. spec 이 다시 모킹하면 그쪽이 이긴다(나중 등록 우선).
  await mockCronPreview(page, TRIGGER_CRON_PREVIEW_PATH);
  await mockCronPreview(page, JOB_CRON_PREVIEW_PATH);
}

/**
 * localStorage 플래그 주입으로 로그인 UI 없이 인증 상태를 만든다.
 *
 * AuthContext는 localStorage의 'hasSession' 플래그가 있을 때만 refresh를 시도한다.
 * addInitScript로 페이지 로드 전에 플래그를 주입하면, 앱이 마운트될 때 refresh 모킹을
 * 통해 토큰을 획득하여 UI 로그인 플로우 없이 인증 상태 진입이 가능하다.
 */
export async function seedSessionOnce(page: Page) {
  // 이어 쓰는 page(WD-1431)는 시작 스크립트 대신 테스트의 첫 goto 에서 저장소 시작 값으로 넣는다 — addInitScript 는 더럽힘이라
  // 그대로 두면 모든 인증 테스트가 문서를 새로 열어 이어 쓰기 효과가 없다. 다시 띄우기·새로 열기 모두 첫 이동에만 넣고
  // 두 번째부터(로그아웃 뒤 /login 하드 리로드 포함)는 넣지 않으므로 아래 「탭마다 한 번」과 같은 뜻이다(WD-276).
  if (isReusedPage(page)) {
    await setReusedStorage(page, 'hasSession', 'true', 'local');
    return;
  }
  await page.addInitScript(() => {
    // 탭(sessionStorage)마다 처음 한 번만 심는다 — 로그아웃은 플래그를 지우고 /login 으로 하드 리로드하므로(WD-276),
    // 매 로드마다 다시 심으면 리로드 뒤 다시 로그인된 상태가 되어 로그아웃을 검증할 수 없다.
    if (sessionStorage.getItem('e2eSessionSeeded')) return;
    sessionStorage.setItem('e2eSessionSeeded', 'true');
    localStorage.setItem('hasSession', 'true');
  });
}

async function enterAuthenticatedState(page: Page) {
  await seedSessionOnce(page);
  // addInitScript는 모든 navigation에 적용되므로 별도 이동 불필요.
  // 각 테스트가 자신의 타겟 페이지로 처음 이동할 때 hasSession 플래그가 주입된다.
}

/** 커스텀 fixture 타입 정의 */
type AuthFixtures = {
  /** 인증 API가 모킹된 page (로그인 전) */
  authMockedPage: Page;
  /** 로그인까지 완료된 인증 상태의 page */
  authenticatedPage: Page;
  /**
   * V8 JS 커버리지 자동 수집 fixture
   * - auto: true로 모든 테스트에서 활성화
   * - Chromium에서만 동작 (page.coverage API는 Chromium 전용)
   * - 테스트 종료 시 monocart-coverage-reports로 누적 merge
   */
  autoCoverage: void;
};

/**
 * 인증 fixture를 포함한 확장 테스트 객체
 * - authMockedPage: 인증 API만 모킹 (로그인 페이지 테스트용)
 * - authenticatedPage: 로그인까지 완료 (인증이 필요한 페이지 테스트용)
 */
/* eslint-disable react-hooks/rules-of-hooks -- Playwright fixture의 use()는 React Hook이 아님 */
// base 는 E2E_REUSE_APP=1 일 때만 page·context 를 워커 안에서 이어 쓰는 test 다(WD-1431, reuse-app.ts). 기본은 Playwright 기본(테스트마다 새 컨텍스트).
export const test = base.extend<AuthFixtures>({
  authMockedPage: async ({ page }, use) => {
    await setupAuthMocks(page);
    await use(page);
  },

  authenticatedPage: async ({ page }, use) => {
    await setupAuthMocks(page);
    await enterAuthenticatedState(page);
    await use(page);
  },

  /**
   * 모든 테스트에 자동 적용되는 V8 커버리지 수집기
   * - Chromium 프로젝트에서만 동작하며, 그 외 브라우저는 no-op
   * - 테스트 시작 시 JS 커버리지 수집 시작, 종료 시 monocart에 add + generate
   * - E2E_COVERAGE=1 일 때만 동작 (기본 off) — startJSCoverage/stopJSCoverage/MCR.add
   *   오버헤드를 매 테스트마다 지불하지 않기 위해 명시적 opt-in으로 전환했다.
   */
  autoCoverage: [
    async ({ page, browserName }, use) => {
      // 커버리지를 켜면 이어 쓰기(REUSE_APP, WD-1431)는 늘 꺼진다 — 테스트마다 새 page 에서 수집하는 지금 경로 그대로다.
      const coverageEnabled = process.env.E2E_COVERAGE === '1';
      const isChromium = browserName === 'chromium';
      const collect = coverageEnabled && isChromium;
      if (collect) {
        // resetOnNavigation: false — 페이지 이동해도 누적 수집
        await page.coverage.startJSCoverage({ resetOnNavigation: false });
      }
      await use();
      if (collect) {
        const coverageEntries = await page.coverage.stopJSCoverage();
        // add 만 호출 — 실제 리포트 생성은 globalTeardown 에서 수행한다.
        // 이렇게 해야 여러 테스트/워커의 데이터가 outputDir/.cache 에 누적되어 merge 된다.
        const mcr = MCR(coverageOptions);
        await mcr.add(coverageEntries);
      }
    },
    { auto: true },
  ],
});
/* eslint-enable react-hooks/rules-of-hooks */

export { expect } from '@playwright/test';
