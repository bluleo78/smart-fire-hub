/**
 * 프로필 화면 시험(WD-1440) — e2e/pages/auth/profile.spec.ts(이슈 #18·#26·#27·#70·#521, WD-125·270·275·538·605·640·654·665) 에서 브라우저가 필요 없는 검증을 옮겼다.
 * 실제 AuthProvider 위에 올려 저장(PUT) → 사용자 다시 읽기(GET /users/me) → 폼·헤더 반영까지 본다.
 * E2E 에 남긴 것: 대표 프로필 저장 흐름(@wiring), Enter 제출 중·실패 뒤 포커스 2건(@input, WD-572), 입력 검사 실패 때 잠기지 않은 칸으로의 포커스 1건(@input, WD-1856).
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { Link, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AuthProvider } from '@/hooks/AuthContext';
import { useAuth } from '@/hooks/useAuth';
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage';
import { findGuardDialog, unloadBlocked } from '@/test/screenAssertions';

import { createUser, createUserDetail } from '../../e2e/factories/auth.factory';
import { createGate } from './admin/adminShared.test-helpers';
import {
  API,
  captureRequests,
  errorResponse,
  expectNoRequest,
  fill,
  findToast,
  renderCommon, resetAuthGlobals } from './commonTest.test-helpers';
import ProfilePage from './ProfilePage';

/**
 * 대·소문자·숫자를 모두 넣어 복잡도는 통과하고 UTF-8 바이트 상한(72)만 가르는 값 (WD-605).
 * 한글은 UTF-8 로 1자 3바이트 — 'Aa1' + 한글 24자는 27자지만 75바이트다.
 */
const PASSWORD_73_BYTES = 'Aa1' + 'a'.repeat(70);
const PASSWORD_72_BYTES = 'Aa1' + 'a'.repeat(69);
const KOREAN_75_BYTES = 'Aa1' + '가'.repeat(24);
const KOREAN_72_BYTES = 'Aa1' + '가'.repeat(23);
const SIZE_72_MESSAGE = '새 비밀번호는 72바이트(영문·숫자 72자, 한글 24자) 이하여야 합니다';
/** E2E MOCK_USER 와 같은 값 — 로그인 계정과 이메일이 같다 */
const ME = createUserDetail({ username: 'test@example.com', email: 'test@example.com', name: '테스트 사용자' });

/** 내 정보 조회 핸들러 — 저장 뒤 다시 읽기를 실패시키는 시험은 state 로 가른다 */
function meHandler(user = ME, state: { saved: boolean; failAfterSave: boolean; getAfterSave: number } = { saved: false, failAfterSave: false, getAfterSave: 0 }) {
  return {
    state,
    handler: http.get(`${API}/users/me`, () => {
      if (state.saved && state.failAfterSave) {
        state.getAfterSave += 1;
        return errorResponse(500, '일시적인 오류입니다.');
      }
      return HttpResponse.json(user);
    }),
  };
}

/** 화면 밖에서 사용자 정보를 다시 읽는 흐름(워크스페이스 소유권 이전 등)을 흉내 내는 버튼 (WD-1856) */
function RefreshUserButton() {
  const { refreshUser } = useAuth();
  return <button type="button" onClick={() => void refreshUser()}>밖에서 다시 읽기</button>;
}

/** 프로필 화면을 실제 AuthProvider 위에 올리고 폼이 사용자 값으로 채워질 때까지 기다린다 */
async function renderProfile(handlers: RequestHandler[] = [], user = ME) {
  localStorage.setItem('hasSession', 'true');
  const me = meHandler(user);
  const view = renderCommon(
    <AuthProvider>
      {/* 이탈 확인 시험이 쓰는 앱 안 이동 링크와 도착 화면 (WD-1801) */}
      <Link to="/other">다른 화면으로</Link>
      <RefreshUserButton />
      <Routes>
        <Route path="/profile" element={<ProfilePage />} />
        <Route path="/other" element={<p>다른 화면</p>} />
      </Routes>
    </AuthProvider>,
    { path: '/profile', handlers: [...handlers, me.handler] },
  );
  // 폼 초기값은 사용자 로드 뒤 effect 가 채운다 — 채워지기 전에 입력하면 reset 이 덮으므로 이름까지 기다린다
  await waitFor(() => expect(screen.getByLabelText('이름')).toHaveValue(user.name));
  return { ...view, me };
}

/** 프로필 폼의 저장 버튼(비밀번호 변경 카드에도 버튼이 있어 이름으로 가른다) */
const saveButton = () => screen.getByRole('button', { name: '저장' });

/** 현재·새·확인 비밀번호를 채운다 */
async function fillPasswords(view: Awaited<ReturnType<typeof renderProfile>>, current: string, next: string, confirm = next) {
  await fill(view.user, document.getElementById('current-password') as HTMLElement, current);
  await fill(view.user, document.getElementById('new-password') as HTMLElement, next);
  await fill(view.user, document.getElementById('confirm-password') as HTMLElement, confirm);
}
/** 현재 비밀번호가 틀렸다는 서버 응답 */
const wrongPasswordResponse = () =>
  HttpResponse.json({ status: 400, error: 'Bad Request', code: 'WRONG_CURRENT_PASSWORD', message: '현재 비밀번호가 올바르지 않습니다' }, { status: 400 });
/** id 로 입력 칸 찾기 — 비밀번호 칸은 역할로 찾을 수 없다 */
const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const changeButton = () => screen.getByRole('button', { name: '비밀번호 변경' });

/** 저장(PUT)이 성공한 뒤부터 사용자 다시 읽기(GET)를 500 으로 만든다 */
function failGetAfterSave() {
  const state = { saved: false, failAfterSave: true, getAfterSave: 0, putPayload: undefined as unknown };
  const put = http.put(`${API}/users/me`, async ({ request }) => {
    state.putPayload = await request.json();
    state.saved = true;
    return new HttpResponse(null, { status: 204 });
  });
  // 같은 경로의 GET 은 state 를 보고 갈리므로, 화면용 GET 핸들러를 앞에 둔다
  const get = http.get(`${API}/users/me`, () => {
    if (state.saved) {
      state.getAfterSave += 1;
      return errorResponse(500, '일시적인 오류입니다.');
    }
    return HttpResponse.json(ME);
  });
  return { state, handlers: [put, get] };
}

beforeEach(() => {
  localStorage.removeItem('hasSession');
});
afterEach(() => {
  resetAuthGlobals();
});

