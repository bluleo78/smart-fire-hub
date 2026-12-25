/**
 * 사용자 상세 화면(UserDetailPage) 시험 (WD-1434) — E2E user-management(상세 부분)·member-lifecycle·user-owner-transfer·
 * user-stale-role-save·user-detail-section-heading 의 화면 동작(정지·재활성, 멤버 제거, 역할 저장, 소유권 넘기기, 잠금 사유, 오류 안내)을
 * happy-dom + MSW 로 옮긴 것. 툴팁 포커스·더블클릭 닫힘 애니메이션·글자 크기(@input·@layout)는 E2E 에 남는다.
 * 권한 가드·앱 셸 없이 목록과 상세 두 라우트만 올린다(UserScreens) — 화면 간 이동(돌아가기·제거 뒤 목록)은 이 안에서 본다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { MEMBER_GONE_MESSAGE, USER_NOT_IN_WORKSPACE_CODE } from '@/lib/api-error';
import { renderScreen } from '@/test/renderScreen';
import type { UserDetailResponse } from '@/types/user';

import { createRole, createUser, createUserDetail } from '../../../e2e/factories/auth.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { createGate, permissionsHandler, ROLE_ADMIN, ROLE_EDITOR, ROLE_USER } from './adminShared.test-helpers';
import {
  ADMIN_AUTH,
  API,
  errorResponse,
  settle,
  userDetailHandlers,
  UserScreens,
  usersListHandler,
} from './userTest.test-helpers';

/** 상세를 연다 — 관리자 권한 기본, permissions 로 권한을 바꾼다. 목록 핸들러는 목록으로 돌아가는 시험이 필요할 때 handlers 로 준다 */
function renderDetail(path: string, handlers: RequestHandler[], permissions?: string[]) {
  return renderScreen(<UserScreens />, { path, auth: ADMIN_AUTH, handlers: [...handlers, permissionsHandler(permissions)] });
}

/** 204(본문 없음) 응답 */
const noContent = () => new HttpResponse(null, { status: 204 });

/** 요청 본문을 쌓는 PUT/POST 핸들러 — 응답은 responder 가 정한다 */
function capture<T = unknown>(
  method: 'put' | 'post' | 'delete',
  path: string,
  responder: (n: number) => Response | Promise<Response> = noContent,
) {
  const requests: T[] = [];
  const handler = http[method](`${API}${path}`, async ({ request }) => {
    const text = await request.text();
    requests.push((text ? JSON.parse(text) : null) as T);
    return responder(requests.length);
  });
  return { requests, handler };
}

/** 토스트가 하나도 없는지 — sonner 는 토스트마다 data-sonner-toast 를 단다 */
const toasts = () => document.querySelectorAll('[data-sonner-toast]');

describe('사용자 상세 — 기본 화면', () => {
  it('제목·기본 정보 카드·역할 할당 카드(역할 체크박스·저장 버튼)·활성 스위치가 그려진다', async () => {
    renderDetail('/admin/users/1', userDetailHandlers(1));

    expect(await screen.findByRole('heading', { name: '사용자 상세' })).toBeInTheDocument();
    expect(screen.getByText('기본 정보')).toBeInTheDocument();
    expect(screen.getByText('user1', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('user1@example.com')).toBeInTheDocument();

    expect(screen.getByText('역할 할당')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '역할 저장' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /USER/ })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /ADMIN/ })).toBeInTheDocument();

    expect(screen.getByText('이 워크스페이스에서 활성', { exact: true })).toBeInTheDocument();
    expect(screen.getByRole('switch')).toBeInTheDocument();
  });

  it('관리 권한이 모두 있으면 카드 제목 셋과 제거 구역 제목이 h2 제목이다 (WD-1067)', async () => {
    renderDetail('/admin/users/1', userDetailHandlers(1));
    await screen.findByRole('heading', { name: '사용자 상세' });
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      '기본 정보',
      '이 워크스페이스에서 활성',
      '역할 할당',
      '워크스페이스에서 제거',
    ]);
  });

  it('user:read 만 있으면 기본 정보와 읽기 전용 역할 카드 제목이 h2 이다 (WD-1067)', async () => {
    renderDetail('/admin/users/1', userDetailHandlers(1), ['user:read']);
    await screen.findByRole('heading', { name: '사용자 상세' });
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['기본 정보', '역할']);
  });

  it('뒤로 가기 버튼이 사용자 목록으로 이동한다', async () => {
    const { user, location } = renderDetail('/admin/users/1', [...userDetailHandlers(1), usersListHandler()]);
    await user.click(await screen.findByRole('button', { name: '목록으로 돌아가기' }));
    await waitFor(() => expect(location()).toBe('/admin/users'));
  });
});

describe('사용자 상세 — 멤버십 정지·재활성 (#50·WD-2)', () => {
  const SUSPEND_NOTICE = '이 워크스페이스에서만 접근이 막힙니다. 다른 워크스페이스와 계정은 영향이 없습니다. 계속하시겠습니까?';

  it('스위치 문구와 안내를 보이고, 끄면 확인 창 뒤에 { active:false } 를 보낸 뒤 정지 상태가 된다', async () => {
    const put = capture('put', '/users/5/active');
    const { user } = renderDetail('/admin/users/5', [
      put.handler,
      ...userDetailHandlers(5, { name: '김지수', username: 'jisu@acme.io', email: 'jisu@acme.io' }),
    ]);

    const toggle = await screen.findByRole('switch', { name: '이 워크스페이스에서 활성' });
    expect(toggle).toBeChecked();
    expect(screen.getByText('끄면 이 워크스페이스에만 접근할 수 없습니다. 다른 워크스페이스와 계정 자체는 영향 없음.')).toBeInTheDocument();
    await user.click(toggle);
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(SUSPEND_NOTICE)).toBeInTheDocument();
    // 확인 전에는 요청이 나가지 않는다 (#50)
    await settle();
    expect(put.requests).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: '정지' }));

    expect(await screen.findByText('멤버십이 정지되었습니다')).toBeInTheDocument();
    expect(put.requests).toEqual([{ active: false }]);
    expect(toggle).not.toBeChecked();
  });

  it('확인 창에서 취소하면 API 를 부르지 않고 스위치가 그대로 켜져 있다 (#50)', async () => {
    const put = capture('put', '/users/1/active');
    const { user } = renderDetail('/admin/users/1', [put.handler, ...userDetailHandlers(1)]);

    const toggle = await screen.findByRole('switch');
    await user.click(toggle);
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    await settle();
    expect(put.requests).toHaveLength(0);
    expect(toggle).toBeChecked();
  });

  it('정지 멤버는 확인 창 없이 바로 { active:true } 로 재활성한다 (#50)', async () => {
    const put = capture('put', '/users/5/active');
    const { user } = renderDetail('/admin/users/5', [put.handler, ...userDetailHandlers(5, { isActive: false })]);

    const toggle = await screen.findByRole('switch', { name: '이 워크스페이스에서 활성' });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);

    expect(await screen.findByText('멤버십이 재활성화되었습니다')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(put.requests).toEqual([{ active: true }]);
  });

  it('운영자가 비활성화한 계정은 상태 행에 배지와 안내가 붙고 멤버십 스위치는 그대로 쓸 수 있다 (WD-3)', async () => {
    renderDetail('/admin/users/5', userDetailHandlers(5, { accountActive: false }));

    expect(await screen.findByText('계정 비활성(운영자)', { exact: true })).toBeInTheDocument();
    const notice = screen.getByText('운영자가 이 계정을 비활성화해 지금은 어느 워크스페이스에도 로그인할 수 없습니다. 이 스위치는 이 워크스페이스 멤버십만 바꿉니다.');
    expect(notice.closest('[data-slot="inline-banner"]')).not.toBeNull();
    const toggle = screen.getByRole('switch', { name: '이 워크스페이스에서 활성' });
    expect(toggle).toBeChecked();
    expect(toggle).toBeEnabled();
  });

  it('멤버십 정지 + 전역 비활성이면 멤버십 「정지」 배지와 계정 배지가 둘 다 보인다 (WD-3)', async () => {
    renderDetail('/admin/users/5', userDetailHandlers(5, { isActive: false, accountActive: false }));

    expect(await screen.findByText('계정 비활성(운영자)', { exact: true })).toBeInTheDocument();
    // 스위치 옆 라벨 「정지」가 아니라 상태 행의 멤버십 배지(data-slot=badge)로 범위를 좁힌다
    const badges = Array.from(document.querySelectorAll('[data-slot="badge"]')).map((b) => b.textContent);
    expect(badges).toContain('정지');
  });

  it('활성 계정에는 계정 배지가 없다 (WD-3)', async () => {
    renderDetail('/admin/users/5', userDetailHandlers(5, { accountActive: true }));

    // 음성 단언이 공허하지 않도록 상태 행이 그려졌음을 먼저 확인한다
    await waitFor(() => {
      const badges = Array.from(document.querySelectorAll('[data-slot="badge"]')).map((b) => b.textContent);
      expect(badges).toContain('활성');
    });
    expect(screen.queryByText('계정 비활성(운영자)')).not.toBeInTheDocument();
  });

  it('코드가 있는 409 의 details 는 토스트에 나오지 않고 message 만 나온다 (#787)', async () => {
    // 실제 서버 모양: GlobalExceptionHandler.handleCodedApiException 이 내리는 ErrorResponse (멤버 추가 중복 MEMBER_SUSPENDED 와 같은 응답)
    const put = capture('put', '/users/5/active', () =>
      errorResponse(409, {
        status: 409, error: 'Conflict',
        message: '이미 이 워크스페이스의 멤버입니다(정지됨). 상세에서 재활성화하세요',
        errors: { userId: '5' },
        timestamp: '2026-10-02T06:00:00.000Z', path: '/api/v1/users/5/active',
        code: 'MEMBER_SUSPENDED',
      }),
    );
    const { user } = renderDetail('/admin/users/5', [put.handler, ...userDetailHandlers(5)]);

    await user.click(await screen.findByRole('switch', { name: '이 워크스페이스에서 활성' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '정지' }));

    // details 값 "5" 가 아니라 서버 message 가 토스트에 나와야 한다(메시지에는 숫자 5 가 없다)
    await waitFor(() => expect(toasts().length).toBeGreaterThan(0));
    const toast = toasts()[0] as HTMLElement;
    expect(toast).toHaveTextContent('이미 이 워크스페이스의 멤버입니다(정지됨). 상세에서 재활성화하세요');
    expect(toast.textContent).not.toMatch(/\b5\b/);
  });
});

