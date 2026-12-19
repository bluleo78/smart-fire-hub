/**
 * 사용자 목록 화면(UserListPage) 시험 (WD-1434) — E2E user-management·user-list-retry·user-list-pagination-hold 의
 * 화면 동작(렌더·검색·주소 쿼리·쪽 이동·조회 실패 안내·재시도)을 happy-dom + MSW 로 옮긴 것.
 * 폭·굵기 같은 기하(@layout)·초점 이동(@input)·오프라인 전환(@platform)·라우트 대표 흐름(@wiring)은 E2E 에 남는다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/test/renderScreen';

import { createRole, createUser } from '../../../e2e/factories/auth.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { createGate, permissionsHandler } from './adminShared.test-helpers';
import {
  ADMIN_AUTH,
  API,
  errorResponse,
  sampleUsers,
  settle,
  userDetailHandlers,
  UserScreens,
  usersListHandler,
} from './userTest.test-helpers';

const SEARCH_PLACEHOLDER = '이름 또는 아이디로 검색...';

/** 목록 화면만 올린다 — 관리자 권한·기본 핸들러를 깔고 시험 핸들러를 앞에 둔다 */
function renderList(path: string, handlers: RequestHandler[]) {
  return renderScreen(<UserScreens />, { path, auth: ADMIN_AUTH, handlers: [...handlers, permissionsHandler()] });
}

describe('사용자 목록 — 렌더링', () => {
  it('제목·열 머리글·행·셀이 응답대로 그려진다', async () => {
    renderList('/admin/users', [usersListHandler(() => createPageResponse(sampleUsers(3)))]);

    expect(await screen.findByRole('heading', { name: '사용자 관리' })).toBeInTheDocument();
    for (const name of ['이름', '아이디', '이메일', '상태']) {
      expect(screen.getByRole('columnheader', { name })).toBeInTheDocument();
    }
    // 머리글 1 + 데이터 3 (데이터 행은 표 행 의미를 지켜 role="button" 이 아니다, WD-816)
    expect(await screen.findByRole('cell', { name: '사용자 1' })).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(4);
    expect(screen.getByRole('cell', { name: 'user1' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'user1@example.com' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '사용자 3' })).toBeInTheDocument();
  });

  it('운영자가 비활성화한 계정은 멤버십 배지 옆에 계정 배지가 붙고, 활성 계정에는 없다 (WD-3)', async () => {
    renderList('/admin/users', [
      usersListHandler(() =>
        createPageResponse([
          createUser({ id: 1, name: '양동희', username: 'dh@acme.io', accountActive: true }),
          createUser({ id: 5, name: '김지수', username: 'jisu@acme.io', accountActive: false }),
          createUser({ id: 6, name: '박정지', username: 'park@acme.io', isActive: false, accountActive: false }),
        ]),
      ),
    ]);

    const jisu = within(await screen.findByRole('row', { name: /김지수/ }));
    expect(jisu.getByText('활성', { exact: true })).toBeInTheDocument();
    expect(jisu.getByText('계정 비활성(운영자)', { exact: true })).toHaveAttribute('data-status', 'warning');

    // 멤버십 정지 + 전역 비활성: 두 배지가 같은 행에 함께 있다
    const park = within(screen.getByRole('row', { name: /박정지/ }));
    expect(park.getByText('정지', { exact: true })).toBeInTheDocument();
    expect(park.getByText('계정 비활성(운영자)', { exact: true })).toBeInTheDocument();

    // 음성 대조: 행이 그려졌음을 먼저 확인한 뒤 배지가 없음을 단언한다
    const dh = within(screen.getByRole('row', { name: /양동희/ }));
    expect(dh.queryByText('계정 비활성(운영자)')).not.toBeInTheDocument();
  });

  it('소유자는 「소유자」 라벨, 정지 멤버는 「정지」 배지로 상태 열에 보인다 (WD-15)', async () => {
    renderList('/admin/users', [
      usersListHandler(() =>
        createPageResponse([
          createUser({ id: 1, name: '양동희', username: 'owner@acme.io', membershipRole: 'OWNER' }),
          createUser({ id: 3, name: '박민호', username: 'minho@acme.io', isActive: false }),
        ]),
      ),
    ]);

    const owner = within(await screen.findByRole('row', { name: /양동희/ }));
    expect(owner.getByText('소유자', { exact: true })).toBeInTheDocument();
    expect(owner.queryByText('OWNER', { exact: true })).not.toBeInTheDocument();
    expect(owner.getByText('활성', { exact: true })).toBeInTheDocument();
    expect(within(screen.getByRole('row', { name: /박민호/ })).getByText('정지', { exact: true })).toBeInTheDocument();
  });

  it('빈 목록이면 빈 상태 메시지를 보인다', async () => {
    renderList('/admin/users', [usersListHandler(() => createPageResponse([]))]);
    expect(await screen.findByText('사용자가 없습니다.')).toBeInTheDocument();
  });

  it('SearchInput 에 placeholder 와 같은 aria-label 이 설정된다 (#30)', async () => {
    renderList('/admin/users', [usersListHandler()]);
    const input = await screen.findByPlaceholderText(SEARCH_PLACEHOLDER);
    expect(input).toHaveAttribute('aria-label', SEARCH_PLACEHOLDER);
  });

  it('데이터 행은 표 행 의미(role·tabindex 없음)를 지키고 이름 링크가 상세 주소를 가리킨다 (WD-816)', async () => {
    renderList('/admin/users', [usersListHandler()]);

    // 로딩 중 스켈레톤 행에도 role·tabindex 가 없어 부정 단언이 일찍 통과하므로, 데이터 행이 보일 때까지 먼저 기다린다
    const firstCell = await screen.findByRole('cell', { name: 'user1' });
    const firstRow = firstCell.closest('tr') as HTMLElement;
    expect(firstRow).not.toHaveAttribute('role');
    expect(firstRow).not.toHaveAttribute('tabindex');
    expect(screen.queryByRole('button', { name: /상세 보기/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: '사용자 1' })).toHaveAttribute('href', '/admin/users/1');
    // 행 안의 칸이 버튼의 자식이 아니라 행(row)의 칸(cell)으로 드러난다
    expect(within(firstRow).getByRole('cell', { name: 'user1' })).toBeInTheDocument();
  });
});

