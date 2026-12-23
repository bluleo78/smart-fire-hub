/**
 * 사이드바 워크스페이스 전환 UI 시험(WD-1440) — e2e/pages/tenant-switcher.spec.ts 에서 브라우저가 필요 없는 검증을 옮겼다.
 * 실제 AuthProvider 의 부팅 갱신 응답(활성 테넌트·멤버십)으로 컴포넌트를 올린다.
 * E2E 에 남긴 것: 전환 → 하드 리로드 → 새 워크스페이스 진입 전 구간(TS-03, @platform @wiring).
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider } from '@/hooks/AuthContext';
import { LEAVE_ACTION_SETTLE_MS, resetGuardRegistryForTest } from '@/lib/unsaved-changes-guard-registry';
import { AfterBoot, API, captureRequests, errorResponse, expectNoRequest, findToast, renderCommon, resetAuthGlobals,TENANT_A, TENANT_B } from '@/pages/commonTest.test-helpers';
import { GuardedScreen } from '@/test/GuardedScreen';
import { findGuardDialog, unloadBlocked } from '@/test/screenAssertions';
import type { MembershipResponse } from '@/types/tenant';

import { createTokenResponse } from '../../../e2e/factories/auth.factory';
import { TenantSwitcher } from './TenantSwitcher';

const SWITCH_TRIGGER = `워크스페이스 전환 (현재: ${TENANT_A.tenantName})`;

/** 부팅 갱신이 지정한 멤버십·활성 테넌트를 주는 상태로 전환기를 올린다 */
function renderSwitcher(memberships: MembershipResponse[], extra: RequestHandler[] = [], screenBeside: ReactNode = null) {
  localStorage.setItem('hasSession', 'true');
  return renderCommon(
    <AuthProvider>
      <AfterBoot>
        <TenantSwitcher />
        {screenBeside}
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
  resetGuardRegistryForTest();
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

describe('워크스페이스 전환의 이탈 확인 (WD-1800)', () => {
  const ITEM_B = new RegExp(TENANT_B.tenantName);
  // 메뉴가 열려 있으면 뒤 화면은 aria-hidden 이라 role 이 아니라 label 로 찾는다
  const memo = () => screen.getByLabelText('메모');

  /** 편집 중인 화면과 전환기를 올리고, 메모를 적은 뒤 메뉴를 연다 */
  async function openWhileEditing(extra: RequestHandler[]) {
    const view = renderSwitcher([TENANT_A, TENANT_B], extra, <GuardedScreen dirty />);
    await view.user.type(await screen.findByRole('textbox', { name: '메모' }), '작성 중');
    await view.user.click(screen.getByRole('button', { name: SWITCH_TRIGGER }));
    return view;
  }

  const captureSelect = () =>
    captureRequests('post', '/auth/select-tenant', () => createTokenResponse({ activeTenantId: TENANT_B.tenantId, memberships: [] }));

  it('편집 중 전환은 묻고, 취소하면 요청 없이 목록에서 다시 고를 수 있다', async () => {
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
    const select = captureSelect();
    const { user } = await openWhileEditing([select.handler]);

    await user.click(await screen.findByRole('menuitem', { name: ITEM_B }));
    await user.click(within(await findGuardDialog()).getByRole('button', { name: '취소' }));
    await expectNoRequest(select.calls);
    const item = screen.getByRole('menuitem', { name: ITEM_B });
    expect(item).not.toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByText('전환 중')).not.toBeInTheDocument();
    expect(memo()).toHaveValue('작성 중');

    await user.click(item);
    await user.click(within(await findGuardDialog()).getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/'));
    expect(select.calls).toHaveLength(1);
    expect(select.calls[0].body).toEqual({ tenantId: TENANT_B.tenantId });
  });

  it('이탈한 뒤에는 브라우저 확인을 걸지 않는다', async () => {
    let blockedAtAssign: boolean | undefined;
    vi.spyOn(window.location, 'assign').mockImplementation(() => {
      blockedAtAssign = unloadBlocked();
    });
    const { user } = await openWhileEditing([captureSelect().handler]);
    expect(unloadBlocked()).toBe(true);

    await user.click(await screen.findByRole('menuitem', { name: ITEM_B }));
    await user.click(within(await findGuardDialog()).getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(blockedAtAssign).toBe(false));
  });

  it('이탈 뒤 전환이 403 이면 오류를 보이고 가드가 다시 켜진다', async () => {
    const { user } = await openWhileEditing([
      http.post(`${API}/auth/select-tenant`, () => errorResponse(403, '해당 워크스페이스에 접근할 수 없습니다.')),
    ]);
    await user.click(await screen.findByRole('menuitem', { name: ITEM_B }));
    await user.click(within(await findGuardDialog()).getByRole('button', { name: '이탈' }));
    await findToast('해당 워크스페이스에 접근할 수 없습니다.');
    expect(memo()).toHaveValue('작성 중');
    // 하드 이동이 시작될 시간(LEAVE_ACTION_SETTLE_MS)이 지난 뒤 켜진다
    await waitFor(() => expect(unloadBlocked()).toBe(true), { timeout: LEAVE_ACTION_SETTLE_MS * 3 });

    await user.click(screen.getByRole('menuitem', { name: ITEM_B }));
    expect(await findGuardDialog()).toBeInTheDocument();
  });

  it('편집 중 현재 워크스페이스를 고르면 묻지 않고 메뉴만 닫힌다', async () => {
    const select = captureRequests('post', '/auth/select-tenant');
    const { user } = await openWhileEditing([select.handler]);
    await user.click(await screen.findByRole('menuitem', { name: new RegExp(TENANT_A.tenantName) }));
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await expectNoRequest(select.calls);
  });
});
