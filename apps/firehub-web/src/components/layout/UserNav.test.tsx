/**
 * UserNav 테마 모드 버튼 접근성 시험 — 옮긴 E2E: e2e/pages/a11y-focus-theme-controls.spec.ts 의 「테마 모드 버튼 접근성 (#369)」 2건 (WD-1440).
 * 왜 vitest 인가: 접근 가능한 이름·aria-pressed 는 DOM 속성이라 happy-dom 으로 충분히 잴 수 있다.
 * (포커스 링 알파·틴트 대비는 실제 CSS 계산이 필요해 E2E 에 @layout 으로 남는다.)
 * 사용자 메뉴 이동이 저장하지 않은 변경을 확인하는지도 본다 (WD-1787).
 */
import { screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { ThemeProvider } from 'next-themes';
import { type ReactElement, useState } from 'react';
import { Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AuthProvider } from '@/hooks/AuthContext';
import { resetGuardRegistryForTest } from '@/lib/unsaved-changes-guard-registry';
import { AfterBoot, captureRequests, expectNoRequest, renderCommon, resetAuthGlobals } from '@/pages/commonTest.test-helpers';
import { GuardedScreen } from '@/test/GuardedScreen';
import { renderScreen } from '@/test/renderScreen';
import { findGuardDialog, unloadBlocked } from '@/test/screenAssertions';

import { UserNav } from './UserNav';

afterEach(() => {
  resetAuthGlobals();
  resetGuardRegistryForTest();
  vi.restoreAllMocks();
  localStorage.clear();
  document.documentElement.className = '';
});

/** 사용자 메뉴 트리거를 눌러 메뉴를 연다 */
async function clickUserMenu(user: UserEvent) {
  await user.click(screen.getByRole('button', { name: /테스트 사용자/ }));
}

/** 앱과 같은 ThemeProvider(system 기본) 아래에 올리고 사용자 메뉴를 연다 */
async function openUserMenu() {
  const view = renderScreen(
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
      <UserNav />
    </ThemeProvider>,
  );
  await clickUserMenu(view.user);
  const group = await screen.findByRole('group', { name: '테마 모드' });
  return { ...view, group };
}

describe('테마 모드 버튼 접근성 (#369)', () => {
  it('세 버튼에 접근 가능한 이름이 있고 이름 없는 버튼이 메뉴에 없다', async () => {
    const { group } = await openUserMenu();
    for (const name of ['라이트 모드', '다크 모드', '시스템 설정 따르기']) {
      expect(within(group).getByRole('button', { name })).toBeInTheDocument();
    }
    // 메뉴 안 모든 button 이 aria-label·title·텍스트 중 하나는 갖는다(E2E 의 unnamed 계산과 같다)
    const menu = screen.getByRole('menu');
    const unnamed = [...menu.querySelectorAll('button')].filter(
      (b) => !(b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent || '').trim(),
    );
    expect(unnamed).toHaveLength(0);
  });

  it('현재 선택된 모드가 aria-pressed 로 하나만 노출되고 클릭하면 따라 이동한다', async () => {
    const { group, user } = await openUserMenu();
    const light = within(group).getByRole('button', { name: '라이트 모드' });
    const dark = within(group).getByRole('button', { name: '다크 모드' });
    const system = within(group).getByRole('button', { name: '시스템 설정 따르기' });
    const pressed = () => [light, dark, system].filter((b) => b.getAttribute('aria-pressed') === 'true');

    // 처음(defaultTheme=system)에는 설정인 system 하나만 눌린 상태다
    expect(pressed()).toHaveLength(1);

    await user.click(dark);
    expect(dark).toHaveAttribute('aria-pressed', 'true');
    expect(light).toHaveAttribute('aria-pressed', 'false');
    expect(system).toHaveAttribute('aria-pressed', 'false');

    // resolvedTheme 이 아니라 '설정'을 반영해야 하므로 시스템 선택 시 시스템만 눌린다
    await user.click(system);
    expect(system).toHaveAttribute('aria-pressed', 'true');
    expect(dark).toHaveAttribute('aria-pressed', 'false');
    expect(light).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('사용자 메뉴 이동의 이탈 확인 (WD-1787)', () => {
  const ITEMS = [
    ['프로필', '/profile'],
    ['알림 채널', '/settings/channels'],
  ] as const;

  /** 사용자 메뉴와 폼 화면을 나란히 올린다. 폼은 /form·/profile 에만 있고 그 밖은 목적지 화면이다 */
  function renderWithForm(dirty: boolean, path = '/form') {
    return renderScreen(
      <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
        <UserNav />
        <Routes>
          <Route path="/form" element={<GuardedScreen dirty={dirty} />} />
          <Route path="/profile" element={<GuardedScreen dirty={dirty} />} />
          <Route path="*" element={<span>목적지 화면</span>} />
        </Routes>
      </ThemeProvider>,
      { path },
    );
  }

  /** 메뉴를 열고 항목을 마우스로 고른다 */
  async function pick(user: UserEvent, name: string) {
    await clickUserMenu(user);
    await user.click(await screen.findByRole('menuitem', { name }));
  }

  it('저장하지 않은 변경이 있으면 확인 창을 띄우고, 취소하면 화면·편집이 남고 다시 골라 이탈하면 그 화면으로 간다', async () => {
    const { user, location } = renderWithForm(true);
    await user.type(screen.getByRole('textbox', { name: '메모' }), '작성 중');

    await pick(user, '프로필');
    const dialog = await findGuardDialog();
    expect(location()).toBe('/form');
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(location()).toBe('/form');
    expect(screen.getByRole('textbox', { name: '메모' })).toHaveValue('작성 중');

    // 취소한 뒤 다른 항목을 고르면 다시 묻고, 이번에 고른 화면으로 간다
    await pick(user, '알림 채널');
    await user.click(within(await findGuardDialog()).getByRole('button', { name: '이탈' }));
    expect(await screen.findByText('목적지 화면')).toBeInTheDocument();
    expect(location()).toBe('/settings/channels');
  });

  it.each(ITEMS)('변경이 없으면 %s 로 바로 이동한다', async (name, path) => {
    const { user, location } = renderWithForm(false);
    await pick(user, name);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(location()).toBe(path);
  });

  it.each(ITEMS)('%s 를 키보드로 골라도 묻고 이탈하면 고른 화면으로 간다', async (name, path) => {
    const { user, location } = renderWithForm(true);
    await clickUserMenu(user);
    (await screen.findByRole('menuitem', { name })).focus();
    await user.keyboard('{Enter}');

    const dialog = await findGuardDialog();
    expect(location()).toBe('/form');
    await user.click(within(dialog).getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(location()).toBe(path));
  });

  it('이미 프로필 화면이면 편집 중에 프로필을 골라도 묻지 않고 편집이 남는다', async () => {
    const { user, location } = renderWithForm(true, '/profile');
    await user.type(screen.getByRole('textbox', { name: '메모' }), '작성 중');
    await pick(user, '프로필');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(location()).toBe('/profile');
    expect(screen.getByRole('textbox', { name: '메모' })).toHaveValue('작성 중');
  });
});

describe('로그아웃의 이탈 확인 (WD-1800)', () => {
  /** 단추를 눌러야 dirty 가 되는 폼 화면 — 로그아웃을 시작한 뒤에 고치는 상황을 만든다 (WD-1821) */
  function LateDirtyScreen() {
    const [dirty, setDirty] = useState(false);
    return (
      <>
        <button onClick={() => setDirty(true)}>고치기</button>
        <GuardedScreen dirty={dirty} />
      </>
    );
  }

  /** 실제 AuthProvider(부팅 갱신) 위에 사용자 메뉴와 폼 화면을 올린다. respond 로 로그아웃 응답을 바꾼다 */
  function renderLogout(screenElement: ReactElement, respond?: () => Promise<unknown>) {
    localStorage.setItem('hasSession', 'true');
    const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {});
    const logout = captureRequests('post', '/auth/logout', respond);
    const view = renderCommon(
      <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
        <AuthProvider>
          <AfterBoot>
            <UserNav />
            {screenElement}
          </AfterBoot>
        </AuthProvider>
      </ThemeProvider>,
      { path: '/form', handlers: [logout.handler] },
    );
    return { ...view, replace, logout };
  }

  async function pickLogout(user: UserEvent) {
    await user.click(await screen.findByRole('button', { name: /테스트 사용자/ }));
    await user.click(await screen.findByRole('menuitem', { name: '로그아웃' }));
  }

  it('편집 중 로그아웃은 묻고, 취소하면 로그아웃 요청 없이 편집이 남으며, 다시 골라 이탈하면 로그아웃한다', async () => {
    const { user, replace, logout } = renderLogout(<GuardedScreen dirty />);
    await user.type(await screen.findByRole('textbox', { name: '메모' }), '작성 중');

    await pickLogout(user);
    await user.click(within(await findGuardDialog()).getByRole('button', { name: '취소' }));
    await expectNoRequest(logout.calls);
    expect(replace).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: '메모' })).toHaveValue('작성 중');

    await pickLogout(user);
    await user.click(within(await findGuardDialog()).getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/login'));
    expect(logout.calls).toHaveLength(1);
  });

  it('변경이 없으면 묻지 않고 바로 로그아웃한다', async () => {
    const { user, replace, logout } = renderLogout(<GuardedScreen dirty={false} />);
    await pickLogout(user);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/login'));
    expect(logout.calls).toHaveLength(1);
  });

  it('로그아웃 응답을 기다리는 동안 폼을 고쳐도 브라우저 확인이 걸리지 않는다 (WD-1821)', async () => {
    // 단언이 끝날 때까지 응답을 붙잡는 로그아웃
    let respond: () => void = () => {};
    const held = new Promise((resolve) => { respond = () => resolve({}); });
    const { user, replace, logout } = renderLogout(<LateDirtyScreen />, () => held);
    await pickLogout(user);
    await waitFor(() => expect(logout.calls).toHaveLength(1));
    await user.click(screen.getByRole('button', { name: '고치기' }));
    expect(unloadBlocked()).toBe(false);
    // 붙잡은 응답을 풀어 끝나지 않은 요청을 남기지 않는다
    respond();
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/login'));
  });
});