describe('사용자 목록 — 검색·페이지·주소 쿼리', () => {
  it('검색어를 입력하면 디바운스 뒤 search 파라미터로 다시 조회하고 입력값이 유지된다', async () => {
    const requests: URL[] = [];
    const { user } = renderList('/admin/users', [usersListHandler(() => createPageResponse(sampleUsers(3)), requests)]);

    const input = await screen.findByPlaceholderText(SEARCH_PLACEHOLDER);
    await user.type(input, '사용자');
    await waitFor(() => expect(requests[requests.length - 1].searchParams.get('search')).toBe('사용자'));
    expect(input).toHaveValue('사용자');
  });

  it('2페이지로 가면 주소에 page=1 이 남고 그 쪽을 요청하며, 상세에서 목록으로 돌아가기를 누르면 보던 쪽으로 돌아온다 (WD-283)', async () => {
    const users = Array.from({ length: 10 }, (_, i) =>
      createUser({ id: i + 1, name: `사용자 ${i + 1}`, username: `user${i + 1}`, email: `user${i + 1}@example.com` }),
    );
    const requests: URL[] = [];
    const { user, location } = renderList('/admin/users', [
      usersListHandler(() => createPageResponse(users, { totalElements: 23 }), requests),
      ...userDetailHandlers(1),
    ]);

    await user.click(await screen.findByRole('button', { name: '2 페이지' }));
    await waitFor(() => expect(location()).toBe('/admin/users?page=1'));
    await waitFor(() => expect(requests[requests.length - 1].searchParams.get('page')).toBe('1'));

    await user.click(screen.getByRole('cell', { name: '사용자 1' }));
    await waitFor(() => expect(location()).toBe('/admin/users/1'));

    // 상세의 「목록으로 돌아가기」 — 보던 쪽(page=1)으로 돌아온다
    await user.click(await screen.findByRole('button', { name: '목록으로 돌아가기' }));
    await waitFor(() => expect(location()).toBe('/admin/users?page=1'));
    await waitFor(() => expect(requests[requests.length - 1].searchParams.get('page')).toBe('1'));
    expect(await screen.findByRole('button', { name: '2 페이지' })).toHaveAttribute('aria-current', 'page');
  });

  it('상세의 목록으로 돌아가기 버튼도 보던 페이지·검색어로 돌아간다 (WD-283)', async () => {
    const users = sampleUsers(10);
    const requests: URL[] = [];
    const { user, location } = renderList('/admin/users?q=%EC%82%AC%EC%9A%A9%EC%9E%90&page=1', [
      usersListHandler(() => createPageResponse(users, { totalElements: 23 }), requests),
      ...userDetailHandlers(1),
    ]);

    expect(await screen.findByPlaceholderText(SEARCH_PLACEHOLDER)).toHaveValue('사용자');
    await user.click(await screen.findByRole('cell', { name: '사용자 1' }));
    await waitFor(() => expect(location()).toBe('/admin/users/1'));

    await user.click(await screen.findByRole('button', { name: '목록으로 돌아가기' }));
    await waitFor(() => expect(location()).toBe('/admin/users?q=%EC%82%AC%EC%9A%A9%EC%9E%90&page=1'));
    await waitFor(() => {
      const last = requests[requests.length - 1];
      expect(last.searchParams.get('page')).toBe('1');
      expect(last.searchParams.get('search')).toBe('사용자');
    });
  });

  it('이름 링크로 상세에 가도 목록으로 돌아가기가 보던 페이지·검색어로 돌아간다 (WD-816)', async () => {
    const users = sampleUsers(10);
    const { user, location } = renderList('/admin/users?q=%EC%82%AC%EC%9A%A9%EC%9E%90&page=1', [
      usersListHandler(() => createPageResponse(users, { totalElements: 23 })),
      ...userDetailHandlers(1),
    ]);

    expect(await screen.findByPlaceholderText(SEARCH_PLACEHOLDER)).toHaveValue('사용자');
    await user.click(await screen.findByRole('link', { name: '사용자 1' }));
    await waitFor(() => expect(location()).toBe('/admin/users/1'));

    await user.click(await screen.findByRole('button', { name: '목록으로 돌아가기' }));
    await waitFor(() => expect(location()).toBe('/admin/users?q=%EC%82%AC%EC%9A%A9%EC%9E%90&page=1'));
  });

  it('범위 밖 페이지 주소는 빈 목록 대신 마지막 페이지로 옮겨진다 (WD-283)', async () => {
    const { location } = renderList('/admin/users?page=4', [
      usersListHandler(() => createPageResponse([sampleUsers(1)[0]], { totalElements: 1 })),
    ]);

    expect(await screen.findByRole('cell', { name: '사용자 1' })).toBeInTheDocument();
    // location() 은 LocationProbe 의 effect 가 커밋 뒤에 적는다 — 화면을 찾은 직후엔 옛 주소일 수 있어 기다린다(WD-1656)
    await waitFor(() => expect(location()).toBe('/admin/users'));
  });

  it('검색 결과에서 상세에 다녀와도(목록으로 돌아가기) 검색어와 결과가 남는다 (WD-283)', async () => {
    const requests: URL[] = [];
    const { user, location } = renderList('/admin/users', [
      usersListHandler(() => createPageResponse([sampleUsers(1)[0]]), requests),
      ...userDetailHandlers(1),
    ]);

    const input = await screen.findByPlaceholderText(SEARCH_PLACEHOLDER);
    await user.type(input, '더블');
    await waitFor(() => expect(location()).toMatch(/[?&]q=%EB%8D%94%EB%B8%94/));
    await waitFor(() => expect(requests[requests.length - 1].searchParams.get('search')).toBe('더블'));

    await user.click(await screen.findByRole('cell', { name: '사용자 1' }));
    await waitFor(() => expect(location()).toBe('/admin/users/1'));
    await user.click(await screen.findByRole('button', { name: '목록으로 돌아가기' }));

    // 복원된 검색어가 페이지를 첫 페이지로 되돌리는 재검색을 일으키지 않는다(page 파라미터 없음 = 0)
    await waitFor(() => expect(location()).toBe('/admin/users?q=%EB%8D%94%EB%B8%94'));
    expect(await screen.findByPlaceholderText(SEARCH_PLACEHOLDER)).toHaveValue('더블');
  });

  it('목록 행(아이디 칸)을 누르면 상세로 이동해 사용자 정보를 보인다', async () => {
    const { user, location } = renderList('/admin/users', [
      usersListHandler(() => createPageResponse(sampleUsers(3))),
      ...userDetailHandlers(1),
    ]);

    // 링크 없는 칸을 눌러 행 onClick 이동 경로를 늘 검증한다 (WD-816)
    await user.click(await screen.findByRole('cell', { name: 'user1' }));
    await waitFor(() => expect(location()).toBe('/admin/users/1'));
    expect(await screen.findByRole('heading', { name: '사용자 상세' })).toBeInTheDocument();
    expect(screen.getByText('user1', { exact: true })).toBeInTheDocument();
  });
});

