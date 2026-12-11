/**
 * API 연결 상세 — 저장 뒤 재조회가 실패했을 때의 기준 시각·안내 (WD-1446 리뷰 후속)
 *
 * 1. 기본 정보를 저장하면 응답의 updatedAt(V2)이 새 기준이 된다. 저장 성공은 캐시를 무효화만 하므로, 그 뒤 재조회가
 *    실패하면 캐시는 옛 값(V1)이다. 예전엔 인증 편집을 열 때 기준을 캐시 값으로 덮어 V1 로 낮췄고, 「인증 저장」이
 *    내 저장과 거짓 409 충돌했다. 이제 인증 저장은 V2 를 보낸다.
 * 2. 보여 줄 연결이 있는데 재조회가 5xx 로 실패하면 목록으로 옮기지 않고 안내 토스트를 띄운다(예전엔 아무 신호 없음).
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { authHandlers } from '@/test/msw/baseHandlers';
import { renderScreen, type ScreenResult } from '@/test/renderScreen';
import type { UpdateApiConnectionRequest } from '@/types/api-connection';

import { createApiConnection, createApiConnectionReferences } from '../../../e2e/factories/admin.factory';
import ApiConnectionDetailPage from './ApiConnectionDetailPage';

const URL_PATH = '/api/v1/api-connections/1';
/** 서버 기준 시각 — 첫 조회 값(V1)과 기본 정보 저장 응답 값(V2) */
const V1 = '2026-12-11T13:12:07.130653';
const V2 = '2026-12-11T13:12:09.111111';
const V3 = '2026-12-11T13:12:10.222222';

/**
 * 버전 서버 — 첫 GET 은 V1, PUT 은 기준이 다르면 409, 같으면 반영하고 버전을 올린다.
 * failGets 가 켜지면 그 뒤 GET 은 500 으로 실패한다(저장 뒤 재조회 실패 재현).
 * opts.raceFirstRefetch: 첫 저장 뒤 재조회(R1)는 성공하되 두 번째 PUT 이 올 때까지 붙들었다가, 두 번째 PUT 응답보다 먼저 돌려준다 —
 * 두 번째 저장이 시작될 때의 캐시(V1)와 그 응답이 올 때의 캐시(V2)가 다른 경우를 만든다. 실패는 두 번째 저장 뒤부터다.
 */
function versionedServer(opts: { raceFirstRefetch?: boolean } = {}) {
  let version = V1;
  let baseUrl = 'https://api.example.com';
  let headerName = 'X-Api-Key';
  let failGets = false;
  const puts: UpdateApiConnectionRequest[] = [];
  let releaseR1!: () => void;
  const secondPutArrived = new Promise<void>((r) => (releaseR1 = r));
  let r1Responded!: () => void;
  const r1Done = new Promise<void>((r) => (r1Responded = r));
  const detail = () =>
    createApiConnection({
      id: 1,
      baseUrl,
      maskedAuthConfig: { placement: 'header', headerName, apiKey: '****abcd' },
      updatedAt: version,
    });
  const handlers = [
    // 고칠 수 있어야 칸이 열린다 — 화면은 권한 코드만 본다
    ...authHandlers({ permissions: ['apiconnection:write'] }),
    http.get(URL_PATH, async () => {
      if (failGets) return HttpResponse.json({ status: 500, message: 'boom' }, { status: 500 });
      if (opts.raceFirstRefetch && puts.length === 1) {
        // 첫 저장 뒤 재조회 — 그때의 값(V2)을 잡아 두고 두 번째 PUT 이 올 때까지 붙든다
        const body = detail();
        await secondPutArrived;
        r1Responded();
        return HttpResponse.json(body);
      }
      return HttpResponse.json(detail());
    }),
    http.put(URL_PATH, async ({ request }) => {
      const body = (await request.json()) as UpdateApiConnectionRequest;
      puts.push(body);
      if (body.expectedUpdatedAt !== undefined && body.expectedUpdatedAt !== version) {
        return HttpResponse.json(
          { status: 409, code: 'EDIT_CONFLICT', message: '다른 곳에서 변경되었습니다.' },
          { status: 409 },
        );
      }
      baseUrl = body.baseUrl ?? baseUrl;
      headerName = body.authConfig?.headerName ?? headerName;
      // 첫 저장은 V2, 그다음은 V3
      version = version === V1 ? V2 : V3;
      if (opts.raceFirstRefetch && puts.length === 1) return HttpResponse.json(detail());
      if (opts.raceFirstRefetch) {
        // 붙든 R1 을 풀고, R1 이 캐시에 들어갈 틈을 준 뒤 응답한다
        const response = detail();
        releaseR1();
        await r1Done;
        await new Promise((r) => setTimeout(r, 50));
        failGets = true;
        return HttpResponse.json(response);
      }
      // 저장 뒤 재조회부터 실패시킨다
      failGets = true;
      return HttpResponse.json(detail());
    }),
    http.get(`${URL_PATH}/references`, () =>
      HttpResponse.json(createApiConnectionReferences([], { apiConnectionId: 1 })),
    ),
  ];
  return { handlers, puts };
}

