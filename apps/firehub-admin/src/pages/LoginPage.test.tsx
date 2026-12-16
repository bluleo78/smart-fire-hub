import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import LoginPage from '@/pages/LoginPage';

// 네트워크를 만들지 않는다 — 부트스트랩 조회는 항상 "운영자 있음 아님"으로 고정한다.
vi.mock('@/api/platform-auth', () => ({
  platformAuthApi: {
    bootstrapStatus: vi.fn().mockResolvedValue({ data: { available: false } }),
  },
}));

// 로그인은 항상 실패한다 — 서버 오류 배너로 끝나게 해 네트워크를 만들지 않는다(WD-1576).
const { loginMock } = vi.hoisted(() => ({
  loginMock: vi.fn<(username: string, password: string) => Promise<void>>(),
}));
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ login: loginMock }) }));

function renderLogin() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <LoginPage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

const usernameInput = () => screen.getByLabelText('아이디');
const passwordInput = () => screen.getByLabelText('비밀번호');
const submitButton = () => screen.getByRole('button', { name: '로그인' });

describe('로그인 빈 제출 오류의 aria 연결(WD-1576)', () => {
  beforeEach(() => {
    loginMock.mockReset();
    loginMock.mockRejectedValue(new Error('로그인 실패(모의)'));
  });

  it('빈 제출하면 두 칸이 오류 문구에 연결된다', async () => {
    renderLogin();
    fireEvent.click(submitButton());

    // 오류 문구가 실제로 화면에 있고 role="alert" 다 — aria 가 가리킬 대상이 실재해야 한다.
    // (zod 검증이 비동기라 오류 렌더를 기다린다.)
    const usernameError = await screen.findByText('아이디를 입력하세요');
    expect(usernameError.id).toBe('username-error');
    expect(usernameError).toHaveAttribute('role', 'alert');
    const passwordError = screen.getByText('비밀번호를 입력하세요');
    expect(passwordError.id).toBe('password-error');
    expect(passwordError).toHaveAttribute('role', 'alert');

    // 두 입력 칸이 각각 자기 오류 문구에 aria 로 연결된다.
    expect(usernameInput()).toHaveAttribute('aria-invalid', 'true');
    expect(usernameInput()).toHaveAttribute('aria-describedby', 'username-error');
    expect(document.getElementById('username-error')).toBeInTheDocument();
    expect(passwordInput()).toHaveAttribute('aria-invalid', 'true');
    expect(passwordInput()).toHaveAttribute('aria-describedby', 'password-error');
    expect(document.getElementById('password-error')).toBeInTheDocument();
  });

  it('오류가 없으면 두 속성이 없다', () => {
    renderLogin();
    expect(usernameInput()).not.toHaveAttribute('aria-invalid');
    expect(usernameInput()).not.toHaveAttribute('aria-describedby');
    expect(passwordInput()).not.toHaveAttribute('aria-invalid');
    expect(passwordInput()).not.toHaveAttribute('aria-describedby');
  });

  it('아이디만 비운 채 제출하면 아이디 칸에만 속성이 붙는다', async () => {
    renderLogin();
    // 비밀번호만 채우고 아이디는 비운 뒤 제출 — 한 칸에만 오류가 뜨는 부분 오류 상태.
    fireEvent.change(passwordInput(), { target: { value: 'secret123' } });
    fireEvent.click(submitButton());

    const usernameError = await screen.findByText('아이디를 입력하세요');
    expect(usernameError.id).toBe('username-error');

    // 아이디 칸만 오류 문구에 연결된다.
    expect(usernameInput()).toHaveAttribute('aria-invalid', 'true');
    expect(usernameInput()).toHaveAttribute('aria-describedby', 'username-error');

    // 비밀번호 칸엔 오류가 없으므로 두 속성도 없고 오류 문구도 뜨지 않는다 —
    // 속성 조건과 오류 노드 표시 조건(errors.x?.message)이 어긋나 끊긴 참조가 생기지 않는 것을 지킨다.
    expect(passwordInput()).not.toHaveAttribute('aria-invalid');
    expect(passwordInput()).not.toHaveAttribute('aria-describedby');
    expect(screen.queryByText('비밀번호를 입력하세요')).not.toBeInTheDocument();
  });

  it('오류가 뜬 뒤 값을 채워 제출하면 속성이 사라진다', async () => {
    renderLogin();
    fireEvent.click(submitButton());
    // zod 검증이 비동기라 오류 렌더를 기다린 뒤 속성을 본다.
    await screen.findByText('아이디를 입력하세요');

    // 오류가 뜬 상태: 두 칸에 속성이 붙어 있다.
    expect(usernameInput()).toHaveAttribute('aria-invalid', 'true');
    expect(usernameInput()).toHaveAttribute('aria-describedby', 'username-error');
    expect(passwordInput()).toHaveAttribute('aria-invalid', 'true');
    expect(passwordInput()).toHaveAttribute('aria-describedby', 'password-error');

    fireEvent.change(usernameInput(), { target: { value: 'operator' } });
    fireEvent.change(passwordInput(), { target: { value: 'secret123' } });
    fireEvent.click(submitButton());

    // login 은 실패한다 — 서버 오류 배너로 끝나고(네트워크 없음) 오류 문구가 사라지면 속성도 없어져야 한다.
    await screen.findByText('로그인 요청에 실패했습니다. 잠시 후 다시 시도해 주세요.');
    expect(screen.queryByText('아이디를 입력하세요')).not.toBeInTheDocument();
    expect(screen.queryByText('비밀번호를 입력하세요')).not.toBeInTheDocument();
    expect(usernameInput()).not.toHaveAttribute('aria-invalid');
    expect(usernameInput()).not.toHaveAttribute('aria-describedby');
    expect(passwordInput()).not.toHaveAttribute('aria-invalid');
    expect(passwordInput()).not.toHaveAttribute('aria-describedby');
  });
});