/**
 * UserNav 테마 모드 버튼 접근성 시험 — 옮긴 E2E: e2e/pages/a11y-focus-theme-controls.spec.ts 의 「테마 모드 버튼 접근성 (#369)」 2건 (WD-1440).
 * 왜 vitest 인가: 접근 가능한 이름·aria-pressed 는 DOM 속성이라 happy-dom 으로 충분히 잴 수 있다.
 * (포커스 링 알파·틴트 대비는 실제 CSS 계산이 필요해 E2E 에 @layout 으로 남는다.)
 */
import { screen, within } from '@testing-library/react';
import { ThemeProvider } from 'next-themes';
import { afterEach, describe, expect, it } from 'vitest';

import { resetClientStateForTest } from '@/api/client';
import { renderScreen } from '@/test/renderScreen';

import { UserNav } from './UserNav';

afterEach(() => {
  resetClientStateForTest();
  localStorage.clear();
  document.documentElement.className = '';
});

/** 앱과 같은 ThemeProvider(system 기본) 아래에 올리고 사용자 메뉴를 연다 */
async function openUserMenu() {
  const view = renderScreen(
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
      <UserNav />
    </ThemeProvider>,
  );
  await view.user.click(screen.getByRole('button', { name: /테스트 사용자/ }));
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