describe('사용자 상세 — 활성 스위치 요청 중 상태 (WD-1168)', () => {
  it('요청 중인 스위치는 disabled 가 아니라 aria-busy 이고 낙관 값을 보이며 토글을 무시한다', async () => {
    const gate = createGate();
    const put = capture('put', '/users/1/active', async () => {
      await gate.promise;
      return HttpResponse.json({ id: 1, isActive: false });
    });
    const { user } = renderDetail('/admin/users/1', [put.handler, ...userDetailHandlers(1)]);

    const toggle = await screen.findByRole('switch');
    // 옆 라벨은 Label 요소로 찾는다 — 「정지」 글자는 닫히는 확인 창의 「정지」 버튼과 겹쳐 중복 일치를 낸다
    const statusLabel = () => document.querySelector('label[for]:not([data-slot="checkbox"])') as HTMLElement;
    expect(toggle).toBeChecked();
    expect(statusLabel()).toHaveTextContent('활성');
    await user.click(toggle);
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '정지' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    // 요청 중: busy 속성만 있고 disabled 는 없다
    await waitFor(() => expect(toggle).toHaveAttribute('aria-busy', 'true'));
    expect(toggle).toHaveAttribute('aria-disabled', 'true');
    expect(toggle, '요청 중 스위치가 disabled 로 바뀌었다 (WD-1168)').not.toHaveAttribute('disabled');
    // 요청한 값을 바로 보인다(낙관) — 스위치와 옆 라벨이 같은 값을 가리킨다
    expect(toggle).toHaveAttribute('data-state', 'unchecked');
    expect(statusLabel()).toHaveTextContent('정지');

    // 토글 무시 — 클릭해도 요청을 더 만들지 않고 확인 창도 다시 뜨지 않는다
    await user.click(toggle);
    await settle(100);
    expect(put.requests, '요청 중 토글이 요청을 더 만들었다 (WD-1168)').toHaveLength(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    gate.release();
    await waitFor(() => expect(toggle).not.toHaveAttribute('aria-busy'));
    // 서버가 응답한 값(비활성)이 화면에 반영됐다
    expect(toggle).toHaveAttribute('data-state', 'unchecked');
  });

  it('요청이 실패하면 낙관 값이 남지 않고 원래(서버) 상태로 돌아온다', async () => {
    const gate = createGate();
    const put = capture('put', '/users/1/active', async () => {
      await gate.promise;
      return errorResponse(500, { message: 'boom' });
    });
    const { user } = renderDetail('/admin/users/1', [put.handler, ...userDetailHandlers(1)]);

    const toggle = await screen.findByRole('switch');
    const statusLabel = () => document.querySelector('label[for]:not([data-slot="checkbox"])') as HTMLElement;
    await user.click(toggle);
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '정지' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(toggle).toHaveAttribute('data-state', 'unchecked')); // 요청한 값(낙관)
    expect(statusLabel(), '요청 중 라벨이 스위치와 갈렸다 (WD-1168)').toHaveTextContent('정지');

    gate.release();
    await waitFor(() => expect(toggle, '실패 후 낙관 값이 화면에 남았다 (WD-1168)').toHaveAttribute('data-state', 'checked'));
    expect(statusLabel()).toHaveTextContent('활성');
    expect(toggle).not.toHaveAttribute('aria-busy');
  });

  it('정지→활성 방향에서 같은 순간의 두 번째 토글도 PUT 은 한 번만 나간다 (WD-1168 리뷰 후속)', async () => {
    // 가드가 렌더 값(isTogglingActive) 하나뿐이면 다시 그려지기 전의 두 번째 트리거가 통과한다 — 동기 깃발이 함께 막는다.
    const gate = createGate();
    const put = capture('put', '/users/1/active', async () => {
      await gate.promise;
      return HttpResponse.json({ id: 1, isActive: true });
    });
    renderDetail('/admin/users/1', [put.handler, ...userDetailHandlers(1, { isActive: false })]);

    const toggle = await screen.findByRole('switch');
    expect(toggle).not.toBeChecked();
    // 같은 작업(task) 안에서 두 번 누른다 — 두 번째는 첫 요청의 결과가 그려지기 전에 들어온다
    toggle.click();
    toggle.click();
    await settle(150);
    expect(put.requests, '같은 순간의 두 번째 토글이 PUT 을 더 만들었다 (WD-1168 리뷰 후속)').toHaveLength(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    gate.release();
    await waitFor(() => expect(toggle).toHaveAttribute('data-state', 'checked'));
    expect(toggle).not.toHaveAttribute('aria-busy');
  });
});

describe('사용자 상세 — 역할 저장 (WD-1197·#636)', () => {
  it('USER 는 기본 역할이라 잠겨 있고, ADMIN 을 더해 저장하면 확인 창 없이 USER·ADMIN id 가 전송된다', async () => {
    const put = capture<{ roleIds: number[] }>('put', '/users/1/roles', () => HttpResponse.json({}));
    const { user } = renderDetail('/admin/users/1', [put.handler, ...userDetailHandlers(1)]);

    expect(await screen.findByRole('checkbox', { name: /USER/ })).toBeDisabled();
    await user.click(screen.getByRole('checkbox', { name: /ADMIN/ }));
    await user.click(screen.getByRole('button', { name: '역할 저장' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    await waitFor(() => expect(put.requests).toHaveLength(1));
    // USER(1) 는 잠겨 있어도 payload 에 남고 ADMIN(2) 이 더해진다
    expect([...put.requests[0].roleIds].sort((a, b) => a - b)).toEqual([1, 2]);
    expect(await screen.findByText('역할이 저장되었습니다.')).toBeInTheDocument();
  });

  it('저장 중에 더 바꾼 체크는 저장이 끝나도 남고, 다음 저장의 기준은 서버 값이다 (WD-1974)', async () => {
    const gate = createGate();
    const all = [ROLE_USER, ROLE_ADMIN, ROLE_EDITOR];
    let saved = [ROLE_USER];
    const put = capture<{ roleIds: number[]; expectedRoleIds: number[] }>('put', '/users/1/roles', async (n) => {
      if (n === 1) await gate.promise;
      saved = all.filter((r) => put.requests[n - 1].roleIds.includes(r.id));
      return HttpResponse.json({});
    });
    const { user } = renderDetail('/admin/users/1', [
      put.handler,
      http.get(`${API}/users/1`, () => HttpResponse.json(createUserDetail({ id: 1, roles: saved }))),
      ...userDetailHandlers(1, {}, all),
    ]);
    const admin = await screen.findByRole('checkbox', { name: /ADMIN/ });
    const editor = screen.getByRole('checkbox', { name: /EDITOR/ });
    await user.click(admin);
    await user.click(screen.getByRole('button', { name: '역할 저장' }));
    await waitFor(() => expect(put.requests).toHaveLength(1));
    // 저장 중에 하나를 더 켜고, 방금 보낸 것을 다시 끈다
    await user.click(editor);
    await user.click(admin);
    gate.release();

    expect(await screen.findByText('역할이 저장되었습니다.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: '역할 저장' })).not.toHaveAttribute('aria-disabled'));
    expect(editor).toBeChecked();
    expect(admin).not.toBeChecked();

    await user.click(screen.getByRole('button', { name: '역할 저장' }));
    await waitFor(() => expect(put.requests).toHaveLength(2));
    expect(put.requests[1]).toEqual({ roleIds: [1, 3], expectedRoleIds: [1, 2] });
  });

  it('USER 역할은 체크·비활성이고 이유가 aria-describedby 로 연결된다 (WD-1197)', async () => {
    renderDetail('/admin/users/1', userDetailHandlers(1));

    const userBox = await screen.findByRole('checkbox', { name: /USER/ });
    expect(userBox).toBeChecked();
    expect(userBox).toBeDisabled();
    expect(userBox).toHaveAccessibleDescription('기본 역할이라 뺄 수 없습니다');
    // ADMIN 줄에는 USER 문구가 섞이지 않는다
    expect(screen.getByRole('checkbox', { name: /ADMIN/ })).not.toHaveAccessibleDescription('기본 역할이라 뺄 수 없습니다');
  });

  it('USER 외 역할을 모두 빼고 저장하면 확인 창 없이 USER 만 담아 저장된다 (WD-1197)', async () => {
    const put = capture<{ roleIds: number[] }>('put', '/users/1/roles', () => HttpResponse.json({}));
    const { user } = renderDetail('/admin/users/1', [put.handler, ...userDetailHandlers(1, { roles: [ROLE_USER, ROLE_ADMIN] })]);

    const admin = await screen.findByRole('checkbox', { name: /ADMIN/ });
    expect(admin).toBeChecked();
    await user.click(admin);
    expect(admin).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: '역할 저장' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    await waitFor(() => expect(put.requests).toHaveLength(1));
    expect(put.requests[0].roleIds).toEqual([1]);
    expect(await screen.findByText('역할이 저장되었습니다.')).toBeInTheDocument();
  });

  it('USER 가 빠진 회원도 USER 를 체크로 보이고 저장 payload 에 넣는다 (WD-1197)', async () => {
    const put = capture<{ roleIds: number[] }>('put', '/users/1/roles', () => HttpResponse.json({}));
    const { user } = renderDetail('/admin/users/1', [
      put.handler,
      ...userDetailHandlers(1, { roles: [ROLE_EDITOR] }, [ROLE_USER, ROLE_ADMIN, ROLE_EDITOR]),
    ]);

    expect(await screen.findByRole('checkbox', { name: /USER/ })).toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: /ADMIN/ }));
    await user.click(screen.getByRole('button', { name: '역할 저장' }));

    await waitFor(() => expect(put.requests).toHaveLength(1));
    expect([...put.requests[0].roleIds].sort((a, b) => a - b)).toEqual([1, 2, 3]);
  });

  describe('미저장 변경 가드 (#636)', () => {
    it('역할 체크박스가 dirty 인 채 「목록으로 돌아가기」를 누르면 이탈 확인 창이 뜨고 상세에 머문다', async () => {
      const { user, location } = renderDetail('/admin/users/1', userDetailHandlers(1));
      await screen.findByRole('heading', { name: '사용자 상세' });
      const admin = screen.getByRole('checkbox', { name: /ADMIN/ });
      await user.click(admin);
      expect(admin).toBeChecked();

      await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
      expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
      expect(screen.getByText('저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?')).toBeInTheDocument();
      expect(location()).toBe('/admin/users/1');
    });

    it('이탈 창에서 취소하면 상세에 남고 체크박스 상태가 보존된다', async () => {
      const { user, location } = renderDetail('/admin/users/1', userDetailHandlers(1));
      const admin = await screen.findByRole('checkbox', { name: /ADMIN/ });
      await user.click(admin);

      await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
      expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: '취소' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

      expect(admin).toBeChecked();
      expect(location()).toBe('/admin/users/1');
    });

    it('이탈 창에서 「이탈」을 누르면 사용자 목록으로 이동한다', async () => {
      const { user, location } = renderDetail('/admin/users/1', [...userDetailHandlers(1), usersListHandler()]);
      await user.click(await screen.findByRole('checkbox', { name: /ADMIN/ }));

      await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
      expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: '이탈' }));

      await waitFor(() => expect(location()).toBe('/admin/users'));
    });

    it('역할 저장에 성공한 뒤에는 목록으로 돌아가기가 확인 창 없이 즉시 이동한다', async () => {
      const put = capture('put', '/users/1/roles', () => HttpResponse.json({}));
      const { user, location } = renderDetail('/admin/users/1', [put.handler, ...userDetailHandlers(1), usersListHandler()]);
      await user.click(await screen.findByRole('checkbox', { name: /ADMIN/ }));
      await user.click(screen.getByRole('button', { name: '역할 저장' }));
      expect(await screen.findByText('역할이 저장되었습니다.')).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
      await waitFor(() => expect(location()).toBe('/admin/users'));
      // location() 은 렌더 전에 바뀐다(WD-1659) — 사용자 목록 화면에만 있는 제목을 먼저 기다린 뒤 대화상자 부재를 본다 (WD-1663)
      await screen.findByRole('heading', { name: '사용자 관리' });
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    });
  });
});