/** 상세 화면을 그리고 기본 정보 칸이 고칠 수 있게 될 때까지 기다린다 */
async function renderDetail(server: ReturnType<typeof versionedServer>) {
  const view = renderScreen(<ApiConnectionDetailPage />, {
    path: '/admin/api-connections/1',
    route: '/admin/api-connections/:id',
    handlers: server.handlers,
  });
  const baseUrl = await screen.findByLabelText(/Base URL/);
  await waitFor(() => expect(baseUrl).toBeEnabled());
  return { ...view, baseUrl };
}

/** 기본 정보 Base URL 을 바꿔 그 카드의 「저장」을 누른다 */
async function saveInfo(user: ScreenResult['user'], baseUrl: HTMLElement, value: string) {
  await user.clear(baseUrl);
  await user.type(baseUrl, value);
  const infoCard = screen.getByText('기본 정보', { exact: true }).closest('[data-slot="card"]') as HTMLElement;
  await user.click(within(infoCard).getByRole('button', { name: /^저장$/ }));
}

/** 인증 편집을 열어 헤더 이름을 바꾼다 */
async function editAuthHeader(user: ScreenResult['user'], value: string) {
  await user.click(await screen.findByRole('button', { name: '인증 정보 변경' }));
  const header = screen.getByPlaceholderText('Authorization');
  await user.clear(header);
  await user.type(header, value);
}

describe('API 연결 상세 — 저장 뒤 재조회 실패 (WD-1446 리뷰 후속)', () => {
  it('기본 정보 저장 뒤 재조회가 실패해도 인증 저장은 저장 응답의 기준 시각을 보내고, 목록으로 옮기지 않고 안내한다', async () => {
    const server = versionedServer();
    const { user, location, baseUrl } = await renderDetail(server);
    expect(baseUrl).toHaveValue('https://api.example.com');

    // 기본 정보 저장 — 응답 V2, 그 뒤 재조회는 500
    await saveInfo(user, baseUrl, 'https://api.example.org');
    await waitFor(() => expect(server.puts).toHaveLength(1));
    expect(server.puts[0].expectedUpdatedAt).toBe(V1);

    // 재조회 실패 — 연결이 남아 있으니 목록으로 옮기지 않고 안내만 한다
    expect(await screen.findByText('연결 정보를 불러오는 데 실패했습니다.')).toBeInTheDocument();
    expect(location()).toBe('/admin/api-connections/1');

    // 인증 편집을 열어 저장 — 기준은 저장 전 V1 이 아니라 내 저장 응답의 V2
    await editAuthHeader(user, 'X-New-Key');
    await user.click(screen.getByRole('button', { name: '인증 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expectedUpdatedAt).toBe(V2);
    // 거짓 충돌 창이 뜨지 않는다
    expect(screen.queryByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' })).not.toBeInTheDocument();
  });

  it('인증 저장 뒤 재조회가 실패해도 인증 편집을 다시 열면 저장한 값으로 채워지고, 다시 저장해도 내 변경을 되돌리지 않는다', async () => {
    const server = versionedServer();
    const { user } = await renderDetail(server);

    // 인증 저장 — 헤더 이름을 바꾼다(응답 V2), 그 뒤 재조회는 500
    await editAuthHeader(user, 'X-New-Key');
    await user.click(screen.getByRole('button', { name: '인증 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));
    expect(server.puts[0].expectedUpdatedAt).toBe(V1);
    expect(await screen.findByText('연결 정보를 불러오는 데 실패했습니다.')).toBeInTheDocument();

    // 다시 열면 저장 전 값(X-Api-Key)이 아니라 저장한 값으로 채워진다
    await user.click(await screen.findByRole('button', { name: '인증 정보 변경' }));
    expect(screen.getByPlaceholderText('Authorization')).toHaveValue('X-New-Key');

    // 그대로 다시 저장 — 기준은 V2, 저장한 헤더 이름을 그대로 보낸다
    await user.click(screen.getByRole('button', { name: '인증 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expectedUpdatedAt).toBe(V2);
    expect(server.puts[1].authConfig?.headerName).toBe('X-New-Key');
  });

  it('앞 저장의 재조회가 두 번째 저장 도중 들어오고 그 뒤 재조회가 실패해도, 인증 편집은 두 번째 저장 응답으로 열린다', async () => {
    const server = versionedServer({ raceFirstRefetch: true });
    const { user, baseUrl } = await renderDetail(server);

    // 기본 정보 저장(V2) — 그 뒤 재조회 R1 은 붙들린다
    await saveInfo(user, baseUrl, 'https://api.example.org');
    await waitFor(() => expect(server.puts).toHaveLength(1));

    // 인증 저장(V3) — 응답 전에 R1(V2)이 캐시에 들어오고, 그 뒤 재조회는 실패한다
    await editAuthHeader(user, 'X-New-Key');
    await user.click(screen.getByRole('button', { name: '인증 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expectedUpdatedAt).toBe(V2);
    expect(await screen.findByText('연결 정보를 불러오는 데 실패했습니다.')).toBeInTheDocument();

    // 다시 열면 R1(V2, 옛 헤더)이 아니라 인증 저장 응답(V3)으로 채워진다
    await user.click(await screen.findByRole('button', { name: '인증 정보 변경' }));
    expect(screen.getByPlaceholderText('Authorization')).toHaveValue('X-New-Key');
    await user.click(screen.getByRole('button', { name: '인증 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(3));
    expect(server.puts[2].expectedUpdatedAt).toBe(V3);
  });
});