/** 쪽마다 다른 행 하나를 돌려주는 전체 3쪽짜리 목록 — E2E mockPagedList 와 같다. holding 이면 응답을 gate 가 풀릴 때까지 붙잡는다 */
function pagedListHandler(opts: { failPage?: number; gate?: () => Promise<void> | undefined } = {}) {
  const requests: URL[] = [];
  const handler = http.get(`${API}/users`, async ({ request }) => {
    const url = new URL(request.url);
    requests.push(url);
    await opts.gate?.();
    const p = Number(url.searchParams.get('page') ?? '0');
    if (p === opts.failPage) return errorResponse(500, { message: '쪽 조회 서버 오류' });
    const row = createUser({ id: p + 1, name: `사용자 ${p + 1}쪽 행`, username: `user${p + 1}@acme.io` });
    return HttpResponse.json(createPageResponse([row], { page: p, size: 10, totalElements: 25, totalPages: 3 }));
  });
  return { handler, requests };
}

describe('사용자 목록 — 쪽 이동 유지 (WD-982)', () => {
  it('쪽 이동 응답을 기다리는 동안 페이지네이션이 남고, 이전 행은 보이되 표는 aria-busy·본문은 inert 이다', async () => {
    let held = false;
    const gate = createGate();
    const { handler, requests } = pagedListHandler({ gate: () => (held ? gate.promise : undefined) });
    const { user } = renderList('/admin/users', [handler]);
    const nav = await screen.findByRole('navigation', { name: '페이지네이션' });
    expect(await screen.findByText('사용자 1쪽 행', { exact: true })).toBeInTheDocument();

    held = true;
    await user.click(within(nav).getByRole('button', { name: '다음 페이지' }));
    await waitFor(() => expect(requests.length).toBe(2));
    expect(screen.getByRole('navigation', { name: '페이지네이션' })).toBeInTheDocument();
    const table = screen.getByRole('table', { name: '사용자 목록' });
    expect(table).toHaveAttribute('aria-busy', 'true');
    // 이전 행은 보이되 키보드로 닿지 않는다(tbody inert)
    expect(screen.getByText('사용자 1쪽 행', { exact: true }).closest('tbody')).toHaveAttribute('inert');

    gate.release();
    expect(await screen.findByText('사용자 2쪽 행', { exact: true })).toBeInTheDocument();
    await waitFor(() => expect(table).not.toHaveAttribute('aria-busy', 'true'));
  });

  it('쪽 이동 중 검색어를 바꾸면 이전 조건의 행이 남지 않는다', async () => {
    let held = false;
    const gate = createGate();
    const { handler, requests } = pagedListHandler({ gate: () => (held ? gate.promise : undefined) });
    const { user } = renderList('/admin/users', [handler]);
    const nav = await screen.findByRole('navigation', { name: '페이지네이션' });
    expect(await screen.findByText('사용자 1쪽 행', { exact: true })).toBeInTheDocument();

    held = true;
    await user.click(within(nav).getByRole('button', { name: '다음 페이지' }));
    await waitFor(() => expect(requests.length).toBe(2));
    const before = requests.length;
    await user.type(screen.getByPlaceholderText(SEARCH_PLACEHOLDER), '다른 조건');
    await waitFor(() => expect(requests.length).toBeGreaterThan(before));
    expect(screen.queryByText('사용자 1쪽 행', { exact: true })).not.toBeInTheDocument();
    gate.release();
  });

  it('다음 쪽 조회가 실패해도 페이지네이션이 남아 이전 쪽으로 돌아갈 수 있다', async () => {
    const { handler } = pagedListHandler({ failPage: 1 });
    const { user } = renderList('/admin/users', [handler]);
    const nav = await screen.findByRole('navigation', { name: '페이지네이션' });
    expect(await screen.findByText('사용자 1쪽 행', { exact: true })).toBeInTheDocument();

    await user.click(within(nav).getByRole('button', { name: '다음 페이지' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: '페이지네이션' })).toBeInTheDocument();

    await user.click(within(screen.getByRole('navigation', { name: '페이지네이션' })).getByRole('button', { name: '이전 페이지' }));
    expect(await screen.findByText('사용자 1쪽 행', { exact: true })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });
});

describe('사용자 목록 — 조회 실패 안내와 「다시 시도」 (WD-930·WD-990·WD-1348)', () => {
  const SUCCESS_NAME = '재시도 후 사용자';
  /** 목록 GET 이 돌려줄 결과 — 상태·본문, 또는 응답 없이 끊김(네트워크 오류). set() 으로 이후 응답을 바꾼다 */
  type Outcome = { status: number; body: unknown } | 'abort';
  const SUCCESS: Outcome = {
    status: 200,
    body: createPageResponse([createUser({ id: 1, name: SUCCESS_NAME, username: 'retry@acme.io' })], {
      page: 0, size: 10, totalElements: 1, totalPages: 1,
    }),
  };
  function mockUsers(initial: Outcome) {
    const urls: URL[] = [];
    let current = initial;
    const handler = http.get(`${API}/users`, ({ request }) => {
      urls.push(new URL(request.url));
      if (current === 'abort') return HttpResponse.error();
      return HttpResponse.json(current.body as object, { status: current.status });
    });
    return { handler, urls, set: (next: Outcome) => { current = next; } };
  }

  // 참고: happy-dom 은 접근성 트리를 만들지 않아 여기서는 role/aria 속성·DOM 구조만 본다 — 접근성 트리에 alert 이 실제로 드러나는지(aria 스냅샷)는
  // E2E(user-list-retry.spec.ts, expectTableErrorAlert)가 맡는다.
  it('500 이면 오류 행이 alert 로 노출되고 셀 역할·「다시 시도」 버튼을 유지한다 (WD-930)', async () => {
    const mock = mockUsers({ status: 500, body: { message: '서버 오류 테스트' } });
    renderList('/admin/users', [mock.handler]);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveAttribute('aria-live', 'assertive');
    // 낭독 지연(DelayedStatus) 뒤 숨기지 않은 노드로 문구가 드러난다
    await waitFor(() => expect(within(alert).getByText('서버 오류 테스트')).not.toHaveAttribute('aria-hidden'));
    // 문구 셀은 td 의 cell 역할을 그대로 유지하고(표 구조 보존), 재시도 버튼은 alert 밖 같은 셀에 있다
    const cell = alert.closest('td') as HTMLElement;
    expect(cell).toHaveAttribute('colspan', '4');
    expect(within(cell).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    expect(within(alert).queryByRole('button')).not.toBeInTheDocument();
  });

  it('403 은 권한 안내(status·polite)만 두고 「다시 시도」를 두지 않는다 (WD-990·WD-1348)', async () => {
    renderList('/admin/users', [mockUsers({ status: 403, body: { message: 'Access denied' } }).handler]);

    const status = await screen.findByText('사용자 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.');
    const region = status.closest('[role="status"]') as HTMLElement;
    expect(region).toHaveAttribute('aria-live', 'polite');
    // 실패 alert 과 이중 낭독되지 않는다
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });

  it('400 은 서버 사유만 두고 「다시 시도」를 두지 않는다 (WD-1348)', async () => {
    renderList('/admin/users', [mockUsers({ status: 400, body: { message: '잘못된 요청 사유' } }).handler]);

    const alert = await screen.findByRole('alert');
    // 셀 문구 전체가 서버 사유와 같아 버튼이 끼지 않았음도 함께 본다
    expect(alert.closest('td')).toHaveTextContent(/^잘못된 요청 사유$/);
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });

  it('500 실패면 「다시 시도」를 눌러 같은 조회를 다시 하고 목록이 보인다 (WD-1348)', async () => {
    const mock = mockUsers({ status: 500, body: { message: '사용자 목록 서버 오류' } });
    const { user } = renderList('/admin/users', [mock.handler]);

    expect(await screen.findByRole('alert')).toHaveTextContent('사용자 목록 서버 오류');
    const retry = screen.getByRole('button', { name: '다시 시도' });
    const before = mock.urls.length;
    mock.set(SUCCESS);
    await user.click(retry);

    expect(await screen.findByText(SUCCESS_NAME, { exact: true })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
    expect(mock.urls.length).toBeGreaterThan(before);
  });

  it('검색어가 있으면 같은 검색어로 다시 조회한다 (WD-1348)', async () => {
    const mock = mockUsers({ status: 503, body: { message: '일시 장애' } });
    const { user } = renderList('/admin/users?q=kim', [mock.handler]);

    const retry = await screen.findByRole('button', { name: '다시 시도' });
    const before = mock.urls.length;
    mock.set(SUCCESS);
    await user.click(retry);

    expect(await screen.findByText(SUCCESS_NAME, { exact: true })).toBeInTheDocument();
    expect(mock.urls.length).toBeGreaterThan(before);
    expect(mock.urls[mock.urls.length - 1].searchParams.get('search')).toBe('kim');
  });

  it('네트워크가 끊겨 실패해도 「다시 시도」로 다시 조회한다 (WD-1348)', async () => {
    // 응답 없이 끊긴 요청(axios 네트워크 오류)은 4xx 가 아니라 다시 하면 나아질 수 있는 실패다
    const mock = mockUsers('abort');
    const { user } = renderList('/admin/users', [mock.handler]);

    const retry = await screen.findByRole('button', { name: '다시 시도' });
    mock.set(SUCCESS);
    await user.click(retry);

    expect(await screen.findByText(SUCCESS_NAME, { exact: true })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });

  it('받아 둔 목록이 있으면 배경 재조회가 실패해도 행을 그대로 둔다 (WD-1348)', async () => {
    const mock = mockUsers(SUCCESS);
    const { user } = renderList('/admin/users', [
      mock.handler,
      // 멤버 추가 성공이 사용자 목록 캐시를 무효화해 배경 재조회를 일으킨다 — 그 흐름에 필요한 응답만 둔다
      http.get(`${API}/roles`, () => HttpResponse.json([createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true })])),
      http.post(`${API}/users/member-lookup`, () => HttpResponse.json({ status: 'NEW', userId: null, name: null })),
      http.post(`${API}/users`, () => HttpResponse.json({ userId: 9, created: true }, { status: 201 })),
    ]);
    expect(await screen.findByText(SUCCESS_NAME, { exact: true })).toBeInTheDocument();

    // 이제부터 목록 GET 은 500 으로 실패시킨다
    mock.set({ status: 500, body: { message: '배경 재조회 실패' } });
    const before = mock.urls.length;
    await user.click(screen.getByRole('button', { name: '멤버 추가' }));
    const dialog = await screen.findByRole('dialog', { name: '멤버 추가' });
    await user.type(within(dialog).getByLabelText(/^이메일/), 'newbie@acme.io');
    await user.type(within(dialog).getByLabelText(/^이름/), '뉴비');
    await user.click(within(dialog).getByRole('button', { name: '추가' }));
    await user.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: '닫기' }));

    // 배경 재조회가 실제로 나가 실패한 뒤에도 행이 남고, 버튼 없는 오류 행으로 바뀌지 않는다
    await waitFor(() => expect(mock.urls.length - before).toBeGreaterThanOrEqual(1));
    await settle(200);
    expect(screen.getByText(SUCCESS_NAME, { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('배경 재조회 실패')).not.toBeInTheDocument();
  });

  it('검색이 걸린 오류 행의 「검색 초기화」를 누르면 검색이 풀리고 목록이 다시 조회한다 (WD-1422)', async () => {
    const mock = mockUsers({ status: 500, body: { message: '사용자 목록 서버 오류' } });
    const { user } = renderList('/admin/users?q=kim', [mock.handler]);
    // 검색어가 걸리면 오류 행에 초기화가 붙는다 — 검색어만으로 목록이 비면 갇히지 않게 (WD-1422 반려 지적 ④)
    const reset = await screen.findByRole('button', { name: '검색 초기화' });
    const before = mock.urls.length;
    mock.set(SUCCESS);
    await user.click(reset);

    // 검색이 주소·입력칸에서 풀렸다 — 초기화는 주소 쿼리(단일 진실 소스)를 지우고 입력칸은 그 주소를 그대로 그린다
    expect(window.location.search).not.toMatch(/[?&]q=/);
    expect(screen.getByPlaceholderText(SEARCH_PLACEHOLDER)).toHaveValue('');
    // 성공 응답을 받아 오류 행 대신 행이 보인다 — 재조회(디바운스 뒤 검색어 없는 조회)가 없이는 나올 수 없다
    expect(await screen.findByText(SUCCESS_NAME, { exact: true })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '검색 초기화' })).not.toBeInTheDocument();
    expect(mock.urls.length).toBeGreaterThan(before);
  });

  it('403 오류 행에는 「검색 초기화」도 두지 않는다 (WD-1422)', async () => {
    renderList('/admin/users?q=kim', [mockUsers({ status: 403, body: { message: '권한이 없습니다' } }).handler]);
    // 검색어는 그대로 걸려 있으나(입력칸 확인), 403 은 다시 해도 같으므로 초기화도 없다 — 권한 안내만 남는다 (AuditLogListPage 와 같은 규칙)
    expect(await screen.findByText('사용자 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(SEARCH_PLACEHOLDER)).toHaveValue('kim');
    expect(screen.queryByRole('button', { name: '검색 초기화' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });
});

describe('사용자 목록 — 체류 중 동기화 (WD-1610)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** 쪽 번호 n 의 표시용 행 */
  const rowOf = (n: number) => createUser({ id: n, name: `사용자 ${n}쪽 행`, username: `u${n}` });

  /** 쪽 번호별 응답 순서를 정해 두는 핸들러 — 쪽마다 호출 횟수에 맞는 응답(없으면 마지막 것)을 돌려준다 */
  function sequencedHandler(
    bySeq: Record<number, Array<() => unknown | Promise<unknown>>>,
    requests: URL[] = [],
  ) {
    const counts: Record<number, number> = {};
    return http.get(`${API}/users`, async ({ request }) => {
      const url = new URL(request.url);
      requests.push(url);
      const p = Number(url.searchParams.get('page') ?? '0');
      const list = bySeq[p];
      const i = Math.min(counts[p] ?? 0, list.length - 1);
      counts[p] = (counts[p] ?? 0) + 1;
      const body = await list[i]();
      // 오류 응답 시험용 — 응답 객체를 그대로 돌려줄 수 있게 한다
      if (body instanceof Response) return body;
      return HttpResponse.json(body as object);
    });
  }

  it('목록 화면은 60초마다 사용자 목록을 다시 조회한다', async () => {
    const requests: URL[] = [];
    renderList('/admin/users', [usersListHandler(() => createPageResponse(sampleUsers(3)), requests)]);
    expect(await screen.findByRole('cell', { name: '사용자 1' })).toBeInTheDocument();
    expect(requests).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(60_000);
    await waitFor(() => expect(requests).toHaveLength(2));
  });

  it('폴링 응답으로 쪽 수가 줄면 범위 밖 쪽에서 마지막 쪽으로 옮긴다', async () => {
    const requests: URL[] = [];
    const handler = sequencedHandler(
      {
        // 2쪽(page=1): 처음엔 2쪽이 있었으나 다른 세션의 제거로 폴링 응답에서 1쪽만 남는다
        1: [
          () => createPageResponse([rowOf(11)], { page: 1, size: 10, totalElements: 11, totalPages: 2 }),
          () => createPageResponse([], { page: 1, size: 10, totalElements: 10, totalPages: 1 }),
        ],
        0: [() => createPageResponse([rowOf(1)], { page: 0, size: 10, totalElements: 10, totalPages: 1 })],
      },
      requests,
    );
    const { location } = renderList('/admin/users?page=1', [handler]);
    expect(await screen.findByText('사용자 11쪽 행', { exact: true })).toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(await screen.findByText('사용자 1쪽 행', { exact: true })).toBeInTheDocument();
    expect(requests.some((u) => u.searchParams.get('page') === '0')).toBe(true);
    // 주소는 effect 뒤에 적혀 기다린다(WD-1656)
    await waitFor(() => expect(location()).toBe('/admin/users'));
  });

  it('모두 지워져 쪽 수가 0 이 되면 첫 쪽으로 옮기고 빈 상태를 보인다', async () => {
    const handler = sequencedHandler({
      1: [
        () => createPageResponse([rowOf(11)], { page: 1, size: 10, totalElements: 11, totalPages: 2 }),
        () => createPageResponse([], { page: 1, size: 10, totalElements: 0, totalPages: 0 }),
      ],
      0: [() => createPageResponse([], { page: 0, size: 10, totalElements: 0, totalPages: 0 })],
    });
    const { location } = renderList('/admin/users?page=1', [handler]);
    expect(await screen.findByText('사용자 11쪽 행', { exact: true })).toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(60_000);

    expect(await screen.findByText('사용자가 없습니다.')).toBeInTheDocument();
    // 주소는 effect 뒤에 적혀 기다린다(WD-1656)
    await waitFor(() => expect(location()).toBe('/admin/users'));
  });

  it('재요청이 끝나기 전에는 옛 캐시 응답의 작은 쪽 수로 쪽을 바꾸지 않는다', async () => {
    const gate = createGate();
    const handler = sequencedHandler({
      1: [
        () => createPageResponse([rowOf(11)], { page: 1, size: 10, totalElements: 11, totalPages: 2 }),
        // 폴링: 총 1쪽으로 줄어 2쪽 캐시가 {totalPages:1} 로 갱신된다
        () => createPageResponse([], { page: 1, size: 10, totalElements: 10, totalPages: 1 }),
        // 다시 2쪽으로 갈 때의 재요청은 gate 가 풀릴 때까지 붙잡는다
        async () => {
          await gate.promise;
          return createPageResponse([rowOf(12)], { page: 1, size: 10, totalElements: 11, totalPages: 2 });
        },
      ],
      0: [() => createPageResponse([rowOf(1)], { page: 0, size: 10, totalElements: 11, totalPages: 2 })],
    });
    const { location } = renderList('/admin/users?page=1', [handler]);
    // 가짜 타이머에서도 멈추지 않게 userEvent 를 타이머 진행과 묶어 쓴다
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    expect(await screen.findByText('사용자 11쪽 행', { exact: true })).toBeInTheDocument();

    // 폴링으로 1쪽(page 0)으로 보정된다 — 2쪽 캐시는 totalPages 1 로 남는다
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await screen.findByText('사용자 1쪽 행', { exact: true })).toBeInTheDocument();
    // 주소는 effect 뒤에 적혀 기다린다(WD-1656)
    await waitFor(() => expect(location()).toBe('/admin/users'));

    // 2쪽으로 다시 가면 옛 캐시(totalPages 1, 범위 밖)가 먼저 보이지만 재요청이 대기 중이라 되돌리지 않는다
    // 2쪽 캐시가 staleTime(30초)을 넘어 묵어야 다시 들어갈 때 재요청이 나간다
    await vi.advanceTimersByTimeAsync(31_000);
    await user.click(await screen.findByRole('button', { name: '2 페이지' }));
    await waitFor(() => expect(location()).toBe('/admin/users?page=1'));
    await vi.advanceTimersByTimeAsync(500);
    expect(location()).toBe('/admin/users?page=1');
    // 재요청이 대기하는 동안 범위 밖 옛 캐시(content 0건)를 「사용자가 없습니다.」 빈 상태로 그리지 않고 스켈레톤을 유지한다
    // location() 은 렌더 전에 바뀐다(WD-1659) — 다시 불러오는 상태에만 있는 스켈레톤을 먼저 기다린 뒤 빈 상태 부재를 본다 (WD-1663)
    await waitFor(() => expect(document.querySelector('[data-slot="skeleton"]')).toBeInTheDocument());
    expect(screen.queryByText('사용자가 없습니다.')).not.toBeInTheDocument();

    gate.release();
    expect(await screen.findByText('사용자 12쪽 행', { exact: true })).toBeInTheDocument();
    expect(location()).toBe('/admin/users?page=1');
  });

  it('범위 밖 옛 캐시의 재요청이 실패하면 옛 쪽 수로 옮기지 않고 오류 행을 보인다 (/code-review)', async () => {
    const handler = sequencedHandler({
      1: [
        () => createPageResponse([rowOf(11)], { page: 1, size: 10, totalElements: 11, totalPages: 2 }),
        () => createPageResponse([], { page: 1, size: 10, totalElements: 10, totalPages: 1 }),
        // 다시 2쪽으로 갈 때의 재요청은 서버 오류 — 캐시는 옛 totalPages 1 그대로 남는다
        () => HttpResponse.json({ message: '서버 오류' }, { status: 500 }),
      ],
      0: [() => createPageResponse([rowOf(1)], { page: 0, size: 10, totalElements: 11, totalPages: 2 })],
    });
    const { location } = renderList('/admin/users?page=1', [handler]);
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    expect(await screen.findByText('사용자 11쪽 행', { exact: true })).toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(await screen.findByText('사용자 1쪽 행', { exact: true })).toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(31_000);
    await user.click(await screen.findByRole('button', { name: '2 페이지' }));
    // 실패한 재요청 뒤에도 옛 캐시의 쪽 수로 1쪽에 밀어내지 않고, 스켈레톤 대신 오류 행(다시 시도)을 보인다
    expect(await screen.findByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(500);
    expect(location()).toBe('/admin/users?page=1');
  });
});