describe('사용자 상세 — 그사이 제거된 멤버·없는 사용자 (WD-288·WD-581)', () => {
  // 서버 UserNotFoundException.notInWorkspace() 응답 — code 로 다른 404 와 가린다
  const memberGoneBody = { status: 404, error: 'Not Found', message: MEMBER_GONE_MESSAGE, code: USER_NOT_IN_WORKSPACE_CODE };

  it('역할 저장이 404 면 안내 토스트를 띄우고 이탈 확인 없이 사용자 목록으로 이동한다', async () => {
    const put = capture<{ roleIds: number[] }>('put', '/users/1/roles', () => errorResponse(404, memberGoneBody));
    const { user, location } = renderDetail('/admin/users/1', [put.handler, ...userDetailHandlers(1), usersListHandler()]);

    await user.click(await screen.findByRole('checkbox', { name: /ADMIN/ }));
    await user.click(screen.getByRole('button', { name: '역할 저장' }));

    // 고른 역할(USER·ADMIN)이 그대로 요청에 실렸다
    await waitFor(() => expect(put.requests).toHaveLength(1));
    expect([...put.requests[0].roleIds].sort((a, b) => a - b)).toEqual([1, 2]);
    expect(await screen.findByText(MEMBER_GONE_MESSAGE)).toBeInTheDocument();
    await waitFor(() => expect(location()).toBe('/admin/users'));
    // 역할을 바꾼 채였지만 제거된 멤버라 이탈 확인 창은 띄우지 않는다
    // 사용자 목록 화면(새 화면)을 먼저 기다린 뒤 대화상자 부재를 본다 (WD-1663)
    await screen.findByRole('heading', { name: '사용자 관리' });
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('정지·재활성 요청이 404 면 안내 토스트를 띄우고 사용자 목록으로 이동한다', async () => {
    // 비활성 사용자로 열어 재활성(확인 창 없이 바로 요청) 경로를 탄다
    const put = capture('put', '/users/1/active', () => errorResponse(404, memberGoneBody));
    const { user, location } = renderDetail('/admin/users/1', [
      put.handler, ...userDetailHandlers(1, { isActive: false }), usersListHandler(),
    ]);

    await user.click(await screen.findByRole('switch'));

    await waitFor(() => expect(put.requests).toEqual([{ active: true }]));
    expect(await screen.findByText(MEMBER_GONE_MESSAGE)).toBeInTheDocument();
    await waitFor(() => expect(location()).toBe('/admin/users'));
  });

  it('상세 진입 때 이미 제거된 멤버면 주소를 그대로 두고 화면 안에 제거 안내를 보이며 토스트는 없고, 「목록으로」로 목록에 간다', async () => {
    const { user, location } = renderDetail('/admin/users/1', [
      http.get(`${API}/users/1`, () => errorResponse(404, memberGoneBody)),
      http.get(`${API}/roles`, () => HttpResponse.json([ROLE_USER, ROLE_ADMIN])),
      usersListHandler(),
    ]);

    expect(await screen.findByRole('heading', { name: MEMBER_GONE_MESSAGE })).toBeInTheDocument();
    expect(location()).toBe('/admin/users/1');
    expect(toasts()).toHaveLength(0);
    expect(screen.queryByText('사용자 정보를 불러오는 데 실패했습니다.')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '목록으로' }));
    await waitFor(() => expect(location()).toBe('/admin/users'));
    // 사용자 목록 화면(새 화면)을 먼저 기다린 뒤 옛 안내 제목 부재를 본다 (WD-1663)
    await screen.findByRole('heading', { name: '사용자 관리' });
    expect(screen.queryByRole('heading', { name: MEMBER_GONE_MESSAGE })).not.toBeInTheDocument();
  });

  it('상세 진입 때 코드 없는 404 면 일반 「사용자를 찾을 수 없습니다.」 안내를 화면 안에 보이고 「목록으로」는 들어온 목록 위치로 돌아가 목록을 다시 받는다 (WD-581)', async () => {
    // 목록에서 보던 위치(2페이지·검색어)에서 상세로 들어갔는데 그 사용자가 없다(코드 없는 404)
    const users = Array.from({ length: 10 }, (_, i) =>
      createUser({ id: i + 1, name: `사용자 ${i + 1}`, username: `user${i + 1}`, email: `user${i + 1}@example.com` }),
    );
    const listRequests: URL[] = [];
    const { user, location } = renderDetail('/admin/users?q=%EC%82%AC%EC%9A%A9%EC%9E%90&page=1', [
      usersListHandler(() => createPageResponse(users, { totalElements: 23 }), listRequests),
      http.get(`${API}/users/1`, () => errorResponse(404, { status: 404, error: 'Not Found', message: 'Not Found' })),
      http.get(`${API}/roles`, () => HttpResponse.json([ROLE_USER, ROLE_ADMIN])),
    ]);
    await waitFor(() => expect(listRequests).toHaveLength(1));
    await user.click(await screen.findByRole('cell', { name: '사용자 1' }));

    expect(await screen.findByRole('heading', { name: '사용자를 찾을 수 없습니다.' })).toBeInTheDocument();
    expect(location()).toBe('/admin/users/1');
    expect(toasts()).toHaveLength(0);

    // 「목록으로」는 들어온 목록 위치(listPath, WD-283)로 돌아간다
    await user.click(screen.getByRole('button', { name: '목록으로' }));
    await waitFor(() => expect(location()).toBe('/admin/users?q=%EC%82%AC%EC%9A%A9%EC%9E%90&page=1'));
    // 목록 캐시(staleTime)를 무효화해 목록을 다시 받는다 — 없는 사용자 행이 남아 보이지 않게
    await waitFor(() => expect(listRequests.length).toBeGreaterThan(1));
  });

  // WD-581: 주소의 id 가 양의 정수가 아니면 400 요청 + 토스트 + 목록 이동 대신, 요청 없이 곧바로 화면 안 안내를 보인다
  it.each(['abc', '1.5', '0'])('양의 정수가 아닌 ID(/admin/users/%s)는 요청 없이 화면 안 안내를 보인다', async (rawId) => {
    const detailRequests: string[] = [];
    const { user, location } = renderDetail(`/admin/users/${rawId}`, [
      usersListHandler(),
      http.get(`${API}/roles`, () => HttpResponse.json([])),
      http.get(`${API}/users/:id`, ({ request }) => {
        detailRequests.push(new URL(request.url).pathname);
        return errorResponse(400, {});
      }),
    ]);

    expect(await screen.findByRole('heading', { name: '사용자를 찾을 수 없습니다.' })).toBeInTheDocument();
    expect(window.location.pathname).toBe(`/admin/users/${rawId}`);
    expect(toasts()).toHaveLength(0);
    expect(detailRequests).toEqual([]);

    await user.click(screen.getByRole('button', { name: '목록으로' }));
    await waitFor(() => expect(location()).toBe('/admin/users'));
  });

  it('상세 진입 조회가 404 가 아닌 실패(500)면 토스트 후 목록으로 이동한다', async () => {
    const { location } = renderDetail('/admin/users/1', [
      http.get(`${API}/users/1`, () => errorResponse(500, { status: 500, error: 'Internal Server Error', message: '서버 오류' })),
      http.get(`${API}/roles`, () => HttpResponse.json([ROLE_USER, ROLE_ADMIN])),
      usersListHandler(),
    ]);

    expect(await screen.findByText('사용자 정보를 불러오는 데 실패했습니다.')).toBeInTheDocument();
    await waitFor(() => expect(location()).toBe('/admin/users'));
  });

  it('멤버 제거 코드가 없는 다른 404 는 제거된 멤버로 보지 않고 화면에 머문다', async () => {
    const put = capture('put', '/users/1/roles', () =>
      errorResponse(404, { status: 404, error: 'Not Found', message: '역할을 찾을 수 없습니다' }),
    );
    const { user, location } = renderDetail('/admin/users/1', [put.handler, ...userDetailHandlers(1)]);

    await user.click(await screen.findByRole('checkbox', { name: /ADMIN/ }));
    await user.click(screen.getByRole('button', { name: '역할 저장' }));

    expect(await screen.findByText('역할을 찾을 수 없습니다')).toBeInTheDocument();
    expect(location()).toBe('/admin/users/1');
  });
});

