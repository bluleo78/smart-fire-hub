/**
 * 앱 셸 사이드바 시험 (WD-1440 Task 8) — e2e/pages/sidebar-active-nav.spec.ts(활성 링크)·sidebar-collapsed-names.spec.ts(WD-533 이름)·
 * layout-shell-hit-targets.spec.ts(그룹 머리글 접고 펼치기, WD-899)에서 DOM 속성·상태 단언만 옮겼다.
 * 남긴 것(E2E): 활성 항목 스크롤·32x32 크기(@layout), Tab 으로 닿는 툴팁·토글 뒤 초점(@input) — happy-dom 이 기하·포커스 이동을 재지 못한다.
 * 왜 앱 전체(renderPage)인가: 사이드바는 AppLayout 이 그리고 경로·권한·localStorage 에 따라 달라진다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { resetAuthGlobals } from '@/pages/commonTest.test-helpers';
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage';

beforeEach(() => {
  localStorage.removeItem('sidebar-collapsed');
});

afterEach(() => {
  resetAuthGlobals();
  localStorage.removeItem('sidebar-collapsed');
});

/** 데스크톱 사이드바(aside)의 nav — 모바일 서랍과 같은 요소다 */
const sideNav = () => within(document.querySelector('aside') as HTMLElement).getByRole('navigation');

const ADMIN_PERMISSIONS = ['user:read', 'user:write', 'role:read', 'pipeline:read', 'pipeline:write', 'dataset:read'];

describe('사이드바 활성 메뉴', () => {
  it('활성 링크에 aria-current="page" 가 붙는다', async () => {
    renderPage('/data/datasets');
    await screen.findByRole('link', { name: '데이터셋' }, { timeout: PAGE_LOAD_TIMEOUT });
    await waitFor(() => {
      const active = sideNav().querySelectorAll('[aria-current="page"]');
      expect(active).toHaveLength(1);
      expect(active[0]).toHaveTextContent('데이터셋');
    });
  });
});

describe('접힌 사이드바 접근 가능한 이름 (WD-533)', () => {
  it('접힌 상태: 링크 전부가 비지 않은 aria-label 을 갖고 같은 이름의 링크가 중복되지 않는다', async () => {
    localStorage.setItem('sidebar-collapsed', 'true');
    renderPage('/', { permissions: ADMIN_PERMISSIONS });
    await screen.findByRole('button', { name: '메뉴 펼치기' }, { timeout: PAGE_LOAD_TIMEOUT });

    const links = Array.from(sideNav().querySelectorAll('a'));
    expect(links.length).toBeGreaterThanOrEqual(10);
    for (const link of links) expect((link.getAttribute('aria-label') ?? '').trim()).not.toBe('');

    expect(screen.getAllByRole('link', { name: '데이터셋' }).filter((l) => l.closest('aside'))).toHaveLength(1);
    expect(screen.getAllByRole('link', { name: '홈' }).filter((l) => l.closest('aside'))).toHaveLength(1);
  });

  it('접힌 상태: 「메뉴 펼치기」 버튼을 누르면 펼쳐진다', async () => {
    localStorage.setItem('sidebar-collapsed', 'true');
    const { user } = renderPage('/');
    await user.click(await screen.findByRole('button', { name: '메뉴 펼치기' }, { timeout: PAGE_LOAD_TIMEOUT }));

    expect(await screen.findByRole('button', { name: '사이드바 접기' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '메뉴 펼치기' })).not.toBeInTheDocument();
  });

  it('접힌 상태: 사이드바 하단 버튼(워크스페이스·사용자 메뉴 포함)이 모두 이름을 갖는다', async () => {
    localStorage.setItem('sidebar-collapsed', 'true');
    renderPage('/');
    await screen.findByRole('button', { name: '메뉴 펼치기' }, { timeout: PAGE_LOAD_TIMEOUT });

    const buttons = Array.from((document.querySelector('aside') as HTMLElement).querySelectorAll('button'));
    expect(buttons.length).toBeGreaterThan(1);
    for (const b of buttons) expect((b.getAttribute('aria-label') ?? b.textContent ?? '').trim()).not.toBe('');
  });

  it('펼친 상태: 링크 이름은 보이는 텍스트 그대로이고 aria-label 을 따로 달지 않는다', async () => {
    localStorage.setItem('sidebar-collapsed', 'false');
    renderPage('/');
    await screen.findByRole('button', { name: '사이드바 접기' }, { timeout: PAGE_LOAD_TIMEOUT });

    expect(screen.getAllByRole('link', { name: '홈' }).filter((l) => l.closest('aside'))).toHaveLength(1);
    expect(screen.getAllByRole('link', { name: '데이터셋' }).filter((l) => l.closest('aside'))).toHaveLength(1);
    expect(sideNav().querySelectorAll('a[aria-label]')).toHaveLength(0);
  });
});

describe('사이드바 그룹 머리글 (WD-899)', () => {
  it('그룹 머리글을 누르면 접히고 다시 누르면 펼쳐진다', async () => {
    localStorage.setItem('sidebar-collapsed', 'false');
    const { user } = renderPage('/');
    await screen.findByRole('button', { name: '사이드바 접기' }, { timeout: PAGE_LOAD_TIMEOUT });

    const header = sideNav().querySelector('button[data-state][aria-controls]') as HTMLElement;
    expect(header).toHaveAttribute('data-state', 'open');
    await user.click(header);
    expect(header).toHaveAttribute('data-state', 'closed');
    await user.click(header);
    expect(header).toHaveAttribute('data-state', 'open');
  });
});

describe('사이드바 초점 링 (WD-1588)', () => {
  /** 디자인 시스템 3px 링 클래스(알파 수식자 없음) */
  const RING = ['outline-none', 'focus-visible:ring-[3px]', 'focus-visible:ring-ring'];

  it('펼친 상태: 메뉴 링크·섹션 토글은 안쪽(inset) 3px 링, 로고 링크는 바깥 3px 링 + rounded-md', async () => {
    localStorage.setItem('sidebar-collapsed', 'false');
    renderPage('/');
    await screen.findByRole('button', { name: '사이드바 접기' }, { timeout: PAGE_LOAD_TIMEOUT });
    const aside = document.querySelector('aside') as HTMLElement;

    const navLink = within(sideNav()).getByRole('link', { name: '데이터셋' });
    expect(navLink).toHaveClass(...RING, 'focus-visible:ring-inset');

    const toggle = within(aside).getAllByRole('button').find((b) => (b.textContent ?? '').includes('분석')) as HTMLElement;
    expect(toggle).toBeDefined();
    expect(toggle).toHaveClass(...RING, 'focus-visible:ring-inset');

    const logo = Array.from(aside.querySelectorAll('a[href="/"]')).find((a) => !sideNav().contains(a)) as HTMLElement;
    expect(logo).toBeDefined();
    expect(logo).toHaveClass(...RING, 'rounded-md');
    expect(logo).not.toHaveClass('focus-visible:ring-inset');
  });

  it('접힌 상태: 아이콘 링크도 같은 안쪽 3px 링', async () => {
    localStorage.setItem('sidebar-collapsed', 'true');
    renderPage('/');
    await screen.findByRole('button', { name: '메뉴 펼치기' }, { timeout: PAGE_LOAD_TIMEOUT });
    const link = within(sideNav()).getByRole('link', { name: '데이터셋' });
    expect(link).toHaveClass(...RING, 'focus-visible:ring-inset');
  });
});
