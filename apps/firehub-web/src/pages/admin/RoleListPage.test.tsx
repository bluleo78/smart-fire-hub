/**
 * 역할 목록 화면 테스트 — E2E role-list-error·role-deleted(목록 쪽)·role-management 의 목록·생성·삭제 쪽 시험을 옮긴 것(WD-1434).
 *
 * 목록(RoleListPage)은 renderScreen 으로, 목록 ↔ 상세를 오가는 캐시 시험(WD-1350)은 renderPage 로 올려 MSW 위에서 시험한다.
 * 브라우저가 필요한 것(Tab 이동, 재시도 뒤 초점, 긴 값 말줄임, 서버 오류 뒤 입력 칸 포커스)은 E2E 에 태그를 달고 남아 있다.
 * WD-943(삭제 확인 창 배경 클릭)은 둘로 나뉜다 — 여기서는 배경 요소에 직접 click 을 줘 포털 click 이 행의 상세 이동으로 번지지 않는지(React 트리 번짐)만 보고,
 * 배경이 실제로 (5, 5) 에 있는지 확인하고 마우스 좌표를 누르는 hit-test 는 role-management.spec.ts 에 @input 으로 남아 있다.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { iGa } from '@/lib/utils';
import { leaveTo } from '@/test/leaveTo';
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage';
import { renderScreen } from '@/test/renderScreen';

import { createRole } from '../../../e2e/factories/auth.factory';
import { ADMIN_PERMISSION_CODES, createGate, permissionsHandler, ROLE_ADMIN, ROLE_USER, sleep } from './adminShared.test-helpers';
import {
  clearanceHandler,
  createRoleListServer,
  createRoleServer,
  ROLE_GONE_MESSAGE,
  roleErrorBody,
  roleNotFoundBody,
  securityLevelsHandler,
} from './role.test-helpers';
import RoleListPage from './RoleListPage';

const API = '/api/v1';

/**
 * 역할 목록 화면을 연다 — 시험이 넘긴 핸들러가 앞서고 뒤에 가짜 목록 서버·권한·삭제 영향 조회(0명)가 받친다.
 * 권한은 E2E setupAdminAuth 처럼 관리 화면 권한을 모두 준다.
 */
function renderList(opts: { listServer?: ReturnType<typeof createRoleListServer>; handlers?: RequestHandler[]; permissions?: string[] } = {}) {
  const listServer = opts.listServer ?? createRoleListServer();
  const view = renderScreen(<RoleListPage />, {
    path: '/admin/roles',
    handlers: [
      ...(opts.handlers ?? []),
      ...listServer.handlers,
      permissionsHandler(opts.permissions),
      // 삭제 확인 창이 사용자 수를 묻는다(WD-123) — 기본은 0명
      clearanceHandler(3, { securityLevelId: 1, userCount: 0 }),
    ],
  });
  return { ...view, listServer };
}

/** 표가 그려질 때까지 기다린다(첫 로드는 느릴 수 있어 넉넉히). */
const ready = () => screen.findByRole('heading', { name: '역할 관리' }, { timeout: 10_000 });
const toast = async (text: string) => (await screen.findAllByText(text))[0];

describe('역할 목록 — 표시', () => {
  it('역할 목록이 올바르게 렌더링된다', async () => {
    renderList();
    await ready();
    expect(await screen.findByRole('cell', { name: 'EDITOR' })).toBeVisible();

    // 테이블 헤더 확인
    expect(screen.getByRole('columnheader', { name: '이름' })).toBeVisible();
    expect(screen.getByRole('columnheader', { name: '유형' })).toBeVisible();
    expect(screen.getByRole('columnheader', { name: '설명' })).toBeVisible();
    // 행 개수 확인: 헤더 1행 + 데이터 3행 = 4행
    expect(screen.getAllByRole('row')).toHaveLength(4);
    expect(screen.getByRole('cell', { name: 'USER' })).toBeVisible();
    expect(screen.getByRole('cell', { name: 'ADMIN' })).toBeVisible();

    // 유형 컬럼 값 — 시스템 역할(USER, ADMIN)은 '시스템', 커스텀 역할(EDITOR)은 '사용자 정의'
    const rows = screen.getAllByRole('row');
    expect(within(rows.find((r) => r.textContent?.includes('USER'))!).getByText('시스템')).toBeVisible();
    expect(within(rows.find((r) => r.textContent?.includes('EDITOR'))!).getByText('사용자 정의')).toBeVisible();
  });

  // WD-1255: 작업 버튼 열 머리글이 비어 있어 스크린리더가 열 이름을 읽지 못했다 — sr-only 이름 「작업」이 머리글(thead)에 정확히 하나 있어야 한다.
  it('작업 열 머리글이 스크린리더 이름 「작업」을 가진다 (WD-1255)', async () => {
    renderList();
    await screen.findByRole('cell', { name: 'EDITOR' });
    const thead = document.querySelector('thead') as HTMLElement;
    expect(within(thead).getAllByRole('columnheader', { name: '작업' })).toHaveLength(1);
  });

  // WD-1255: 삭제 버튼이 없는 시스템 역할만 있어도 작업 열은 늘 그려지므로 sr-only 이름 「작업」 머리글이 그대로 하나 있어야 한다.
  it('작업 열 머리글이 스크린리더 이름 「작업」을 가진다 — 시스템 역할만 (WD-1255)', async () => {
    renderList({ listServer: createRoleListServer([createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true })]) });
    await screen.findByRole('cell', { name: 'USER' });
    const thead = document.querySelector('thead') as HTMLElement;
    expect(within(thead).getAllByRole('columnheader', { name: '작업' })).toHaveLength(1);
  });

  it('역할 이름은 링크이고 상세 주소로 이어진다 (WD-286)', async () => {
    renderList();
    await screen.findByRole('cell', { name: 'EDITOR' });
    expect(screen.getByRole('link', { name: 'EDITOR' })).toHaveAttribute('href', '/admin/roles/3');
  });

  it('역할 행의 이름 밖 칸을 눌러도 상세가 열리고, 행 안 삭제 버튼은 상세로 이동하지 않는다 (WD-286)', async () => {
    const { user, location } = renderList();
    await screen.findByRole('cell', { name: 'EDITOR' });

    // 삭제 버튼은 확인 창만 연다 — 행 이동으로 번지지 않는다.
    await user.click(screen.getByRole('button', { name: 'EDITOR 역할 삭제' }));
    expect(await screen.findByRole('alertdialog')).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(location()).toBe('/admin/roles');

    // 이름 밖의 칸(유형)을 눌러도 예전처럼 행 클릭으로 상세가 열린다.
    const row = screen.getAllByRole('row').find((r) => r.textContent?.includes('EDITOR'))!;
    await user.click(within(row).getByText('사용자 정의'));
    expect(location()).toBe('/admin/roles/3');
  });

  it('삭제 확인 창의 배경을 눌러도 상세로 이동하지 않고 창은 남으며 삭제 요청이 없다 (WD-943)', async () => {
    // 요청 캡처는 누르기 전에 건다 — 늦게 걸면 번진 요청을 놓쳐 통과할 수 있다(WD-943).
    const deletes: string[] = [];
    const { user, location } = renderList({
      handlers: [http.delete(`${API}/roles/3`, ({ request }) => { deletes.push(request.url); return HttpResponse.json({}); })],
    });
    await screen.findByRole('cell', { name: 'EDITOR' });
    await user.click(screen.getByRole('button', { name: 'EDITOR 역할 삭제' }));
    const dialog = await screen.findByRole('alertdialog');

    // 포털이어도 배경의 click 은 React 트리를 따라 창을 연 행의 onClick(상세 이동)으로 번질 수 있다
    const overlay = document.querySelector('[data-slot="alert-dialog-overlay"]') as HTMLElement;
    expect(overlay).not.toBeNull();
    await user.click(overlay);
    expect(dialog).toBeVisible();
    expect(location()).toBe('/admin/roles');
    // 창이 남아 「취소」로 닫혀야 click 이 처리된 뒤임을 보인다
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(location()).toBe('/admin/roles');
    await sleep(100); // 늦게 나가는 DELETE 까지 기다린 뒤 센다
    expect(deletes).toHaveLength(0);
  });
});

