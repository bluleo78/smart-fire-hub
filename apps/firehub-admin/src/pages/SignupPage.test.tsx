import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import SignupPage from '@/pages/SignupPage';

// 네트워크를 만들지 않는다 — 부트스트랩 조회는 "가입 열림" 으로 고정해 폼이 그려지게 한다(WD-1578).
vi.mock('@/api/platform-auth', () => ({
  platformAuthApi: {
    bootstrapStatus: vi.fn().mockResolvedValue({ data: { available: true } }),
  },
}));

// 가입은 항상 실패한다 — 서버 오류 배너로 끝나게 해 네트워크를 만들지 않는다(WD-1576 로그인 테스트와 같은 모양).
const { signupMock } = vi.hoisted(() => ({
  signupMock: vi.fn(),
}));
vi.mock('@/hooks/useAuth', () => ({
  useAuth: () => ({ signup: signupMock, isAuthenticated: false, isLoading: false }),
}));

/** 가입 폼이 그려진 뒤 돌려준다 — 부트스트랩 조회가 끝나기 전은 PageSkeleton 이라 칸이 없다. */
async function renderSignup() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <SignupPage />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  await screen.findByRole('button', { name: '계정 만들기' });
  return view;
}

/** 가입 폼 다섯 칸의 라벨·자기 오류 노드 id·빈 제출 때 뜨는 오류 문구 — 단언을 돌려 쓰게 테이블로 둔다. */
const FIELDS = [
  { label: '아이디(이메일)', errorId: 'username-error', message: '아이디를 입력하세요' },
  { label: '이름', errorId: 'name-error', message: '이름을 입력하세요' },
  { label: '이메일(선택)', errorId: 'email-error', message: '이메일 형식으로 입력하세요' },
  { label: '비밀번호', errorId: 'password-error', message: '비밀번호는 8자 이상이어야 합니다' },
  { label: '비밀번호 확인', errorId: 'confirmPassword-error', message: '비밀번호 확인을 입력하세요' },
] as const;

/** 빈 제출에서 오류가 뜨지 않는 이메일 칸 — 빈 값은 `z.literal('')` 로 zod 를 통과한다. */
const EMAIL_ERROR_ID = 'email-error';

const usernameInput = () => screen.getByLabelText('아이디(이메일)');
const nameInput = () => screen.getByLabelText('이름');
const emailInput = () => screen.getByLabelText('이메일(선택)');
const passwordInput = () => screen.getByLabelText('비밀번호');
const confirmPasswordInput = () => screen.getByLabelText('비밀번호 확인');
const submitButton = () => screen.getByRole('button', { name: '계정 만들기' });

/** 전 칸을 올바른 값으로 채운다 — 이메일은 `email` 에 넣는 값이 바뀌도록 분리해 둔다. */
function fillAllFields(email: string) {
  fireEvent.change(usernameInput(), { target: { value: 'operator@example.com' } });
  fireEvent.change(nameInput(), { target: { value: '운영자' } });
  fireEvent.change(emailInput(), { target: { value: email } });
  fireEvent.change(passwordInput(), { target: { value: 'Abcdefg1' } });
  fireEvent.change(confirmPasswordInput(), { target: { value: 'Abcdefg1' } });
}

/** 칸에 오류 속성이 붙지 않고 오류 노드도 없다 — 속성 조건과 오류 노드 표시 조건이 같은 식임을 지킨다. */
function expectNoError(field: (typeof FIELDS)[number]) {
  const input = screen.getByLabelText(field.label);
  expect(input).not.toHaveAttribute('aria-invalid');
  expect(input).not.toHaveAttribute('aria-describedby');
  expect(document.getElementById(field.errorId)).not.toBeInTheDocument();
  expect(screen.queryByText(field.message)).not.toBeInTheDocument();
}

describe('가입 오류 칸의 aria 연결(WD-1578)', () => {
  beforeEach(() => {
    signupMock.mockReset();
    signupMock.mockRejectedValue(new Error('가입 실패(모의)'));
  });

  it('빈 제출하면 오류가 뜬 네 칸이 오류 문구에 aria 로 연결된다', async () => {
    await renderSignup();
    fireEvent.click(submitButton());

    // zod 검증이 비동기라 오류가 그려진 뒤에야 단언한다 — 아래 루프가 칸마다 오류 노드를 확인한다.
    await screen.findByText('아이디를 입력하세요');

    // 오류가 뜬 네 칸: 오류 문구 노드의 id 와 입력의 aria-describedby 가 같은지 실재 확인까지 한다.
    for (const field of FIELDS) {
      if (field.errorId === EMAIL_ERROR_ID) continue;
      expect(screen.getByText(field.message)).toHaveAttribute('id', field.errorId);
      const input = screen.getByLabelText(field.label);
      expect(input).toHaveAttribute('aria-invalid', 'true');
      expect(input).toHaveAttribute('aria-describedby', field.errorId);
      expect(document.getElementById(field.errorId)).toBeInTheDocument();
    }

    // 빈 이메일은 오류가 뜨지 않는다 — 오류 노드 없는 aria-describedby(끊긴 참조) 가 남지 않게 속성 자체가 없어야 한다.
    expect(emailInput()).not.toHaveAttribute('aria-invalid');
    expect(emailInput()).not.toHaveAttribute('aria-describedby');
    expect(document.getElementById(EMAIL_ERROR_ID)).not.toBeInTheDocument();
    expect(screen.queryByText('이메일 형식으로 입력하세요')).not.toBeInTheDocument();
  });

  it('오류가 없으면 두 속성이 없다', async () => {
    await renderSignup();
    for (const field of FIELDS) expectNoError(field);
  });

  it('부분 오류 — 이메일만 남기고 나머지를 채우면 이메일 칸만 속성이 붙는다', async () => {
    await renderSignup();
    // 네 칸은 올바른 값으로 채우고 이메일에만 형식 위반 값을 넣는다.
    fillAllFields('not-an-email');
    fireEvent.click(submitButton());

    const emailError = await screen.findByText('이메일 형식으로 입력하세요');
    expect(emailError.id).toBe('email-error');
    expect(emailInput()).toHaveAttribute('aria-invalid', 'true');
    expect(emailInput()).toHaveAttribute('aria-describedby', 'email-error');
    expect(document.getElementById('email-error')).toBeInTheDocument();

    // 오류 없는 네 칸엔 속성이 붙지 않는다 — 붙으면 가리키는 노드가 없어 끊긴 참조가 된다.
    for (const field of FIELDS) {
      if (field.errorId === EMAIL_ERROR_ID) continue;
      expectNoError(field);
    }
  });

  it('값을 고쳐 제출하면 속성이 사라진다', async () => {
    await renderSignup();
    fireEvent.click(submitButton());
    // zod 가 뜬 오류를 먼저 확인한 뒤 값을 고친다.
    await screen.findByText('아이디를 입력하세요');
    expect(usernameInput()).toHaveAttribute('aria-invalid', 'true');
    expect(usernameInput()).toHaveAttribute('aria-describedby', 'username-error');

    // 전 칸을 올바른 값으로 채워 다시 제출한다 — signup 은 항상 실패하므로 서버 오류 배너로 끝난다.
    fillAllFields('ops@example.com');
    fireEvent.click(submitButton());
    await screen.findByText('계정을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.');

    // 오류가 사라지면 속성과 오류 문구도 함께 사라져야 한다.
    for (const field of FIELDS) expectNoError(field);
  });
});
