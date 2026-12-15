/**
 * 런타임 브랜딩(화이트라벨) 시험 (WD-1440 Task 8) — e2e/pages/branding.spec.ts 에서 브랜드가 화면에 반영되는 6건을 옮겼다.
 * 옮긴 것: 기본 브랜드 유지·커스텀 브랜드명(로그인 제목·탭 제목)·로고 이미지(로그인·사이드바)·로고 로드 실패 폴백(#325)·빈 brandName 폴백(#325)·로고 미설정.
 * 남긴 것(E2E @platform): 파비콘 link — /config.js 스크립트가 문서를 열 때 심는 값이라 happy-dom 에서 잴 수 없다.
 * 브랜드는 window.__APP_CONFIG__(config.js 가 심는 값)로 바꾼다 — getBranding 이 렌더 때 동기로 읽는다.
 * 로고 로드 실패는 happy-dom 이 이미지를 받지 않으므로 img 에 error 이벤트를 직접 일으켜 흉내 낸다.
 */
import { fireEvent, screen } from '@testing-library/react';
import { http } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';

import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage';

import { API, errorResponse, resetAuthGlobals } from './commonTest.test-helpers';

afterEach(() => {
  // 모듈 전역 토큰·갱신 대기·런타임 브랜딩이 다음 시험으로 새지 않게 비운다
  resetAuthGlobals();
  delete window.__APP_CONFIG__;
});

/** 로그아웃 상태로 로그인 화면을 연다 — 토큰 갱신이 거절돼 로그인으로 간다 */
async function renderLogin() {
  const view = renderPage('/login', { handlers: [http.post(`${API}/auth/refresh`, () => errorResponse(403, '세션 없음'))] });
  await screen.findByLabelText('아이디 (이메일)', {}, { timeout: PAGE_LOAD_TIMEOUT });
  return view;
}

describe('런타임 브랜딩 — 로그인 화면', () => {
  it('기본값: 미설정 시 Smart Fire Hub 브랜드가 유지된다', async () => {
    await renderLogin();
    expect(document.title).toBe('로그인 · Smart Fire Hub');
    expect(screen.getByText('Smart Fire Hub')).toBeInTheDocument();
  });

  it('override: 커스텀 브랜드명이 탭 제목·로그인 제목에 반영되고 벤더 기본 브랜드는 사라진다', async () => {
    window.__APP_CONFIG__ = { brandName: 'Acme Data', logoUrl: null, faviconUrl: '/branding/acme-fav.svg' };
    await renderLogin();
    expect(document.title).toBe('로그인 · Acme Data');
    expect(screen.getByText('Acme Data')).toBeInTheDocument();
    expect(screen.queryByText('Smart Fire Hub')).not.toBeInTheDocument();
  });

  it('override: logoUrl 이 있으면 이미지 로고를 alt=브랜드명 으로 렌더링한다', async () => {
    window.__APP_CONFIG__ = { brandName: 'Acme Data', logoUrl: '/branding/acme-logo.svg', faviconUrl: '/branding/acme-fav.svg' };
    await renderLogin();
    expect(screen.getAllByAltText('Acme Data')[0]).toHaveAttribute('src', '/branding/acme-logo.svg');
  });

  it('오설정 방어: logoUrl 로드가 실패하면 깨진 이미지 대신 기본 아이콘으로 폴백한다 (#325)', async () => {
    window.__APP_CONFIG__ = { brandName: 'Acme Data', logoUrl: '/branding/missing-logo.png', faviconUrl: '/vite.svg' };
    const { container } = await renderLogin();
    // 로드 실패(404) 를 흉내 낸다 — 배포 시 경로 오타·파일 누락 상황
    fireEvent.error(screen.getAllByAltText('Acme Data')[0]);

    expect(screen.getByText('Acme Data')).toBeInTheDocument();
    expect(screen.queryByAltText('Acme Data')).not.toBeInTheDocument();
    expect(container.querySelector('svg.logo-pulse')).toBeInTheDocument();
  });

  it('오설정 방어: brandName 이 빈 문자열이면 앱·탭 모두 기본 브랜드로 되돌아간다 (#325)', async () => {
    window.__APP_CONFIG__ = { brandName: '', logoUrl: null, faviconUrl: '/vite.svg' };
    await renderLogin();
    expect(document.title).toBe('로그인 · Smart Fire Hub');
    expect(screen.getByText('Smart Fire Hub')).toBeInTheDocument();
  });
});

describe('런타임 브랜딩 — 사이드바', () => {
  it('override: logoUrl 이 있으면 사이드바가 이미지 로고를 alt=브랜드명 으로 렌더링한다', async () => {
    window.__APP_CONFIG__ = { brandName: 'Acme Data', logoUrl: '/branding/acme-logo.svg', faviconUrl: '/branding/acme-fav.svg' };
    renderPage('/');
    await screen.findByRole('heading', { name: '홈' }, { timeout: PAGE_LOAD_TIMEOUT });
    expect(screen.getAllByText('Acme Data').length).toBeGreaterThan(0);
    expect(screen.getAllByAltText('Acme Data')[0]).toHaveAttribute('src', '/branding/acme-logo.svg');
  });

  it('기본값: logoUrl 미설정 시 사이드바가 이미지 로고를 쓰지 않는다', async () => {
    renderPage('/');
    await screen.findByRole('heading', { name: '홈' }, { timeout: PAGE_LOAD_TIMEOUT });
    expect(screen.getAllByText('Smart Fire Hub').length).toBeGreaterThan(0);
    expect(screen.queryByAltText('Smart Fire Hub')).not.toBeInTheDocument();
  });
});
