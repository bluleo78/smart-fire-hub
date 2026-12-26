/**
 * 멤버 추가 대화상자 시험 (WD-1434) — E2E member-add 의 입력 → POST /users payload → 결과 화면/토스트/인라인 오류와
 * 이메일 존재 확인(WD-751·WD-771·WD-779)·위임 관리자 역할 잠금(WD-291)을 happy-dom + MSW 로 옮긴 것.
 * 대표 정상 흐름의 실제 클립보드(@wiring·@platform)·Esc 뒤 트리거 초점 복원(@input)·좁은 화면 알림 위치(@layout)는 E2E 에 남는다.
 * 대화상자는 사용자 목록 화면의 「멤버 추가」 버튼으로 열기 때문에 목록을 올린 채 시험한다.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/test/renderScreen';
import type { MemberLookupResponse } from '@/types/user';

import { createRole, createUser } from '../../../e2e/factories/auth.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { createGate, permissionsHandler } from './adminShared.test-helpers';
import { ADMIN_AUTH, API, errorResponse, settle, UserScreens, usersListHandler } from './userTest.test-helpers';

const ROLES = [
  createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true }),
  createRole({ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true }),
];
const LOOKUP_PATH = `${API}/users/member-lookup`;
const LOOKUP_NEW: MemberLookupResponse = { status: 'NEW', userId: null, name: null };
const EXISTING: MemberLookupResponse = { status: 'EXISTING', userId: null, name: '김지수' };
/** 임시 비밀번호 정책 — 12자, 소문자·대문자·숫자 포함 */
const PASSWORD_POLICY = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{12}$/;
const EXISTING_NOTICE = '이미 가입된 계정입니다 — 이 워크스페이스에 추가합니다';
const MEMBER_NOTICE = '이미 이 워크스페이스의 멤버입니다';

/** 본문 JSON 을 쌓는 POST 핸들러 — responder 가 n 번째 요청에 줄 응답을 정한다 */
function capturePost<T = Record<string, unknown>>(
  path: string,
  responder: (n: number, body: T) => Response | Promise<Response>,
) {
  const requests: T[] = [];
  const handler = http.post(`${API}${path}`, async ({ request }) => {
    const body = (await request.json()) as T;
    requests.push(body);
    return responder(requests.length, body);
  });
  return { requests, handler };
}

/** POST /users 가 내려줄 응답 */
const created = (userId = 9) => () => HttpResponse.json({ userId, created: true }, { status: 201 });
const lookup = (result: MemberLookupResponse) => http.post(LOOKUP_PATH, () => HttpResponse.json(result));

/** 코드가 있는 409 응답 본문 */
const conflict = (code: string, message: string, extra: Record<string, unknown> = {}) =>
  errorResponse(409, { status: 409, error: 'Conflict', message, code, ...extra });

/**
 * 사용자 목록을 열고 「멤버 추가」 대화상자를 연다.
 * 기본: ADMIN 호출자·관리 권한·역할 USER/ADMIN·이메일 확인 = 새 계정. opts.handlers 가 앞에 놓여 기본을 덮는다.
 */
/**
 * @param opts.doubleClick 대기 없이 트리거를 연달아 두 번 누른다(WD-1595) — 열기 전환이 끝나기 전의 두 번째 클릭을 재현한다.
 */
async function openAddMember(
  opts: { handlers?: RequestHandler[]; auth?: typeof ADMIN_AUTH; permissions?: string[]; doubleClick?: boolean } = {},
) {
  const view = renderScreen(<UserScreens />, {
    path: '/admin/users',
    auth: opts.auth ?? ADMIN_AUTH,
    handlers: [
      ...(opts.handlers ?? []),
      usersListHandler(() =>
        createPageResponse([
          createUser({ id: 1, name: '양동희', username: 'owner@acme.io', email: 'owner@acme.io', membershipRole: 'OWNER' }),
          createUser({ id: 3, name: '박민호', username: 'minho@acme.io', email: 'minho@acme.io', isActive: false }),
        ]),
      ),
      http.get(`${API}/roles`, () => HttpResponse.json(ROLES)),
      http.post(LOOKUP_PATH, () => HttpResponse.json(LOOKUP_NEW)),
      permissionsHandler(opts.permissions),
    ],
  });
  const trigger = await screen.findByRole('button', { name: '멤버 추가' });
  if (opts.doubleClick) {
    act(() => {
      fireEvent.click(trigger);
      fireEvent.click(trigger);
    });
  } else {
    await view.user.click(trigger);
  }
  const dialog = await screen.findByRole('dialog', { name: '멤버 추가' });
  const q = within(dialog);
  return {
    ...view,
    dialog,
    q,
    email: () => q.getByLabelText(/^이메일/) as HTMLInputElement,
    name: () => q.getByLabelText(/^이름/) as HTMLInputElement,
    password: () => q.getByLabelText(/^임시 비밀번호/) as HTMLInputElement,
    /** 입력 칸을 벗어난다(blur) — 이메일 확인·형식 검증이 이때 돈다 */
    blur: (el: HTMLElement) => act(() => el.blur()),
    submit: () => q.getByRole('button', { name: '추가' }),
    /** 칸 오류 문구 — 이메일 칸 아래 */
    emailError: () => dialog.querySelector('#member-email-error'),
  };
}

/** 안내 배너(role=status) 중 문구가 든 것 */
const statusWith = (root: HTMLElement, text: string) =>
  within(root).queryAllByRole('status').filter((el) => el.textContent?.includes(text));