describe('프로필 정보 표시', () => {
  it('프로필 정보가 폼에 초기값으로 표시된다', async () => {
    await renderProfile();
    expect(screen.getByRole('heading', { name: '내 프로필' })).toBeInTheDocument();
    expect(screen.getByText('프로필 정보')).toBeInTheDocument();
    expect(screen.getAllByText('비밀번호 변경').length).toBeGreaterThan(0);
    expect(document.getElementById('profile-username')).toHaveValue('test@example.com');
    expect(document.getElementById('profile-name')).toHaveValue('테스트 사용자');
    expect(document.getElementById('profile-email')).toHaveValue('test@example.com');
  });

  /** 회귀 테스트 (이슈 #18): email 이 null 이어도 로그인 계정을 이메일 칸 기본값으로 보인다 */
  it('email이 null인 경우 username이 이메일 필드 기본값으로 표시된다 (이슈 #18)', async () => {
    await renderProfile([], { ...ME, email: null });
    expect(document.getElementById('profile-username')).toHaveValue('test@example.com');
    expect(document.getElementById('profile-email')).toHaveValue('test@example.com');
    expect(document.getElementById('profile-username')).toBeDisabled();
  });

  /** 회귀 테스트 (이슈 #26, WD-125, WD-538): 입력 속성 */
  it('이름 칸은 maxLength=50 이고 입력 칸마다 표준 autocomplete 값이 있다 (WD-125, WD-538)', async () => {
    await renderProfile();
    expect(document.getElementById('profile-name')).toHaveAttribute('maxlength', '50');
    const expected: Record<string, string> = {
      'profile-username': 'username',
      'profile-name': 'name',
      'profile-email': 'email',
      'current-password': 'current-password',
      'new-password': 'new-password',
      'confirm-password': 'new-password',
    };
    for (const [id, value] of Object.entries(expected)) {
      expect(document.getElementById(id)).toHaveAttribute('autocomplete', value);
    }
  });
});