describe('역할 목록 — 조회 실패 표시 (WD-1350)', () => {
  const SUCCESS_NAME = '재시도 후 역할';
  const SUCCESS = [createRole({ id: 9, name: SUCCESS_NAME, description: '재시도로 받은 역할', isSystem: false })];

  /** 목록 GET 의 지금 결과 — 상태·본문 또는 응답 없이 끊김(네트워크 오류). set() 으로 이후 응답을 바꾼다. */
  type Outcome = { status: number; body: Record<string, unknown> | unknown[] } | 'abort';
  function mockRoles(initial: Outcome) {
    let current = initial;
    const urls: string[] = [];
    const handler = http.get(`${API}/roles`, ({ request }) => {
      urls.push(request.url);
      if (current === 'abort') return HttpResponse.error();
      return HttpResponse.json(current.body, { status: current.status });
    });
    return { handler, urls, set: (next: Outcome) => { current = next; } };
  }

  it('500 실패면 빈 목록 문구 없이 오류 행을 보이고, 「다시 시도」로 목록을 받는다', async () => {
    const mock = mockRoles({ status: 500, body: { message: '역할 목록 서버 오류' } });
    const { user } = renderList({ handlers: [mock.handler] });
    expect(await screen.findByRole('alert', {}, { timeout: 10_000 })).toHaveTextContent('역할 목록 서버 오류');
    // 실패인데 「역할이 없습니다.」 라고 거짓으로 알리지 않는다
    expect(screen.queryByText('역할이 없습니다.')).toBeNull();
    const retry = screen.getByRole('button', { name: '다시 시도' });

    const before = mock.urls.length;
    mock.set({ status: 200, body: SUCCESS });
    await user.click(retry);

    expect(await screen.findByText(SUCCESS_NAME)).toBeVisible();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(mock.urls.length).toBeGreaterThan(before);
  });

  it('403 은 권한 안내만 두고 「다시 시도」를 두지 않는다', async () => {
    const mock = mockRoles({ status: 403, body: { message: '권한이 없습니다' } });
    renderList({ handlers: [mock.handler] });

    const notice = await screen.findByText('역할 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.', {}, { timeout: 10_000 });
    expect(notice.closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(screen.queryByText('역할이 없습니다.')).toBeNull();
  });

  it('400 은 서버 사유만 두고 「다시 시도」를 두지 않는다', async () => {
    const mock = mockRoles({ status: 400, body: { message: '잘못된 요청 사유' } });
    renderList({ handlers: [mock.handler] });

    const alert = await screen.findByRole('alert', {}, { timeout: 10_000 });
    expect(alert).toHaveTextContent('잘못된 요청 사유');
    expect(alert).toHaveAttribute('aria-live', 'assertive');
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('네트워크가 끊겨 실패해도 「다시 시도」로 다시 조회한다', async () => {
    const mock = mockRoles('abort');
    const { user } = renderList({ handlers: [mock.handler] });

    const retry = await screen.findByRole('button', { name: '다시 시도' }, { timeout: 10_000 });
    mock.set({ status: 200, body: SUCCESS });
    await user.click(retry);

    expect(await screen.findByText(SUCCESS_NAME)).toBeVisible();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('실제로 0건을 받으면 「역할이 없습니다.」 를 보이고 오류 행은 없다', async () => {
    const mock = mockRoles({ status: 200, body: [] });
    renderList({ handlers: [mock.handler] });

    expect(await screen.findByText('역할이 없습니다.', {}, { timeout: 10_000 })).toBeVisible();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });
});

describe('역할 목록 — 상세와 오가는 캐시 (WD-1350, renderPage)', () => {
  /** 관리자로 앱 전체(라우터·가드·셸)를 올린다 — 목록 ↔ 상세 이동과 두 화면이 나눠 쓰는 캐시를 시험하려면 한 라우터 안에 둘 다 있어야 한다. */
  function renderApp(path: string, listServer: ReturnType<typeof createRoleListServer>, roleServer: ReturnType<typeof createRoleServer>, extra: RequestHandler[] = []) {
    return renderPage(path, {
      roles: [createRole({ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true })],
      permissions: ADMIN_PERMISSION_CODES,
      handlers: [
        ...extra,
        ...listServer.handlers,
        ...roleServer.handlers,
        securityLevelsHandler(),
        clearanceHandler(3, { securityLevelId: 2, userCount: 1 }),
      ],
    });
  }
  const editorRow = (name: string) => createRole({ id: 3, name, description: '편집자 역할', isSystem: false });

  it('상세에서 이름을 저장하면 PUT 본문에 새 이름이 실리고 목록에도 새 이름이 보인다', async () => {
    // 목록 GET 은 저장 전엔 옛 이름, 저장 뒤엔 새 이름을 돌려준다
    const listServer = createRoleListServer([editorRow('EDITOR')]);
    const roleServer = createRoleServer();
    const { user, location } = renderApp('/admin/roles', listServer, roleServer);
    await user.click(await screen.findByRole('link', { name: 'EDITOR' }, { timeout: PAGE_LOAD_TIMEOUT }));
    expect(await screen.findByRole('heading', { name: '역할 상세' })).toBeVisible();
    const nameInput = screen.getByRole('textbox', { name: /^역할 이름/ });
    await user.clear(nameInput);
    await user.paste('EDITOR_NEW');
    listServer.set([editorRow('EDITOR_NEW')]);
    await user.click(within(nameInput.closest('form')!).getByRole('button', { name: '저장' }));
    await toast('역할 정보가 업데이트되었습니다.');
    expect(roleServer.puts[0]).toMatchObject({ name: 'EDITOR_NEW' });

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    expect(await screen.findByRole('link', { name: 'EDITOR_NEW' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'EDITOR' })).toBeNull();
    expect(location()).toBe('/admin/roles');
  });

  it('저장 응답이 오기 전에 목록으로 돌아가도 응답이 온 뒤 새 이름이 보인다', async () => {
    // 목록 GET 은 PUT 이 끝난 뒤에만 새 이름을 돌려준다. PUT 응답을 시험이 직접 푸는 관문으로 붙잡아,
    // 응답 전에 화면을 떠나(언마운트) 저장 뒤 처리가 isMounted 거짓으로 도는 상황을 만든다 — 타이머에 기대지 않는다
    const listServer = createRoleListServer([editorRow('EDITOR')]);
    const roleServer = createRoleServer();
    const gate = createGate();
    const { user, location } = renderApp('/admin/roles', listServer, roleServer, [
      http.put(`${API}/roles/3`, async () => {
        await gate.promise;
        listServer.set([editorRow('EDITOR_NEW')]);
        return new HttpResponse(null, { status: 204 });
      }),
    ]);
    await user.click(await screen.findByRole('link', { name: 'EDITOR' }, { timeout: PAGE_LOAD_TIMEOUT }));
    expect(await screen.findByRole('heading', { name: '역할 상세' })).toBeVisible();
    const nameInput = screen.getByRole('textbox', { name: /^역할 이름/ });
    await user.clear(nameInput);
    await user.paste('EDITOR_NEW');
    await user.click(within(nameInput.closest('form')!).getByRole('button', { name: '저장' }));

    // 응답 전에 곧바로 목록으로 — 응답이 오기 전이라 폼은 아직 dirty 라 미저장 경고가 늘 뜬다
    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await user.click(await screen.findByRole('button', { name: '이탈' }));
    await waitFor(() => expect(location()).toBe('/admin/roles'));
    // 목록이 옛 이름을 받아 둔 상태에서(언마운트 뒤) 응답을 푼다 — 무효화가 없으면 이 옛 이름이 그대로 남는다
    expect(await screen.findByRole('link', { name: 'EDITOR' })).toBeVisible();
    gate.release();

    expect(await screen.findByRole('link', { name: 'EDITOR_NEW' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'EDITOR' })).toBeNull();
  });

  it('목록을 다시 열면 30초 안에도 서버에서 다시 읽는다', async () => {
    const editor = editorRow('EDITOR');
    const viewer = createRole({ id: 4, name: 'VIEWER', description: '조회자 역할', isSystem: false });
    const listServer = createRoleListServer([editor, viewer]);
    const { user } = renderApp('/admin/roles', listServer, createRoleServer());
    expect(await screen.findByRole('link', { name: 'VIEWER' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeVisible();
    await user.click(screen.getByRole('link', { name: 'EDITOR' }));
    expect(await screen.findByRole('heading', { name: '역할 상세' })).toBeVisible();

    // 다른 세션이 EDITOR 를 지웠다 — 캐시(30초)가 아직 신선해도 목록을 열면 다시 읽어야 한다
    listServer.set([viewer]);
    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));

    expect(await screen.findByRole('link', { name: 'VIEWER' })).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('link', { name: 'EDITOR' })).toBeNull());
  });

  it('받아 둔 목록이 비어 있어도 다시 열 때 재조회가 실패하면 「역할이 없습니다.」 대신 오류 행을 보인다 (WD-1350 리뷰 후속)', async () => {
    let failing = false;
    const listServer = createRoleListServer([]);
    const { user } = renderApp('/admin/roles', listServer, createRoleServer(), [
      http.get(`${API}/roles`, () =>
        failing ? HttpResponse.json({ message: '역할 목록 서버 오류' }, { status: 500 }) : undefined,
      ),
    ]);
    // 처음에는 실제 0건 — 빈 목록 문구가 맞다
    expect(await screen.findByText('역할이 없습니다.', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeVisible();

    // 목록 캐시([])를 둔 채 상세로 갔다가 돌아온다(SPA 이동 — 새로고침하면 캐시가 사라진다). 그사이 서버가 실패한다.
    act(() => {
      window.history.pushState({}, '', '/admin/roles/3');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(await screen.findByRole('heading', { name: '역할 상세' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeVisible();
    failing = true;
    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));

    // 재조회 실패인데 캐시가 빈 배열이라고 「없음」으로 거짓 안내하지 않는다 — 오류 행과 「다시 시도」
    expect(await screen.findByRole('alert', {}, { timeout: 10_000 })).toHaveTextContent('역할 목록 서버 오류');
    expect(screen.queryByText('역할이 없습니다.')).toBeNull();
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeVisible();
  });
});

describe('역할 목록 — 삭제', () => {
  it('시스템 역할에는 삭제 버튼이 표시되지 않고 커스텀 역할에만 이름이 담긴 aria-label 버튼이 있다', async () => {
    // USER, ADMIN은 isSystem=true → 삭제 버튼 없음 / EDITOR는 isSystem=false → 삭제 버튼 있음
    renderList();
    await screen.findByRole('cell', { name: 'EDITOR' });
    expect(screen.getAllByRole('button', { name: /역할 삭제/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'EDITOR 역할 삭제' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'USER 역할 삭제' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'ADMIN 역할 삭제' })).toBeNull();
  });

  it('커스텀 역할 삭제 버튼을 누르면 확인 창이 열리고, 확인하면 DELETE 를 호출한다', async () => {
    const deletes: string[] = [];
    const { user } = renderList({
      handlers: [http.delete(`${API}/roles/3`, ({ request }) => { deletes.push(new URL(request.url).pathname); return HttpResponse.json({}); })],
    });
    await screen.findByRole('cell', { name: 'EDITOR' });
    await user.click(screen.getByRole('button', { name: 'EDITOR 역할 삭제' }));

    // 삭제 확인 다이얼로그 열림 확인 (AlertDialog) — 확인 전에는 호출되지 않는다
    const dialog = within(await screen.findByRole('alertdialog'));
    await sleep(100);
    expect(deletes).toEqual([]);
    await waitFor(() => expect(dialog.getByRole('button', { name: '삭제' })).toBeEnabled());
    await user.click(dialog.getByRole('button', { name: '삭제' }));

    await waitFor(() => expect(deletes).toEqual(['/api/v1/roles/3']));
  });

  /** WD-123: 사용 중인 역할을 지우면 그 사용자들이 권한을 잃으므로 확인 창에 영향받는 사람 수를 보인다. */
  it('사용자가 있는 역할을 삭제하려 하면 확인 창에 영향받는 사용자 수가 보인다 (WD-123)', async () => {
    const asked: string[] = [];
    const deletes: string[] = [];
    const { user } = renderList({
      handlers: [
        http.get(`${API}/roles/3/clearance`, ({ request }) => {
          asked.push(new URL(request.url).pathname);
          return HttpResponse.json({ roleId: 3, securityLevelId: 1, userCount: 2, fixed: false });
        }),
        http.delete(`${API}/roles/3`, ({ request }) => { deletes.push(request.url); return HttpResponse.json({}); }),
      ],
    });
    await screen.findByRole('cell', { name: 'EDITOR' });
    await user.click(screen.getByRole('button', { name: 'EDITOR 역할 삭제' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(await dialog.findByTestId('role-delete-impact')).toHaveTextContent(
      '이 역할을 쓰는 사용자 2명이 이 역할의 권한을 즉시 잃습니다.',
    );
    // 창을 연 역할(id=3)의 사용자 수를 물었다
    expect(asked).toEqual(['/api/v1/roles/3/clearance']);

    // 안내를 본 뒤에도 삭제는 그대로 된다
    await user.click(dialog.getByRole('button', { name: '삭제' }));
    await waitFor(() => expect(deletes).toHaveLength(1));
  });

  it('사용자가 없는 역할은 영향 안내 없이 일반 확인 창만 보인다 (WD-123)', async () => {
    const { user } = renderList();
    await screen.findByRole('cell', { name: 'EDITOR' });
    await user.click(screen.getByRole('button', { name: 'EDITOR 역할 삭제' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByText(/정말 삭제/)).toBeVisible();
    // 사용자 수 확인이 끝나기를 기다린다
    await waitFor(() => expect(dialog.queryByText('이 역할을 쓰는 사용자를 확인하는 중…')).toBeNull());
    expect(dialog.queryByTestId('role-delete-impact')).toBeNull();
    expect(dialog.queryByText(/불러오지 못했습니다/)).toBeNull();
  });

  it('사용자 수 조회가 실패하면 영향 가능성 경고를 보이고 삭제는 막지 않는다 (WD-123)', async () => {
    const { user } = renderList({
      handlers: [http.get(`${API}/roles/3/clearance`, () => HttpResponse.json({ message: 'error' }, { status: 500 }))],
    });
    await screen.findByRole('cell', { name: 'EDITOR' });
    await user.click(screen.getByRole('button', { name: 'EDITOR 역할 삭제' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    expect(
      await dialog.findByText('이 역할을 쓰는 사용자 수를 불러오지 못했습니다. 사용자가 있다면 이 역할의 권한을 잃습니다.'),
    ).toBeVisible();
    expect(dialog.getByRole('button', { name: '삭제' })).toBeEnabled();
  });

  it('창을 다시 열면 사용자 수를 새로 묻고, 확인하는 동안에는 삭제 버튼이 막힌다 (WD-123)', async () => {
    // 첫 조회는 0명, 두 번째 조회는 그 사이 다른 화면에서 역할을 받은 2명 — 두 번째 응답은 release 전까지 붙잡아 둔다.
    let calls = 0;
    const gate = createGate();
    const { user } = renderList({
      handlers: [
        http.get(`${API}/roles/3/clearance`, async () => {
          calls += 1;
          const userCount = calls === 1 ? 0 : 2;
          if (calls > 1) await gate.promise;
          return HttpResponse.json({ roleId: 3, securityLevelId: 1, userCount, fixed: false });
        }),
      ],
    });
    await screen.findByRole('cell', { name: 'EDITOR' });
    await user.click(screen.getByRole('button', { name: 'EDITOR 역할 삭제' }));
    let dialog = within(await screen.findByRole('alertdialog'));
    await waitFor(() => expect(dialog.getByRole('button', { name: '삭제' })).toBeEnabled());
    expect(dialog.queryByTestId('role-delete-impact')).toBeNull();
    await user.click(dialog.getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    await user.click(screen.getByRole('button', { name: 'EDITOR 역할 삭제' }));
    dialog = within(await screen.findByRole('alertdialog'));
    // 캐시된 0명을 쓰지 않고 다시 묻는 중 — 안내를 보기 전에 지우지 못하게 막는다
    expect(await dialog.findByText('이 역할을 쓰는 사용자를 확인하는 중…')).toBeVisible();
    expect(dialog.getByRole('button', { name: '삭제' })).toBeDisabled();
    gate.release();
    expect(await dialog.findByTestId('role-delete-impact')).toHaveTextContent(
      '이 역할을 쓰는 사용자 2명이 이 역할의 권한을 즉시 잃습니다.',
    );
    expect(dialog.getByRole('button', { name: '삭제' })).toBeEnabled();
    expect(calls).toBe(2);
  });

  it('역할 삭제 확인 버튼은 destructive, 취소는 outline 이다 (WD-5)', async () => {
    const { user } = renderList();
    await screen.findByRole('cell', { name: 'EDITOR' });
    await user.click(screen.getByRole('button', { name: 'EDITOR 역할 삭제' }));

    const dialog = within(await screen.findByRole('alertdialog'));
    expect(dialog.getByRole('button', { name: '삭제' })).toHaveAttribute('data-variant', 'destructive');
    // 취소는 보조 액션(outline) 그대로
    expect(dialog.getByRole('button', { name: '취소' })).toHaveAttribute('data-variant', 'outline');
  });

  it('목록에서 이미 삭제된 역할을 지우면 한국어 안내 후 목록을 다시 읽어 그 행을 지운다 (WD-287)', async () => {
    const { user, listServer } = renderList({
      handlers: [http.delete(`${API}/roles/3`, () => HttpResponse.json(roleNotFoundBody, { status: 404 }))],
    });
    await screen.findByRole('cell', { name: 'EDITOR' });
    await user.click(screen.getByRole('button', { name: 'EDITOR 역할 삭제' }));
    const dialog = within(await screen.findByRole('alertdialog'));
    // 다른 곳에서 이미 지워진 상태 — 다시 읽으면 EDITOR 가 없다.
    listServer.set([
      createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true }),
      createRole({ id: 2, name: 'ADMIN', description: '시스템 관리자', isSystem: true }),
    ]);
    await waitFor(() => expect(dialog.getByRole('button', { name: '삭제' })).toBeEnabled());
    await user.click(dialog.getByRole('button', { name: '삭제' }));

    await toast(ROLE_GONE_MESSAGE);
    expect(screen.queryByText(/Role not found/)).toBeNull();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'EDITOR 역할 삭제' })).toBeNull());
  });
});

describe('역할 목록 — 새 역할 대화상자', () => {
  const DESCRIPTION_LIMIT_MESSAGE = '설명은 255자 이내여야 합니다';
  const DUPLICATE_ROLE_MESSAGE = '이미 존재하는 역할 이름입니다: ADMIN';
  const DUPLICATE_ROLE_BODY = roleErrorBody(400, DUPLICATE_ROLE_MESSAGE);
  /** 창을 닫거나 떠난 뒤의 알림 — 만들던 이름을 함께 담는다(WD-1889) */
  const LATE_SUCCESS = `역할 "NEW_ROLE"${iGa('NEW_ROLE')} 생성되었습니다.`;
  const LATE_FAILURE = `역할 "ADMIN" 생성에 실패했습니다 — 사유: ${DUPLICATE_ROLE_MESSAGE}`;

  /** 새 역할 대화상자를 열어 이름·설명을 채운 뒤 「만들기」 직전 상태까지 만든다. */
  async function openNewRoleWith(view: ReturnType<typeof renderList>, name: string, description: string) {
    await screen.findByRole('cell', { name: 'EDITOR' });
    await view.user.click(screen.getByRole('button', { name: '새 역할' }));
    const dialog = await screen.findByRole('dialog');
    const nameInput = within(dialog).getByRole('textbox', { name: /^역할 이름/ });
    const descInput = within(dialog).getByRole('textbox', { name: /^설명/ });
    if (name) {
      await view.user.click(nameInput);
      await view.user.paste(name);
    }
    if (description) {
      await view.user.click(descInput);
      await view.user.paste(description);
    }
    return { dialog, nameInput, descInput, submit: () => view.user.click(within(dialog).getByRole('button', { name: '만들기' })) };
  }

  /** 새 역할 대화상자를 열어 이름을 채우고 「만들기」를 누른 상태까지 만든다(POST 핸들러는 렌더 전에 넘긴다). */
  async function submitNewRole(view: ReturnType<typeof renderList>, name: string) {
    const parts = await openNewRoleWith(view, name, '');
    await parts.submit();
    return parts;
  }

  it('새 역할 버튼으로 대화상자를 열어 입력하면 POST 본문에 이름·설명이 실리고 목록을 다시 읽는다', async () => {
    const posts: unknown[] = [];
    const view = renderList({
      handlers: [
        http.post(`${API}/roles`, async ({ request }) => {
          posts.push(await request.json());
          return HttpResponse.json({ id: 10, name: 'NEW_ROLE', description: '새 역할', isSystem: false });
        }),
      ],
    });
    await screen.findByRole('cell', { name: 'EDITOR' });
    await view.user.click(screen.getByRole('button', { name: '새 역할' }));

    // 다이얼로그 열림 확인
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: '새 역할' })).toBeVisible();
    const before = view.listServer.gets.count;
    await view.user.click(within(dialog).getByRole('textbox', { name: /^역할 이름/ }));
    await view.user.paste('NEW_ROLE');
    await view.user.click(within(dialog).getByRole('textbox', { name: /^설명/ }));
    await view.user.paste('새 역할 설명');
    await view.user.click(within(dialog).getByRole('button', { name: '만들기' }));

    // API payload 검증 — 입력한 이름·설명이 전달되어야 한다
    await waitFor(() => expect(posts).toEqual([{ name: 'NEW_ROLE', description: '새 역할 설명' }]));
    await toast('역할이 생성되었습니다.');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(view.listServer.gets.count).toBeGreaterThan(before));
  });

  // WD-817: 역할 이름은 필수인데 표시가 없었고(옆 칸만 「설명 (선택)」), 대문자·숫자·밑줄 규칙은 제출해야만 알 수 있었다.
  // 라벨에 * 를 달고, 규칙을 입력 전에 보이는 설명으로 두어 aria-describedby 로 칸에 잇는다.
  it('새 역할 다이얼로그의 역할 이름은 필수 표시와 입력 규칙 안내를 입력 전에 보인다 (WD-817)', async () => {
    const view = renderList();
    const { dialog, nameInput } = await openNewRoleWith(view, '', '');

    const label = dialog.querySelector('label[for="role-name"]') as HTMLElement;
    expect(label).toHaveTextContent('역할 이름*');
    expect(label.querySelector('span.text-destructive')).toHaveTextContent('*');
    // 선택 칸에는 * 가 없다.
    expect(dialog.querySelector('label[for="role-description"]')).toHaveTextContent(/^설명 \(선택\)$/);

    // 입력하기 전에 규칙이 보이고 칸의 설명으로 이어진다.
    const rule = dialog.querySelector('#role-name-desc') as HTMLElement;
    expect(rule).toBeVisible();
    expect(rule).toHaveTextContent('대문자로 시작');
    expect(rule).toHaveTextContent('DATA_EDITOR');
    expect(nameInput.getAttribute('aria-describedby')).toMatch(/role-name-desc/);
    expect(nameInput).toHaveAccessibleDescription(/대문자로 시작/);
    expect(nameInput).toHaveAttribute('aria-required', 'true');
  });

  // 안내를 더한 뒤에도 규칙에 맞는 이름은 그대로 만들어진다 — 입력 → 요청 payload 까지 본다.
  it('안내 예시대로 입력한 역할 이름은 그대로 생성 요청된다 (WD-817)', async () => {
    const posts: unknown[] = [];
    const view = renderList({
      handlers: [
        http.post(`${API}/roles`, async ({ request }) => {
          posts.push(await request.json());
          return HttpResponse.json({ id: 11, name: 'DATA_EDITOR', description: '', isSystem: false });
        }),
      ],
    });
    const { submit } = await openNewRoleWith(view, 'DATA_EDITOR', '');
    await submit();
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toMatchObject({ name: 'DATA_EDITOR' });
  });

  // 기존 제출 시 오류 동작은 그대로다 — 규칙에 맞지 않는 이름은 칸 아래 오류로 막히고, 규칙 안내도 함께 이어진다.
  it('규칙에 맞지 않는 역할 이름은 제출 때 오류가 나고 안내와 함께 칸에 이어진다 (WD-817)', async () => {
    const view = renderList();
    const { dialog, nameInput, submit } = await openNewRoleWith(view, 'editor', '');
    await submit();

    await waitFor(() => expect(dialog.querySelector('#role-name-error')).toHaveTextContent('역할 이름은 대문자, 숫자, 밑줄만 허용됩니다'));
    expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    expect(nameInput.getAttribute('aria-describedby')).toMatch(/role-name-error/);
    expect(nameInput.getAttribute('aria-describedby')).toMatch(/role-name-desc/);
  });

  // WD-865: 설명은 255자까지다(DB VARCHAR(255)) — 한도를 입력 전에 안내하고, 초과 오류는 이름이 아닌 설명 칸에 붙인다.
  it('새 역할: 설명 칸에 255자 제한 안내가 보인다 (WD-865)', async () => {
    const view = renderList();
    const { descInput } = await openNewRoleWith(view, '', '');
    expect(descInput).toHaveAccessibleDescription(/255자까지/);
  });

  it('새 역할: 설명 256자는 제출 전에 설명 칸 오류, 이름 칸은 오류 없음 (WD-865)', async () => {
    const posts: unknown[] = [];
    const view = renderList({
      handlers: [http.post(`${API}/roles`, async ({ request }) => { posts.push(await request.json()); return HttpResponse.json({ id: 11 }); })],
    });
    const { dialog, nameInput, descInput, submit } = await openNewRoleWith(view, 'DESCLENPROBE', 'ㄱ'.repeat(256));
    await submit();

    await waitFor(() => expect(descInput).toHaveAttribute('aria-invalid', 'true'));
    expect(within(dialog).getByText(DESCRIPTION_LIMIT_MESSAGE)).toBeVisible();
    expect(nameInput).not.toHaveAttribute('aria-invalid', 'true');
    await sleep(100); // 오류가 보여도 POST 가 같이 나가는 결함을 늦은 도착까지 잡는다
    expect(posts).toHaveLength(0);

    // 255자로 줄이면 오류 문구가 사라진다
    await view.user.clear(descInput);
    await view.user.paste('ㄱ'.repeat(255));
    await waitFor(() => expect(within(dialog).queryByText(DESCRIPTION_LIMIT_MESSAGE)).toBeNull());
  });

  it('새 역할: 설명 255자는 통과한다 (WD-865)', async () => {
    const posts: { description: string }[] = [];
    const view = renderList({
      handlers: [http.post(`${API}/roles`, async ({ request }) => { posts.push((await request.json()) as { description: string }); return HttpResponse.json({ id: 11 }); })],
    });
    const { submit } = await openNewRoleWith(view, 'DESCLENPROBE', 'ㄱ'.repeat(255));
    await submit();
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0].description).toHaveLength(255);
  });

  it('새 역할: 서버 400 의 설명 필드 오류는 설명 칸에 붙는다 (WD-865)', async () => {
    const view = renderList({
      handlers: [
        http.post(`${API}/roles`, () =>
          HttpResponse.json(roleErrorBody(400, '입력값이 올바르지 않습니다', { errors: { description: DESCRIPTION_LIMIT_MESSAGE } }), { status: 400 }),
        ),
      ],
    });
    const { dialog, nameInput, descInput, submit } = await openNewRoleWith(view, 'DESCLENPROBE', '짧은 설명');
    await submit();

    await waitFor(() => expect(descInput).toHaveAttribute('aria-invalid', 'true'));
    expect(within(dialog).getByText(DESCRIPTION_LIMIT_MESSAGE)).toBeVisible();
    expect(nameInput).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('새 역할: 모르는 필드 오류만 있는 400 은 폼 오류 영역에만 보이고 이름 칸은 오류가 아니다 (WD-865)', async () => {
    const view = renderList({
      handlers: [http.post(`${API}/roles`, () => HttpResponse.json(roleErrorBody(400, '잘못된 요청', { errors: { foo: 'x' } }), { status: 400 }))],
    });
    const { dialog, nameInput, descInput, submit } = await openNewRoleWith(view, 'DESCLENPROBE', '짧은 설명');
    await submit();

    // 폼 오류 영역(role=alert)에만 문구가 보이고, 이름·설명 칸은 오류 상태가 아니다
    const formAlert = () => within(dialog).queryAllByRole('alert').filter((a) => a.textContent === 'x');
    await waitFor(() => expect(formAlert()).toHaveLength(1));
    expect(nameInput).not.toHaveAttribute('aria-invalid', 'true');
    expect(descInput).not.toHaveAttribute('aria-invalid', 'true');

    // 설명을 고치면 폼 오류가 사라진다
    await view.user.clear(descInput);
    await view.user.paste('짧은 설명 고침');
    await waitFor(() => expect(formAlert()).toHaveLength(0));

    // 같은 400 을 다시 받아 문구가 보인 뒤 이름을 고쳐도 사라진다
    await submit();
    await waitFor(() => expect(formAlert()).toHaveLength(1));
    await view.user.clear(nameInput);
    await view.user.paste('DESCLENPROBE2');
    await waitFor(() => expect(formAlert()).toHaveLength(0));
  });

  it('새 역할: errors 가 빈 400 은 조용히 실패하지 않고 이름 칸에 문구를 보인다 (WD-865)', async () => {
    const view = renderList({
      handlers: [http.post(`${API}/roles`, () => HttpResponse.json(roleErrorBody(400, '잘못된 요청입니다', { errors: {} }), { status: 400 }))],
    });
    const { dialog, nameInput, submit } = await openNewRoleWith(view, 'DESCLENPROBE', '짧은 설명');
    await submit();

    // 기존 400 분기 그대로 — 문구가 이름 칸 오류로 이어지고(aria-invalid) 폼 오류 영역으로 가지 않는다
    expect(await within(dialog).findByText('잘못된 요청입니다')).toBeVisible();
    expect(nameInput).toHaveAttribute('aria-invalid', 'true');
  });

  it('새 역할: 이름 중복 400 뒤 설명만 고치면 이름 칸 오류는 남는다 (WD-865)', async () => {
    const view = renderList({
      handlers: [http.post(`${API}/roles`, () => HttpResponse.json(DUPLICATE_ROLE_BODY, { status: 400 }))],
    });
    const { dialog, nameInput, descInput, submit } = await openNewRoleWith(view, 'ADMIN', '짧은 설명');
    await submit();

    const nameAlert = () => within(dialog).getByText(DUPLICATE_ROLE_MESSAGE);
    await waitFor(() => expect(nameInput).toHaveAttribute('aria-invalid', 'true'));
    expect(nameAlert()).toBeVisible();

    await view.user.clear(descInput);
    await view.user.paste('다른 설명');
    expect(nameAlert()).toBeVisible();
    expect(nameInput).toHaveAttribute('aria-invalid', 'true');
  });

  it('새 역할: 설명 오류와 다른 필드 오류가 함께 오면 두 메시지 모두 보인다 (WD-865)', async () => {
    const view = renderList({
      handlers: [
        http.post(`${API}/roles`, () =>
          HttpResponse.json(
            roleErrorBody(400, '잘못된 요청', { errors: { description: DESCRIPTION_LIMIT_MESSAGE, securityLevelId: '보안 등급이 없습니다' } }),
            { status: 400 },
          ),
        ),
      ],
    });
    const { dialog, descInput, submit } = await openNewRoleWith(view, 'DESCLENPROBE', '짧은 설명입니다 열자');
    await submit();

    // 설명 칸 오류와 함께, root 로 사라지던 모르는 필드 오류도 폼 오류 영역에 보인다
    await waitFor(() => expect(descInput).toHaveAttribute('aria-invalid', 'true'));
    expect(within(dialog).getByText(DESCRIPTION_LIMIT_MESSAGE)).toBeVisible();
    expect(within(dialog).getByText('보안 등급이 없습니다')).toBeVisible();
  });

  it('새 역할: 이름·설명 모두 잘못되면 두 칸 모두 오류 (WD-865)', async () => {
    const view = renderList();
    const { dialog, nameInput, descInput, submit } = await openNewRoleWith(view, 'bad name', 'ㄱ'.repeat(256));
    await submit();

    await waitFor(() => expect(nameInput).toHaveAttribute('aria-invalid', 'true'));
    expect(descInput).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getByText(DESCRIPTION_LIMIT_MESSAGE)).toBeVisible();
  });

  it('생성 실패 후 이름을 수정하면 서버 중복 에러 메시지가 지워진다 (#558)', async () => {
    const view = renderList({
      handlers: [http.post(`${API}/roles`, () => HttpResponse.json({ message: DUPLICATE_ROLE_MESSAGE }, { status: 409 }))],
    });
    const { dialog, nameInput, submit } = await openNewRoleWith(view, 'ADMIN', '');
    await submit();

    // 서버 에러 메시지가 표시된다
    expect(await within(dialog).findByText(DUPLICATE_ROLE_MESSAGE)).toBeVisible();

    // 제출하지 않은 채 이름만 다른 값으로 고치면 stale 서버 에러가 즉시 사라져야 한다
    await view.user.clear(nameInput);
    await view.user.paste('EXPLORER_TEST_ROLE_1');
    await waitFor(() => expect(within(dialog).queryByText(DUPLICATE_ROLE_MESSAGE)).toBeNull());
  });

  // WD-819 — 서버는 중복 이름을 409 가 아니라 400 으로 돌려준다
  it('새 역할의 같은 이름 서버 오류는 역할 이름 칸에 이어져 읽힌다 (WD-819)', async () => {
    const view = renderList({
      handlers: [http.post(`${API}/roles`, () => HttpResponse.json(DUPLICATE_ROLE_BODY, { status: 400 }))],
    });
    const { dialog, nameInput } = await submitNewRole(view, 'ADMIN');

    const alert = await within(dialog).findByText(DUPLICATE_ROLE_MESSAGE);
    expect(alert).toHaveAttribute('role', 'alert');
    expect(nameInput).toHaveAttribute('aria-invalid', 'true');
    expect(alert.id).toBeTruthy();
    expect(nameInput.getAttribute('aria-describedby')).toContain(alert.id);
  });

  it('새 역할 400 이름 오류 뒤 닫기(X)로 닫고 다시 열면 오류가 남지 않는다 (WD-819)', async () => {
    const view = renderList({
      handlers: [http.post(`${API}/roles`, () => HttpResponse.json(DUPLICATE_ROLE_BODY, { status: 400 }))],
    });
    const { dialog } = await submitNewRole(view, 'ADMIN');
    await within(dialog).findByText(DUPLICATE_ROLE_MESSAGE);

    await view.user.click(within(dialog).getByRole('button', { name: '닫기' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await view.user.click(screen.getByRole('button', { name: '새 역할' }));

    const reopened = await screen.findByRole('dialog');
    expect(within(reopened).queryAllByRole('alert')).toHaveLength(0);
    expect(within(reopened).getByRole('textbox', { name: /^역할 이름/ })).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('새 역할 요청 중 ESC 로 닫은 뒤 늦게 온 400 오류는 다시 열어도 보이지 않는다 (WD-819)', async () => {
    // 응답을 붙잡아 「요청 중에 닫힘」을 시간에 기대지 않고 만든다
    const gate = createGate();
    let received = 0;
    const view = renderList({
      handlers: [
        http.post(`${API}/roles`, async () => {
          received += 1;
          await gate.promise;
          return HttpResponse.json(DUPLICATE_ROLE_BODY, { status: 400 });
        }),
      ],
    });
    await submitNewRole(view, 'ADMIN');
    await waitFor(() => expect(received).toBe(1));
    await view.user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // 닫은 뒤에 응답을 풀어 늦게 온 400 이 catch 까지 처리되게 한다 — 실패는 토스트로 알린다
    gate.release();
    await toast(LATE_FAILURE);

    await view.user.click(screen.getByRole('button', { name: '새 역할' }));
    const reopened = await screen.findByRole('dialog');
    expect(within(reopened).queryAllByRole('alert')).toHaveLength(0);
    expect(within(reopened).getByRole('textbox', { name: /^역할 이름/ })).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('새 역할 요청 중 닫고 다시 열어 입력 중일 때 늦게 온 성공은 대화상자·입력을 건드리지 않고 토스트로 알리며 목록을 다시 읽는다 (WD-819)', async () => {
    const gate = createGate();
    let received = 0;
    const view = renderList({
      handlers: [
        http.post(`${API}/roles`, async () => {
          received += 1;
          await gate.promise;
          return HttpResponse.json({ id: 99, name: 'NEW_ROLE' }, { status: 201 });
        }),
      ],
    });
    await submitNewRole(view, 'NEW_ROLE');
    await waitFor(() => expect(received).toBe(1));
    await view.user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await view.user.click(screen.getByRole('button', { name: '새 역할' }));
    const reopened = await screen.findByRole('dialog');
    const reopenedName = within(reopened).getByRole('textbox', { name: /^역할 이름/ });
    // 닫아도 폼 값은 남아 있으므로(요청한 값) 비우고 새로 입력한다
    await view.user.clear(reopenedName);
    await view.user.paste('OTHER_ROLE');
    // 응답을 풀기 전의 목록 GET 횟수를 센다
    const before = view.listServer.gets.count;
    gate.release();

    await toast(LATE_SUCCESS);
    await waitFor(() => expect(view.listServer.gets.count).toBeGreaterThan(before));
    expect(reopened).toBeVisible();
    expect(reopenedName).toHaveValue('OTHER_ROLE');
  });

  it('새 역할 요청 중 닫고 다시 열지 않았다면 늦게 온 성공도 평소처럼 폼을 비워 다음에 열면 칸이 비어 있다 (WD-819)', async () => {
    const gate = createGate();
    let received = 0;
    const view = renderList({
      handlers: [
        http.post(`${API}/roles`, async () => {
          received += 1;
          await gate.promise;
          return HttpResponse.json({ id: 99, name: 'NEW_ROLE' }, { status: 201 });
        }),
      ],
    });
    const { dialog, descInput } = await openNewRoleWith(view, 'NEW_ROLE', '');
    await view.user.click(descInput);
    await view.user.paste('설명 값');
    await view.user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(received).toBe(1));
    await view.user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    gate.release();
    await toast(LATE_SUCCESS);

    await view.user.click(screen.getByRole('button', { name: '새 역할' }));
    const reopened = await screen.findByRole('dialog');
    expect(within(reopened).getByRole('textbox', { name: /^역할 이름/ })).toHaveValue('');
    expect(within(reopened).getByRole('textbox', { name: /^설명/ })).toHaveValue('');
  });

  it('새 역할 요청 중 닫은 뒤 늦게 온 400 실패는 오류 토스트로 알리고, 다시 열면 칸 오류가 없다 (WD-819)', async () => {
    const gate = createGate();
    let received = 0;
    const view = renderList({
      handlers: [
        http.post(`${API}/roles`, async () => {
          received += 1;
          await gate.promise;
          return HttpResponse.json(DUPLICATE_ROLE_BODY, { status: 400 });
        }),
      ],
    });
    await submitNewRole(view, 'ADMIN');
    await waitFor(() => expect(received).toBe(1));
    await view.user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    gate.release();

    const shown = await toast(LATE_FAILURE);
    expect(shown.closest('[data-sonner-toast]')).not.toBeNull();
    await view.user.click(screen.getByRole('button', { name: '새 역할' }));
    const reopened = await screen.findByRole('dialog');
    expect(within(reopened).queryAllByRole('alert')).toHaveLength(0);
    expect(within(reopened).getByRole('textbox', { name: /^역할 이름/ })).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('새 역할 요청 중 닫고 다시 열어 입력 중일 때 늦게 온 400 은 보낸 이름으로 알리고 입력값을 건드리지 않는다 (WD-1889)', async () => {
    const gate = createGate();
    let received = 0;
    const view = renderList({
      handlers: [
        http.post(`${API}/roles`, async () => {
          received += 1;
          await gate.promise;
          return HttpResponse.json(DUPLICATE_ROLE_BODY, { status: 400 });
        }),
      ],
    });
    await submitNewRole(view, 'ADMIN');
    await waitFor(() => expect(received).toBe(1));
    await view.user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await view.user.click(screen.getByRole('button', { name: '새 역할' }));
    const reopened = await screen.findByRole('dialog');
    const reopenedName = within(reopened).getByRole('textbox', { name: /^역할 이름/ });
    await view.user.clear(reopenedName);
    await view.user.paste('OTHER_ROLE');
    gate.release();

    await toast(LATE_FAILURE);
    expect(reopenedName).toHaveValue('OTHER_ROLE');
    expect(within(reopened).queryAllByRole('alert')).toHaveLength(0);
    expect(reopenedName).not.toHaveAttribute('aria-invalid', 'true');
  });

  /** 「만들기」를 누른 뒤 응답 전에 다른 화면으로 떠난다 — 돌려주는 release 를 부르면 그제야 respond 의 응답이 온다. */
  async function submitThenLeave(name: string, respond: () => Response) {
    const gate = createGate();
    let received = 0;
    const listServer = createRoleListServer();
    const view = renderScreen(
      <Routes>
        <Route path="/admin/roles" element={<RoleListPage />} />
        <Route path="/elsewhere" element={<p>다른 화면</p>} />
      </Routes>,
      {
        path: '/admin/roles',
        handlers: [
          http.post(`${API}/roles`, async () => {
            received += 1;
            await gate.promise;
            return respond();
          }),
          ...listServer.handlers,
          permissionsHandler(),
        ],
      },
    );
    await submitNewRole({ ...view, listServer }, name);
    await waitFor(() => expect(received).toBe(1));
    leaveTo('/elsewhere');
    expect(await screen.findByText('다른 화면')).toBeInTheDocument();
    return gate.release;
  }

  // WD-1861: 화면을 떠나면 창은 닫히지 않은 채 언마운트된다 — 늦은 실패를 보이지 않는 칸에 쓰지 않고 토스트로 알린다.
  it('새 역할 요청 중 화면을 떠난 뒤 늦게 온 400 실패는 오류 토스트로 알린다 (WD-1861)', async () => {
    const release = await submitThenLeave('ADMIN', () => HttpResponse.json(DUPLICATE_ROLE_BODY, { status: 400 }));
    release();

    const shown = await toast(LATE_FAILURE);
    expect(shown.closest('[data-sonner-toast]')).not.toBeNull();
  });

  it('새 역할 요청 중 화면을 떠난 뒤 늦게 온 성공은 이름과 함께 알린다 (WD-1889)', async () => {
    const release = await submitThenLeave('NEW_ROLE', () => HttpResponse.json({ id: 99, name: 'NEW_ROLE' }, { status: 201 }));
    release();

    const shown = await toast(LATE_SUCCESS);
    expect(shown.closest('[data-sonner-toast]')).not.toBeNull();
  });

  it('새 역할의 이름 무관 서버 오류(500)는 이름 칸에 붙지 않고 알림으로 읽힌다 (WD-819)', async () => {
    const view = renderList({
      handlers: [http.post(`${API}/roles`, () => HttpResponse.json({ message: '서버 오류' }, { status: 500 }))],
    });
    const { dialog, nameInput } = await submitNewRole(view, 'SOME_ROLE');

    const alert = await within(dialog).findByText('서버 오류');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(nameInput).not.toHaveAttribute('aria-invalid', 'true');
  });
});

/**
 * 머무는 동안의 동기화(WD-1611) — 다른 세션이 만든·지운 역할이 화면을 떠나지 않고도 60초 안에 반영돼야 한다.
 * fake timers 는 이 describe 안에서만 켜고 끝나면 되돌린다. shouldAdvanceTime 이라 느린 실행에서도 MSW 응답이 흐른다.
 */
describe('역할 목록 — 다른 세션 변경 반영 (WD-1611)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('머무는 동안 60초가 지나면 다른 세션이 만든 역할이 보이고 지워진 역할은 사라진다', async () => {
    const { listServer } = renderList();
    expect(await screen.findByRole('cell', { name: 'EDITOR' }, { timeout: 10_000 })).toBeVisible();
    const before = listServer.gets.count;

    // 다른 세션이 EDITOR 를 지우고 새 역할을 만든 상태로 바꾼다
    listServer.set([ROLE_USER, ROLE_ADMIN, createRole({ id: 9, name: 'S24ROLE', isSystem: false })]);

    // 주기 절반(30초)까지는 다시 조회하지 않는다(과도 폴링 방지) — 정확한 60_000ms 주기는 훅 테스트가 고정한다
    await vi.advanceTimersByTimeAsync(30_000);
    expect(listServer.gets.count).toBe(before);

    await vi.advanceTimersByTimeAsync(31_000);
    expect(await screen.findByRole('cell', { name: 'S24ROLE' })).toBeVisible();
    expect(screen.queryByRole('cell', { name: 'EDITOR' })).toBeNull();
  });

  it('목록 조회가 실패한 동안(500)에는 주기 재조회를 멈춘다', async () => {
    let gets = 0;
    renderList({
      handlers: [
        http.get(`${API}/roles`, () => {
          gets += 1;
          return HttpResponse.json({ message: '역할 목록 서버 오류' }, { status: 500 });
        }),
      ],
    });
    // 첫 조회(500)가 끝나 오류 행이 보일 때까지 기다린다 — 쿼리 retry 는 renderScreen 에서 꺼져 있다
    expect(await screen.findByRole('alert', {}, { timeout: 10_000 })).toHaveTextContent('역할 목록 서버 오류');
    await vi.advanceTimersByTimeAsync(100);
    const before = gets;

    // 세 주기(180초)를 흘려도 같은 실패를 되풀이하지 않는다
    await vi.advanceTimersByTimeAsync(180_000);
    expect(gets).toBe(before);
  });

  it('삭제 확인 창이 열린 동안에는 주기 재조회를 멈춰 지워진 역할의 창이 사라지지 않고, 닫으면 다시 반영한다', async () => {
    // 창이 열린 채 재조회가 그 행을 지우면 창이 행과 함께 사라지고 초점을 잃는다(WD-1611 리뷰) — 열린 동안은 멈춘다
    const { listServer } = renderList();
    expect(await screen.findByRole('cell', { name: 'EDITOR' }, { timeout: 10_000 })).toBeVisible();
    act(() => {
      screen.getByRole('button', { name: 'EDITOR 역할 삭제' }).click();
    });
    expect(await screen.findByRole('alertdialog')).toBeVisible();
    await vi.advanceTimersByTimeAsync(100);
    const before = listServer.gets.count;

    // 다른 세션이 EDITOR 를 지운다
    listServer.set([ROLE_USER, ROLE_ADMIN]);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(listServer.gets.count).toBe(before);
    expect(screen.getByRole('alertdialog')).toBeVisible();

    // 창을 닫으면 주기가 다시 돌아 지워진 행이 사라진다
    act(() => {
      within(screen.getByRole('alertdialog')).getByRole('button', { name: '취소' }).click();
    });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await vi.advanceTimersByTimeAsync(61_000);
    await waitFor(() => expect(screen.queryByRole('cell', { name: 'EDITOR' })).toBeNull());
  });
});