describe('사용자 상세 — 워크스페이스에서 제거 (WD-2)', () => {
  /** 김지수(id 5) 상세 */
  const jisu = (over: Partial<UserDetailResponse> = {}) =>
    userDetailHandlers(5, { name: '김지수', username: 'jisu@acme.io', email: 'jisu@acme.io', ...over });

  it('제거: 확인 창 문구를 보이고 DELETE 한 뒤 토스트와 함께 목록으로 간다', async () => {
    const del = capture('delete', '/users/5/membership');
    const { user, location } = renderDetail('/admin/users/5', [del.handler, ...jisu(), usersListHandler()]);

    expect(await screen.findByRole('heading', { name: '워크스페이스에서 제거' })).toBeInTheDocument();
    expect(screen.getByText('이 워크스페이스의 멤버십과 역할을 삭제합니다. 계정과 만든 데이터는 남습니다.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '제거' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('김지수(jisu@acme.io) 님의 이 워크스페이스 멤버십과 역할을 삭제합니다. 계정과 만든 데이터는 남습니다.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '제거' }));

    expect(await screen.findByText('워크스페이스에서 제거되었습니다')).toBeInTheDocument();
    expect(del.requests).toHaveLength(1);
    await waitFor(() => expect(location()).toBe('/admin/users'));
  });

  it('제거 실패(409)는 서버 메시지를 토스트로 보이고 상세에 남는다', async () => {
    const del = capture('delete', '/users/5/membership', () =>
      errorResponse(409, { status: 409, error: 'Conflict', message: '이 워크스페이스의 마지막 활성 ADMIN 은 정지하거나 제거할 수 없습니다' }),
    );
    const { user, location } = renderDetail('/admin/users/5', [del.handler, ...jisu()]);

    await user.click(await screen.findByRole('button', { name: '제거' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '제거' }));

    expect(await screen.findByText('이 워크스페이스의 마지막 활성 ADMIN 은 정지하거나 제거할 수 없습니다')).toBeInTheDocument();
    expect(location()).toBe('/admin/users/5');
  });

  it('제거 후 목록으로 돌아오면 목록을 다시 조회해 제거된 행이 사라진다 (낡은 캐시 회귀)', async () => {
    // 목록 쿼리 staleTime(30s) 때문에 제거·정지 직후 목록이 낡은 캐시를 보여 주던 문제
    let removed = false;
    const listRequests: URL[] = [];
    const del = capture('delete', '/users/5/membership', () => {
      removed = true;
      return noContent();
    });
    const { user, location } = renderDetail('/admin/users', [
      del.handler,
      usersListHandler(
        () =>
          createPageResponse(
            [
              createUser({ id: 5, name: '김지수', username: 'jisu@acme.io', email: 'jisu@acme.io' }),
              createUser({ id: 6, name: '박민수', username: 'minsu@acme.io', email: 'minsu@acme.io' }),
            ].filter((u) => !(removed && u.id === 5)),
          ),
        listRequests,
      ),
      ...jisu(),
    ]);

    await user.click(await screen.findByRole('cell', { name: '김지수' }));
    await waitFor(() => expect(location()).toBe('/admin/users/5'));

    const before = listRequests.length;
    await user.click(await screen.findByRole('button', { name: '제거' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '제거' }));

    await waitFor(() => expect(location()).toBe('/admin/users'));
    expect(await screen.findByRole('cell', { name: '박민수' })).toBeInTheDocument();
    // location() 은 이동 직후 바로 바뀌어(WD-1659) 다시 조회가 끝나기 전 캐시 목록이 먼저 보일 수 있다 — 사라질 때까지 기다린다.
    // 다시 조회하지 않으면 김지수가 끝내 남아 여기서 실패하므로 낡은 캐시 회귀는 그대로 잡는다.
    await waitFor(() => expect(screen.queryByRole('cell', { name: '김지수' })).not.toBeInTheDocument());
    expect(listRequests.length).toBeGreaterThan(before);
  });

  // 잠금 사유: 정지·제거 버튼이 잠기고, 포커스 가능한 래퍼가 사유를 이름으로 갖는다(툴팁 표시는 E2E @input)
  it.each([
    ['OWNER', { membershipRole: 'OWNER' as const }, '워크스페이스 소유자는 제거할 수 없습니다'],
    ['마지막 ADMIN', { lastActiveAdmin: true }, '마지막 활성 ADMIN 은 제거할 수 없습니다'],
  ])('%s: 제거·정지가 비활성이고 잠금 래퍼가 사유를 이름으로 갖는다', async (_label, overrides, reason) => {
    renderDetail('/admin/users/5', jisu(overrides));

    expect(await screen.findByRole('button', { name: '제거' })).toBeDisabled();
    expect(screen.getByRole('switch', { name: '이 워크스페이스에서 활성' })).toBeDisabled();
    // 스크린 리더가 빈 그룹을 읽지 않게 래퍼가 사유를 이름으로 갖는다
    expect(screen.getByTestId('remove-lock-trigger')).toHaveAccessibleName(reason);
    expect(screen.getByTestId('suspend-lock-trigger')).toHaveAccessibleName(reason.replace('제거', '정지'));
  });

  it('자기 자신: 제거·정지가 비활성이고 사유를 이름으로 갖는다', async () => {
    renderDetail('/admin/users/2', userDetailHandlers(2, { name: '관리자', username: 'admin@example.com' }));

    expect(await screen.findByRole('button', { name: '제거' })).toBeDisabled();
    expect(screen.getByRole('switch', { name: '이 워크스페이스에서 활성' })).toBeDisabled();
    expect(screen.getByTestId('suspend-lock-trigger')).toHaveAccessibleName('자기 자신은 정지할 수 없습니다');
    expect(screen.getByTestId('remove-lock-trigger')).toHaveAccessibleName('자기 자신은 제거할 수 없습니다');
  });
});