describe('프로필 저장', () => {
  it('프로필 저장 성공 → PUT /users/me 가 나가고 성공 토스트가 표시된다', async () => {
    const save = captureRequests('put', '/users/me');
    const view = await renderProfile([save.handler]);
    await fill(view.user, document.getElementById('profile-name') as HTMLElement, '수정된 사용자');
    await view.user.click(saveButton());
    await waitFor(() => expect(save.calls).toHaveLength(1));
    expect(save.calls[0].body).toMatchObject({ name: '수정된 사용자' });
    expect(await findToast('프로필이 업데이트되었습니다.')).toBeInTheDocument();
  });

  it('이메일을 비워 저장하면 email 빈 문자열을 보내고 삭제를 안내한다 (WD-1665)', async () => {
    const save = captureRequests('put', '/users/me');
    const view = await renderProfile([save.handler]);
    await fill(view.user, document.getElementById('profile-email') as HTMLElement, '');
    await view.user.click(saveButton());
    await waitFor(() => expect(save.calls).toHaveLength(1));
    expect((save.calls[0].body as { email?: string }).email).toBe('');
    expect(await findToast('프로필이 업데이트되었습니다. 이메일을 삭제했습니다.')).toBeInTheDocument();
  });

  it('이메일이 없던 사용자는 칸을 비워 저장해도 삭제 안내가 없다 (WD-1665)', async () => {
    const save = captureRequests('put', '/users/me');
    const view = await renderProfile([save.handler], { ...ME, email: null });
    await fill(view.user, document.getElementById('profile-email') as HTMLElement, '');
    await view.user.click(saveButton());
    await waitFor(() => expect(save.calls).toHaveLength(1));
    expect(await findToast('프로필이 업데이트되었습니다.')).toBeInTheDocument();
    expect(screen.queryByText(/이메일을 삭제했습니다/)).not.toBeInTheDocument();
  });

  it('이메일이 없던 사용자가 이름만 바꾸면 로그인 계정을 이메일로 보내지 않는다 (WD-1665)', async () => {
    const save = captureRequests('put', '/users/me');
    const view = await renderProfile([save.handler], { ...ME, email: null });
    // 칸은 로그인 계정으로 채워져 있다 — 그대로 두고 이름만 바꾼다
    await fill(view.user, document.getElementById('profile-name') as HTMLElement, '이름만 변경');
    await view.user.click(saveButton());
    await waitFor(() => expect(save.calls).toHaveLength(1));
    expect(save.calls[0].body).toEqual({ name: '이름만 변경' });
    expect(save.calls[0].body).not.toHaveProperty('email');
  });

  it('이메일이 없던 사용자가 칸을 고쳐 로그인 계정과 같은 값을 넣으면 그 값을 보낸다 (WD-1665 리뷰 후속)', async () => {
    const save = captureRequests('put', '/users/me');
    const view = await renderProfile([save.handler], { ...ME, email: null });
    // 칸을 지우고 로그인 계정을 일부러 다시 입력한다 — 값은 처음과 같지만 사용자가 손댄 것이다
    await fill(view.user, document.getElementById('profile-email') as HTMLElement, ME.username);
    await view.user.click(saveButton());
    await waitFor(() => expect(save.calls).toHaveLength(1));
    expect(save.calls[0].body).toMatchObject({ email: ME.username });
  });

  it('저장 뒤 사용자 정보를 다시 읽으면 이메일 칸은 다시 「손대지 않음」이 된다 (WD-1665 리뷰 후속)', async () => {
    const save = captureRequests('put', '/users/me');
    const view = await renderProfile([save.handler], { ...ME, email: null });
    // 1회차: 칸을 고쳐(같은 값) 저장 — 손댔으니 보낸다
    await fill(view.user, document.getElementById('profile-email') as HTMLElement, ME.username);
    await view.user.click(saveButton());
    await waitFor(() => expect(save.calls).toHaveLength(1));
    expect(save.calls[0].body).toHaveProperty('email', ME.username);
    // 2회차: 다시 읽은 사용자(이메일 없음)로 폼이 다시 채워진 뒤 이름만 바꿔 저장 — 대체값은 보내지 않는다
    await fill(view.user, document.getElementById('profile-name') as HTMLElement, '두 번째 저장');
    await view.user.click(saveButton());
    await waitFor(() => expect(save.calls).toHaveLength(2));
    expect(save.calls[1].body).not.toHaveProperty('email');
  });

  it('이메일을 그대로 두고 저장하면 그 값을 보낸다 (WD-1665)', async () => {
    const save = captureRequests('put', '/users/me');
    const view = await renderProfile([save.handler]);
    await fill(view.user, document.getElementById('profile-name') as HTMLElement, '이름만 변경');
    await view.user.click(saveButton());
    await waitFor(() => expect(save.calls).toHaveLength(1));
    expect(save.calls[0].body).toMatchObject({ name: '이름만 변경', email: 'test@example.com' });
    expect(await findToast('프로필이 업데이트되었습니다.')).toBeInTheDocument();
    expect(screen.queryByText(/이메일을 삭제했습니다/)).not.toBeInTheDocument();
  });

  it('프로필 저장 실패(500) → 서버 문구가 폼에 표시된다', async () => {
    const view = await renderProfile([http.put(`${API}/users/me`, () => HttpResponse.json({ message: '서버 오류가 발생했습니다.' }, { status: 500 }))]);
    await fill(view.user, document.getElementById('profile-name') as HTMLElement, '에러 테스트');
    await view.user.click(saveButton());
    expect(await screen.findByText(/프로필 업데이트에 실패|서버 오류/)).toBeInTheDocument();
  });

  /** WD-275: 공백만 있는 이름은 이름 칸 아래에서 막고 저장 요청을 보내지 않는다 */
  it('이름에 공백만 넣으면 이름 칸에 오류가 뜨고 저장 요청이 나가지 않는다 (WD-275)', async () => {
    const save = captureRequests('put', '/users/me');
    const view = await renderProfile([save.handler]);
    await fill(view.user, document.getElementById('profile-name') as HTMLElement, '   ');
    await view.user.click(saveButton());
    await waitFor(() => expect(document.getElementById('profile-name-error')).toHaveTextContent('이름을 입력하세요'));
    await expectNoRequest(save.calls);
  });

  it('이름 앞뒤 공백은 잘려서 저장 요청에 실린다 (WD-275)', async () => {
    const save = captureRequests('put', '/users/me');
    const view = await renderProfile([save.handler]);
    await fill(view.user, document.getElementById('profile-name') as HTMLElement, '  모바일 테스터  ');
    await view.user.click(saveButton());
    await waitFor(() => expect(save.calls).toHaveLength(1));
    expect(save.calls[0].body).toMatchObject({ name: '모바일 테스터' });
  });

  it('서버가 이름 검증 오류(400)를 주면 이름 칸 아래에 표시된다 (WD-275)', async () => {
    const view = await renderProfile([
      http.put(`${API}/users/me`, () =>
        HttpResponse.json({ status: 400, error: 'Bad Request', message: 'Validation failed', errors: { name: '이름을 입력하세요' } }, { status: 400 }),
      ),
    ]);
    await fill(view.user, document.getElementById('profile-name') as HTMLElement, '정상 이름');
    await view.user.click(saveButton());
    await waitFor(() => expect(document.getElementById('profile-name-error')).toHaveTextContent('이름을 입력하세요'));
    expect(screen.queryByText('Validation failed')).not.toBeInTheDocument();
  });

  /** WD-640: 필드에 딸리지 않은 서버 검증 오류(errors._global)는 폼 상단에 서버 문구 그대로 보인다 */
  it('서버의 필드 없는 검증 오류(_global)는 폼 상단에 서버 문구로 표시된다 (WD-640)', async () => {
    const view = await renderProfile([
      http.put(`${API}/users/me`, () =>
        HttpResponse.json(
          { status: 400, error: 'Bad Request', code: 'VALIDATION_FAILED', message: '입력값이 올바르지 않습니다.', errors: { _global: '이름과 이메일을 함께 비울 수 없습니다.' } },
          { status: 400 },
        ),
      ),
    ]);
    await fill(view.user, document.getElementById('profile-name') as HTMLElement, '정상 이름');
    await view.user.click(saveButton());
    expect(await screen.findByText('이름과 이메일을 함께 비울 수 없습니다.')).toBeInTheDocument();
    expect(screen.queryByText('입력값을 확인하세요.')).not.toBeInTheDocument();
  });

  /** WD-640: 응답이 없는 실패(네트워크)는 입력 탓으로 안내하지 않는다 */
  it('프로필 저장 요청이 네트워크로 실패하면 입력 탓이 아닌 저장 실패 안내를 보인다 (WD-640)', async () => {
    const view = await renderProfile([http.put(`${API}/users/me`, () => HttpResponse.error())]);
    await fill(view.user, document.getElementById('profile-name') as HTMLElement, '정상 이름');
    await view.user.click(saveButton());
    expect(await screen.findByText('프로필을 저장하지 못했습니다. 잠시 후 다시 시도하세요.')).toBeInTheDocument();
    expect(screen.queryByText('입력값을 확인하세요.')).not.toBeInTheDocument();
  });

  /** WD-640: 한글이 없는 서버 문구(게이트웨이 영어 문구 등)는 한국어 대체 문구로 */
  it('서버가 영어 문구만 주면 프로필 저장 실패를 한국어로 안내한다 (WD-640)', async () => {
    const view = await renderProfile([http.put(`${API}/users/me`, () => HttpResponse.json({ message: 'Request timed out' }, { status: 504 }))]);
    await fill(view.user, document.getElementById('profile-name') as HTMLElement, '정상 이름');
    await view.user.click(saveButton());
    expect(await screen.findByText('프로필을 저장하지 못했습니다. 잠시 후 다시 시도하세요.')).toBeInTheDocument();
    expect(screen.queryByText('Request timed out')).not.toBeInTheDocument();
  });

  /** 회귀 테스트 (이슈 #26, WD-125): 51자는 화면에서 막혀 저장 요청이 나가지 않는다 — maxLength 를 우회해 값을 직접 넣는다 */
  it('이름 50자 초과 → 유효성 에러가 표시되고 API 호출이 안 된다 (이슈 #26, WD-125)', async () => {
    const save = captureRequests('put', '/users/me');
    await renderProfile([save.handler]);
    fireEvent.change(document.getElementById('profile-name') as HTMLElement, { target: { value: 'A'.repeat(51) } });
    // 버튼 클릭은 happy-dom 이 maxlength 위반을 브라우저 검증으로 보고 제출을 막는다(실제 브라우저는 코드로 넣은 값엔 막지 않는다) — 제출 이벤트를 직접 보내 Zod 검증을 본다
    fireEvent.submit(document.getElementById('profile-name')!.closest('form') as HTMLFormElement);
    expect(await screen.findByText('이름은 50자 이하여야 합니다')).toBeInTheDocument();
    await expectNoRequest(save.calls);
  });

  /** WD-125: 상한 경계 — 정확히 50자는 그대로 저장 요청에 실린다(maxLength 가 초과분을 자른다) */
  it('이름 50자는 그대로 저장 요청에 실린다 (WD-125)', async () => {
    const save = captureRequests('put', '/users/me');
    const view = await renderProfile([save.handler]);
    const name50 = '가'.repeat(50);
    const input = document.getElementById('profile-name') as HTMLInputElement;
    await fill(view.user, input, name50 + '초과');
    expect(input).toHaveValue(name50);
    await view.user.click(saveButton());
    await waitFor(() => expect(save.calls).toHaveLength(1));
    expect((save.calls[0].body as { name: string }).name).toBe(name50);
  });
});

