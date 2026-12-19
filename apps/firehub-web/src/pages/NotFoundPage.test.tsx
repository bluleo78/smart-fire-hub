/**
 * 404 화면 시험 (WD-1440 Task 7) — e2e/pages/not-found.spec.ts(이슈 #81)에서 브라우저가 필요 없는 검증을 모두 옮겼다.
 * 왜 앱 전체(renderPage)인가: 이슈 #81 의 핵심 회귀는 「404 가 단독 화면이 아니라 앱 셸(사이드바·헤더) 안에서 그려지는가」와
 * 「미인증이면 404 대신 로그인으로 가는가」라서 라우트 가드·셸이 실제 App 이어야 한다.
 * 대표 정상 흐름(@wiring)은 각 영역 E2E 에 있어 이 spec 은 통째로 옮겨 지웠다.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import { http } from 'msw';
import { afterEach, describe, expect, it } from 'vitest';

import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage';

import { API, errorResponse, resetAuthGlobals } from './commonTest.test-helpers';

afterEach(() => {
  // 모듈 전역 토큰·갱신 대기가 다음 시험으로 새지 않게 비운다(로그아웃 시험이 있다)
  resetAuthGlobals();
});

/** 새로고침 없이 앱 안에서 주소를 옮긴다 — 뒤로 가기 기록(history)이 쌓인다 */
function pushInApp(to: string) {
  act(() => {
    window.history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}

describe('404 페이지 (이슈 #81)', () => {
  // 이슈 #81 의 핵심 회귀: 404 가 단독 화면이 아닌 AppLayout 내부에서 표시되어야 한다
  it('인증 사용자가 잘못된 URL 접근 시 사이드바·헤더와 함께 404 콘텐츠가 렌더된다', async () => {
    renderPage('/this-page-does-not-exist-12345');

    // 404 콘텐츠 노출
    expect(await screen.findByRole('heading', { name: '404' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument();
    expect(screen.getByText('페이지를 찾을 수 없습니다')).toBeInTheDocument();

    // AppLayout 사이드바가 함께 렌더되어 다른 메뉴로 이동 가능 (이슈 #81 수정의 핵심)
    expect(within(screen.getByRole('navigation')).getByRole('link', { name: '홈' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '데이터' })).toBeInTheDocument();

    // 액션 버튼 두 개가 존재
    expect(screen.getByRole('button', { name: /홈으로 가기/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /이전 페이지로/ })).toBeInTheDocument();
  }, PAGE_LOAD_TIMEOUT + 5000);

  it('홈으로 가기 버튼 클릭 시 홈으로 이동한다', async () => {
    const { user, location } = renderPage('/this-page-does-not-exist-77777');
    await screen.findByRole('heading', { name: '404' }, { timeout: PAGE_LOAD_TIMEOUT });

    await user.click(screen.getByRole('button', { name: /홈으로 가기/ }));
    await waitFor(() => expect(location()).toBe('/'));
    // 홈 화면은 지연 로드라 404 가 사라질 때까지 기다린다
    await waitFor(() => expect(screen.queryByRole('heading', { name: '404' })).not.toBeInTheDocument(), { timeout: PAGE_LOAD_TIMEOUT });
  }, PAGE_LOAD_TIMEOUT + 5000);

  it('이전 페이지로 버튼 클릭 시 직전 페이지로 복귀한다', async () => {
    // 먼저 홈을 열어 history 항목을 만든 뒤 앱 안에서 없는 주소로 간다
    const { user, location } = renderPage('/');
    await waitFor(() => expect(location()).toBe('/'));
    pushInApp('/this-page-does-not-exist-55555');
    await screen.findByRole('heading', { name: '404' }, { timeout: PAGE_LOAD_TIMEOUT });

    await user.click(screen.getByRole('button', { name: /이전 페이지로/ }));
    await waitFor(() => expect(location()).toBe('/'));
    await waitFor(() => expect(screen.queryByRole('heading', { name: '404' })).not.toBeInTheDocument(), { timeout: PAGE_LOAD_TIMEOUT });
  }, PAGE_LOAD_TIMEOUT + 5000);

  it('미인증 사용자가 잘못된 URL 접근 시 로그인 페이지로 리다이렉트된다', async () => {
    // 부팅 갱신이 거절되면 미인증이라 ProtectedRoute 가 /login 으로 보낸다
    const { location } = renderPage('/this-page-does-not-exist-99999', {
      handlers: [http.post(`${API}/auth/refresh`, () => errorResponse(403, 'no session'))],
    });

    await waitFor(() => expect(location()).toBe('/login'), { timeout: PAGE_LOAD_TIMEOUT });
    // location() 은 렌더 전에 바뀐다(WD-1659) — 로그인 화면에만 있는 아이디 입력란을 먼저 기다린 뒤 404 부재를 본다 (WD-1663)
    await screen.findByLabelText('아이디 (이메일)', {}, { timeout: PAGE_LOAD_TIMEOUT });
    expect(screen.queryByRole('heading', { name: '404' })).not.toBeInTheDocument();
  }, PAGE_LOAD_TIMEOUT + 5000);
});