describe('멤버 추가 — 입력과 전송', () => {
  it('새 계정: 입력값이 그대로 전송되고 임시 비밀번호를 1회 보여 주며, 다시 열면 빈 폼에 새 비밀번호다', async () => {
    const post = capturePost('/users', created());
    const v = await openAddMember({ handlers: [post.handler] });

    await v.user.type(v.email(), 'newbie@acme.io');
    await v.user.type(v.name(), '뉴비');
    // WD-908: 감싼 div 때문에 FormField 가 못 찾으니 화면이 직접 필수를 알린다
    expect(v.password()).toHaveAttribute('aria-required', 'true');
    const password = v.password().value;
    expect(password).toMatch(PASSWORD_POLICY); // 열 때 자동 생성
    await v.user.click(v.q.getByRole('checkbox', { name: /ADMIN/ }));
    await v.user.click(v.submit());

    // 결과 화면에서는 다이얼로그 제목이 바뀌므로 이름 없는 dialog 로 다시 잡는다
    const result = within(await screen.findByRole('dialog'));
    expect(await result.findByRole('heading', { name: '계정을 만들었습니다' })).toBeInTheDocument();
    expect(post.requests).toEqual([{ email: 'newbie@acme.io', name: '뉴비', temporaryPassword: password, roleIds: [2] }]);
    expect(result.getByText('이 화면을 닫으면 비밀번호를 다시 볼 수 없습니다')).toBeInTheDocument();
    expect(result.getByText('직접 전달하세요. 첫 로그인 시 변경해야 합니다', { exact: true })).toBeInTheDocument();
    expect(result.getByText('newbie@acme.io')).toBeInTheDocument();
    expect(result.getByText(password)).toBeInTheDocument();
    // 결과 화면으로 바뀌면 포커스가 「함께 복사」 버튼으로 옮겨진다(제출 버튼이 사라져 포커스 유실 방지)
    const copyAll = result.getByRole('button', { name: '아이디·비밀번호 함께 복사' });
    // 참고: happy-dom 이라 setFocus 호출(프로그램 초점)만 확인한다 — 제출 버튼이 사라지며 실제 브라우저에서 초점이 body 로 떨어지지 않는지는 E2E(member-add.spec.ts @input)가 맡는다.
    await waitFor(() => expect(copyAll).toHaveFocus());

    await v.user.click(copyAll);
    expect(await screen.findByText('클립보드에 복사되었습니다')).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe(`아이디: newbie@acme.io\n임시 비밀번호: ${password}`);

    await v.user.click(result.getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // 다시 열면 결과 화면이 아니라 빈 폼 + 새 임시 비밀번호 — 이전 비밀번호는 다시 보이지 않는다
    await v.user.click(screen.getByRole('button', { name: '멤버 추가' }));
    const reopened = within(await screen.findByRole('dialog', { name: '멤버 추가' }));
    expect(reopened.getByLabelText(/^이메일/)).toHaveValue('');
    expect(reopened.getByLabelText(/^임시 비밀번호/)).not.toHaveValue(password);
    expect(screen.queryByText(password)).not.toBeInTheDocument();
  });

  it('기존 계정(created:false)이면 토스트로 알리고 다이얼로그를 닫는다', async () => {
    const post = capturePost('/users', () => HttpResponse.json({ userId: 5, created: false }, { status: 201 }));
    const v = await openAddMember({ handlers: [post.handler] });

    await v.user.type(v.email(), 'jisu@other.io');
    await v.user.type(v.name(), '김지수');
    await v.user.click(v.submit());

    expect(await screen.findByText('이미 가입된 계정을 이 워크스페이스에 추가했습니다. 기존 비밀번호로 로그인합니다', { exact: true })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('자동 생성: 누를 때마다 정책을 만족하는 새 값이 나온다', async () => {
    const v = await openAddMember();
    const seen = new Set<string>();
    for (let i = 0; i < 5; i++) {
      await v.user.click(v.q.getByRole('button', { name: '자동 생성' }));
      const value = v.password().value;
      expect(value).toMatch(PASSWORD_POLICY);
      seen.add(value);
    }
    expect(seen.size).toBe(5);
  });

  it('복사 버튼: 입력란의 임시 비밀번호를 클립보드에 복사하고 알린다', async () => {
    const v = await openAddMember();
    const value = v.password().value;
    await v.user.click(v.q.getByRole('button', { name: '비밀번호 복사' }));
    expect(await screen.findByText('클립보드에 복사되었습니다')).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe(value);
  });

  it('USER 는 기본 역할로 고정(체크·해제 불가)되고 선택 역할만 전송된다', async () => {
    const post = capturePost('/users', created());
    const v = await openAddMember({ handlers: [post.handler] });

    const userBox = v.q.getByRole('checkbox', { name: /USER/ });
    // 구분 기호(·)는 aria-hidden — 이름이 "USER기본 역할" 로 붙지 않고 띄어 읽혀야 한다
    expect(userBox).toHaveAccessibleName('USER 기본 역할');
    expect(userBox).toBeChecked();
    expect(userBox).toBeDisabled();
    expect(v.q.getByText('기본 역할', { exact: true })).toBeInTheDocument();
    expect(v.q.getByText('USER 는 워크스페이스 기본 역할로 항상 부여됩니다. 선택한 역할은 여기에 추가됩니다.')).toBeInTheDocument();
    await v.user.click(userBox); // 비활성이라 상태가 바뀌면 안 된다
    expect(userBox).toBeChecked();
    await v.user.type(v.email(), 'n@acme.io');
    await v.user.type(v.name(), 'N');
    await v.user.click(v.q.getByRole('checkbox', { name: /ADMIN/ }));
    await v.user.click(v.submit());

    // USER 는 서버가 붙인다 — 전송 목록에는 선택 역할만
    await waitFor(() => expect(post.requests).toHaveLength(1));
    expect(post.requests[0]).toMatchObject({ roleIds: [2] });
  });

  it('role:assign 이 없으면 다른 역할은 고를 수 없고 roleIds 는 빈 배열이다', async () => {
    // role:read 는 준다 — 역할 목록은 보이되 고를 수만 없는 경우(role:read 도 없으면 목록을 읽지 않는다, WD-121)
    const post = capturePost('/users', created());
    const v = await openAddMember({ handlers: [post.handler], permissions: ['user:read', 'user:write', 'role:read'] });

    expect(v.q.getByRole('checkbox', { name: /ADMIN/ })).toBeDisabled();
    expect(v.q.getByText('역할 지정 권한이 없어 USER 역할로만 추가됩니다')).toBeInTheDocument();
    await v.user.type(v.email(), 'n@acme.io');
    await v.user.type(v.name(), 'N');
    await v.user.click(v.submit());
    await waitFor(() => expect(post.requests).toHaveLength(1));
    expect(post.requests[0]).toMatchObject({ roleIds: [] });
  });

  it('user:write 가 없으면 「멤버 추가」 버튼이 없다', async () => {
    // 권한 응답이 늦게 오면 「없음」 단언이 거짓 통과하므로, 권한 조회가 실제로 끝났음을 확인한 뒤 판정한다
    let hits = 0;
    const countedPermissions = http.get(`${API}/auth/me/permissions`, () => {
      hits += 1;
      return HttpResponse.json(['user:read']);
    });
    const { queryClient } = renderScreen(<UserScreens />, {
      path: '/admin/users',
      auth: ADMIN_AUTH,
      handlers: [usersListHandler(() => createPageResponse([createUser({ id: 1, name: '양동희', username: 'owner@acme.io' })])), countedPermissions],
    });
    expect(await screen.findByRole('heading', { level: 1, name: '사용자 관리' })).toBeInTheDocument();
    expect(await screen.findByRole('row', { name: /양동희/ })).toBeInTheDocument(); // 목록 로드 완료 후 판정
    await waitFor(() => expect(hits).toBe(1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await settle(50); // 권한 응답 처리 뒤 리렌더를 흘려보낸다
    expect(screen.queryByRole('button', { name: '멤버 추가' })).not.toBeInTheDocument();
  });

  it('user:write 가 있으면 같은 준비 뒤 「멤버 추가」 버튼이 보인다(대조군)', async () => {
    renderScreen(<UserScreens />, {
      path: '/admin/users',
      auth: ADMIN_AUTH,
      handlers: [usersListHandler(() => createPageResponse([createUser({ id: 1, name: '양동희', username: 'owner@acme.io' })])), permissionsHandler(['user:read', 'user:write'])],
    });
    expect(await screen.findByRole('heading', { level: 1, name: '사용자 관리' })).toBeInTheDocument();
    expect(await screen.findByRole('row', { name: /양동희/ })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: '멤버 추가' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '멤버 추가' })).toHaveLength(1);
  });
});

describe('멤버 추가 — 검증과 서버 오류', () => {
  it('검증: 필수·형식·비밀번호 정책 오류 문구가 칸에 붙는다', async () => {
    const v = await openAddMember();
    await v.user.clear(v.password());
    await v.user.type(v.password(), 'weak');
    await v.user.click(v.submit());

    expect(await v.q.findByText('이메일은 필수입니다')).toBeInTheDocument();
    expect(v.q.getByText('이름은 필수입니다')).toBeInTheDocument();
    expect(v.q.getByText('비밀번호는 8자 이상이어야 합니다')).toBeInTheDocument();
    expect(v.email()).toHaveAttribute('aria-invalid', 'true');
    await v.user.type(v.email(), 'not-an-email');
    await v.user.click(v.name());
    expect(await v.q.findByText('올바른 이메일 형식이 아닙니다')).toBeInTheDocument();
  });

  // WD-142: 열자마자(이메일에 포커스) 역할 체크박스를 누르면, 이메일 blur 검증 오류 문구가 생기며 내용이 밀려 클릭이 체크박스를 비껴갔다.
  // 밀림 자체(@layout)는 재지 못하지만 원인인 「제출 전 빈 칸 오류 문구」가 생기지 않음과 blur 검증 규칙은 여기서 본다.
  it('열자마자 누른 역할 체크박스가 체크되고, 제출 전에는 빈 칸 오류 문구가 생기지 않는다 (WD-142)', async () => {
    const v = await openAddMember();
    // 참고: 열릴 때 이메일 칸 초점도 프로그램 초점만 확인한다(실제 브라우저 초점은 member-add.spec.ts 「Esc」 @input 테스트가 본다).
    await waitFor(() => expect(v.email()).toHaveFocus());
    const admin = v.q.getByRole('checkbox', { name: /ADMIN/ });
    await v.user.click(admin);
    expect(admin).toBeChecked();
    expect(v.q.queryByText('이메일은 필수입니다')).not.toBeInTheDocument();
    // 값을 넣은 칸은 제출 전에도 벗어날 때 검사한다(디자인 시스템 09 §E blur 검증 유지)
    await v.user.type(v.email(), 'not-an-email');
    await v.user.click(v.name());
    expect(await v.q.findByText('올바른 이메일 형식이 아닙니다')).toBeInTheDocument();
    // 오류가 뜬 칸을 비우고 벗어나면 낡은 형식 오류 대신 「필수」로 바뀐다
    await v.user.clear(v.email());
    await v.user.click(v.name());
    expect(await v.q.findByText('이메일은 필수입니다')).toBeInTheDocument();
    expect(v.q.queryByText('올바른 이메일 형식이 아닙니다')).not.toBeInTheDocument();
    // 빈 이름 칸을 벗어나도 「필수」는 제출 때만 알린다
    await v.user.click(v.password());
    await settle(50);
    expect(v.q.queryByText('이름은 필수입니다')).not.toBeInTheDocument();
    await v.user.click(v.submit());
    expect(await v.q.findByText('이름은 필수입니다')).toBeInTheDocument();
  });

  it('이미 멤버(409 MEMBER_ALREADY_EXISTS): 배너를 보이고 칸 오류는 두지 않으며 이메일 칸으로 초점을 옮긴다', async () => {
    const post = capturePost('/users', () => conflict('MEMBER_ALREADY_EXISTS', MEMBER_NOTICE));
    const v = await openAddMember({ handlers: [post.handler] });
    await v.user.type(v.email(), 'jisu@acme.io');
    await v.user.type(v.name(), '김지수');
    await v.user.click(v.submit());

    // 409 뒤 판정이 MEMBER 로 바뀌어 이미 멤버 배너가 보인다(WD-771). 같은 문구를 칸 오류로 한 번 더 보이지 않는다
    await waitFor(() => expect(statusWith(v.dialog, MEMBER_NOTICE)).toHaveLength(1));
    expect(v.emailError()).toBeNull();
    // 참고: happy-dom 이라 setFocus 호출(프로그램 초점)만 확인한다 — 버튼이 잠기며 실제 브라우저에서 초점이 body 로 떨어지지 않는지는 E2E(member-add.spec.ts @input)가 맡는다.
    expect(v.email()).toHaveFocus();
  });

  it('정지 멤버(409 MEMBER_SUSPENDED): 상세 재활성 링크가 이메일 오류 문구 안에 있고, 이메일을 고치면 링크가 사라진다', async () => {
    const post = capturePost('/users', () =>
      conflict('MEMBER_SUSPENDED', '이미 이 워크스페이스의 멤버입니다(정지됨). 상세에서 재활성화하세요', { errors: { userId: '3' } }),
    );
    const v = await openAddMember({ handlers: [post.handler] });
    await v.user.type(v.email(), 'minho@acme.io');
    await v.user.type(v.name(), '박민호');
    await v.user.click(v.submit());

    expect(await v.q.findByText('이미 이 워크스페이스의 멤버입니다(정지됨)', { exact: false })).toBeInTheDocument();
    const link = v.q.getByRole('link', { name: '상세에서 재활성화 →' });
    expect(link).toHaveAttribute('href', '/admin/users/3');
    // 링크는 이메일 오류 문구 안(같은 줄)에 있고, 그 문구가 이메일 입력의 설명으로 연결된다
    expect(v.emailError()).toHaveTextContent('상세에서 재활성화 →');
    expect(v.email()).toHaveAttribute('aria-describedby', 'member-email-error');
    expect(v.email()).toHaveAccessibleDescription(/이미 이 워크스페이스의 멤버입니다\(정지됨\).*상세에서 재활성화/);
    // 이메일을 고치면 링크는 사라진다(다른 사람에 대한 링크가 남지 않게)
    await v.user.clear(v.email());
    await v.user.type(v.email(), 'other@acme.io');
    expect(v.q.queryByRole('link', { name: '상세에서 재활성화 →' })).not.toBeInTheDocument();
  });

  it('잘못된 역할(400 INVALID_ROLE): 폼 상단 오류로 보인다', async () => {
    const post = capturePost('/users', () =>
      errorResponse(400, { status: 400, error: 'Bad Request', message: '이 워크스페이스에 없는 역할이 포함되어 있습니다', code: 'INVALID_ROLE' }),
    );
    const v = await openAddMember({ handlers: [post.handler] });
    await v.user.type(v.email(), 'n@acme.io');
    await v.user.type(v.name(), 'N');
    await v.user.click(v.submit());
    expect(await v.q.findByRole('alert')).toHaveTextContent(/^이 워크스페이스에 없는 역할이 포함되어 있습니다$/);
  });
});

describe('멤버 추가 — 위임 관리자 역할 잠금과 제출 실패 문구 (WD-291)', () => {
  const SCOPE_MESSAGE = '자신에게 없는 권한·등급을 가진 역할은 부여하거나 회수할 수 없습니다';
  const ADMIN_MESSAGE = '시스템 ADMIN 역할은 ADMIN 만 부여하거나 회수할 수 있습니다';
  const DELEGATE_ROLES = [
    createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true }),
    createRole({ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true }),
    createRole({ id: 3, name: 'EDITOR', description: '편집자', isSystem: false }),
    createRole({ id: 4, name: 'QA267_TOP', description: '기밀 열람', isSystem: false }),
  ];
  const GRANT_BLOCKED = [
    { roleId: 2, code: 'SYSTEM_ADMIN_ROLE_ADMIN_ONLY', message: ADMIN_MESSAGE },
    { roleId: 4, code: 'ROLE_GRANT_BEYOND_SCOPE', message: SCOPE_MESSAGE },
  ];
  /** 기본 사용자는 USER(비 ADMIN) — 멤버 관리만 위임받은 사람 */
  const delegate = (handlers: RequestHandler[]) =>
    openAddMember({
      auth: {},
      permissions: ['user:read', 'user:write', 'role:read', 'role:assign'],
      handlers: [http.get(`${API}/roles`, () => HttpResponse.json(DELEGATE_ROLES)), ...handlers],
    });

  it('서버가 부여 불가로 준 역할은 잠기고 까닭이 보이며, 범위 안 역할만 전송된다', async () => {
    let blockedCalls = 0;
    const post = capturePost('/users', created());
    const v = await delegate([
      http.get(`${API}/roles/grant-blocked`, () => {
        blockedCalls += 1;
        return HttpResponse.json(GRANT_BLOCKED);
      }),
      post.handler,
    ]);

    const top = await v.q.findByRole('checkbox', { name: /QA267_TOP/ });
    await waitFor(() => expect(top).toBeDisabled());
    expect(top).toHaveAccessibleDescription(SCOPE_MESSAGE);
    expect(v.q.getByRole('checkbox', { name: /ADMIN/ })).toHaveAccessibleDescription(ADMIN_MESSAGE);
    const editor = v.q.getByRole('checkbox', { name: /EDITOR/ });
    expect(editor).toBeEnabled();
    expect(blockedCalls).toBe(1);

    await v.user.type(v.email(), 'qa267d4@example.com');
    await v.user.type(v.name(), '위임 대상');
    await v.user.click(editor);
    await v.user.click(v.submit());
    await waitFor(() => expect(post.requests).toHaveLength(1));
    expect(post.requests[0]).toMatchObject({ roleIds: [3] });
  });

  it('목록이 늦게 와 이미 체크한 역할이 잠기면 체크가 풀리고 전송에서도 빠진다', async () => {
    const gate = createGate();
    const post = capturePost('/users', created());
    const v = await delegate([
      http.get(`${API}/roles/grant-blocked`, async () => {
        await gate.promise;
        return HttpResponse.json(GRANT_BLOCKED);
      }),
      post.handler,
    ]);

    const top = await v.q.findByRole('checkbox', { name: /QA267_TOP/ });
    await v.user.click(top);
    await v.user.click(v.q.getByRole('checkbox', { name: /EDITOR/ }));
    gate.release();
    await waitFor(() => expect(top).toBeDisabled());
    expect(top).not.toBeChecked();

    await v.user.type(v.email(), 'late@example.com');
    await v.user.type(v.name(), '늦게');
    await v.user.click(v.submit());
    await waitFor(() => expect(post.requests).toHaveLength(1));
    expect(post.requests[0]).toMatchObject({ roleIds: [3] });
  });

  it('부여 불가 목록을 읽지 못하면 잠그지 않는다(ADMIN 잠금만 유지 — 나머지는 서버가 추가 때 막는다)', async () => {
    const v = await delegate([http.get(`${API}/roles/grant-blocked`, () => errorResponse(500, { message: '서버 오류' }))]);

    expect(await v.q.findByText('부여할 수 있는 역할 범위를 확인하지 못했습니다. 범위 밖 역할은 추가할 때 거부될 수 있습니다')).toBeInTheDocument();
    expect(v.q.getByRole('checkbox', { name: /EDITOR/ })).toBeEnabled();
    expect(v.q.getByRole('checkbox', { name: /QA267_TOP/ })).toBeEnabled();
    expect(v.q.getByRole('checkbox', { name: /ADMIN/ })).toBeDisabled();
  });

  it('잠긴 역할이 없는데 서버가 추가를 403 으로 거부하면 버튼 위 알림에 서버 문구를 보인다', async () => {
    // 보이는 위치·뷰포트 안 여부(@layout)는 E2E 에 남고, 여기서는 문구가 폼 알림(role=alert)로 오는지 본다
    const post = capturePost('/users', () =>
      errorResponse(403, { status: 403, error: 'Forbidden', message: SCOPE_MESSAGE, code: 'ROLE_GRANT_BEYOND_SCOPE' }),
    );
    const v = await delegate([http.get(`${API}/roles/grant-blocked`, () => HttpResponse.json([])), post.handler]);

    await v.user.type(v.email(), 'qa267d4@example.com');
    await v.user.type(v.name(), '위임 대상');
    await v.user.click(v.submit());
    expect(await v.q.findByRole('alert')).toHaveTextContent(new RegExp(`^${SCOPE_MESSAGE}$`));
  });
});

describe('멤버 추가 — 이메일 존재 확인 (WD-751)', () => {
  it('새 계정: 이메일 확인 뒤 이름·임시 비밀번호를 받아 추가한다(확인 요청은 본문으로, URL 에 이메일이 없다)', async () => {
    const lookups: { email: string }[] = [];
    let lookupSearch = 'unset';
    const post = capturePost('/users', created());
    const v = await openAddMember({
      handlers: [
        http.post(LOOKUP_PATH, async ({ request }) => {
          lookups.push((await request.json()) as { email: string });
          lookupSearch = new URL(request.url).search;
          return HttpResponse.json(LOOKUP_NEW);
        }),
        post.handler,
      ],
    });

    await v.user.type(v.email(), 'newbie@acme.io');
    v.blur(v.email());
    await waitFor(() => expect(lookups).toEqual([{ email: 'newbie@acme.io' }]));
    // 이메일은 URL(쿼리)에 실리지 않는다 — 접근 로그에 개인정보가 남지 않게
    expect(lookupSearch).toBe('');

    expect(v.name()).toBeInTheDocument();
    expect(v.password()).toBeInTheDocument();
    expect(v.q.queryByText(EXISTING_NOTICE)).not.toBeInTheDocument();
    await v.user.type(v.name(), '뉴비');
    const password = v.password().value;
    await v.user.click(v.submit());

    await waitFor(() => expect(post.requests).toHaveLength(1));
    expect(post.requests[0]).toEqual({ email: 'newbie@acme.io', name: '뉴비', temporaryPassword: password, roleIds: [] });
    expect(await within(await screen.findByRole('dialog')).findByRole('heading', { name: '계정을 만들었습니다' })).toBeInTheDocument();
  });

  it('기존 계정: 안내와 계정 이름을 보이고 이름·비밀번호 칸 없이 「기존 계정 추가」로 붙인다(먼저 쓴 이름은 요청에 섞이지 않는다)', async () => {
    const post = capturePost('/users', () => HttpResponse.json({ userId: 5, created: false }, { status: 201 }));
    const v = await openAddMember({ handlers: [lookup(EXISTING), post.handler] });

    // 확인 전에 이름을 먼저 써 두어도(새 계정이라 생각하고) 기존 계정으로 판정되면 요청에 섞이지 않아야 한다
    await v.user.type(v.name(), '먼저 쓴 이름');
    await v.user.type(v.email(), 'Jisu@Other.io');
    v.blur(v.email());

    expect(await v.q.findByText(EXISTING_NOTICE)).toBeInTheDocument();
    expect(v.q.getByText('김지수', { exact: true })).toBeInTheDocument();
    expect(v.q.queryByLabelText(/^이름/)).not.toBeInTheDocument();
    expect(v.q.queryByLabelText(/^임시 비밀번호/)).not.toBeInTheDocument();
    expect(v.q.queryByRole('button', { name: '추가' })).not.toBeInTheDocument();
    await v.user.click(v.q.getByRole('checkbox', { name: /ADMIN/ })); // 역할 선택은 그대로
    await v.user.click(v.q.getByRole('button', { name: '기존 계정 추가' }));

    await waitFor(() => expect(post.requests).toHaveLength(1));
    expect(post.requests[0]).toEqual({ email: 'Jisu@Other.io', roleIds: [2] });
    expect(await screen.findByText('이미 가입된 계정을 이 워크스페이스에 추가했습니다. 기존 비밀번호로 로그인합니다', { exact: true })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('이미 멤버: 안내를 보이고 제출 버튼을 잠그며 이메일 칸 Enter 로도 제출되지 않는다', async () => {
    const post = capturePost('/users', created(7));
    const v = await openAddMember({ handlers: [lookup({ status: 'MEMBER', userId: 7, name: '이미' }), post.handler] });

    await v.user.type(v.email(), 'member@acme.io');
    v.blur(v.email());

    expect(await v.q.findByText(MEMBER_NOTICE, { exact: true })).toBeInTheDocument();
    expect(v.q.queryByLabelText(/^이름/)).not.toBeInTheDocument();
    expect(v.q.queryByLabelText(/^임시 비밀번호/)).not.toBeInTheDocument();
    expect(v.submit()).toBeDisabled();
    // 이메일 칸에서 Enter 를 눌러도 제출되지 않는다
    v.email().focus();
    await v.user.keyboard('{Enter}');
    await settle(100);
    expect(v.q.getByText(MEMBER_NOTICE, { exact: true })).toBeInTheDocument();
    expect(post.requests).toHaveLength(0);
  });

  it('정지 멤버: 안내와 상세 링크를 보이고 제출 버튼을 잠근다', async () => {
    const v = await openAddMember({ handlers: [lookup({ status: 'SUSPENDED', userId: 3, name: '박민호' })] });

    await v.user.type(v.email(), 'minho@acme.io');
    v.blur(v.email());

    expect(await v.q.findByText('이미 이 워크스페이스의 멤버입니다(정지됨)', { exact: false })).toBeInTheDocument();
    expect(v.q.getByRole('link', { name: '상세에서 재활성화 →' })).toHaveAttribute('href', '/admin/users/3');
    expect(v.submit()).toBeDisabled();
    expect(v.q.queryByLabelText(/^이름/)).not.toBeInTheDocument();
  });

  it('이메일을 고치면 확인 결과가 사라지고 처음 상태(이름·비밀번호 칸, 「추가」)로 돌아간다', async () => {
    const v = await openAddMember({ handlers: [lookup(EXISTING)] });

    await v.user.type(v.email(), 'jisu@other.io');
    v.blur(v.email());
    expect(await v.q.findByRole('button', { name: '기존 계정 추가' })).toBeInTheDocument();

    await v.user.type(v.email(), '2');
    await waitFor(() => expect(v.q.queryByText(EXISTING_NOTICE)).not.toBeInTheDocument());
    expect(v.name()).toBeInTheDocument();
    expect(v.password()).toBeInTheDocument();
    expect(v.submit()).toBeEnabled();
    expect(v.q.queryByRole('button', { name: '기존 계정 추가' })).not.toBeInTheDocument();
  });

  it('확인 없이 제출하면 먼저 확인하고, 기존 계정이면 화면만 바꾼 채 멈춘다', async () => {
    const lookups: unknown[] = [];
    const post = capturePost('/users', () => HttpResponse.json({ userId: 5, created: false }, { status: 201 }));
    const v = await openAddMember({
      handlers: [
        http.post(LOOKUP_PATH, async ({ request }) => {
          lookups.push(await request.json());
          return HttpResponse.json(EXISTING);
        }),
        post.handler,
      ],
    });

    await v.user.type(v.email(), 'jisu@other.io');
    // 칸을 벗어나지 않고 Enter — blur 확인이 없던 상태의 제출
    await v.user.keyboard('{Enter}');

    expect(await v.q.findByRole('button', { name: '기존 계정 추가' })).toBeInTheDocument();
    expect(lookups).toHaveLength(1);
    await settle(100);
    expect(post.requests).toHaveLength(0); // 사용자가 바뀐 화면을 보고 다시 누른다

    await v.user.click(v.q.getByRole('button', { name: '기존 계정 추가' }));
    await waitFor(() => expect(post.requests).toHaveLength(1));
    expect(post.requests[0]).toEqual({ email: 'jisu@other.io', roleIds: [] });
  });

  it('확인이 실패하면 모든 칸을 받고 그대로 추가한다', async () => {
    const post = capturePost('/users', created());
    const v = await openAddMember({
      handlers: [http.post(LOOKUP_PATH, () => errorResponse(500, { message: '서버 오류' })), post.handler],
    });

    await v.user.type(v.email(), 'n@acme.io');
    v.blur(v.email());
    await v.user.type(v.name(), 'N');
    const password = v.password().value;
    await v.user.click(v.submit());

    await waitFor(() => expect(post.requests).toHaveLength(1));
    expect(post.requests[0]).toEqual({ email: 'n@acme.io', name: 'N', temporaryPassword: password, roleIds: [] });
  });

  it('늦게 온 앞선 확인 응답은 지금 이메일의 판정을 덮어쓰지 않는다', async () => {
    const firstHeld = createGate();
    let firstAnswered = false;
    const v = await openAddMember({
      handlers: [
        http.post(LOOKUP_PATH, async ({ request }) => {
          const { email } = (await request.json()) as { email: string };
          if (email === 'old@acme.io') {
            await firstHeld.promise; // 먼저 보낸 확인은 늦게 도착한다
            firstAnswered = true;
            return HttpResponse.json({ status: 'EXISTING', userId: null, name: '옛 계정' });
          }
          return HttpResponse.json(LOOKUP_NEW);
        }),
      ],
    });

    await v.user.type(v.email(), 'old@acme.io');
    v.blur(v.email());
    await v.user.clear(v.email());
    await v.user.type(v.email(), 'fresh@acme.io');
    v.blur(v.email());
    expect(v.name()).toBeInTheDocument();

    firstHeld.release();
    await waitFor(() => expect(firstAnswered).toBe(true));
    await settle(100);
    expect(v.q.queryByText(EXISTING_NOTICE)).not.toBeInTheDocument();
    expect(v.name()).toBeInTheDocument();
    expect(v.submit()).toBeEnabled();
  });

  it('판정 뒤 다른 사람이 먼저 추가했으면(409) 이미 멤버 배너로 바꾸고 칸 오류는 두지 않는다', async () => {
    const post = capturePost('/users', () => conflict('MEMBER_ALREADY_EXISTS', MEMBER_NOTICE));
    const v = await openAddMember({ handlers: [lookup(EXISTING), post.handler] });

    await v.user.type(v.email(), 'jisu@other.io');
    v.blur(v.email());
    await v.user.click(await v.q.findByRole('button', { name: '기존 계정 추가' }));

    // 칸 오류 대신 배너(WD-771) — 같은 문구가 두 번 나오지 않는다
    await waitFor(() => expect(statusWith(v.dialog, MEMBER_NOTICE)).toHaveLength(1));
    expect(v.emailError()).toBeNull();
  });

  it('기존 계정으로 보냈는데 그사이 계정이 사라졌으면(400) 새 계정 칸을 다시 보이고 오류를 그 칸에 붙인다', async () => {
    // 첫 요청은 「새 계정 필드 필요」 400, 두 번째(칸을 채운 뒤)는 새 계정 생성
    const post = capturePost('/users', (n) =>
      n === 1
        ? errorResponse(400, {
            status: 400,
            error: 'Bad Request',
            message: '새 계정은 이름과 임시 비밀번호가 필요합니다',
            code: 'NEW_ACCOUNT_FIELDS_REQUIRED',
            errors: { name: '이름은 필수입니다', temporaryPassword: '임시 비밀번호는 필수입니다' },
          })
        : HttpResponse.json({ userId: 11, created: true }, { status: 201 }),
    );
    const v = await openAddMember({ handlers: [lookup(EXISTING), post.handler] });

    await v.user.type(v.email(), 'gone@acme.io');
    v.blur(v.email());
    await v.user.click(await v.q.findByRole('button', { name: '기존 계정 추가' }));

    // 폼 상단(버튼 위) 오류로 까닭을 알린다 — 칸 오류도 role=alert 라 문구로 집는다
    expect(
      await v.q.findByText('계정을 다시 확인했더니 새 계정입니다 — 이름과 임시 비밀번호를 입력해 주세요'),
    ).toBeInTheDocument();
    expect(v.q.queryByText(EXISTING_NOTICE)).not.toBeInTheDocument();
    expect(v.name()).toBeInTheDocument();
    await waitFor(() => expect(v.dialog.querySelector('#member-name-error')).toHaveTextContent('이름은 필수입니다'));
    expect(v.name()).toHaveAttribute('aria-invalid', 'true');
    // 참고: happy-dom 이라 setFocus 호출(프로그램 초점)만 확인한다 — 실제 브라우저 초점 이동은 재지 못한다.
    await waitFor(() => expect(v.name()).toHaveFocus());
    expect(v.password()).toBeInTheDocument();
    // 임시 비밀번호는 열 때 자동 생성된 값이 남아 있어 「필수」 오류를 붙이지 않는다
    expect(v.password()).not.toHaveValue('');
    expect(v.dialog.querySelector('#member-password-error')).toBeNull();
    expect(post.requests[0]).toEqual({ email: 'gone@acme.io', roleIds: [] });

    await v.user.type(v.name(), '다시 온 사람');
    const password = v.password().value;
    await v.user.click(v.submit());
    expect(await within(await screen.findByRole('dialog')).findByRole('heading', { name: '계정을 만들었습니다' })).toBeInTheDocument();
    expect(post.requests[1]).toEqual({ email: 'gone@acme.io', name: '다시 온 사람', temporaryPassword: password, roleIds: [] });
  });

  it('숨겨진 이름 칸에 보이지 않는 글자만 남아 있었으면 빈 칸으로 보고 서버 오류를 붙인다(WD-2073)', async () => {
    const post = capturePost('/users', () =>
      errorResponse(400, {
        status: 400,
        error: 'Bad Request',
        message: '새 계정은 이름과 임시 비밀번호가 필요합니다',
        code: 'NEW_ACCOUNT_FIELDS_REQUIRED',
        errors: { name: '이름은 필수입니다' },
      }),
    );
    const v = await openAddMember({ handlers: [lookup(EXISTING), post.handler] });

    // 존재 확인이 이름 칸을 숨기기 전에 U+200B 를 넣어 둔다
    await v.user.type(v.name(), '\u200b');
    await v.user.type(v.email(), 'gone@acme.io');
    v.blur(v.email());
    await v.user.click(await v.q.findByRole('button', { name: '기존 계정 추가' }));

    await waitFor(() => expect(v.dialog.querySelector('#member-name-error')).toHaveTextContent('이름은 필수입니다'));
  });

  it('제출 전 확인을 기다리는 사이 이메일을 바꾸면 추가하지 않는다', async () => {
    const gate = createGate();
    let lookupDone = false;
    const post = capturePost('/users', created());
    const v = await openAddMember({
      handlers: [
        http.post(LOOKUP_PATH, async () => {
          await gate.promise;
          lookupDone = true;
          return HttpResponse.json(LOOKUP_NEW);
        }),
        post.handler,
      ],
    });

    await v.user.type(v.name(), 'N');
    await v.user.type(v.email(), 'first@acme.io');
    await v.user.keyboard('{Enter}'); // 판정 없이 제출 → 확인 요청이 잡혀 있다
    // 확인만 기다리는 동안에는 취소로 닫을 수 있다(WD-771)
    expect(v.q.getByRole('button', { name: '취소' })).toBeEnabled();

    await v.user.clear(v.email());
    await v.user.type(v.email(), 'second@acme.io');
    gate.release();
    await waitFor(() => expect(lookupDone).toBe(true));
    expect(v.q.getByRole('button', { name: '취소' })).toBeEnabled();
    await settle(100);
    expect(post.requests).toHaveLength(0); // 확인하지 않은 이메일은 보내지 않는다
    expect(v.email()).toHaveValue('second@acme.io');
  });

  it('이메일을 쓰고 바로 「추가」를 누르면 확인 요청은 한 번만 보낸다', async () => {
    // 응답을 늦춰 blur 확인이 진행 중일 때 제출이 일어나게 한다
    let lookups = 0;
    const post = capturePost('/users', created());
    const v = await openAddMember({
      handlers: [
        http.post(LOOKUP_PATH, async () => {
          lookups += 1;
          await settle(300);
          return HttpResponse.json(LOOKUP_NEW);
        }),
        post.handler,
      ],
    });

    await v.user.type(v.name(), 'N');
    await v.user.type(v.email(), 'once@acme.io');
    // 클릭이 이메일 칸 blur(확인 시작)와 제출(같은 확인을 기다림)을 함께 일으킨다
    await v.user.click(v.submit());

    await waitFor(() => expect(post.requests).toHaveLength(1));
    expect(post.requests[0]).toMatchObject({ email: 'once@acme.io', name: 'N' });
    expect(lookups).toBe(1);
  });
});

describe('멤버 추가 — 기존 계정 확인 후속 (WD-771)', () => {
  /** 비활성 계정 안내 문구(스펙 §1) — {이름} 자리에 확인 응답의 이름이 들어간다 */
  const inactiveNotice = (name: string) =>
    `비활성화된 계정입니다 — ${name}. 계정이 다시 활성화되기 전에는 멤버로 추가할 수 없습니다. 플랫폼 운영자에게 활성화를 요청하세요.`;
  const INACTIVE_409 = () =>
    conflict('ACCOUNT_INACTIVE', '비활성화된 계정은 멤버로 추가할 수 없습니다. 플랫폼 운영자에게 계정 활성화를 요청하세요');
  /** 확인을 마치고 「기존 계정 추가」를 누른 상태까지 간다 */
  async function submitExisting(v: Awaited<ReturnType<typeof openAddMember>>, email = 'jisu@other.io') {
    await v.user.type(v.email(), email);
    v.blur(v.email());
    await v.user.click(await v.q.findByRole('button', { name: '기존 계정 추가' }));
  }

  it('비활성 계정이면 추가할 수 없다고 안내하고 제출을 잠근다(Enter 로도 제출되지 않는다)', async () => {
    const post = capturePost('/users', () => HttpResponse.json({ userId: 5, created: false }, { status: 201 }));
    const v = await openAddMember({ handlers: [lookup({ status: 'INACTIVE', userId: null, name: '김비활' }), post.handler] });

    await v.user.type(v.email(), 'off@acme.io');
    v.blur(v.email());

    await waitFor(() => expect(statusWith(v.dialog, '비활성화된 계정입니다')).toHaveLength(1));
    expect(statusWith(v.dialog, '비활성화된 계정입니다')[0]).toHaveTextContent(inactiveNotice('김비활'));
    // 기존 계정 안내(기존 비밀번호로 로그인)로 잘못 안내하지 않는다
    expect(v.q.queryByText(EXISTING_NOTICE)).not.toBeInTheDocument();
    expect(v.q.queryByLabelText(/^이름/)).not.toBeInTheDocument();
    expect(v.q.queryByLabelText(/^임시 비밀번호/)).not.toBeInTheDocument();
    expect(v.submit()).toBeDisabled();
    // 이메일 칸 Enter 로도 제출되지 않는다
    v.email().focus();
    await v.user.keyboard('{Enter}');
    await settle(100);
    expect(post.requests).toHaveLength(0);
  });

  it('제출이 ACCOUNT_INACTIVE 로 거절되면 확인 때 받은 이름으로 비활성 안내로 바꾸고 제출을 잠근다', async () => {
    const post = capturePost('/users', INACTIVE_409);
    const v = await openAddMember({ handlers: [lookup(EXISTING), post.handler] });
    await submitExisting(v);

    // 판정과 제출 사이에 비활성화됐다 — 확인 때 받은 이름으로 같은 안내를 보인다
    await waitFor(() => expect(statusWith(v.dialog, '비활성화된 계정입니다')).toHaveLength(1));
    expect(statusWith(v.dialog, '비활성화된 계정입니다')[0]).toHaveTextContent(inactiveNotice('김지수'));
    expect(v.q.queryByText(EXISTING_NOTICE)).not.toBeInTheDocument();
    expect(v.q.queryByRole('button', { name: '기존 계정 추가' })).not.toBeInTheDocument();
    expect(v.submit()).toBeDisabled();
    expect(v.q.queryByLabelText(/^이름/)).not.toBeInTheDocument();
  });

  it('이미 멤버 409 뒤에는 이미 멤버 안내와 함께 버튼이 잠기고 더는 요청이 가지 않는다', async () => {
    const post = capturePost('/users', () => conflict('MEMBER_ALREADY_EXISTS', MEMBER_NOTICE));
    const v = await openAddMember({ handlers: [lookup(EXISTING), post.handler] });
    await submitExisting(v);

    // 판정이 EXISTING 으로 남지 않고 MEMBER 로 바뀐다 — 이미 멤버 안내(배너)만 보이고 같은 문구의 칸 오류는 없다. 포커스는 이메일 칸
    await waitFor(() => expect(statusWith(v.dialog, MEMBER_NOTICE)).toHaveLength(1));
    expect(v.emailError()).toBeNull();
    // 참고: happy-dom 이라 setFocus 호출(프로그램 초점)만 확인한다 — 버튼이 잠기며 실제 브라우저에서 초점이 body 로 떨어지지 않는지는 E2E(member-add.spec.ts @input)가 맡는다.
    expect(v.email()).toHaveFocus();
    expect(v.q.queryByText(EXISTING_NOTICE)).not.toBeInTheDocument();
    expect(v.q.queryByRole('button', { name: '기존 계정 추가' })).not.toBeInTheDocument();
    expect(v.submit()).toBeDisabled();
    // 잠긴 버튼을 눌러도, 이메일 칸 Enter 로도 추가 요청은 더 가지 않는다
    await v.user.click(v.submit());
    await v.user.keyboard('{Enter}');
    await settle(100);
    expect(post.requests).toHaveLength(1);
  });

  it('Enter 로 제출해 ACCOUNT_INACTIVE 를 받으면 포커스가 이메일 칸으로 간다', async () => {
    const post = capturePost('/users', INACTIVE_409);
    const v = await openAddMember({ handlers: [lookup(EXISTING), post.handler] });

    await v.user.type(v.email(), 'jisu@other.io');
    v.blur(v.email());
    const submit = await v.q.findByRole('button', { name: '기존 계정 추가' });
    submit.focus();
    await v.user.keyboard('{Enter}');

    // 버튼이 잠기며 포커스가 사라지지 않게 이메일 칸으로 옮긴다(MEMBER·SUSPENDED 와 같은 결과)
    await waitFor(() => expect(statusWith(v.dialog, '비활성화된 계정입니다')).toHaveLength(1));
    expect(statusWith(v.dialog, '비활성화된 계정입니다')[0]).toHaveTextContent(inactiveNotice('김지수'));
    // 참고: happy-dom 이라 setFocus 호출(프로그램 초점)만 확인한다 — 버튼이 잠기며 실제 브라우저에서 초점이 body 로 떨어지지 않는지는 E2E(member-add.spec.ts @input)가 맡는다.
    await waitFor(() => expect(v.email()).toHaveFocus());
  });

  it('ACCOUNT_INACTIVE 를 기다리는 사이 이메일을 고쳤으면 제출한 이메일이 비활성이라고 알린다', async () => {
    const gate = createGate();
    const post = capturePost('/users', async () => {
      await gate.promise;
      return INACTIVE_409();
    });
    const v = await openAddMember({ handlers: [lookup(EXISTING), post.handler] });
    await submitExisting(v);
    await waitFor(() => expect(post.requests).toHaveLength(1));
    // 응답을 붙잡은 채 이메일을 고친다 — 서버 답은 고치기 전 이메일에 대한 것이다
    await v.user.clear(v.email());
    await v.user.type(v.email(), 'other@acme.io');
    gate.release();

    // 지금 이메일의 판정으로 쓰지 않되, 무반응으로 두지 않고 제출한 이메일에 대해 알린다
    expect(await v.q.findByRole('alert')).toHaveTextContent('제출한 이메일(jisu@other.io)은 비활성화된 계정이라 추가하지 못했습니다');
    expect(statusWith(v.dialog, '비활성화된 계정입니다')).toHaveLength(0);
    expect(v.submit()).toBeEnabled();
  });

  it('제출이 MEMBER_SUSPENDED 로 거절되면 정지 멤버로 판정을 바꾸고 제출을 잠근다', async () => {
    const post = capturePost('/users', () =>
      conflict('MEMBER_SUSPENDED', '이미 이 워크스페이스의 멤버입니다(정지됨). 상세에서 재활성화하세요', { errors: { userId: '3' } }),
    );
    const v = await openAddMember({ handlers: [lookup(EXISTING), post.handler] });
    await submitExisting(v);

    // 지금의 칸 오류·상세 링크는 그대로(링크 하나 — 배너가 같은 링크를 겹쳐 보이지 않는다)
    await waitFor(() => expect(v.emailError()).toHaveTextContent('이미 이 워크스페이스의 멤버입니다(정지됨)'));
    expect(v.q.getByRole('link', { name: '상세에서 재활성화 →' })).toHaveAttribute('href', '/admin/users/3');
    // EXISTING 판정이 남지 않는다 — 「기존 계정 추가」가 사라지고 제출이 잠긴다
    expect(v.q.queryByText(EXISTING_NOTICE)).not.toBeInTheDocument();
    expect(v.q.queryByRole('button', { name: '기존 계정 추가' })).not.toBeInTheDocument();
    expect(v.submit()).toBeDisabled();
    v.email().focus();
    await v.user.keyboard('{Enter}');
    await settle(100);
    expect(post.requests).toHaveLength(1);
  });

  it('코드를 모르는 409 는 서버 문구를 이메일 아래에 보이고 판정은 그대로 둔다', async () => {
    const post = capturePost('/users', () => conflict('SOMETHING_ELSE', '다른 요청과 충돌했습니다'));
    const v = await openAddMember({ handlers: [lookup(EXISTING), post.handler] });
    await submitExisting(v);

    await waitFor(() => expect(v.emailError()).toHaveTextContent(/^다른 요청과 충돌했습니다$/));
    // 이미 멤버로 바꾸지 않는다 — 기존 계정 안내와 버튼이 그대로 남는다
    expect(statusWith(v.dialog, MEMBER_NOTICE)).toHaveLength(0);
    expect(v.q.getByRole('button', { name: '기존 계정 추가' })).toBeEnabled();
  });

  it('409 로 이미 멤버가 된 뒤 이메일을 고치면 배너가 사라지고 버튼이 켜지며 blur 때 다시 확인한다', async () => {
    const lookups: { email: string }[] = [];
    const post = capturePost('/users', () => conflict('MEMBER_ALREADY_EXISTS', MEMBER_NOTICE));
    const v = await openAddMember({
      handlers: [
        http.post(LOOKUP_PATH, async ({ request }) => {
          lookups.push((await request.json()) as { email: string });
          return HttpResponse.json(EXISTING);
        }),
        post.handler,
      ],
    });
    await submitExisting(v);
    await waitFor(() => expect(statusWith(v.dialog, MEMBER_NOTICE)).toHaveLength(1));
    expect(lookups).toHaveLength(1);

    await v.user.clear(v.email());
    await v.user.type(v.email(), 'jisu2@other.io');
    await waitFor(() => expect(statusWith(v.dialog, MEMBER_NOTICE)).toHaveLength(0));
    expect(v.submit()).toBeEnabled();
    v.blur(v.email());
    await waitFor(() => expect(lookups).toHaveLength(2));
    expect(lookups[1]).toMatchObject({ email: 'jisu2@other.io' });
    expect(await v.q.findByRole('button', { name: '기존 계정 추가' })).toBeInTheDocument();
  });

  it('확인 응답을 기다리는 동안에도 Esc 로 닫을 수 있고, 닫기 전 확인이 제출로 이어지지 않는다', async () => {
    const gate = createGate();
    let answered = false;
    const post = capturePost('/users', created());
    const v = await openAddMember({
      handlers: [
        http.post(LOOKUP_PATH, async () => {
          await gate.promise;
          answered = true;
          return HttpResponse.json(EXISTING);
        }),
        post.handler,
      ],
    });

    await v.user.type(v.name(), 'N');
    await v.user.type(v.email(), 'late@acme.io');
    await v.user.keyboard('{Enter}'); // 판정 없이 제출 → 제출 전 확인이 붙잡혀 있다
    await settle(50);

    await v.user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    gate.release();
    await waitFor(() => expect(answered).toBe(true));
    await settle(100);
    expect(post.requests).toHaveLength(0); // 닫기 전 확인이 제출로 이어지지 않았다
  });

  it('확인 응답을 기다리는 동안에도 취소로 닫을 수 있고, 다시 열면 늦은 판정 없는 빈 폼이며 새로 확인한다', async () => {
    // 확인 응답을 붙잡는다 — 풀 때는 「기존 계정」으로 답해, 닫힌 뒤 늦게 온 판정이 다시 연 대화상자에 남는지 드러나게
    const gate = createGate();
    let lookups = 0;
    const post = capturePost('/users', created());
    const v = await openAddMember({
      handlers: [
        http.post(LOOKUP_PATH, async () => {
          lookups += 1;
          if (lookups === 1) await gate.promise;
          return HttpResponse.json(EXISTING);
        }),
        post.handler,
      ],
    });

    await v.user.type(v.name(), 'N');
    await v.user.type(v.email(), 'late@acme.io');
    await v.user.keyboard('{Enter}'); // 판정 없이 제출 → 제출 전 확인이 붙잡혀 있다
    await waitFor(() => expect(lookups).toBe(1));

    const cancel = v.q.getByRole('button', { name: '취소' });
    expect(cancel).toBeEnabled();
    await v.user.click(cancel);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    gate.release();
    await settle(100);

    // 다시 열면 늦은 판정은 반영되지 않은 빈 폼이다
    await v.user.click(screen.getByRole('button', { name: '멤버 추가' }));
    const reopened = within(await screen.findByRole('dialog', { name: '멤버 추가' }));
    expect(reopened.getByLabelText(/^이메일/)).toHaveValue('');
    expect(reopened.getByLabelText(/^이름/)).toHaveValue('');
    expect(reopened.queryByText(EXISTING_NOTICE)).not.toBeInTheDocument();
    expect(reopened.getByRole('button', { name: '추가' })).toBeEnabled();
    expect(post.requests).toHaveLength(0); // 닫기 전 확인이 제출로 이어지지 않았다

    // 다시 연 대화상자의 제출은 앞선 확인에 묶이지 않고 새로 확인한다
    await v.user.type(reopened.getByLabelText(/^이메일/), 'jisu@other.io');
    await v.user.keyboard('{Enter}');
    expect(await reopened.findByRole('button', { name: '기존 계정 추가' })).toBeInTheDocument();
    expect(lookups).toBe(2);
  });
});

describe('멤버 추가 — 확인 대기 중 닫고 다시 열기 (WD-771 후속)', () => {
  it('취소로 닫은 뒤 앞선 확인 응답이 아직 붙잡힌 채 다시 열어도 새 제출은 막히지 않고 새로 확인한다', async () => {
    // 닫을 때 확인을 기다리던 제출을 끝내지 않으면 제출 잠금이 붙잡힌 응답에 묶여, 다시 연 대화상자의 제출이 무시된다
    const gate = createGate();
    let lookups = 0;
    const post = capturePost('/users', created());
    const v = await openAddMember({
      handlers: [
        http.post(LOOKUP_PATH, async () => {
          lookups += 1;
          if (lookups === 1) await gate.promise;
          return HttpResponse.json(EXISTING);
        }),
        post.handler,
      ],
    });

    await v.user.type(v.name(), 'N');
    await v.user.type(v.email(), 'late@acme.io');
    await v.user.keyboard('{Enter}'); // 판정 없이 제출 → 제출 전 확인이 붙잡혀 있다
    await waitFor(() => expect(lookups).toBe(1));
    await v.user.click(v.q.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // 첫 확인 응답은 아직 붙잡힌 채 다시 연다
    await v.user.click(screen.getByRole('button', { name: '멤버 추가' }));
    const reopened = within(await screen.findByRole('dialog', { name: '멤버 추가' }));
    await v.user.type(reopened.getByLabelText(/^이메일/), 'jisu@other.io');
    await v.user.keyboard('{Enter}');
    expect(await reopened.findByRole('button', { name: '기존 계정 추가' })).toBeInTheDocument();
    expect(lookups).toBe(2);

    // 뒤늦게 풀린 첫 응답은 지금 대화상자에 아무 영향이 없다
    gate.release();
    await settle(100);
    expect(post.requests).toHaveLength(0);
    expect(reopened.getAllByRole('button', { name: '기존 계정 추가' })).toHaveLength(1);
  });
});

describe('멤버 추가 — 리뷰 후속 (WD-779)', () => {
  /** 계정 생성 경합 409 본문(서버 ACCOUNT_ALREADY_EXISTS) */
  const ACCOUNT_RACE = () =>
    conflict('ACCOUNT_ALREADY_EXISTS', '같은 이메일의 계정이 방금 만들어졌습니다. 다시 확인한 뒤 추가하세요');

  /** 확인 요청을 차례대로 답한다 — 첫 확인은 NEW, 그다음부터는 EXISTING(그사이 다른 요청이 계정을 만들었다). 요청 본문을 쌓는다 */
  function lookupSequence() {
    const payloads: unknown[] = [];
    const handler = http.post(LOOKUP_PATH, async ({ request }) => {
      payloads.push(await request.json());
      return HttpResponse.json(payloads.length === 1 ? LOOKUP_NEW : EXISTING);
    });
    return { payloads, handler };
  }

  it('계정 생성 경합(409 ACCOUNT_ALREADY_EXISTS) 뒤 다시 확인해 기존 계정 판정으로 바꾸고 버튼 위에 알린다', async () => {
    const seq = lookupSequence();
    const post = capturePost('/users', ACCOUNT_RACE);
    const v = await openAddMember({ handlers: [seq.handler, post.handler] });

    await v.user.type(v.email(), 'race@acme.io');
    v.blur(v.email());
    await waitFor(() => expect(seq.payloads).toHaveLength(1));
    await v.user.type(v.name(), '경합');
    await v.user.click(v.submit());

    // 제출한 이메일로 한 번 더 확인한다
    await waitFor(() => expect(seq.payloads).toHaveLength(2));
    expect(seq.payloads[1]).toEqual({ email: 'race@acme.io' });
    expect(await v.q.findByRole('alert')).toHaveTextContent(
      '같은 이메일의 계정이 방금 만들어져 추가하지 못했습니다 — 확인 결과를 보고 다시 추가하세요',
    );
    // 판정이 기존 계정으로 바뀌어 이름·임시 비밀번호 칸이 숨겨지고 「기존 계정 추가」로 바뀐다
    expect(await v.q.findByText(EXISTING_NOTICE)).toBeInTheDocument();
    expect(v.q.queryByLabelText(/^이름/)).not.toBeInTheDocument();
    expect(v.q.getByRole('button', { name: '기존 계정 추가' })).toBeEnabled();
    // 서버 문구를 이메일 칸 오류로 보이지 않는다
    expect(v.emailError()).toBeNull();
  });

  it('경합 409 를 기다리는 사이 이메일을 고쳤으면 다시 확인하지 않고 제출한 이메일로 알린다', async () => {
    const seq = lookupSequence();
    const gate = createGate();
    const post = capturePost('/users', async () => {
      await gate.promise;
      return ACCOUNT_RACE();
    });
    const v = await openAddMember({ handlers: [seq.handler, post.handler] });

    await v.user.type(v.email(), 'race@acme.io');
    v.blur(v.email());
    await waitFor(() => expect(seq.payloads).toHaveLength(1));
    await v.user.type(v.name(), '경합');
    await v.user.click(v.submit());
    await waitFor(() => expect(post.requests).toHaveLength(1));
    await v.user.clear(v.email());
    await v.user.type(v.email(), 'other@acme.io');
    gate.release();

    expect(await v.q.findByRole('alert')).toHaveTextContent(
      '제출한 이메일(race@acme.io)은 계정이 방금 만들어져 추가하지 못했습니다 — 다시 확인한 뒤 추가하세요',
    );
    await settle(100);
    expect(seq.payloads).toHaveLength(1);
    expect(v.q.queryByText(EXISTING_NOTICE)).not.toBeInTheDocument();
  });

  it('정지 409 를 기다리는 사이 이메일을 고쳤으면 칸 오류·링크 없이 버튼 위에 알린다', async () => {
    const gate = createGate();
    const post = capturePost('/users', async () => {
      await gate.promise;
      return conflict('MEMBER_SUSPENDED', '이미 이 워크스페이스의 멤버입니다(정지됨). 상세에서 재활성화하세요', { errors: { userId: '3' } });
    });
    const v = await openAddMember({ handlers: [lookup(EXISTING), post.handler] });

    await v.user.type(v.email(), 'jisu@other.io');
    v.blur(v.email());
    await v.user.click(await v.q.findByRole('button', { name: '기존 계정 추가' }));
    await waitFor(() => expect(post.requests).toHaveLength(1));
    // 응답을 붙잡은 채 이메일을 고친다 — 정지 판정은 고치기 전 이메일에 대한 것이다
    await v.user.clear(v.email());
    await v.user.type(v.email(), 'other@acme.io');
    gate.release();

    expect(await v.q.findByRole('alert')).toHaveTextContent('제출한 이메일(jisu@other.io)은 정지된 멤버라 추가하지 못했습니다');
    expect(v.emailError()).toBeNull();
    expect(v.q.queryByRole('link', { name: '상세에서 재활성화 →' })).not.toBeInTheDocument();
    expect(statusWith(v.dialog, '정지')).toHaveLength(0);
    expect(v.submit()).toBeEnabled();
  });

  it('제출을 시작한 직후 Esc 를 눌러도 닫히지 않고, 응답이 오면 결과 화면이 뜬다', async () => {
    const gate = createGate();
    const post = capturePost('/users', async () => {
      await gate.promise;
      return HttpResponse.json({ userId: 9, created: true }, { status: 201 });
    });
    const v = await openAddMember({ handlers: [post.handler] });

    await v.user.type(v.email(), 'newbie@acme.io');
    v.blur(v.email());
    await v.user.type(v.name(), '뉴비');
    // 제출 버튼을 누르자마자 Esc — 제출 요청이 붙잡힌 동안(제출 잠금 ref 가 서 있는 동안) 닫기는 막힌다
    await v.user.click(v.submit());
    await v.user.keyboard('{Escape}');
    await waitFor(() => expect(post.requests).toHaveLength(1));
    await v.user.keyboard('{Escape}');
    expect(screen.getAllByRole('dialog')).toHaveLength(1);

    gate.release();
    expect(await within(await screen.findByRole('dialog')).findByRole('heading', { name: '계정을 만들었습니다' })).toBeInTheDocument();
  });
});

// 열기를 전환으로 바꾼 뒤에도 동작이 그대로인지 지키는 회귀다 — long task 자체는 happy-dom 이 잴 수 없어
// e2e/pages/admin/member-add-open-inp.perf.spec.ts(PERF=1) 가 잰다.
describe('멤버 추가 — 열기 (WD-1595)', () => {
  it('클릭으로 열면 다이얼로그가 뜨고 이메일 칸에 초점이 가며 역할 목록은 한 번만 읽는다', async () => {
    // 열기를 전환(startTransition)으로 미뤄도 열린 뒤 동작은 그대로여야 한다 — 열기 때 한 번만 역할 목록을 읽는다.
    let rolesCalls = 0;
    const rolesHandler = http.get(`${API}/roles`, () => {
      rolesCalls += 1;
      return HttpResponse.json(ROLES);
    });
    const v = await openAddMember({ handlers: [rolesHandler] });

    expect(v.dialog).toBeInTheDocument();
    await waitFor(() => expect(v.email()).toHaveFocus());
    await settle();
    expect(rolesCalls).toBe(1);
  });

  it('열기 직후 트리거를 한 번 더 눌러도 다이얼로그는 하나이고 임시 비밀번호가 정책을 만족한다', async () => {
    // 대기 없이 연달아 두 번 — 전환이 끝나기 전의 두 번째 클릭이 다이얼로그를 둘로 만들거나 비밀번호를 어그러뜨리지 않는다.
    const v = await openAddMember({ doubleClick: true });
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(v.password().value).toMatch(PASSWORD_POLICY);
  });
});