describe('저장 뒤 다시 읽기 실패 (WD-654·WD-665)', () => {
  it('저장 성공 뒤 사용자 정보 다시 읽기가 실패해도 저장 실패로 안내하지 않는다 (WD-654)', async () => {
    const fail = failGetAfterSave();
    const view = await renderProfile(fail.handlers);
    await fill(view.user, document.getElementById('profile-name') as HTMLElement, '저장된 이름');
    await view.user.click(saveButton());
    // 안내는 하나 — 저장 완료 + 새로고침 안내. 일반 성공 토스트가 겹쳐 뜨지 않는다
    expect(await findToast('저장은 완료되었습니다. 최신 정보는 새로고침하면 반영됩니다.')).toBeInTheDocument();
    expect(screen.queryByText('프로필이 업데이트되었습니다.')).not.toBeInTheDocument();
    expect(fail.state.putPayload).toMatchObject({ name: '저장된 이름' });
    expect(fail.state.getAfterSave).toBeGreaterThan(0);
    expect(screen.queryByText('프로필을 저장하지 못했습니다. 잠시 후 다시 시도하세요.')).not.toBeInTheDocument();
    expect(screen.queryByText('일시적인 오류입니다.')).not.toBeInTheDocument();
    // 폼은 방금 저장한 값을 그대로 보인다
    expect(document.getElementById('profile-name')).toHaveValue('저장된 이름');
  });

  it('이메일을 비워 저장한 뒤 다시 읽기가 실패하면 폼은 보낸 값 기준으로 보인다 (WD-654)', async () => {
    const fail = failGetAfterSave();
    const view = await renderProfile(fail.handlers);
    await fill(view.user, document.getElementById('profile-email') as HTMLElement, '');
    await view.user.click(saveButton());
    expect(await findToast('저장은 완료되었습니다. 이메일을 삭제했습니다. 최신 정보는 새로고침하면 반영됩니다.')).toBeInTheDocument();
    // 빈 칸은 '' 로 보낸다 — 생략하면 서버가 저장된 이메일을 유지한다(WD-1665)
    expect(fail.state.putPayload).toMatchObject({ email: '' });
    // 서버는 이메일을 비웠다 — 처음 불러올 때와 같은 규칙으로 로그인 계정이 보인다
    expect(document.getElementById('profile-email')).toHaveValue(ME.username);
  });

  /** WD-665: 앱 셸을 올려 헤더 사용자 메뉴(이름·머리글자)가 저장한 값으로 바뀌는지 본다 */
  it('저장 성공 뒤 다시 읽기가 실패해도 헤더의 이름이 저장한 값으로 바뀐다 (WD-665)', async () => {
    const fail = failGetAfterSave();
    const view = renderPage('/profile', { user: createUser({ username: 'test@example.com', email: 'test@example.com', name: '테스트 사용자' }), handlers: fail.handlers });
    const nameInput = await screen.findByLabelText('이름', {}, { timeout: PAGE_LOAD_TIMEOUT });
    await waitFor(() => expect(nameInput).toHaveValue('테스트 사용자'));
    // 저장 전: 헤더 사용자 메뉴에 예전 이름이 보인다(입력칸 값은 getByText 에 걸리지 않는다)
    expect(screen.getByRole('button', { name: /테스트 사용자/ })).toBeInTheDocument();

    await fill(view.user, nameInput, '저장된 이름');
    await view.user.click(screen.getByRole('button', { name: '저장' }));
    expect(await findToast('저장은 완료되었습니다. 최신 정보는 새로고침하면 반영됩니다.')).toBeInTheDocument();
    expect(fail.state.getAfterSave).toBeGreaterThan(0);
    // 헤더 사용자 메뉴가 새 이름·새 머리글자(저)를 보이고, 예전 이름은 화면 어디에도 남지 않는다
    const savedMenu = await screen.findByRole('button', { name: /저장된 이름/ });
    expect(within(savedMenu).getByText('저', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('테스트 사용자', { exact: true })).not.toBeInTheDocument();
    // 이메일은 바꾸지 않았으므로 헤더의 이메일 줄은 그대로다
    expect(within(savedMenu).getByText('test@example.com', { exact: true })).toBeInTheDocument();
  }, PAGE_LOAD_TIMEOUT + 5000);
});

describe('저장하지 않은 입력 이탈 확인 (WD-1801)', () => {
  const nameInput = () => screen.getByLabelText('이름');
  const leaveLink = () => screen.getByRole('link', { name: '다른 화면으로' });

  it('이름을 고치고 링크를 누르면 확인 창이 뜨고, 취소하면 입력이 남고 이탈하면 그 화면으로 간다', async () => {
    const view = await renderProfile();
    await fill(view.user, nameInput(), '고치는 중');

    await view.user.click(leaveLink());
    const dialog = await findGuardDialog();
    expect(screen.queryByText('다른 화면')).not.toBeInTheDocument();
    await view.user.click(within(dialog).getByRole('button', { name: '취소' }));
    expect(nameInput()).toHaveValue('고치는 중');

    await view.user.click(leaveLink());
    await view.user.click(within(await findGuardDialog()).getByRole('button', { name: '이탈' }));
    expect(await screen.findByText('다른 화면')).toBeInTheDocument();
  });

  it('바꾼 것이 없으면 묻지 않고 이동한다', async () => {
    const view = await renderProfile();
    await view.user.click(leaveLink());
    expect(await screen.findByText('다른 화면')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('고쳤다가 원래 값으로 되돌리면 묻지 않는다', async () => {
    const view = await renderProfile();
    await fill(view.user, nameInput(), '고치는 중');
    expect(unloadBlocked()).toBe(true);
    await fill(view.user, nameInput(), ME.name);
    expect(unloadBlocked()).toBe(false);
  });

  it('저장된 이메일이 없어 로그인 계정으로 채워진 칸은 바꾼 것으로 보지 않는다', async () => {
    await renderProfile([], { ...ME, email: null });
    expect(unloadBlocked()).toBe(false);
  });

  it('저장을 마치면 묻지 않는다', async () => {
    let saved = false;
    const view = await renderProfile([
      http.put(`${API}/users/me`, () => {
        saved = true;
        return new HttpResponse(null, { status: 204 });
      }),
      // 저장 뒤 다시 읽기는 새 이름을 돌려준다
      http.get(`${API}/users/me`, () => HttpResponse.json(saved ? { ...ME, name: '새 이름' } : ME)),
    ]);
    await fill(view.user, nameInput(), ' 새 이름 ');
    await view.user.click(saveButton());
    expect(await findToast('프로필이 업데이트되었습니다.')).toBeInTheDocument();
    await waitFor(() => expect(nameInput()).toHaveValue('새 이름'));
    expect(unloadBlocked()).toBe(false);
    await view.user.click(leaveLink());
    expect(await screen.findByText('다른 화면')).toBeInTheDocument();
  });

  it('저장 뒤 다시 읽기가 실패해도 묻지 않는다', async () => {
    const fail = failGetAfterSave();
    const view = await renderProfile(fail.handlers);
    // 원래 값과 다른 이름을 저장해야 기준선이 갱신되지 않은 경우가 드러난다(이메일 비우기는 로그인 계정으로 다시 채워져 원래 값과 같다)
    await fill(view.user, nameInput(), '저장된 이름');
    await view.user.click(saveButton());
    expect(await findToast(/저장은 완료되었습니다/)).toBeInTheDocument();
    expect(nameInput()).toHaveValue('저장된 이름');
    expect(unloadBlocked()).toBe(false);
    // 다시 읽기가 실패한 길에서도 잠근 칸이 풀린다 (WD-1856)
    await waitFor(() => expect(nameInput()).not.toHaveAttribute('readonly'));
  });

  it('저장이 실패하면 계속 묻는다', async () => {
    const view = await renderProfile([http.put(`${API}/users/me`, () => errorResponse(500, '저장에 실패했습니다.'))]);
    await fill(view.user, nameInput(), '고치는 중');
    await view.user.click(saveButton());
    expect(await screen.findByText('저장에 실패했습니다.')).toBeInTheDocument();
    expect(unloadBlocked()).toBe(true);
  });

  const passwordInput = (id: string) => document.getElementById(id) as HTMLInputElement;
  /** 비밀번호 칸 셋을 채우고 변경 버튼을 누른다 */
  async function changePassword(view: Awaited<ReturnType<typeof renderProfile>>) {
    await fillPasswords(view, 'OldPass123!', 'NewPass456!');
    expect(unloadBlocked()).toBe(true);
    await view.user.click(changeButton());
  }

  it.each(['current-password', 'new-password', 'confirm-password'])('비밀번호 칸 하나(%s)만 채워도 묻는다', async (id) => {
    const view = await renderProfile();
    await fill(view.user, passwordInput(id), 'Typed123');
    await view.user.click(leaveLink());
    const dialog = await findGuardDialog();
    await view.user.click(within(dialog).getByRole('button', { name: '취소' }));
    expect(passwordInput(id)).toHaveValue('Typed123');
  });

  it('비밀번호 변경을 마치면 묻지 않는다', async () => {
    const view = await renderProfile([captureRequests('put', '/users/me/password').handler]);
    await changePassword(view);
    expect(await findToast('비밀번호가 변경되었습니다.')).toBeInTheDocument();
    expect(unloadBlocked()).toBe(false);
  });

  it('비밀번호 변경이 실패하면 계속 묻는다', async () => {
    const view = await renderProfile([http.put(`${API}/users/me/password`, () => errorResponse(500, '변경에 실패했습니다.'))]);
    await changePassword(view);
    expect(await screen.findByText('변경에 실패했습니다.')).toBeInTheDocument();
    expect(unloadBlocked()).toBe(true);
  });

  it('비밀번호를 바꿔도 고친 이름이 남아 있으면 묻는다', async () => {
    const view = await renderProfile([captureRequests('put', '/users/me/password').handler]);
    await fill(view.user, nameInput(), '고치는 중');
    await changePassword(view);
    expect(await findToast('비밀번호가 변경되었습니다.')).toBeInTheDocument();
    expect(passwordInput('current-password')).toHaveValue('');
    expect(unloadBlocked()).toBe(true);
    expect(nameInput()).toHaveValue('고치는 중');
  });

  it('프로필을 저장해도 비밀번호 칸에 입력이 남아 있으면 묻는다', async () => {
    const view = await renderProfile([captureRequests('put', '/users/me').handler]);
    await fill(view.user, passwordInput('new-password'), 'NewPass456!');
    await view.user.click(saveButton());
    expect(await findToast('프로필이 업데이트되었습니다.')).toBeInTheDocument();
    expect(unloadBlocked()).toBe(true);
    expect(passwordInput('new-password')).toHaveValue('NewPass456!');
  });

  /** 현재 비밀번호 칸의 `:autofill` 판정만 바꾼다 — happy-dom 은 브라우저 자동 채움을 만들 수 없다 */
  function stubAutofill(answer: () => boolean) {
    const input = passwordInput('current-password');
    const original = input.matches.bind(input);
    input.matches = ((selector: string) => (selector === ':autofill' ? answer() : original(selector))) as typeof input.matches;
  }

  it('브라우저가 채운 현재 비밀번호만 있으면 묻지 않는다', async () => {
    const view = await renderProfile();
    await fill(view.user, passwordInput('current-password'), 'SavedPass123');
    expect(unloadBlocked()).toBe(true);
    stubAutofill(() => true);
    expect(unloadBlocked()).toBe(false);
    await fill(view.user, passwordInput('new-password'), 'NewPass456!');
    expect(unloadBlocked()).toBe(true);
  });

  it(':autofill 을 모르는 브라우저에서는 채워진 현재 비밀번호도 묻는다', async () => {
    const view = await renderProfile();
    await fill(view.user, passwordInput('current-password'), 'SavedPass123');
    stubAutofill(() => {
      throw new DOMException('unknown pseudo-class', 'SyntaxError');
    });
    expect(unloadBlocked()).toBe(true);
  });
});

describe('비밀번호 변경', () => {
  it('비밀번호 변경 성공 → PUT 이 나가고 성공 토스트가 표시되며 폼이 비워진다', async () => {
    const change = captureRequests('put', '/users/me/password');
    const view = await renderProfile([change.handler]);
    await fillPasswords(view, 'OldPass123!', 'NewPass456!');
    await view.user.click(changeButton());
    await waitFor(() => expect(change.calls).toHaveLength(1));
    expect(change.calls[0].body).toMatchObject({ currentPassword: 'OldPass123!', newPassword: 'NewPass456!' });
    expect(await findToast('비밀번호가 변경되었습니다.')).toBeInTheDocument();
    await waitFor(() => expect(document.getElementById('current-password')).toHaveValue(''));
  });

  /** WD-640: 네트워크 실패를 「현재 비밀번호가 올바르지 않습니다」로 오도하지 않는다 */
  it('비밀번호 변경 요청이 네트워크로 실패하면 현재 비밀번호 탓으로 안내하지 않는다 (WD-640)', async () => {
    const view = await renderProfile([http.put(`${API}/users/me/password`, () => HttpResponse.error())]);
    await fillPasswords(view, 'OldPass123!', 'NewPass456!');
    await view.user.click(changeButton());
    expect(await screen.findByText('비밀번호를 변경하지 못했습니다. 잠시 후 다시 시도하세요.')).toBeInTheDocument();
    expect(screen.queryByText(/현재 비밀번호가 올바르지 않습니다/)).not.toBeInTheDocument();
  });

  /** 회귀 테스트 (이슈 #27): 400 응답을 UI 에러로 보인다 */
  it('잘못된 현재 비밀번호 → 에러 메시지가 폼에 표시되고 폼은 비워지지 않는다 (이슈 #27)', async () => {
    const view = await renderProfile([
      http.put(`${API}/users/me/password`, wrongPasswordResponse),
    ]);
    await fillPasswords(view, 'wrongpassword', 'NewPass456!');
    await view.user.click(changeButton());
    expect(await screen.findByText('현재 비밀번호가 올바르지 않습니다')).toBeInTheDocument();
    expect(document.getElementById('current-password')).toHaveValue('wrongpassword');
  });

  /** 회귀 테스트 (이슈 #70): onChange 모드라 제출 전 blur 만으로 불일치 에러가 보인다 */
  it('비밀번호 확인 불일치 → 제출 전에 인라인 에러가 즉시 표시된다 (이슈 #70)', async () => {
    const view = await renderProfile();
    await fill(view.user, document.getElementById('new-password') as HTMLElement, 'NewPass456!');
    await fill(view.user, document.getElementById('confirm-password') as HTMLElement, 'Different999');
    await view.user.tab();
    expect(await screen.findByText('비밀번호가 일치하지 않습니다')).toBeInTheDocument();
  });

  it('비밀번호 확인 불일치 → 제출하면 유효성 에러가 표시되고 요청이 나가지 않는다', async () => {
    const change = captureRequests('put', '/users/me/password');
    const view = await renderProfile([change.handler]);
    await fillPasswords(view, 'OldPass123!', 'NewPass456!', 'DifferentPass!');
    await view.user.click(changeButton());
    expect((await screen.findAllByText(/비밀번호가 일치하지 않|확인/))[0]).toBeInTheDocument();
    expect(document.getElementById('current-password')).toBeInTheDocument();
    await expectNoRequest(change.calls);
  });

  /** 회귀 테스트 (이슈 #521): 복잡도 규칙 위반은 서버에 가기 전에 한국어로 막는다 */
  it('새 비밀번호가 복잡도 규칙을 만족하지 않으면 API 호출 없이 한국어 에러가 표시된다 (이슈 #521)', async () => {
    const change = captureRequests('put', '/users/me/password');
    const view = await renderProfile([change.handler]);
    await fillPasswords(view, 'currentpass', 'newpass123');
    await view.user.click(changeButton());
    expect((await screen.findAllByText('대문자, 소문자, 숫자를 모두 포함해야 합니다'))[0]).toBeInTheDocument();
    await expectNoRequest(change.calls);
  });

  /** 회귀 테스트 (WD-605): BCrypt 는 앞 72바이트만 쓴다 — 상한은 글자 수가 아니라 UTF-8 72바이트 */
  it('새 비밀번호 73바이트(영문) → 72바이트 상한 에러가 표시되고 API 호출이 안 된다 (WD-605)', async () => {
    const change = captureRequests('put', '/users/me/password');
    const view = await renderProfile([change.handler]);
    // 강제 변경 화면과 같은 규칙 안내가 aria-describedby 로 연결돼 있어야 한다 — 한글이 3바이트임을 알린다
    expect(document.getElementById('new-password')).toHaveAccessibleDescription('8자 이상·72바이트 이하(한글 1자는 3바이트), 대·소문자·숫자 포함');
    await fillPasswords(view, 'OldPass123', PASSWORD_73_BYTES);
    await view.user.click(changeButton());
    await waitFor(() => expect(document.getElementById('new-password-error')).toHaveTextContent(SIZE_72_MESSAGE));
    await expectNoRequest(change.calls);
  });

  it('새 비밀번호 한글 포함 75바이트 → 72바이트 상한 에러가 표시되고 API 호출이 안 된다 (WD-605)', async () => {
    const change = captureRequests('put', '/users/me/password');
    const view = await renderProfile([change.handler]);
    await fillPasswords(view, 'OldPass123', KOREAN_75_BYTES);
    await view.user.click(changeButton());
    await waitFor(() => expect(document.getElementById('new-password-error')).toHaveTextContent(SIZE_72_MESSAGE));
    await expectNoRequest(change.calls);
  });

  it('새 비밀번호 72바이트(영문·한글 포함) → 상한 에러 없이 PUT 된다 (WD-605)', async () => {
    const change = captureRequests('put', '/users/me/password');
    const view = await renderProfile([change.handler]);
    let sent = 0;
    for (const value of [PASSWORD_72_BYTES, KOREAN_72_BYTES]) {
      await fillPasswords(view, 'OldPass123', value);
      await view.user.click(changeButton());
      sent += 1;
      await waitFor(() => expect(change.calls).toHaveLength(sent));
      expect(change.calls[sent - 1].body).toMatchObject({ newPassword: value });
      // 성공하면 폼이 비워진다 — 다음 값을 넣기 전에 기다린다
      await waitFor(() => expect(document.getElementById('current-password')).toHaveValue(''));
    }
    expect(change.calls).toHaveLength(2);
    expect(document.getElementById('new-password-error')).not.toBeInTheDocument();
  });

  /** 회귀 테스트 (WD-270): 서버 필드 errors 400 은 폼 상단이 아니라 해당 입력 아래에 표시한다 */
  it('서버 필드 검증 오류(errors.newPassword) → 새 비밀번호 아래에 표시된다 (WD-270)', async () => {
    const view = await renderProfile([
      http.put(`${API}/users/me/password`, () =>
        HttpResponse.json({ status: 400, error: 'Bad Request', message: 'Validation failed', errors: { newPassword: SIZE_72_MESSAGE } }, { status: 400 }),
      ),
    ]);
    await fillPasswords(view, 'OldPass123', 'NewPass456');
    await view.user.click(changeButton());
    await waitFor(() => expect(document.getElementById('new-password-error')).toHaveTextContent(SIZE_72_MESSAGE));
    expect(screen.queryByText('현재 비밀번호가 올바르지 않습니다.')).not.toBeInTheDocument();
  });
});

/** 저장 뒤 폼을 저장된 값으로 다시 채우므로, 요청이 도는 동안 친 글은 사라진다 — 그동안 그 폼의 칸을 잠근다 (WD-1856) */
describe('요청이 도는 동안 입력 잠금 (WD-1856)', () => {
  it('저장하는 동안 이름·이메일이 잠기고, 다시 읽기까지 끝나면 풀린다', async () => {
    const putGate = createGate();
    const getGate = createGate();
    let saved = false;
    let getAfterSave = 0;
    const view = await renderProfile([
      http.put(`${API}/users/me`, async () => {
        await putGate.promise;
        saved = true;
        return new HttpResponse(null, { status: 204 });
      }),
      // 저장 뒤 다시 읽기만 붙잡는다 — 새 이름을 돌려준다
      http.get(`${API}/users/me`, async () => {
        if (!saved) return HttpResponse.json(ME);
        getAfterSave += 1;
        await getGate.promise;
        return HttpResponse.json({ ...ME, name: '새 이름' });
      }),
    ]);
    await fill(view.user, input('profile-name'), '새 이름');
    await view.user.click(saveButton());

    await waitFor(() => expect(input('profile-name')).toHaveAttribute('readonly'));
    expect(input('profile-email')).toHaveAttribute('readonly');
    await view.user.type(input('profile-email'), 'x');
    expect(input('profile-email')).toHaveValue(ME.email);

    // 저장 요청은 끝났지만 다시 읽기가 아직이다 — 계속 잠겨 있다
    putGate.release();
    await waitFor(() => expect(getAfterSave).toBe(1));
    expect(input('profile-name')).toHaveAttribute('readonly');
    expect(input('profile-email')).toHaveAttribute('readonly');

    getGate.release();
    expect(await findToast('프로필이 업데이트되었습니다.')).toBeInTheDocument();
    await waitFor(() => expect(input('profile-name')).not.toHaveAttribute('readonly'));
    expect(input('profile-email')).not.toHaveAttribute('readonly');
    expect(unloadBlocked()).toBe(false);

    await fill(view.user, input('profile-name'), '또 고침');
    expect(input('profile-name')).toHaveValue('또 고침');
    expect(unloadBlocked()).toBe(true);
  });

  it('저장이 실패하면 칸이 풀리고 고친 이름이 남는다', async () => {
    const gate = createGate();
    const view = await renderProfile([
      http.put(`${API}/users/me`, async () => {
        await gate.promise;
        return errorResponse(500, '저장에 실패했습니다.');
      }),
    ]);
    await fill(view.user, input('profile-name'), '고치는 중');
    await view.user.click(saveButton());
    await waitFor(() => expect(input('profile-name')).toHaveAttribute('readonly'));
    expect(input('profile-email')).toHaveAttribute('readonly');

    gate.release();
    expect(await screen.findByText('저장에 실패했습니다.')).toBeInTheDocument();
    await waitFor(() => expect(input('profile-name')).not.toHaveAttribute('readonly'));
    expect(input('profile-email')).not.toHaveAttribute('readonly');
    expect(input('profile-name')).toHaveValue('고치는 중');
    expect(unloadBlocked()).toBe(true);
  });

  it('프로필을 저장하는 동안 비밀번호 칸에 쓴 글은 남고 이탈할 때 묻는다', async () => {
    const gate = createGate();
    const view = await renderProfile([
      http.put(`${API}/users/me`, async () => {
        await gate.promise;
        return new HttpResponse(null, { status: 204 });
      }),
    ]);
    await view.user.click(saveButton());
    await waitFor(() => expect(screen.getByRole('button', { name: '저장 중...' })).toBeInTheDocument());
    expect(input('new-password')).not.toHaveAttribute('readonly');
    await fill(view.user, input('new-password'), 'NewPass456!');

    gate.release();
    expect(await findToast('프로필이 업데이트되었습니다.')).toBeInTheDocument();
    expect(input('new-password')).toHaveValue('NewPass456!');
    expect(unloadBlocked()).toBe(true);
  });

  const passwordIds = ['current-password', 'new-password', 'confirm-password'];

  it('비밀번호를 바꾸는 동안 세 칸이 잠기고, 끝나면 비워지고 풀린다', async () => {
    const gate = createGate();
    const view = await renderProfile([
      http.put(`${API}/users/me/password`, async () => {
        await gate.promise;
        return new HttpResponse(null, { status: 204 });
      }),
    ]);
    await fillPasswords(view, 'OldPass123!', 'NewPass456!');
    await view.user.click(changeButton());

    await waitFor(() => expect(input('current-password')).toHaveAttribute('readonly'));
    for (const id of passwordIds) expect(input(id)).toHaveAttribute('readonly');
    await view.user.type(input('new-password'), 'x');
    expect(input('new-password')).toHaveValue('NewPass456!');

    gate.release();
    expect(await findToast('비밀번호가 변경되었습니다.')).toBeInTheDocument();
    await waitFor(() => expect(input('current-password')).not.toHaveAttribute('readonly'));
    for (const id of passwordIds) {
      expect(input(id)).toHaveValue('');
      expect(input(id)).not.toHaveAttribute('readonly');
    }
    expect(unloadBlocked()).toBe(false);
  });

  it('비밀번호 변경이 실패하면 칸이 풀리고 쓴 값이 남는다', async () => {
    const gate = createGate();
    const view = await renderProfile([
      http.put(`${API}/users/me/password`, async () => {
        await gate.promise;
        return errorResponse(500, '변경에 실패했습니다.');
      }),
    ]);
    await fillPasswords(view, 'OldPass123!', 'NewPass456!');
    await view.user.click(changeButton());
    await waitFor(() => expect(input('current-password')).toHaveAttribute('readonly'));

    gate.release();
    expect(await screen.findByText('변경에 실패했습니다.')).toBeInTheDocument();
    await waitFor(() => expect(input('current-password')).not.toHaveAttribute('readonly'));
    for (const id of passwordIds) expect(input(id)).not.toHaveAttribute('readonly');
    expect(input('new-password')).toHaveValue('NewPass456!');
    expect(unloadBlocked()).toBe(true);
  });

  it('비밀번호를 바꾸는 동안 이름 칸에 쓴 글은 남고 이탈할 때 묻는다', async () => {
    const gate = createGate();
    const view = await renderProfile([
      http.put(`${API}/users/me/password`, async () => {
        await gate.promise;
        return new HttpResponse(null, { status: 204 });
      }),
    ]);
    await fillPasswords(view, 'OldPass123!', 'NewPass456!');
    await view.user.click(changeButton());
    await waitFor(() => expect(screen.getByRole('button', { name: '변경 중...' })).toBeInTheDocument());
    expect(input('profile-name')).not.toHaveAttribute('readonly');
    await fill(view.user, input('profile-name'), '고치는 중');

    gate.release();
    expect(await findToast('비밀번호가 변경되었습니다.')).toBeInTheDocument();
    expect(input('profile-name')).toHaveValue('고치는 중');
    expect(unloadBlocked()).toBe(true);
  });

  /** 잠긴 칸에 초점이 가면 낭독기가 「읽기 전용」으로 읽는다 — 그 칸이 한 번이라도 잠겼는지 지켜본다 */
  function watchLock(id: string) {
    const locks: boolean[] = [];
    const observer = new MutationObserver(() => locks.push(input(id).readOnly));
    observer.observe(input(id), { attributes: true, attributeFilter: ['readonly'] });
    return { locks, stop: () => observer.disconnect() };
  }

  it('입력 검사에 걸려 요청을 보내지 않으면 칸을 잠그지 않는다', async () => {
    const view = await renderProfile();
    await view.user.clear(input('profile-name'));
    const name = watchLock('profile-name');
    const password = watchLock('current-password');

    await view.user.click(saveButton());
    await waitFor(() => expect(input('profile-name')).toHaveAttribute('aria-invalid', 'true'));
    await view.user.click(changeButton());
    await waitFor(() => expect(input('current-password')).toHaveAttribute('aria-invalid', 'true'));

    expect(name.locks).toEqual([]);
    expect(password.locks).toEqual([]);
    name.stop();
    password.stop();
  });

  /** 현재 비밀번호가 틀렸다는 응답을 문이 열릴 때까지 붙잡는다 */
  const wrongPassword = (gate: ReturnType<typeof createGate>) =>
    http.put(`${API}/users/me/password`, async () => {
      await gate.promise;
      return wrongPasswordResponse();
    });

  it('비밀번호를 바꾸는 동안 이름 칸에 쓰고 있으면 현재 비밀번호가 틀려도 초점을 빼앗지 않는다', async () => {
    const gate = createGate();
    const view = await renderProfile([wrongPassword(gate)]);
    await fillPasswords(view, 'OldPass123!', 'NewPass456!');
    await view.user.click(changeButton());
    await waitFor(() => expect(input('current-password')).toHaveAttribute('readonly'));
    await view.user.type(input('profile-name'), ' 고');

    gate.release();
    expect(await screen.findByText('현재 비밀번호가 올바르지 않습니다')).toBeInTheDocument();
    await waitFor(() => expect(input('current-password')).not.toHaveAttribute('readonly'));
    expect(input('profile-name')).toHaveFocus();
    await view.user.keyboard('침');
    expect(input('profile-name')).toHaveValue(`${ME.name} 고침`);
  });

  it('초점이 아무 데도 없으면 틀린 현재 비밀번호 칸으로 옮긴다', async () => {
    const gate = createGate();
    const view = await renderProfile([wrongPassword(gate)]);
    await fillPasswords(view, 'OldPass123!', 'NewPass456!');
    await view.user.click(changeButton());
    await waitFor(() => expect(input('current-password')).toHaveAttribute('readonly'));
    (document.activeElement as HTMLElement).blur();
    expect(document.body).toHaveFocus();

    gate.release();
    await waitFor(() => expect(input('current-password')).toHaveFocus());
  });
});

/** 저장과 상관없이 사용자 정보가 다시 조회돼도(워크스페이스 소유권 이전 등) 쓰던 글과 잠금을 지킨다 (WD-1856 리뷰 후속) */
describe('쓰는 동안 사용자 정보가 다시 조회됨 (WD-1856)', () => {
  /** 처음 뒤의 조회부터 later 를 돌려준다 */
  function laterUser(first: typeof ME, later: typeof ME) {
    let count = 0;
    return http.get(`${API}/users/me`, () => {
      count += 1;
      return HttpResponse.json(count === 1 ? first : later);
    });
  }
  const refreshOutside = (view: Awaited<ReturnType<typeof renderProfile>>) =>
    view.user.click(screen.getByRole('button', { name: '밖에서 다시 읽기' }));

  it('쓰던 이름은 남고 이탈할 때 묻는다', async () => {
    const view = await renderProfile([laterUser(ME, { ...ME, username: 'renamed@example.com' })]);
    await fill(view.user, input('profile-name'), '쓰는 중');
    await refreshOutside(view);
    await waitFor(() => expect(input('profile-username')).toHaveValue('renamed@example.com'));
    expect(input('profile-name')).toHaveValue('쓰는 중');
    expect(unloadBlocked()).toBe(true);
  });

  it('쓰던 칸만 두고 손대지 않은 칸은 새 값으로 바꿔, 저장할 때 옛 값으로 되돌리지 않는다', async () => {
    const save = captureRequests('put', '/users/me');
    const view = await renderProfile([save.handler, laterUser(ME, { ...ME, email: 'changed@example.com' })]);
    await fill(view.user, input('profile-name'), '쓰는 중');
    await refreshOutside(view);
    await waitFor(() => expect(input('profile-email')).toHaveValue('changed@example.com'));
    expect(input('profile-name')).toHaveValue('쓰는 중');

    await view.user.click(saveButton());
    await waitFor(() => expect(save.calls).toHaveLength(1));
    expect(save.calls[0].body).toEqual({ name: '쓰는 중', email: 'changed@example.com' });
  });

  it('로그인 계정과 같은 이메일을 일부러 다시 입력했으면 다시 조회된 뒤에도 보낸다', async () => {
    const noEmail = { ...ME, email: null };
    const save = captureRequests('put', '/users/me');
    const view = await renderProfile([save.handler, laterUser(noEmail, { ...noEmail, name: '밖에서 바뀐 이름' })], noEmail);
    await fill(view.user, input('profile-email'), ME.username);
    await refreshOutside(view);
    await waitFor(() => expect(input('profile-name')).toHaveValue('밖에서 바뀐 이름'));

    await view.user.click(saveButton());
    await waitFor(() => expect(save.calls).toHaveLength(1));
    expect(save.calls[0].body).toEqual({ name: '밖에서 바뀐 이름', email: ME.username });
  });

  it('고친 것이 없으면 새 사용자 정보로 맞춘다', async () => {
    const view = await renderProfile([laterUser(ME, { ...ME, name: '밖에서 바뀐 이름' })]);
    await refreshOutside(view);
    await waitFor(() => expect(input('profile-name')).toHaveValue('밖에서 바뀐 이름'));
    expect(unloadBlocked()).toBe(false);
  });

  it('저장된 이메일이 없던 사용자가 쓰던 이메일도 저장된다', async () => {
    const noEmail = { ...ME, email: null };
    const put = captureRequests('put', '/users/me');
    const view = await renderProfile([put.handler, laterUser(noEmail, { ...noEmail, username: 'renamed@example.com' })], noEmail);
    await fill(view.user, input('profile-email'), 'typed@example.com');
    await refreshOutside(view);
    await waitFor(() => expect(input('profile-username')).toHaveValue('renamed@example.com'));

    await view.user.click(saveButton());
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(put.calls[0].body).toEqual({ name: ME.name, email: 'typed@example.com' });
  });

  it('저장하는 동안이면 칸이 잠긴 채 쓴 글이 남고, 저장이 끝나면 저장된 값으로 맞춘다', async () => {
    const gate = createGate();
    let saved = false;
    let count = 0;
    const view = await renderProfile([
      http.put(`${API}/users/me`, async () => {
        await gate.promise;
        saved = true;
        return new HttpResponse(null, { status: 204 });
      }),
      http.get(`${API}/users/me`, () => {
        count += 1;
        if (saved) return HttpResponse.json({ ...ME, name: '서버가 다듬은 이름' });
        return HttpResponse.json(count === 1 ? ME : { ...ME, username: 'renamed@example.com' });
      }),
    ]);
    await fill(view.user, input('profile-name'), '새 이름');
    await view.user.click(saveButton());
    await waitFor(() => expect(input('profile-name')).toHaveAttribute('readonly'));
    await refreshOutside(view);
    await waitFor(() => expect(input('profile-username')).toHaveValue('renamed@example.com'));
    expect(input('profile-name')).toHaveAttribute('readonly');
    expect(input('profile-name')).toHaveValue('새 이름');

    gate.release();
    expect(await findToast('프로필이 업데이트되었습니다.')).toBeInTheDocument();
    await waitFor(() => expect(input('profile-name')).toHaveValue('서버가 다듬은 이름'));
    expect(input('profile-name')).not.toHaveAttribute('readonly');
    expect(unloadBlocked()).toBe(false);
  });
});