describe('사용자 상세 — 역할 체크박스 잠금 (WD-282·WD-867)', () => {
  const ROLES = [
    createRole({ id: 1, name: 'USER', isSystem: true }),
    createRole({ id: 2, name: 'ADMIN', isSystem: true }),
    createRole({ id: 3, name: 'EDITOR', isSystem: false }),
  ];
  const OWNER_REASON = '워크스페이스 소유자의 ADMIN 역할은 뺄 수 없습니다';
  const SELF_REASON = '자기 자신의 ADMIN 역할은 뺄 수 없습니다';
  /** 시스템 ADMIN 을 붙이거나 뗄 수 없는 호출자에게 보이는 이유(WD-116) */
  const CALLER_SCOPE_REASON = '시스템 ADMIN 역할은 ADMIN 만 부여하거나 회수할 수 있습니다';
  const detailHandlers = (id: number, detail: Partial<UserDetailResponse>) => [
    http.get(`${API}/users/${id}`, () => HttpResponse.json(createUserDetail({ id, ...detail }))),
    http.get(`${API}/roles`, () => HttpResponse.json(ROLES)),
  ];

  it('ADMIN 을 가진 소유자는 ADMIN 체크가 잠기고 이유가 보이며, 다른 역할을 바꿔 저장하면 ADMIN 은 그대로 전송된다 (WD-282)', async () => {
    const put = capture('put', '/users/5/roles', () => HttpResponse.json({}));
    const { user } = renderDetail('/admin/users/5', [
      put.handler, ...detailHandlers(5, { membershipRole: 'OWNER', roles: [ROLES[0], ROLES[1]] }),
    ]);

    const adminBox = await screen.findByRole('checkbox', { name: /ADMIN/ });
    expect(adminBox).toBeChecked();
    expect(adminBox).toBeDisabled();
    expect(adminBox).toHaveAccessibleDescription(OWNER_REASON);

    await user.click(screen.getByRole('checkbox', { name: /EDITOR/ }));
    await user.click(screen.getByRole('button', { name: '역할 저장' }));
    await waitFor(() => expect(put.requests).toHaveLength(1));
    expect(put.requests[0]).toEqual({ roleIds: [1, 2, 3], expectedRoleIds: [1, 2] });
  });

  it('ADMIN 이 이미 빠진 소유자에게는 ADMIN 을 다시 붙일 수 있다 (WD-282)', async () => {
    const put = capture('put', '/users/5/roles', () => HttpResponse.json({}));
    const { user } = renderDetail('/admin/users/5', [put.handler, ...detailHandlers(5, { membershipRole: 'OWNER', roles: [ROLES[0]] })]);

    const adminBox = await screen.findByRole('checkbox', { name: /ADMIN/ });
    expect(adminBox).toBeEnabled();
    expect(screen.queryByText(OWNER_REASON)).not.toBeInTheDocument();
    await user.click(adminBox);
    await user.click(screen.getByRole('button', { name: '역할 저장' }));
    await waitFor(() => expect(put.requests).toHaveLength(1));
    expect(put.requests[0]).toEqual({ roleIds: [1, 2], expectedRoleIds: [1] });
  });

  it('소유자가 아닌 ADMIN 멤버의 ADMIN 체크는 잠기지 않는다 — 대조군 (WD-282)', async () => {
    renderDetail('/admin/users/5', detailHandlers(5, { membershipRole: 'MEMBER', roles: [ROLES[0], ROLES[1]] }));
    expect(await screen.findByRole('checkbox', { name: /ADMIN/ })).toBeEnabled();
  });

  it('자기 자신의 ADMIN 체크는 잠기고 이유가 보이며, 다른 역할을 바꿔 저장하면 ADMIN 은 그대로 전송된다 (WD-867)', async () => {
    const put = capture('put', '/users/2/roles', () => HttpResponse.json({}));
    const { user } = renderDetail('/admin/users/2', [
      put.handler, ...detailHandlers(2, { membershipRole: 'MEMBER', roles: [ROLES[0], ROLES[1]] }),
    ]);

    const adminBox = await screen.findByRole('checkbox', { name: /ADMIN/ });
    expect(adminBox).toBeChecked();
    expect(adminBox).toBeDisabled();
    expect(adminBox).toHaveAccessibleDescription(SELF_REASON);
    // USER 는 기본 역할이라 잠겨 있다(WD-1197)
    expect(screen.getByRole('checkbox', { name: /USER/ })).toBeDisabled();

    await user.click(screen.getByRole('checkbox', { name: /EDITOR/ }));
    await user.click(screen.getByRole('button', { name: '역할 저장' }));
    await waitFor(() => expect(put.requests).toHaveLength(1));
    expect(put.requests[0]).toEqual({ roleIds: [1, 2, 3], expectedRoleIds: [1, 2] });
  });

  it('자기 자신이 소유자여도 이유는 자기 자신 문구 하나만 보인다 (WD-867)', async () => {
    renderDetail('/admin/users/2', detailHandlers(2, { membershipRole: 'OWNER', roles: [ROLES[0], ROLES[1]] }));

    const adminBox = await screen.findByRole('checkbox', { name: /ADMIN/ });
    expect(adminBox).toBeChecked();
    expect(adminBox).toBeDisabled();
    expect(adminBox).toHaveAccessibleDescription(SELF_REASON);
    expect(screen.queryByText(OWNER_REASON)).not.toBeInTheDocument();
  });

  it('ADMIN 이 그새 빠진 자기 자신(로그인 정보만 ADMIN)은 스스로 붙일 수 없어 잠기고 그 이유가 보인다 (WD-867)', async () => {
    // 다른 관리자가 내 ADMIN 을 뺐지만 로그인 정보는 아직 ADMIN — 서버는 스스로 붙이기를 403 으로 막는다
    renderDetail('/admin/users/2', detailHandlers(2, { membershipRole: 'MEMBER', roles: [ROLES[0]] }));

    const adminBox = await screen.findByRole('checkbox', { name: /ADMIN/ });
    expect(adminBox).not.toBeChecked();
    expect(adminBox).toBeDisabled();
    expect(adminBox).toHaveAccessibleDescription(CALLER_SCOPE_REASON);
    expect(screen.queryByText(SELF_REASON)).not.toBeInTheDocument();
  });
});

