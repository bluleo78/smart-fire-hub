/**
 * 사이드바 워크스페이스 전환 UI 시험(WD-1440) — e2e/pages/tenant-switcher.spec.ts 에서 브라우저가 필요 없는 검증을 옮겼다.
 * 실제 AuthProvider 의 부팅 갱신 응답(활성 테넌트·멤버십)으로 컴포넌트를 올린다.
 * E2E 에 남긴 것: 전환 → 하드 리로드 → 새 워크스페이스 진입 전 구간(TS-03, @platform @wiring).
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider } from '@/hooks/AuthContext';
import { AfterBoot, API, captureRequests, errorResponse, expectNoRequest, findToast, renderCommon, resetAuthGlobals,TENANT_A, TENANT_B } from '@/pages/commonTest.test-helpers';
import type { MembershipResponse } from '@/types/tenant';

import { createTokenResponse } from '../../../e2e/factories/auth.factory';
import { TenantSwitcher } from './TenantSwitcher';

const SWITCH_TRIGGER = `워크스페이스 전환 (현재: ${TENANT_A.tenantName})`;

/** 부팅 갱신이 지정한 멤버십·활성 테넌트를 주는 상태로 전환기를 올린다 */
function renderSwitcher(memberships: MembershipResponse[], extra: RequestHandler[] = []) {
  localStorage.setItem('hasSession', 'true');
  return renderCommon(
    <AuthProvider>
      <AfterBoot>
        <TenantSwitcher />
      </AfterBoot>
    </AuthProvider>,
    {
      path: '/',
      handlers: [
        http.post(`${API}/auth/refresh`, () => HttpResponse.json(createTokenResponse({ activeTenantId: memberships[0].tenantId, memberships }))),
        ...extra,
      ],
    },
  );
}

beforeEach(() => {
  localStorage.removeItem('hasSession');
});
afterEach(() => {
  resetAuthGlobals();
  vi.restoreAllMocks();
});

describe('워크스페이스 전환기', () => {
  it('TS-01: 참여 워크스페이스가 하나면 이름·한국어 역할만 보이고 전환 버튼은 없다', async () => {
    renderSwitcher([TENANT_A]);
    expect(await screen.findByText(TENANT_A.tenantName)).toBeInTheDocument();
    expect(screen.getByText('소유자')).toBeInTheDocument();
    expect(screen.queryByText('OWNER')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: SWITCH_TRIGGER })).not.toBeInTheDocument();
  });

  it('TS-02: 둘 이상이면 드롭다운이 목록과 항목별 역할을 보이고 현재 항목만 표시한다', async () => {
    const view = renderSwitcher([TENANT_A, TENANT_B]);
    await view.user.click(await screen.findByRole('button', { name: SWITCH_TRIGGER }));
    const menu = await screen.findByRole('menu');
    const items = within(menu).getAllByRole('menuitem');
    const a = items.find((i) => i.textContent?.includes(TENANT_A.tenantName))!;
    const b = items.find((i) => i.textContent?.includes(TENANT_B.tenantName))!;
    expect(within(a).getByText('소유자')).toBeInTheDocument();
    expect(within(b).getByText('멤버')).toBeInTheDocument();
    expect(a).toHaveTextContent('현재 워크스페이스');
    expect(b).not.toHaveTextContent('현재 워크스페이스');
  });

  it('TS-03: 다른 워크스페이스를 고르면 tenantId 를 보내고 홈(/)으로 하드 이동을 건다', async () => {
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const select = captureRequests('post', '/auth/select-tenant', () => createTokenResponse({ activeTenantId: TENANT_B.tenantId, memberships: [] }));
    const view = renderSwitcher([TENANT_A, TENANT_B], [select.handler]);
    await view.user.click(await screen.findByRole('button', { name: SWITCH_TRIGGER }));
    await view.user.click(await screen.findByRole('menuitem', { name: new RegExp(TENANT_B.tenantName) }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/'));
    expect(select.calls).toHaveLength(1);
    expect(select.calls[0].body).toEqual({ tenantId: TENANT_B.tenantId });
  });

  it('TS-04: 전환이 거부되면(403) 에러를 보이고 목록이 열린 채 남는다', async () => {
    const view = renderSwitcher([TENANT_A, TENANT_B], [
      http.post(`${API}/auth/select-tenant`, () => errorResponse(403, '해당 워크스페이스에 접근할 수 없습니다.')),
    ]);
    await view.user.click(await screen.findByRole('button', { name: SWITCH_TRIGGER }));
    await view.user.click(await screen.findByRole('menuitem', { name: new RegExp(TENANT_B.tenantName) }));
    await findToast('해당 워크스페이스에 접근할 수 없습니다.');
    // 실패했는데 메뉴가 닫히면 다시 열어야 한다 — 열린 채 남아 바로 재시도할 수 있어야 한다
    expect(screen.getByRole('menu')).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: new RegExp(TENANT_B.tenantName) })).toBeInTheDocument();
  });

  it('TS-05: 현재 워크스페이스를 다시 고르면 전환 요청 없이 메뉴만 닫힌다', async () => {
    const select = captureRequests('post', '/auth/select-tenant');
    const view = renderSwitcher([TENANT_A, TENANT_B], [select.handler]);
    await view.user.click(await screen.findByRole('button', { name: SWITCH_TRIGGER }));
    await view.user.click(await screen.findByRole('menuitem', { name: new RegExp(TENANT_A.tenantName) }));
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    await expectNoRequest(select.calls);
  });
});
