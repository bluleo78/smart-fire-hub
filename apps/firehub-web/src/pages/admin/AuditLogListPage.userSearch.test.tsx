/**
 * 감사 로그 사용자 필터 서버 검색 화면 시험 (WD-1413) — E2E 「사용자 필터 서버 검색」의 상태·문구 확인을 옮겼다.
 *
 * 로딩(「검색 중...」)·빈 결과·검색 실패와 「다시 시도」·닫으면 초기화·주소 userId 라벨 유지 같은 상태·문구는
 * happy-dom 으로 충분히 재므로 vitest + MSW 로 본다. 브라우저 배선(서버 검색 → 고르기 → userId 쿼리)은 E2E @wiring 1건이 맡는다.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { MAX_SEARCH_QUERY_LENGTH } from '@/lib/validations/search-query';
import { renderScreen } from '@/test/renderScreen';

import { createAuditLog } from '../../../e2e/factories/admin.factory';
import { createUser } from '../../../e2e/factories/auth.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import AuditLogListPage from './AuditLogListPage';

const firstUsers = Array.from({ length: 100 }, (_, k) => {
  const n = String(k + 1).padStart(3, '0');
  return createUser({ id: 100 + k + 1, name: `사용자${n}`, username: `user${n}` });
});
const outside = createUser({ id: 500, name: '밖의사용자', username: 'outside500', email: 'outside500@example.com' });

/** 응답을 붙잡았다 놓는 문 — 「검색 중...」 같은 중간 상태를 재현한다 */
function createGate() {
  let release: () => void = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

interface SetupOpts {
  /** 이 검색어 응답은 gate 를 열 때까지 붙잡는다(검색어를 정하지 않으면 모든 검색 응답) */
  gate?: Promise<void>;
  gateFor?: string;
  /** 이 검색어는 결과 0건 */
  emptyFor?: string;
  /** 이 검색어는 fail.on 이 true 인 동안 500 */
  failFor?: string;
  fail?: { on: boolean };
  path?: string;
}

/** /users 를 search 쿼리로 가르는 모킹 — 검색어 없음은 첫 100명, 검색은 밖의사용자 1명(E2E setup 과 같은 응답) */
function renderAuditLogs(opts: SetupOpts = {}) {
  const userRequests: (string | null)[] = [];
  const view = renderScreen(<AuditLogListPage />, {
    path: opts.path ?? '/admin/audit-logs',
    auth: { isAdmin: true },
    handlers: [
      http.get('/api/v1/auth/me/permissions', () => HttpResponse.json(['audit:read', 'user:read'])),
      http.get('/api/v1/admin/audit-logs', () => HttpResponse.json(createPageResponse([createAuditLog({ id: 1 })]))),
      http.get('/api/v1/users', async ({ request }) => {
        const search = new URL(request.url).searchParams.get('search');
        userRequests.push(search);
        if (search !== null && opts.gate && (opts.gateFor === undefined || search === opts.gateFor)) await opts.gate;
        if (search !== null && search === opts.failFor && opts.fail?.on) {
          return HttpResponse.json({ message: 'boom' }, { status: 500 });
        }
        let content = firstUsers;
        if (search !== null) content = search === opts.emptyFor ? [] : [outside];
        return HttpResponse.json(createPageResponse(content));
      }),
    ],
  });
  return { ...view, userRequests };
}

const userFilter = () => screen.getByRole('combobox', { name: '사용자 필터' });
const searchBox = () => screen.getByPlaceholderText('이름·아이디로 검색...') as HTMLInputElement;
const outsideOption = () => screen.queryByRole('option', { name: '밖의사용자 (outside500)' });

describe('감사 로그 사용자 필터 서버 검색 (WD-1413)', () => {
  it('서버 응답 전에는 「검색 중...」, 결과가 없으면 「일치하는 사용자가 없습니다.」를 보인다', async () => {
    const gate = createGate();
    const { user, userRequests } = renderAuditLogs({ gate: gate.promise, emptyFor: '없는사람' });
    await user.click(await screen.findByRole('combobox', { name: '사용자 필터' }));
    await user.type(searchBox(), '없는사람');

    await waitFor(() => expect(userRequests).toContain('없는사람'));
    expect(await screen.findByText('검색 중...')).toBeVisible();
    expect(screen.queryByText('일치하는 사용자가 없습니다.')).toBeNull();

    gate.release();
    expect(await screen.findByText('일치하는 사용자가 없습니다.')).toBeVisible();
    expect(screen.queryByText('검색 중...')).toBeNull();
  });

  it('검색이 실패하면 「없습니다」 대신 오류와 「다시 시도」를 보이고, 다시 시도로 결과를 받는다', async () => {
    const fail = { on: true };
    const { user, userRequests } = renderAuditLogs({ failFor: '밖의', fail });
    await user.click(await screen.findByRole('combobox', { name: '사용자 필터' }));
    await user.type(searchBox(), '밖의');

    expect(await screen.findByText('사용자 목록을 불러오지 못했습니다.')).toBeVisible();
    expect(screen.queryByText('일치하는 사용자가 없습니다.')).toBeNull();
    const failedCount = userRequests.filter((s) => s === '밖의').length;
    expect(failedCount).toBeGreaterThanOrEqual(1);

    fail.on = false;
    await user.click(screen.getByRole('button', { name: '다시 시도' }));
    expect(await screen.findByRole('option', { name: '밖의사용자 (outside500)' })).toBeVisible();
    expect(userRequests.filter((s) => s === '밖의').length).toBeGreaterThan(failedCount);
    expect(screen.queryByText('사용자 목록을 불러오지 못했습니다.')).toBeNull();
  });

  it('팝업을 닫았다 열면 검색어가 비고 처음 목록(첫 100명)이 보인다', async () => {
    const { user } = renderAuditLogs();
    await user.click(await screen.findByRole('combobox', { name: '사용자 필터' }));
    await user.type(searchBox(), '밖의');
    expect(await screen.findByRole('option', { name: '밖의사용자 (outside500)' })).toBeVisible();
    expect(screen.queryByRole('option', { name: '사용자001 (user001)' })).toBeNull();

    await user.keyboard('{Escape}');
    await user.click(userFilter());
    expect(searchBox().value).toBe('');
    expect(await screen.findByRole('option', { name: '사용자001 (user001)' })).toBeVisible();
  });

  it('검색 칸을 다 지우면 디바운스를 기다리지 않고 바로 첫 100명 목록으로 돌아간다', async () => {
    const { user } = renderAuditLogs();
    await user.click(await screen.findByRole('combobox', { name: '사용자 필터' }));
    await user.type(searchBox(), '밖의');
    expect(await screen.findByRole('option', { name: '밖의사용자 (outside500)' })).toBeVisible();

    await user.clear(searchBox());
    // 300ms 디바운스 없이 곧바로(findBy 의 첫 확인 안에) 처음 목록이 보인다
    expect(screen.getByRole('option', { name: '사용자001 (user001)' })).toBeVisible();
    expect(outsideOption()).toBeNull();
  });

  it('고른 뒤 다시 열어 결과에 없는 검색어를 쳐도 칸 라벨은 고른 사용자 그대로다', async () => {
    const { user } = renderAuditLogs({ emptyFor: '다른검색' });
    await user.click(await screen.findByRole('combobox', { name: '사용자 필터' }));
    await user.type(searchBox(), '밖의');
    await user.click(await screen.findByRole('option', { name: '밖의사용자 (outside500)' }));
    await waitFor(() => expect(userFilter()).toHaveTextContent('밖의사용자 (outside500)'));

    await user.click(userFilter());
    await user.type(searchBox(), '다른검색');
    expect(await screen.findByText('일치하는 사용자가 없습니다.')).toBeVisible();
    expect(userFilter()).toHaveTextContent('밖의사용자 (outside500)');
    expect(userFilter()).not.toHaveTextContent('사용자 #500');
  });

  it('주소로 들어온 사용자(?userId)도 검색어를 바꾸는 동안·뒤에 칸 라벨이 「사용자 #id」로 바뀌지 않는다', async () => {
    const gate = createGate();
    const { user, userRequests } = renderAuditLogs({ gate: gate.promise, path: '/admin/audit-logs?userId=101' });
    await waitFor(() => expect(userFilter()).toHaveTextContent('사용자001 (user001)'));

    await user.click(userFilter());
    await user.type(searchBox(), '밖의');
    await waitFor(() => expect(userRequests).toContain('밖의'));
    expect(userFilter()).toHaveTextContent('사용자001 (user001)');

    gate.release();
    expect(await screen.findByRole('option', { name: '밖의사용자 (outside500)' })).toBeVisible();
    expect(userFilter()).toHaveTextContent('사용자001 (user001)');
    expect(userFilter()).not.toHaveTextContent('사용자 #101');
  });

  it('검색 뒤 닫았다 곧바로 열어 다른 말을 쳐도 앞 검색어 결과가 보이지 않고 앞 검색어 요청도 다시 나가지 않는다', async () => {
    const gate = createGate();
    const { user, userRequests } = renderAuditLogs({ gate: gate.promise, gateFor: '사용자' });
    await user.click(await screen.findByRole('combobox', { name: '사용자 필터' }));
    await user.type(searchBox(), 'outside');
    expect(await screen.findByRole('option', { name: '밖의사용자 (outside500)' })).toBeVisible();

    await user.keyboard('{Escape}');
    await user.click(userFilter());
    // 「사용자」는 밖의사용자 라벨에도 맞아, 앞 검색 결과가 질의로 남아 있으면 그대로 보인다
    await user.type(searchBox(), '사용자');
    expect(outsideOption()).toBeNull();
    // 뒤 검색 요청이 나가 응답이 붙잡힌 동안에도 앞 결과는 보이지 않고 처음 목록(로컬로 거른 것)만 보인다
    await waitFor(() => expect(userRequests).toContain('사용자'));
    expect(outsideOption()).toBeNull();
    expect(screen.getByRole('option', { name: '사용자001 (user001)' })).toBeVisible();
    // 앞 검색어는 한 번만 요청됐다(닫은 뒤 낡은 검색어로 다시 나가지 않음)
    expect(userRequests.filter((s) => s === 'outside')).toHaveLength(1);
    gate.release();
  });

  it('검색어를 더 칠 때 새 결과가 올 때까지 직전 결과를 유지하고 「검색 중...」으로 깜빡이지 않는다', async () => {
    const gate = createGate();
    const { user, userRequests } = renderAuditLogs({ gate: gate.promise, gateFor: '밖의사' });
    await user.click(await screen.findByRole('combobox', { name: '사용자 필터' }));
    await user.type(searchBox(), '밖의');
    expect(await screen.findByRole('option', { name: '밖의사용자 (outside500)' })).toBeVisible();

    await user.type(searchBox(), '사');
    await waitFor(() => expect(userRequests).toContain('밖의사'));
    // 새 검색 응답이 붙잡힌 동안에도 직전 결과가 그대로 있다
    expect(outsideOption()).not.toBeNull();
    expect(screen.queryByText('검색 중...')).toBeNull();

    gate.release();
    await waitFor(() => expect(outsideOption()).not.toBeNull());
  });

  it('검색 칸에 서버 검색어 상한(maxLength)이 걸려 있다', async () => {
    const { user } = renderAuditLogs();
    await user.click(await screen.findByRole('combobox', { name: '사용자 필터' }));
    expect(searchBox().maxLength).toBe(MAX_SEARCH_QUERY_LENGTH);
  });

  it('IME·붙여넣기로 상한을 넘겨 들어온 검색어는 잘려서 서버로 나간다', async () => {
    const { user, userRequests } = renderAuditLogs();
    await user.click(await screen.findByRole('combobox', { name: '사용자 필터' }));
    // maxLength 를 우회하는 입력(IME 조합 종료 등)을 change 이벤트로 흉내 낸다
    fireEvent.change(searchBox(), { target: { value: '가'.repeat(MAX_SEARCH_QUERY_LENGTH + 200) } });

    await waitFor(() => expect(userRequests.some((s) => s !== null)).toBe(true));
    const sent = userRequests.filter((s): s is string => s !== null);
    expect(sent.every((s) => s.length <= MAX_SEARCH_QUERY_LENGTH)).toBe(true);
    expect(sent[0]).toHaveLength(MAX_SEARCH_QUERY_LENGTH);
  });
});