describe('사용자 상세 — 삭제된 역할로 저장 (WD-1322)', () => {
  const ROLE_REFERENCE_GONE_BODY = {
    status: 409,
    error: 'Conflict',
    code: 'ROLE_REFERENCE_GONE',
    message: '선택한 역할 중 삭제된 역할이 있어 저장하지 못했습니다. 역할 목록을 다시 불러온 뒤 저장하세요.',
  };
  const STALE_TOAST =
    '선택한 역할 중 다른 곳에서 삭제된 역할이 있어 역할 목록을 새로 불러왔습니다. 확인한 뒤 다시 저장하세요.';
  const STALE_ROLE = createRole({ id: 3, name: 'STALE', description: '곧 지워질 역할', isSystem: false });
  const EDITOR_ROLE = createRole({ id: 4, name: 'EDITOR', description: '편집자', isSystem: false });
  const userDetail = (roles = [ROLE_USER]) =>
    http.get(`${API}/users/1`, () =>
      HttpResponse.json(createUserDetail({ id: 1, name: '테스트 사용자', username: 'user1', email: 'user1@example.com', roles })),
    );

  it('지워진 역할로 저장하면 안내 후 역할 목록을 다시 읽고 그 체크를 없앤다', async () => {
    // GET /roles — 409 를 받기 전엔 STALE 이 있고, 받은 뒤(다시 읽기)부터 없다. 진입 때 몇 번 읽는지는 가리지 않도록 409 이후 호출만 센다.
    let rejected = false;
    let rolesCallsAfterReject = 0;
    const rolesHandler = http.get(`${API}/roles`, () => {
      if (rejected) rolesCallsAfterReject += 1;
      return HttpResponse.json(
        rejected ? [ROLE_USER, ROLE_ADMIN, EDITOR_ROLE] : [ROLE_USER, ROLE_ADMIN, STALE_ROLE, EDITOR_ROLE],
      );
    });
    // PUT — 첫 저장은 409, 이어 저장은 200
    const put = capture<{ roleIds: number[] }>('put', '/users/1/roles', (n) => {
      if (n === 1) {
        rejected = true;
        return errorResponse(409, ROLE_REFERENCE_GONE_BODY);
      }
      return HttpResponse.json({});
    });
    const { user } = renderDetail('/admin/users/1', [put.handler, rolesHandler, userDetail()]);

    await user.click(await screen.findByRole('checkbox', { name: /STALE/ }));
    await user.click(screen.getByRole('checkbox', { name: /ADMIN/ }));
    await user.click(screen.getByRole('button', { name: '역할 저장' }));

    expect(await screen.findByText(STALE_TOAST)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: /STALE/ })).not.toBeInTheDocument());
    expect(rolesCallsAfterReject).toBe(1);
    // 편집 충돌 창은 뜨지 않는다
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();

    // 남은 선택(ADMIN)은 유지된다 — 다른 역할을 더 체크하고 이어 저장
    expect(screen.getByRole('checkbox', { name: /ADMIN/ })).toBeChecked();
    await user.click(screen.getByRole('checkbox', { name: /EDITOR/ }));
    await user.click(screen.getByRole('button', { name: '역할 저장' }));

    expect(await screen.findByText('역할이 저장되었습니다.')).toBeInTheDocument();
    expect(put.requests).toHaveLength(2);
    expect(put.requests[0].roleIds).toContain(3);
    expect(put.requests[1].roleIds).not.toContain(3);
    expect([...put.requests[1].roleIds].sort((a, b) => a - b)).toEqual([1, 2, 4]);
  });

  it('역할 목록 다시 읽기가 실패하면 일반 실패 안내를 보이고 화면은 그대로다', async () => {
    let rejected = false;
    const rolesHandler = http.get(`${API}/roles`, () =>
      rejected
        ? errorResponse(500, { status: 500, error: 'Internal Server Error' })
        : HttpResponse.json([ROLE_USER, ROLE_ADMIN, STALE_ROLE]),
    );
    const put = capture('put', '/users/1/roles', () => {
      rejected = true;
      return errorResponse(409, ROLE_REFERENCE_GONE_BODY);
    });
    const { user, location } = renderDetail('/admin/users/1', [put.handler, rolesHandler, userDetail()]);

    await user.click(await screen.findByRole('checkbox', { name: /STALE/ }));
    await user.click(screen.getByRole('button', { name: '역할 저장' }));

    expect(
      await screen.findByText('선택한 역할 중 삭제된 역할이 있어 저장하지 못했습니다. 역할 목록을 불러오지 못했으니 새로고침해 주세요.'),
    ).toBeInTheDocument();
    // 다시 읽기가 실패했으니 「새로 불러왔습니다」는 뜨지 않고, 지워진 역할 체크도 그대로다
    expect(screen.queryByText(STALE_TOAST)).not.toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: /STALE/ })).toBeChecked();
    expect(screen.getByRole('button', { name: '역할 저장' })).toBeEnabled();
    expect(location()).toBe('/admin/users/1');
  });

  it('대상이 갖고 있던 역할이 지워졌으면 편집 충돌 → 덮어쓰기 → 삭제 안내 뒤 기준을 새로 잡아 이어 저장이 막히지 않는다 (WD-1322 리뷰 후속)', async () => {
    // 대상이 STALE 을 갖고 있었다 — 서버에서 지워지며 CASCADE 로 대상의 역할에서도 빠졌다(서버 지금 역할 = [USER]).
    // 실제 서버는 화면의 기준([USER, STALE])이 지금 역할과 달라 EDIT_CONFLICT 를 먼저 주고, 덮어쓰기(기준 없음)에서 ROLE_REFERENCE_GONE 을 준다.
    let rejected = false;
    const userHandler = http.get(`${API}/users/1`, () =>
      HttpResponse.json(
        createUserDetail({
          id: 1, name: '테스트 사용자', username: 'user1', email: 'user1@example.com',
          roles: rejected ? [ROLE_USER] : [ROLE_USER, STALE_ROLE],
        }),
      ),
    );
    const rolesHandler = http.get(`${API}/roles`, () =>
      HttpResponse.json(rejected ? [ROLE_USER, ROLE_ADMIN, EDITOR_ROLE] : [ROLE_USER, ROLE_ADMIN, STALE_ROLE, EDITOR_ROLE]),
    );
    const put = capture<{ roleIds: number[]; expectedRoleIds?: number[] }>('put', '/users/1/roles', (n) => {
      if (n === 1) {
        return errorResponse(409, { status: 409, code: 'EDIT_CONFLICT', message: '다른 관리자가 먼저 바꿨습니다. 새로 불러온 뒤 다시 저장하세요.' });
      }
      if (n === 2) {
        rejected = true;
        return errorResponse(409, ROLE_REFERENCE_GONE_BODY);
      }
      return HttpResponse.json({});
    });
    const { user } = renderDetail('/admin/users/1', [put.handler, userHandler, rolesHandler]);

    await user.click(await screen.findByRole('checkbox', { name: /EDITOR/ }));
    await user.click(screen.getByRole('button', { name: '역할 저장' }));
    // 1) 편집 충돌 창 → 덮어쓰기
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    // 2) 덮어쓰기가 삭제된 역할로 막힌다 — 안내, 창 닫힘, STALE 체크 사라짐(사용자도 다시 읽어 user.roles 에서도 빠진다)
    expect(await screen.findByText(STALE_TOAST)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: /STALE/ })).not.toBeInTheDocument());
    expect(screen.getByRole('checkbox', { name: /EDITOR/ })).toBeChecked();

    // 3) 이어 저장 — 기준이 서버의 지금 역할([USER])로 새로 잡혀 편집 충돌 창이 다시 뜨지 않는다
    await user.click(screen.getByRole('button', { name: '역할 저장' }));
    expect(await screen.findByText('역할이 저장되었습니다.')).toBeInTheDocument();
    expect(put.requests).toHaveLength(3);
    expect(put.requests[0].expectedRoleIds).toContain(3);
    expect(put.requests[1].expectedRoleIds).toBeUndefined();
    expect(put.requests[2].expectedRoleIds).toEqual([1]);
    expect([...put.requests[2].roleIds].sort((a, b) => a - b)).toEqual([1, 4]);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });
});

describe('사용자 상세 — 워크스페이스 소유권 넘기기 (WD-1132)', () => {
  /** 소유자(조회자)가 다른 활성 멤버의 상세를 보는 기본 상태 */
  function member(overrides: Partial<UserDetailResponse> = {}): UserDetailResponse {
    return createUserDetail({
      id: 7,
      username: 'member7',
      name: '김멤버',
      email: 'member7@example.com',
      roles: [createRole({ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true })],
      membershipRole: 'ADMIN',
      accountActive: true,
      workspaceName: '서울 소방 허브',
      workspaceOwnerName: '박소유',
      viewerIsOwner: true,
      ...overrides,
    });
  }
  /** 조회 응답을 시험 중에 바꿀 수 있는 상세 핸들러 */
  function openMember(initial: UserDetailResponse, extra: RequestHandler[] = []) {
    const state = { detail: initial };
    const view = renderDetail('/admin/users/7', [
      ...extra,
      http.get(`${API}/users/7`, () => HttpResponse.json(state.detail)),
      http.get(`${API}/roles`, () => HttpResponse.json([ROLE_USER, ROLE_ADMIN])),
    ]);
    return { ...view, state };
  }
  const OWNERSHIP_OWNED = () => member({ membershipRole: 'OWNER', workspaceOwnerName: '김멤버', viewerIsOwner: false });
  const NAME_LABEL = '확인하려면 워크스페이스 이름을 입력하세요';

  it('소유자가 다른 활성 멤버 상세에서 소유권을 넘긴다 — 확인 창 문구·이름 입력 규칙·요청 본문·토스트·재조회', async () => {
    const post = capture('post', '/users/7/ownership');
    const { user, state } = openMember(member(), [post.handler]);

    expect(await screen.findByRole('heading', { level: 2, name: '워크스페이스 소유자' })).toBeInTheDocument();
    expect(screen.getByText('지금 소유자: 박소유')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '소유권 넘기기…' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('김멤버에게 소유권을 넘길까요?')).toBeInTheDocument();
    for (const line of [
      '새 소유자에게 ADMIN 역할이 없으면 부여합니다',
      '나는 소유자에서 빠지지만 ADMIN 역할은 유지합니다',
      '되돌리려면 새 소유자가 다시 넘겨야 합니다',
      '감사 기록에 남습니다',
    ]) {
      expect(within(dialog).getByText(line, { exact: false })).toBeInTheDocument();
    }

    const confirm = within(dialog).getByRole('button', { name: '소유권 넘기기' });
    const input = within(dialog).getByLabelText(NAME_LABEL);
    expect(confirm).toBeDisabled();
    await user.type(input, '다른 이름');
    expect(confirm).toBeDisabled();
    await user.clear(input);
    await user.type(input, '서울 소방 허브');
    expect(confirm).toBeEnabled();
    // 이름을 지우면 다시 비활성
    await user.clear(input);
    expect(confirm).toBeDisabled();
    // 앞뒤 공백은 허용
    await user.type(input, '  서울 소방 허브  ');
    expect(confirm).toBeEnabled();

    // 넘긴 뒤 재조회 응답: 대상이 소유자가 됨
    state.detail = OWNERSHIP_OWNED();
    await user.click(confirm);

    expect(await screen.findByText('소유권을 넘겼습니다')).toBeInTheDocument();
    expect(post.requests).toEqual([{ confirmName: '서울 소방 허브' }]);
    expect(await screen.findByText('지금 소유자: 김멤버')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '소유권 넘기기…' })).not.toBeInTheDocument();
  });

  it('저장된 워크스페이스 이름 앞뒤에 공백이 있어도 공백 없이 입력하면 넘길 수 있다', async () => {
    const post = capture('post', '/users/7/ownership');
    const { user } = openMember(member({ workspaceName: ' 서울 소방 허브 ' }), [post.handler]);

    await user.click(await screen.findByRole('button', { name: '소유권 넘기기…' }));
    const dialog = await screen.findByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: '소유권 넘기기' });
    await user.type(within(dialog).getByLabelText(NAME_LABEL), '서울 소방 허브');
    expect(confirm).toBeEnabled();
    await user.click(confirm);

    expect(await screen.findByText('소유권을 넘겼습니다')).toBeInTheDocument();
    expect(post.requests).toEqual([{ confirmName: '서울 소방 허브' }]);
  });

  it.each(['서울 소방 허브', ' 서울 소방 허브 ', '   '])(
    '공백만 입력하면 넘기기 버튼이 비활성이다 — 저장 이름이 「%s」여도 같다 (WD-1158)',
    async (workspaceName) => {
      const { user } = openMember(member({ workspaceName }));

      await user.click(await screen.findByRole('button', { name: '소유권 넘기기…' }));
      const dialog = await screen.findByRole('alertdialog');
      await user.type(within(dialog).getByLabelText(NAME_LABEL), '   ');
      expect(within(dialog).getByRole('button', { name: '소유권 넘기기' })).toBeDisabled();
    },
  );

  it('넘긴 뒤 역할 할당의 ADMIN 체크가 새 역할로 맞춰진다', async () => {
    // 처음엔 ADMIN 이 없는 멤버(USER 만)
    const post = capture('post', '/users/7/ownership');
    const { user, state } = openMember(member({ roles: [createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true })] }), [post.handler]);
    const adminCheckbox = await screen.findByRole('checkbox', { name: /ADMIN/ });
    expect(adminCheckbox).not.toBeChecked();

    // 넘긴 뒤 재조회: 서버가 ADMIN 을 부여해 roles 에 포함되고 OWNER 가 된다
    state.detail = member({
      membershipRole: 'OWNER', workspaceOwnerName: '김멤버', viewerIsOwner: false,
      roles: [ROLE_USER, ROLE_ADMIN],
    });
    await user.click(screen.getByRole('button', { name: '소유권 넘기기…' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.type(within(dialog).getByLabelText(NAME_LABEL), '서울 소방 허브');
    await user.click(within(dialog).getByRole('button', { name: '소유권 넘기기' }));

    expect(await screen.findByText('지금 소유자: 김멤버')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('checkbox', { name: /ADMIN/ })).toBeChecked());
  });

  it('역할 저장 중에 소유권을 넘겨 다시 읽어도, 저장한 역할이 사용자가 끈 것으로 남지 않는다 (WD-1974)', async () => {
    const gate = createGate();
    const put = capture('put', '/users/7/roles', async () => {
      await gate.promise;
      return HttpResponse.json({});
    });
    const post = capture('post', '/users/7/ownership');
    const { user, state } = openMember(member({ roles: [ROLE_USER] }), [
      put.handler,
      post.handler,
      http.get(`${API}/roles`, () => HttpResponse.json([ROLE_USER, ROLE_ADMIN, ROLE_EDITOR])),
    ]);
    const editor = await screen.findByRole('checkbox', { name: /EDITOR/ });
    await user.click(editor);
    await user.click(screen.getByRole('button', { name: '역할 저장' }));
    await waitFor(() => expect(put.requests).toHaveLength(1));

    // 저장이 끝나기 전에 넘긴다 — 재조회는 아직 저장 전 역할(EDITOR 없음)을 돌려줘 체크가 풀린다
    state.detail = member({ membershipRole: 'OWNER', workspaceOwnerName: '김멤버', viewerIsOwner: false, roles: [ROLE_USER, ROLE_ADMIN] });
    await user.click(screen.getByRole('button', { name: '소유권 넘기기…' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.type(within(dialog).getByLabelText(NAME_LABEL), '서울 소방 허브');
    await user.click(within(dialog).getByRole('button', { name: '소유권 넘기기' }));
    await waitFor(() => expect(editor).not.toBeChecked());

    state.detail = { ...state.detail, roles: [ROLE_USER, ROLE_ADMIN, ROLE_EDITOR] };
    gate.release();
    expect(await screen.findByText('역할이 저장되었습니다.')).toBeInTheDocument();
    await waitFor(() => expect(editor).toBeChecked());
  });

  it.each([
    ['소유자가 아니면', { viewerIsOwner: false }],
    ['대상이 비활성이면', { isActive: false }],
    ['대상 계정이 비활성(accountActive false)이면', { accountActive: false }],
  ] as const)('%s 넘기기 버튼이 없다', async (_label, overrides) => {
    openMember(member(overrides));
    expect(await screen.findByText('지금 소유자: 박소유')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '소유권 넘기기…' })).not.toBeInTheDocument();
  });

  it('소유자가 없으면 「지정된 소유자가 없습니다」를 보인다', async () => {
    openMember(member({ workspaceOwnerName: null }));
    expect(await screen.findByText('지정된 소유자가 없습니다')).toBeInTheDocument();
  });

  it.each([
    [409, '비활성 멤버에게는 소유권을 넘길 수 없습니다'],
    [400, '워크스페이스 이름이 일치하지 않습니다'],
  ])('서버 %i 오류 메시지가 토스트로 보인다', async (status, message) => {
    const post = capture('post', '/users/7/ownership', () => errorResponse(status, { message }));
    const { user } = openMember(member(), [post.handler]);

    await user.click(await screen.findByRole('button', { name: '소유권 넘기기…' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.type(within(dialog).getByLabelText(NAME_LABEL), '서울 소방 허브');
    await user.click(within(dialog).getByRole('button', { name: '소유권 넘기기' }));

    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  it('응답이 느려도 확인 창이 먼저 닫히고 성공 토스트와 카드 갱신이 이뤄진다', async () => {
    const gate = createGate();
    const post = capture('post', '/users/7/ownership', async () => {
      await gate.promise;
      return noContent();
    });
    const { user, state } = openMember(member(), [post.handler]);

    await user.click(await screen.findByRole('button', { name: '소유권 넘기기…' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.type(within(dialog).getByLabelText(NAME_LABEL), '서울 소방 허브');
    state.detail = OWNERSHIP_OWNED();
    await user.click(within(dialog).getByRole('button', { name: '소유권 넘기기' }));

    // 응답 전에 창은 이미 닫힌다
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.queryByText('소유권을 넘겼습니다')).not.toBeInTheDocument();
    gate.release();
    expect(await screen.findByText('소유권을 넘겼습니다')).toBeInTheDocument();
    expect(await screen.findByText('지금 소유자: 김멤버')).toBeInTheDocument();
  });

  it('응답이 느린 409 도 확인 창이 먼저 닫힌 뒤 오류 토스트가 보인다', async () => {
    const gate = createGate();
    const post = capture('post', '/users/7/ownership', async () => {
      await gate.promise;
      return errorResponse(409, { message: '이미 유일한 소유자입니다' });
    });
    const { user } = openMember(member(), [post.handler]);

    await user.click(await screen.findByRole('button', { name: '소유권 넘기기…' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.type(within(dialog).getByLabelText(NAME_LABEL), '서울 소방 허브');
    await user.click(within(dialog).getByRole('button', { name: '소유권 넘기기' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    gate.release();
    expect(await screen.findByText('이미 유일한 소유자입니다')).toBeInTheDocument();
  });
});

