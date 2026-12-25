/**
 * API 연결 목록 화면 테스트 (E2E api-connections.spec.ts 의 목록·생성 대화상자 시험을 옮김)
 *
 * 목록 렌더·빈/실패 상태, 「새 연결」 대화상자의 검증·payload, 삭제 확인 창(참조 안내 WD-1334), 전체 갱신,
 * 서버 Base URL 거절 칸 오류(WD-1249), 행 렌더 횟수(WD-1296)를 MSW 위에서 검증한다.
 * 폭·초점 복원·오프라인 전환처럼 happy-dom 이 재지 못하는 것은 E2E(@layout·@input·@platform)에 남겼다.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import { delay, http, HttpResponse } from 'msw';
import { startTransition } from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { offlineListMessage } from '@/hooks/useOnlineStatus';
import { API_BASE_URL_PLACEHOLDER } from '@/lib/api-connection-form';
import { leaveTo } from '@/test/leaveTo';
import { renderScreen } from '@/test/renderScreen';
import { expectCappedAt } from '@/test/screenAssertions';

import { createApiConnection, createApiConnections, createBasicApiConnection } from '../../../e2e/factories/admin.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { advance, fakeIntervals } from '../pipeline/pipelineTest.test-helpers';
import {
  chooseOption,
  createGate,
  expectNoRequest,
  fill,
  permissionsHandler,
  sleep,
} from './adminShared.test-helpers';
import { resetConnectionAfterEach, setOnline } from './adminTest.test-helpers';
import {
  ADMIN_PERMISSIONS,
  API_CONNECTIONS_PATH,
  apiConnectionErrorBody,
  capture,
  jobProgressHold,
  listHandler,
  referencesHandler,
} from './apiConnection.test-helpers';
import ApiConnectionListPage from './ApiConnectionListPage';

/**
 * 렌더 횟수 카운터 — 운영·단위 시험 빌드(__E2E__=false)에서는 빈 함수라 행 커밋 수를 셀 수 없다.
 * E2E 빌드의 구현(커밋마다 window[bucket][key] 를 1 올림)을 같은 모양으로 대신 끼워 WD-1296(다이얼로그가 행을 다시 그리지 않음)을 잰다.
 */
vi.mock('@/lib/e2e-render-count', async () => {
  const { useLayoutEffect } = await import('react');
  return {
    useE2ERenderCount: (bucket: string, key: string) => {
      useLayoutEffect(() => {
        const w = window as unknown as Record<string, Record<string, number> | undefined>;
        const counts = (w[bucket] ??= {});
        counts[key] = (counts[key] ?? 0) + 1;
      });
    },
  };
});

/**
 * 열기 전환 감시(WD-1593) — startTransition 을 동작은 그대로(콜백 즉시 실행) 호출 기록만 남기는 spy 로 바꾼다.
 * 페이지가 「새 연결」 열기를 전환 안에서 하는지 단언하려는 것이며, 다른 시험의 동작에는 영향이 없다.
 */
vi.mock('react', async (orig) => ({
  ...(await orig<typeof import('react')>()),
  startTransition: vi.fn((cb: () => void) => cb()),
}));

/** 늦게 끝나는 렌더가 측정 구간에 섞이지 않게 한 박자 기다린다 */
const settleRender = () => act(async () => { await sleep(80); });

/** 목록 화면을 올린다 — 시험별 핸들러가 기본 목록·권한 핸들러보다 앞선다 */
function renderList(handlers: Parameters<typeof renderScreen>[1] extends infer O ? (O extends { handlers?: infer H } ? H : never) : never = [], permissions = ADMIN_PERMISSIONS) {
  return renderScreen(<ApiConnectionListPage />, {
    path: '/admin/api-connections',
    handlers: [...handlers, permissionsHandler(permissions), listHandler(), referencesHandler(1), referencesHandler(2)],
  });
}

/** 「새 연결」 대화상자를 연다 */
async function openCreateDialog(user: ReturnType<typeof renderList>['user']) {
  await user.click(await screen.findByRole('button', { name: '새 연결' }));
  return screen.getByRole('dialog');
}

/** 대화상자의 칸 — placeholder 로 집는다(E2E 와 같은 기준) */
const nameInput = () => screen.getByPlaceholderText('예: Make.com API');
const baseUrlInput = () => screen.getByPlaceholderText(API_BASE_URL_PLACEHOLDER);
const headerNameInput = () => screen.getByPlaceholderText('Authorization');
const apiKeyInput = () => screen.getByPlaceholderText('API 키를 입력하세요');

/** API_KEY(헤더) 로 만들기 가능한 값을 채운다 — 클라이언트 검증을 통과하는 최소 입력 */
async function fillValidApiKeyForm(user: ReturnType<typeof renderList>['user'], name = '새 API 연결') {
  await fill(user, nameInput(), name);
  await fill(user, baseUrlInput(), 'https://api.example.com');
  await fill(user, headerNameInput(), 'X-API-Key');
  await fill(user, apiKeyInput(), 'test-api-key-12345');
}

describe('API 연결 목록 — 조회·상태', () => {
  it('목록 조회가 500 이면 빈 목록 대신 실패 안내(서버 사유·다시 시도)를 보이고 만들기 버튼은 두지 않는다 (WD-978)', async () => {
    renderList([http.get(API_CONNECTIONS_PATH, () => HttpResponse.json({ message: '서버 오류' }, { status: 500 }))]);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('서버 오류');
    expect(within(screen.getByRole('table', { name: 'API 연결 목록' })).getByRole('button', { name: '다시 시도' })).toBeInTheDocument();
    // alert 안에는 버튼이 없다(재시도 버튼은 alert 밖) — 낭독이 버튼 이름까지 섞이지 않게
    expect(within(alert).queryByRole('button')).not.toBeInTheDocument();
    expect(screen.queryByText('등록된 API 연결이 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 API 연결 만들기' })).not.toBeInTheDocument();
  });

  it('목록 조회가 403 이면 권한 없음 안내를 흐린 톤(status)으로 보이고 다시 시도 버튼은 두지 않는다 (WD-978 리뷰 후속·WD-987)', async () => {
    renderList([http.get(API_CONNECTIONS_PATH, () => HttpResponse.json({ message: '권한이 없습니다' }, { status: 403 }))]);

    const message = 'API 연결 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.';
    const status = await screen.findByText(message);
    expect(status.closest('[role="status"]')).not.toBeNull();
    expect(status).toHaveClass('text-muted-foreground');
    // 권한 문제는 일시 장애(빨간 alert)처럼 보이지 않는다
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('등록된 API 연결이 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 API 연결 만들기' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });

  it('목록이 제목·머리글·행(이름·인증 유형 배지)으로 렌더된다', async () => {
    renderList();

    expect(await screen.findByRole('heading', { name: 'API 연결 관리' })).toBeInTheDocument();
    for (const name of ['이름', '인증 유형', '설명']) {
      expect(screen.getByRole('columnheader', { name })).toBeInTheDocument();
    }
    expect(await screen.findByRole('cell', { name: '공공 데이터 API' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '내부 서비스 API' })).toBeInTheDocument();
    // 머리글 1행 + 데이터 2행
    expect(screen.getAllByRole('row')).toHaveLength(3);
    const rows = screen.getAllByRole('row');
    const publicRow = rows.find((r) => r.textContent?.includes('공공 데이터 API'))!;
    const internalRow = rows.find((r) => r.textContent?.includes('내부 서비스 API'))!;
    expect(within(publicRow).getByText('API Key')).toBeInTheDocument();
    expect(within(internalRow).getByText('Bearer')).toBeInTheDocument();
  });

  it('작업 열 머리글이 스크린리더 이름 「작업」을 머리글에 하나 가진다 (WD-1255)', async () => {
    renderList();

    await screen.findByRole('cell', { name: '공공 데이터 API' });
    const headers = screen.getAllByRole('columnheader', { name: '작업' });
    expect(headers).toHaveLength(1);
    expect(headers[0].closest('thead')).not.toBeNull();
  });

  it('리스트에 Base URL 컬럼과 상태 배지(정상·이상)가 표시된다', async () => {
    const base = { authType: 'API_KEY' as const, healthCheckPath: '/health', lastCheckedAt: '2026-04-15T10:00:00Z', maskedAuthConfig: {} };
    renderList([
      listHandler([
        createApiConnection({ ...base, id: 1, name: '정상 연결', baseUrl: 'https://api.example.com', lastStatus: 'UP', lastLatencyMs: 100 }),
        createApiConnection({
          ...base, id: 2, name: '이상 연결', authType: 'BEARER', baseUrl: 'https://broken.example.com',
          lastStatus: 'DOWN', lastLatencyMs: null, lastErrorMessage: 'Connection refused',
        }),
      ]),
    ]);

    expect(await screen.findByText('https://api.example.com')).toBeInTheDocument();
    const rows = screen.getAllByRole('row');
    expect(within(rows.find((r) => r.textContent?.includes('이상 연결'))!).getByText('이상', { exact: true })).toBeInTheDocument();
    expect(within(rows.find((r) => r.textContent?.includes('정상 연결'))!).getByText('정상', { exact: true })).toBeInTheDocument();
  });

  it('빈 목록이면 빈 상태 메시지를 보이고, 「새 API 연결 만들기」가 머리말 「새 연결」과 같은 생성 창을 연다 (WD-621)', async () => {
    const { user } = renderList([listHandler([])]);

    expect(await screen.findByText('등록된 API 연결이 없습니다.')).toBeInTheDocument();
    // 빈 상태 행 안의 버튼이다(머리말 「새 연결」과 구분)
    const emptyAction = screen.getByRole('button', { name: '새 API 연결 만들기' });
    expect(emptyAction.closest('tr')).toHaveTextContent('등록된 API 연결이 없습니다.');
    await user.click(emptyAction);
    expect(within(screen.getByRole('dialog')).getByRole('heading', { name: '새 API 연결' })).toBeInTheDocument();
  });

  it('쓰기 권한(apiconnection:write)이 없으면 빈 목록에 만들기 버튼도 머리말 새 연결도 두지 않는다 (WD-621)', async () => {
    renderList([listHandler([])], ['apiconnection:read']);

    expect(await screen.findByText('등록된 API 연결이 없습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 API 연결 만들기' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 연결' })).not.toBeInTheDocument();
  });

  it('행(이름 아닌 칸 포함)을 누르면 상세 화면 주소로 이동한다', async () => {
    const { user, location } = renderList();

    const cell = await screen.findByRole('cell', { name: '공공 데이터 API' });
    await user.click(cell);
    await waitFor(() => expect(location()).toBe('/admin/api-connections/1'));
  });
});


describe('API 연결 목록 — 새 연결 대화상자 만들기', () => {
  it('새 연결 대화상자에서 입력한 값이 POST payload 로 나가고(authType 기본 API_KEY) 성공하면 토스트와 함께 닫힌다', async () => {
    const created = capture('post', API_CONNECTIONS_PATH, { id: 10, name: '새 API 연결', authType: 'API_KEY' }, 201);
    const { user } = renderList([created.handler]);

    const dialog = await openCreateDialog(user);
    expect(within(dialog).getByText('새 API 연결')).toBeInTheDocument();
    // 기본 인증 유형이 API_KEY 라 헤더 이름·키 값 칸이 보인다
    expect(within(dialog).getByText('헤더 이름')).toBeInTheDocument();
    expect(within(dialog).getByText('키 값')).toBeInTheDocument();
    await fillValidApiKeyForm(user);
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    expect(await screen.findByText('API 연결이 생성되었습니다.')).toBeInTheDocument();
    expect(created.bodies).toEqual([
      expect.objectContaining({
        name: '새 API 연결',
        baseUrl: 'https://api.example.com',
        authType: 'API_KEY',
        authConfig: { authType: 'API_KEY', placement: 'header', headerName: 'X-API-Key', apiKey: 'test-api-key-12345' },
      }),
    ]);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('생성 시 baseUrl·healthCheckPath 를 payload 에 싣는다', async () => {
    const created = capture('post', API_CONNECTIONS_PATH, { id: 99 });
    const { user } = renderList([created.handler]);

    await openCreateDialog(user);
    await fill(user, nameInput(), 'Test Connection');
    await fill(user, baseUrlInput(), 'https://api.example.com');
    await fill(user, screen.getByPlaceholderText('/health'), '/health');
    await fill(user, headerNameInput(), 'X-API-Key');
    await fill(user, apiKeyInput(), 'test-key-123');
    await user.click(screen.getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(created.bodies).toHaveLength(1));
    expect(created.bodies[0]).toMatchObject({ name: 'Test Connection', baseUrl: 'https://api.example.com', healthCheckPath: '/health' });
  });

  it('Bearer Token 을 고르면 token 칸이 나타나고 token 으로 생성된다', async () => {
    const created = capture('post', API_CONNECTIONS_PATH, { id: 20, name: 'Bearer 테스트', authType: 'BEARER' });
    const { user } = renderList([created.handler]);

    await openCreateDialog(user);
    await fill(user, nameInput(), 'Bearer 테스트');
    await fill(user, baseUrlInput(), 'https://api.example.com');
    await chooseOption(user, screen.getAllByRole('combobox')[0], 'Bearer Token');
    await fill(user, screen.getByPlaceholderText('토큰을 입력하세요'), 'my-bearer-token-abc');
    await user.click(screen.getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(created.bodies).toHaveLength(1));
    expect(created.bodies[0]).toMatchObject({
      name: 'Bearer 테스트',
      authType: 'BEARER',
      authConfig: expect.objectContaining({ token: 'my-bearer-token-abc' }),
    });
  });

  it('API Key + Query 위치를 고르면 paramName 으로 생성된다', async () => {
    const created = capture('post', API_CONNECTIONS_PATH, { id: 21, name: 'Query API', authType: 'API_KEY' });
    const { user } = renderList([created.handler]);

    await openCreateDialog(user);
    await fill(user, nameInput(), 'Query API');
    await fill(user, baseUrlInput(), 'https://api.example.com');
    await chooseOption(user, screen.getAllByRole('combobox')[1], 'Query Parameter');
    await fill(user, screen.getByPlaceholderText('api_key'), 'my_param');
    await fill(user, apiKeyInput(), 'secret-123');
    await user.click(screen.getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(created.bodies).toHaveLength(1));
    expect(created.bodies[0]).toMatchObject({
      name: 'Query API',
      authType: 'API_KEY',
      authConfig: expect.objectContaining({ placement: 'query', paramName: 'my_param', apiKey: 'secret-123' }),
    });
  });

  it('이름이 폭 없는 문자(U+200B)만이면 만들기가 막히고 요청이 나가지 않는다 (WD-1114)', async () => {
    const created = capture('post', API_CONNECTIONS_PATH, { id: 10 }, 201);
    const { user } = renderList([created.handler]);

    await openCreateDialog(user);
    await fillValidApiKeyForm(user, '\u200B');
    await user.click(screen.getByRole('button', { name: '만들기' }));

    expect(await screen.findByText('연결 이름을 입력하세요.')).toBeInTheDocument();
    await expectNoRequest(created.bodies);
  });

  it('Base URL 플레이스홀더는 바꿔 넣을 예시(예:)이고 그대로 넣으면 클라이언트에서 막힌다 (WD-887)', async () => {
    const created = capture('post', API_CONNECTIONS_PATH, { id: 10 }, 201);
    const { user } = renderList([created.handler]);

    await openCreateDialog(user);
    expect(screen.getByLabelText(/Base URL/)).toHaveAttribute('placeholder', API_BASE_URL_PLACEHOLDER);
    await fillValidApiKeyForm(user, '예시 옮겨 적기');
    // 플레이스홀더 문구를 그대로 옮겨 적는다
    await fill(user, baseUrlInput(), API_BASE_URL_PLACEHOLDER);
    await user.click(screen.getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(baseUrlInput()).toHaveAttribute('aria-invalid', 'true'));
    expect(baseUrlInput()).toHaveAccessibleDescription(/Base URL/);
    await expectNoRequest(created.bodies);
  });

  it('이름 미입력이면 이름 칸에 인라인 오류가 보이고 API 는 호출되지 않으며 대화상자는 열려 있다', async () => {
    const created = capture('post', API_CONNECTIONS_PATH, { id: 10 }, 201);
    const { user } = renderList([created.handler]);

    await openCreateDialog(user);
    await user.click(screen.getByRole('button', { name: '만들기' }));

    expect(await screen.findByText('연결 이름을 입력하세요.')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await expectNoRequest(created.bodies);
  });

  it('API_KEY header 에서 헤더 이름·키 미입력이면 각 칸에 인라인 오류(설명 연결)가 뜬다', async () => {
    const { user } = renderList();

    await openCreateDialog(user);
    await fill(user, nameInput(), '헤더 검증 테스트');
    await fill(user, baseUrlInput(), 'https://api.example.com');
    await user.click(screen.getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(headerNameInput()).toHaveAccessibleDescription('헤더 이름을 입력하세요.'));
    expect(apiKeyInput()).toHaveAccessibleDescription('API 키를 입력하세요.');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('baseUrl 미입력이면 Base URL 칸에 빈 값 안내(형식 안내 아님)가 뜬다', async () => {
    const { user } = renderList();

    await openCreateDialog(user);
    await fill(user, nameInput(), 'URL 없는 연결');
    await fill(user, headerNameInput(), 'X-Key');
    await fill(user, apiKeyInput(), 'key-value');
    await user.click(screen.getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(baseUrlInput()).toHaveAccessibleDescription('Base URL을 입력하세요.'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('BEARER 에서 토큰 미입력이면 토큰 칸에 인라인 오류가 뜬다', async () => {
    const { user } = renderList();

    await openCreateDialog(user);
    await fill(user, nameInput(), 'Bearer 검증 테스트');
    await fill(user, baseUrlInput(), 'https://api.example.com');
    await chooseOption(user, screen.getAllByRole('combobox')[0], 'Bearer Token');
    await user.click(screen.getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(screen.getByPlaceholderText('토큰을 입력하세요')).toHaveAccessibleDescription('Bearer 토큰을 입력하세요.'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('「Bearer 」 접두어만 있는 토큰은 생성·연결 테스트 모두 서버를 부르지 않고 같은 안내를 보이고, 접두어+실토큰은 그대로 보낸다 (WD-639)', async () => {
    const created = capture('post', API_CONNECTIONS_PATH, { id: 21, name: 'WD639', authType: 'BEARER' });
    const tested = capture('post', `${API_CONNECTIONS_PATH}/test`, { ok: true, status: 200, latencyMs: 10, errorMessage: null, requestUrl: 'https://api.example.com' });
    const { user } = renderList([created.handler, tested.handler]);

    await openCreateDialog(user);
    await fill(user, nameInput(), 'WD639');
    await fill(user, baseUrlInput(), 'https://api.example.com');
    await chooseOption(user, screen.getAllByRole('combobox')[0], 'Bearer Token');
    const tokenInput = screen.getByLabelText(/Bearer Token/);
    const missingText = 'Bearer 토큰을 입력하세요.';

    // 접두어만(공백 포함) — 만들기·연결 테스트 모두 같은 칸 오류로 막힌다
    await fill(user, tokenInput, 'Bearer   ');
    await user.click(screen.getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(tokenInput).toHaveAccessibleDescription(missingText));
    await fill(user, tokenInput, 'Bearer  ');
    await waitFor(() => expect(tokenInput).not.toHaveAccessibleDescription(missingText));
    await user.click(screen.getByRole('button', { name: '연결 테스트' }));
    await waitFor(() => expect(tokenInput).toHaveAccessibleDescription(missingText));
    // 겹친 접두어도 빈 토큰이다
    await fill(user, tokenInput, 'bearer bearer');
    await user.click(screen.getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(tokenInput).toHaveAccessibleDescription(missingText));
    await expectNoRequest(created.bodies);
    await expectNoRequest(tested.bodies);

    // 접두어 + 실제 토큰은 통과한다 — 접두어 정리는 서버 몫이라 입력 그대로 보낸다
    await fill(user, tokenInput, 'Bearer real-token');
    await user.click(screen.getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(created.bodies).toHaveLength(1));
    expect(created.bodies[0]).toMatchObject({ authType: 'BEARER', authConfig: { token: 'Bearer real-token' } });
  });

  it('이름 중복 409 는 서버 메시지 토스트로 보이고 대화상자는 닫히지 않으며 입력값이 남는다 (#647)', async () => {
    const { user } = renderList([
      http.post(API_CONNECTIONS_PATH, () => HttpResponse.json(apiConnectionErrorBody(409, '이미 사용 중인 이름입니다: 공공 데이터 API', { errors: null }), { status: 409 })),
    ]);

    await openCreateDialog(user);
    await fillValidApiKeyForm(user, '공공 데이터 API');
    await user.click(screen.getByRole('button', { name: '만들기' }));

    expect(await screen.findByText('이미 사용 중인 이름입니다: 공공 데이터 API')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(nameInput()).toHaveValue('공공 데이터 API');
  });
});

describe('API 연결 목록 — 만들기 전 연결 테스트(dry-run)', () => {
  it('「연결 테스트」는 입력값을 dry-run 엔드포인트로 보내고 결과(성공·HTTP·지연·요청 URL)를 대화상자 안에 보인다 (#90)', async () => {
    const tested = capture('post', `${API_CONNECTIONS_PATH}/test`, {
      ok: true,
      status: 200,
      latencyMs: 142,
      errorMessage: null,
      requestUrl: 'https://api.example.com/health',
      responseBodyPreview: '{"status":"OK"}',
      responseHeaders: { 'content-type': 'application/json' },
      responseContentType: 'application/json',
    });
    const { user } = renderList([tested.handler]);

    await openCreateDialog(user);
    await fill(user, baseUrlInput(), 'https://api.example.com');
    await fill(user, screen.getByPlaceholderText('/health'), '/health');
    await fill(user, headerNameInput(), 'X-API-Key');
    await fill(user, apiKeyInput(), 'dry-run-key');
    await user.click(screen.getByRole('button', { name: '연결 테스트' }));

    expect(await screen.findByText(/연결 성공/)).toBeInTheDocument();
    expect(tested.bodies[0]).toMatchObject({ authType: 'API_KEY', baseUrl: 'https://api.example.com', healthCheckPath: '/health' });
    expect((tested.bodies[0] as { authConfig: Record<string, string> }).authConfig).toMatchObject({ headerName: 'X-API-Key', apiKey: 'dry-run-key' });
    expect(screen.getByText(/HTTP 200/)).toBeInTheDocument();
    expect(screen.getByText(/142ms/)).toBeInTheDocument();
    expect(screen.getByText('https://api.example.com/health')).toBeInTheDocument();
  });

  it('API 키·Bearer 토큰이 비면 그 칸 안내만 보이고 test API 를 부르지 않으며, 채우면 토큰이 payload 에 실린다 (WD-623·WD-666)', async () => {
    const tested = capture('post', `${API_CONNECTIONS_PATH}/test`, { ok: true, status: 200, latencyMs: 10, errorMessage: null, requestUrl: 'https://api.example.com' });
    const { user } = renderList([tested.handler]);

    await openCreateDialog(user);
    await fill(user, baseUrlInput(), 'https://api.example.com');
    // API_KEY(기본) — 헤더 이름만 있고 키가 비면 막힌다
    await fill(user, headerNameInput(), 'X-API-Key');
    await user.click(screen.getByRole('button', { name: '연결 테스트' }));
    expect(await screen.findByText('API 키를 입력하세요.')).toBeInTheDocument();

    // BEARER — 공백만 있는 토큰도 빈 값으로 보고 막는다
    await chooseOption(user, screen.getAllByRole('combobox')[0], 'Bearer Token');
    const tokenInput = screen.getByLabelText(/Bearer Token/);
    await fill(user, tokenInput, '   ');
    await user.click(screen.getByRole('button', { name: '연결 테스트' }));
    expect(await screen.findByText('Bearer 토큰을 입력하세요.')).toBeInTheDocument();
    await expectNoRequest(tested.bodies);

    await fill(user, tokenInput, 'real-token');
    await user.click(screen.getByRole('button', { name: '연결 테스트' }));
    expect(await screen.findByText(/연결 성공/)).toBeInTheDocument();
    expect(tested.bodies).toHaveLength(1);
    expect(tested.bodies[0]).toMatchObject({ authType: 'BEARER', authConfig: { token: 'real-token' } });
  });
});

describe('API 연결 목록 — 전체 갱신', () => {
  it('전체 갱신 버튼을 누르면 refresh-all API 를 호출하고 시작 토스트를 보인다', async () => {
    const refreshed = capture('post', `${API_CONNECTIONS_PATH}/refresh-all`, { jobId: 'test-job-abc' });
    // 진행 추적(SSE)은 열린 채 둔다 — 이 시험은 트리거 호출만 본다(완료 추적은 E2E @platform)
    const { user } = renderList([refreshed.handler, ...jobProgressHold('test-job-abc')]);

    await user.click(await screen.findByRole('button', { name: '전체 갱신' }));

    await waitFor(() => expect(refreshed.bodies).toHaveLength(1));
    expect(await screen.findByText('전체 연결 상태 갱신을 시작했습니다.')).toBeInTheDocument();
  });
});

describe('API 연결 목록 — 삭제', () => {
  it('목록에서 삭제 버튼 → 확인 창(ID·Base URL 함께 표시, #647) → 확정하면 DELETE 가 나가고 성공 토스트가 뜬다', async () => {
    const deleted = capture('delete', `${API_CONNECTIONS_PATH}/1`, undefined, 204);
    const { user } = renderList([deleted.handler]);

    await user.click(await screen.findByRole('button', { name: '공공 데이터 API 삭제' }));
    const dialog = await screen.findByRole('alertdialog');
    // 이름이 같은 다른 연결과 혼동해 잘못 삭제하지 않도록 ID/Base URL 이 함께 보인다
    expect(dialog).toHaveTextContent('ID: 1');
    expect(dialog).toHaveTextContent('https://api.example.com');
    const confirm = within(dialog).getByRole('button', { name: '삭제' });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);

    await waitFor(() => expect(deleted.bodies).toHaveLength(1));
    expect(await screen.findByText('"공공 데이터 API" 연결이 삭제되었습니다.')).toBeInTheDocument();
  });
});


/** 대화상자 안의 칸 오류 문구 요소(FormField 가 id 를 「…-error」로 단다) */
const fieldErrors = (root: HTMLElement) => root.querySelectorAll('p[id$="-error"]');

/** 접두를 포함해 정확히 n자인 https URL (WD-1007) */
const URL_PREFIX = 'https://x.com/';
const urlOfLength = (n: number) => URL_PREFIX + 'a'.repeat(n - URL_PREFIX.length);

describe('API 연결 목록 — 만들기 필수값 인라인 오류 (WD-561)', () => {
  it('빈 채로 만들기 — 모든 필수 칸에 인라인 오류가 한꺼번에 뜨고 이름 칸으로 포커스, 토스트·요청 없음, 필수 칸은 * 표시', async () => {
    const created = capture('post', API_CONNECTIONS_PATH, { id: 30 });
    const { user } = renderList([created.handler]);
    const dialog = await openCreateDialog(user);

    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    const checks: [HTMLElement, string][] = [
      [nameInput(), '연결 이름을 입력하세요.'],
      [baseUrlInput(), 'Base URL을 입력하세요.'],
      [headerNameInput(), '헤더 이름을 입력하세요.'],
      [apiKeyInput(), 'API 키를 입력하세요.'],
    ];
    for (const [input, message] of checks) {
      await waitFor(() => expect(input).toHaveAttribute('aria-invalid', 'true'));
      expect(input).toHaveAccessibleDescription(message);
    }
    expect(fieldErrors(dialog)).toHaveLength(4);
    // 화면 순서상 첫 오류 칸(연결 이름)으로 포커스 — 직전에 만들기 버튼이 포커스를 가졌으므로 이동이 실제로 일어난 것이다
    expect(nameInput()).toHaveFocus();
    // 검증 실패는 토스트로 알리지 않는다
    expect(document.querySelector('[data-sonner-toast]')).toBeNull();
    await expectNoRequest(created.bodies);
    for (const label of ['연결 이름', '헤더 이름', '키 값']) {
      expect(within(dialog).getByText(label, { selector: 'label' })).toHaveTextContent('*');
    }
  });

  it('오류 뒤 한 칸을 고치면 그 칸 오류만 사라지고(포커스 유지), 모두 고치면 생성된다', async () => {
    const created = capture('post', API_CONNECTIONS_PATH, { id: 31, name: '고친 연결', authType: 'API_KEY' });
    const { user } = renderList([created.handler]);
    const dialog = await openCreateDialog(user);
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(nameInput()).toHaveAttribute('aria-invalid', 'true'));

    // 이름만 고친다 — 이름 오류만 사라지고 Base URL 오류는 남는다
    await fill(user, nameInput(), '고친 연결');
    expect(nameInput()).not.toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).queryByText('연결 이름을 입력하세요.')).not.toBeInTheDocument();
    expect(baseUrlInput()).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getByText('Base URL을 입력하세요.')).toBeInTheDocument();
    // 입력 중 리마운트로 포커스를 잃지 않는다
    expect(nameInput()).toHaveFocus();

    await fill(user, baseUrlInput(), 'https://api.example.com');
    await fill(user, headerNameInput(), 'X-API-Key');
    await fill(user, apiKeyInput(), 'key-1');
    expect(fieldErrors(dialog)).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(created.bodies).toHaveLength(1));
    expect(created.bodies[0]).toMatchObject({
      name: '고친 연결',
      baseUrl: 'https://api.example.com',
      authConfig: { placement: 'header', headerName: 'X-API-Key', apiKey: 'key-1' },
    });
    expect(await screen.findByText('API 연결이 생성되었습니다.')).toBeInTheDocument();
  });

  it('이름만 채우고 Base URL 형식이 틀리면 Base URL 오류만 뜨고 그 칸으로 포커스, 공백만인 이름은 빈 값 오류(포커스는 이름)', async () => {
    const { user } = renderList();
    const dialog = await openCreateDialog(user);

    await fill(user, nameInput(), '형식 검증');
    await fill(user, baseUrlInput(), 'ftp://api.example.com');
    await fill(user, headerNameInput(), 'X-API-Key');
    await fill(user, apiKeyInput(), 'key-1');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(baseUrlInput()).toHaveAccessibleDescription('Base URL은 http 또는 https로 시작해야 합니다.'));
    expect(fieldErrors(dialog)).toHaveLength(1);
    expect(baseUrlInput()).toHaveFocus();
    expect(nameInput()).not.toHaveAttribute('aria-invalid', 'true');

    // 공백만 입력한 이름은 빈 값으로 본다 — 이름 + Base URL 두 오류, 포커스는 이름
    await fill(user, nameInput(), '   ');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(nameInput()).toHaveAccessibleDescription('연결 이름을 입력하세요.'));
    expect(fieldErrors(dialog)).toHaveLength(2);
    expect(nameInput()).toHaveFocus();
  });

  it('헬스체크 경로 형식 오류는 도움말 설명을 지키며 인라인으로 뜬다', async () => {
    const { user } = renderList();
    const dialog = await openCreateDialog(user);
    const healthInput = screen.getByPlaceholderText('/health');

    await fill(user, nameInput(), '헬스체크 검증');
    await fill(user, baseUrlInput(), 'https://api.example.com');
    await fill(user, healthInput, 'health');
    await fill(user, headerNameInput(), 'X-API-Key');
    await fill(user, apiKeyInput(), 'key-1');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(healthInput).toHaveAttribute('aria-invalid', 'true'));
    // 기존 도움말 + 오류 문구가 함께 읽힌다
    expect(healthInput).toHaveAccessibleDescription(/10분마다 자동 상태 점검/);
    expect(healthInput).toHaveAccessibleDescription(/헬스체크 경로는 \/로 시작해야 합니다\./);
    expect(healthInput).toHaveFocus();
  });

  it('헬스체크 경로 501자는 인라인 오류·포커스로 만들기·테스트 모두 막고(role=alert 없음), 500자는 요청이 나간다 (WD-937 리뷰 후속)', async () => {
    const created = capture('post', API_CONNECTIONS_PATH, { id: 31 });
    const tested = capture('post', `${API_CONNECTIONS_PATH}/test`, { ok: true, status: 200, latencyMs: 5, errorMessage: null });
    const { user } = renderList([created.handler, tested.handler]);
    const dialog = await openCreateDialog(user);
    const healthInput = screen.getByPlaceholderText('/health');
    await fillValidApiKeyForm(user, '긴 경로 검증');

    // 501자 → 만들기: 오류·포커스, 요청 없음
    await fill(user, healthInput, '/' + 'a'.repeat(500));
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(healthInput).toHaveAttribute('aria-invalid', 'true'));
    expect(healthInput).toHaveAccessibleDescription(/500자 이하/);
    expect(healthInput).toHaveAccessibleDescription(/10분마다 자동 상태 점검/);
    expect(healthInput).toHaveFocus();
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    await expectNoRequest(created.bodies);

    // 501자 → 연결 테스트: 같은 규칙으로 막힌다
    await user.click(within(dialog).getByRole('button', { name: '연결 테스트' }));
    await waitFor(() => expect(healthInput).toHaveFocus());
    expect(healthInput).toHaveAttribute('aria-invalid', 'true');
    await expectNoRequest(tested.bodies);

    // 500자 → 만들기 요청이 나간다
    await fill(user, healthInput, '/' + 'a'.repeat(499));
    expect(healthInput).not.toHaveAttribute('aria-invalid', 'true');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(created.bodies).toHaveLength(1));
    expect((created.bodies[0] as { healthCheckPath?: string }).healthCheckPath).toHaveLength(500);
  });

  it('101자 이름·501자 Base URL 은 길이 안내가 보이고 만들기 요청이 나가지 않는다 (WD-1007)', async () => {
    const created = capture('post', API_CONNECTIONS_PATH, { id: 32 });
    const { user } = renderList([created.handler]);
    const dialog = await openCreateDialog(user);

    await fillValidApiKeyForm(user, 'a'.repeat(101));
    await fill(user, baseUrlInput(), urlOfLength(501));
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    expect(await within(dialog).findByText('연결 이름은 100자 이하로 입력하세요.')).toBeInTheDocument();
    expect(within(dialog).getByText('Base URL은 500자 이하로 입력하세요.')).toBeInTheDocument();
    await expectNoRequest(created.bodies);
  });

  it('101자 이름은 연결 테스트도 인라인 오류·포커스로 막고 요청을 보내지 않는다 (WD-1007)', async () => {
    const tested = capture('post', `${API_CONNECTIONS_PATH}/test`, { ok: true, status: 200, latencyMs: 5, errorMessage: null });
    const { user } = renderList([tested.handler]);
    const dialog = await openCreateDialog(user);

    await fillValidApiKeyForm(user, 'a'.repeat(101));
    await user.click(within(dialog).getByRole('button', { name: '연결 테스트' }));

    expect(await within(dialog).findByText('연결 이름은 100자 이하로 입력하세요.')).toBeInTheDocument();
    expect(nameInput()).toHaveAttribute('aria-invalid', 'true');
    expect(nameInput()).toHaveFocus();
    await expectNoRequest(tested.bodies);
  });

  it('이름 비움과 헬스체크 경로 오류가 겹쳐도 role=alert 는 뜨지 않고 포커스는 이름 (WD-937 리뷰 후속)', async () => {
    const { user } = renderList();
    const dialog = await openCreateDialog(user);

    await fill(user, baseUrlInput(), 'https://api.example.com');
    await fill(user, screen.getByPlaceholderText('/health'), 'health');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));

    expect(await within(dialog).findByText('연결 이름을 입력하세요.')).toBeInTheDocument();
    expect(within(dialog).getByText('헬스체크 경로는 /로 시작해야 합니다.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    expect(nameInput()).toHaveFocus();
  });

  it('인증 유형을 바꾸면 숨겨진 칸의 오류가 지워지고, Bearer 토큰 누락은 토큰 칸에 뜬다', async () => {
    const { user } = renderList();
    const dialog = await openCreateDialog(user);

    await fill(user, nameInput(), 'Bearer 검증');
    await fill(user, baseUrlInput(), 'https://api.example.com');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    expect(await within(dialog).findByText('헤더 이름을 입력하세요.')).toBeInTheDocument();
    expect(within(dialog).getByText('API 키를 입력하세요.')).toBeInTheDocument();

    // Bearer 로 바꾸면 헤더 이름·키 값 오류는 사라진다
    await chooseOption(user, within(dialog).getAllByRole('combobox')[0], 'Bearer Token');
    expect(fieldErrors(dialog)).toHaveLength(0);

    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    const tokenInput = screen.getByPlaceholderText('토큰을 입력하세요');
    await waitFor(() => expect(tokenInput).toHaveAccessibleDescription('Bearer 토큰을 입력하세요.'));
    expect(tokenInput).toHaveFocus();
    expect(document.querySelector('[data-sonner-toast]')).toBeNull();
  });

  it('위치(Header→Query)를 바꾸면 인증 칸 오류가 지워지고 파라미터 이름 오류로 다시 뜬다', async () => {
    const { user } = renderList();
    const dialog = await openCreateDialog(user);

    await fill(user, nameInput(), 'Query 검증');
    await fill(user, baseUrlInput(), 'https://api.example.com');
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    expect(await within(dialog).findByText('헤더 이름을 입력하세요.')).toBeInTheDocument();

    await chooseOption(user, within(dialog).getAllByRole('combobox')[1], 'Query Parameter');
    expect(fieldErrors(dialog)).toHaveLength(0);

    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    const paramInput = screen.getByPlaceholderText('api_key');
    await waitFor(() => expect(paramInput).toHaveAccessibleDescription('파라미터 이름을 입력하세요.'));
    expect(paramInput).toHaveFocus();
  });

  it('대화상자를 닫았다 다시 열면 오류가 남아 있지 않다', async () => {
    const { user } = renderList();
    const dialog = await openCreateDialog(user);
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(fieldErrors(dialog)).toHaveLength(4));

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const reopened = await openCreateDialog(user);
    expect(fieldErrors(reopened)).toHaveLength(0);
    expect(nameInput()).not.toHaveAttribute('aria-invalid', 'true');
  });
});


describe('API 연결 목록 — 연결 테스트 인라인 오류 (WD-666)', () => {
  const dryRunOk = { ok: true, status: 200, latencyMs: 10, errorMessage: null, requestUrl: 'https://api.example.com', responseBodyPreview: null, responseHeaders: {}, responseContentType: null };

  it('칸 검증 실패는 토스트가 아니라 그 칸 인라인 오류로 뜨고 첫 오류 칸으로 포커스, 요청 없음', async () => {
    const tested = capture('post', `${API_CONNECTIONS_PATH}/test`, dryRunOk);
    const { user } = renderList([tested.handler]);
    const dialog = await openCreateDialog(user);
    const healthInput = screen.getByPlaceholderText('/health');

    await fill(user, baseUrlInput(), 'ftp://bad');
    await fill(user, healthInput, 'health');
    await user.click(within(dialog).getByRole('button', { name: '연결 테스트' }));

    await waitFor(() => expect(baseUrlInput()).toHaveAttribute('aria-invalid', 'true'));
    expect(baseUrlInput()).toHaveAccessibleDescription('Base URL은 http 또는 https로 시작해야 합니다.');
    // 헬스체크 경로는 도움말 설명을 지킨 채 오류가 이어진다
    expect(healthInput).toHaveAccessibleDescription(/헬스체크 경로는 \/로 시작해야 합니다\./);
    expect(apiKeyInput()).toHaveAccessibleDescription('API 키를 입력하세요.');
    expect(baseUrlInput()).toHaveFocus();
    expect(document.querySelector('[data-sonner-toast]')).toBeNull();
    await expectNoRequest(tested.bodies);
  });

  it('앞선 만들기의 오래된 인라인 오류를 지우고, 통과하면 결과를 보인다', async () => {
    const tested = capture('post', `${API_CONNECTIONS_PATH}/test`, dryRunOk);
    const { user } = renderList([tested.handler]);
    const dialog = await openCreateDialog(user);

    // 빈 채로 만들기 → 네 칸 오류
    await user.click(within(dialog).getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(fieldErrors(dialog)).toHaveLength(4));

    // 테스트에 필요한 칸만 채우고(이름·헤더 이름은 비운 채) 연결 테스트 — 오래된 오류가 모두 지워진다
    await fill(user, baseUrlInput(), 'https://api.example.com');
    await fill(user, apiKeyInput(), 'k-123');
    await user.click(within(dialog).getByRole('button', { name: '연결 테스트' }));
    expect(await within(dialog).findByText(/연결 성공/)).toBeInTheDocument();
    expect(fieldErrors(dialog)).toHaveLength(0);
    expect(nameInput()).not.toHaveAttribute('aria-invalid', 'true');
    expect(tested.bodies).toHaveLength(1);
  });
});

describe('API 연결 목록 — BASIC 인증 만들기 (WD-681)', () => {
  /** 생성 대화상자를 열고 이름·Base URL 을 채운 뒤 인증 유형을 Basic 으로 고른다 */
  async function openCreateWithBasic(user: ReturnType<typeof renderList>['user']) {
    const dialog = await openCreateDialog(user);
    await fill(user, nameInput(), 'Basic 연결');
    await fill(user, baseUrlInput(), 'https://api.example.com');
    await chooseOption(user, screen.getByLabelText('인증 유형'), 'Basic Auth');
    return dialog;
  }

  it('Basic 을 고르면 아이디·비밀번호로 authConfig 를 보내고(다른 방식 칸은 안 섞임), 목록에 「Basic」 배지가 보인다', async () => {
    const created = capture('post', API_CONNECTIONS_PATH, createBasicApiConnection({ id: 30, name: 'Basic 연결' }));
    const { user } = renderList([
      created.handler,
      listHandler([...createApiConnections(), createBasicApiConnection({ id: 3, name: '사내 Basic API' })]),
    ]);

    await openCreateWithBasic(user);
    // API 키·토큰 칸 대신 아이디·비밀번호 칸이 보인다
    expect(screen.queryByPlaceholderText('API 키를 입력하세요')).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText('토큰을 입력하세요')).not.toBeInTheDocument();
    await fill(user, screen.getByLabelText(/아이디/), 'svc-user');
    const password = screen.getByLabelText(/비밀번호/);
    expect(password).toHaveAttribute('type', 'password');
    await fill(user, password, 'p@ss:word');
    await user.click(screen.getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(created.bodies).toHaveLength(1));
    expect(created.bodies[0]).toMatchObject({
      name: 'Basic 연결',
      authType: 'BASIC',
      baseUrl: 'https://api.example.com',
      authConfig: { username: 'svc-user', password: 'p@ss:word' },
    });
    const authConfig = (created.bodies[0] as { authConfig: Record<string, string> }).authConfig;
    expect(authConfig).not.toHaveProperty('apiKey');
    expect(authConfig).not.toHaveProperty('token');

    const row = (await screen.findByRole('cell', { name: '사내 Basic API' })).closest('tr')!;
    expect(within(row).getByText('Basic', { exact: true })).toBeInTheDocument();
  });

  it('아이디·비밀번호가 비면 각 칸에 인라인 오류, 아이디에 콜론이 있으면 막고 요청을 보내지 않는다', async () => {
    const created = capture('post', API_CONNECTIONS_PATH, {});
    const { user } = renderList([created.handler]);

    await openCreateWithBasic(user);
    await user.click(screen.getByRole('button', { name: '만들기' }));
    const username = screen.getByLabelText(/아이디/);
    await waitFor(() => expect(username).toHaveAccessibleDescription('아이디를 입력하세요.'));
    expect(screen.getByLabelText(/비밀번호/)).toHaveAccessibleDescription('비밀번호를 입력하세요.');
    expect(username).toHaveFocus();

    // 서버와 같은 규칙 — Basic 아이디에는 콜론을 쓸 수 없다
    await fill(user, username, 'a:b');
    await fill(user, screen.getByLabelText(/비밀번호/), 'secret');
    await user.click(screen.getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(username).toHaveAccessibleDescription('아이디에 콜론(:)을 넣을 수 없습니다.'));
    await expectNoRequest(created.bodies);
  });

  it('연결 테스트도 Basic 아이디·비밀번호를 실어 보낸다', async () => {
    const tested = capture('post', `${API_CONNECTIONS_PATH}/test`, { ok: true, status: 200, latencyMs: 30, errorMessage: null, requestUrl: 'https://api.example.com' });
    const { user } = renderList([tested.handler]);

    await openCreateWithBasic(user);
    await fill(user, screen.getByLabelText(/아이디/), 'svc-user');
    await fill(user, screen.getByLabelText(/비밀번호/), 'secret');
    await user.click(screen.getByRole('button', { name: '연결 테스트' }));

    expect(await screen.findByText(/연결 성공/)).toBeInTheDocument();
    expect(tested.bodies[0]).toMatchObject({ authType: 'BASIC', authConfig: { username: 'svc-user', password: 'secret' } });
  });
});


describe('API 연결 목록 — 삭제 확인 창의 쓰는 파이프라인 안내 (WD-1334)', () => {
  /** 서버가 이 연결을 쓰는 파이프라인 n개(id 74부터)를 준다 */
  const pipelines = (count: number) => Array.from({ length: count }, (_, i) => ({ id: 74 + i, name: `적재 파이프라인 ${i + 1}` }));
  const refs = (list: { id: number; name: string }[], extra: Record<string, unknown> = {}) => ({ apiConnectionId: 1, pipelines: list, totalCount: list.length, ...extra });
  /** 목록 첫 행(id=1)의 삭제 아이콘을 눌러 확인 창을 연다 */
  async function openDeleteDialog(user: ReturnType<typeof renderList>['user']) {
    await user.click(await screen.findByRole('button', { name: '공공 데이터 API 삭제' }));
    return screen.findByRole('alertdialog');
  }
  const confirmButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: '삭제' });

  it('파이프라인 2개가 쓰면 제목·이름 링크를 보이고 확정이 꺼져 있으며 ID·Base URL 도 유지한다', async () => {
    const { user } = renderList([referencesHandler(1, refs(pipelines(2)))]);
    const dialog = await openDeleteDialog(user);

    expect(await within(dialog).findByText('이 연결을 쓰는 파이프라인 2개')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('파이프라인 스텝이 이 연결을 쓰고 있어 삭제할 수 없습니다. 스텝에서 다른 연결로 바꾸거나 스텝을 지운 뒤 삭제하세요.');
    expect(within(dialog).getByRole('link', { name: '적재 파이프라인 1' })).toHaveAttribute('href', '/pipelines/74');
    expect(confirmButton(dialog)).toBeDisabled();
    // 기존 식별 정보(#647) 유지
    expect(dialog).toHaveTextContent('ID: 1');
    expect(dialog).toHaveTextContent('https://api.example.com');
    // 삭제가 막힌 이유 배너가 role=alert 로 노출된다(WD-1334 리뷰)
    expect(within(dialog).getByRole('alert')).toHaveTextContent('삭제할 수 없습니다');
  });

  it('파이프라인이 4개면 앞 3개만 링크로 보이고 「외 1개」로 줄인다', async () => {
    const { user } = renderList([referencesHandler(1, refs(pipelines(4)))]);
    const dialog = await openDeleteDialog(user);

    expect(await within(dialog).findByText('이 연결을 쓰는 파이프라인 4개')).toBeInTheDocument();
    expect(within(dialog).getAllByRole('link')).toHaveLength(3);
    expect(dialog).toHaveTextContent('외 1개');
    expect(confirmButton(dialog)).toBeDisabled();
  });

  it('서버가 순서 없이 줘도 이름 순(가나다) 앞 3개만 링크로 보인다', async () => {
    // 일부러 뒤섞은 순서 — 이름순 앞 3개는 가·나·다
    const { user } = renderList([
      referencesHandler(1, refs([
        { id: 5, name: '마 파이프라인' },
        { id: 2, name: '나 파이프라인' },
        { id: 4, name: '라 파이프라인' },
        { id: 1, name: '가 파이프라인' },
        { id: 3, name: '다 파이프라인' },
      ])),
    ]);
    const dialog = await openDeleteDialog(user);

    await within(dialog).findByText('이 연결을 쓰는 파이프라인 5개');
    expect(within(dialog).getAllByRole('link').map((l) => l.textContent)).toEqual(['가 파이프라인', '나 파이프라인', '다 파이프라인']);
    expect(dialog).toHaveTextContent('외 2개');
  });

  it('쓰는 파이프라인이 없으면 안내 한 줄을 보이고 확정이 DELETE 를 보낸다', async () => {
    const deleted = capture('delete', `${API_CONNECTIONS_PATH}/1`, undefined, 204);
    const { user } = renderList([deleted.handler, referencesHandler(1, refs([]))]);
    const dialog = await openDeleteDialog(user);

    expect(await within(dialog).findByText('이 연결을 쓰는 파이프라인이 없습니다.')).toBeInTheDocument();
    await user.click(confirmButton(dialog));
    await waitFor(() => expect(deleted.bodies).toHaveLength(1));
  });

  it.each([500, 403])('참조 조회가 %i 로 실패하면 안내를 보이되 확정은 허용한다', async (status) => {
    const { user } = renderList([http.get(`${API_CONNECTIONS_PATH}/1/references`, () => HttpResponse.json({ message: '실패' }, { status }))]);
    const dialog = await openDeleteDialog(user);

    expect(await within(dialog).findByText('참조 정보를 불러오지 못했습니다')).toBeInTheDocument();
    expect(confirmButton(dialog)).toBeEnabled();
  });

  it('조회 중에는 「확인하는 중」을 보이고 확정이 꺼져 있다가, 응답이 오면 켜진다', async () => {
    const gate = createGate();
    const { user } = renderList([
      http.get(`${API_CONNECTIONS_PATH}/1/references`, async () => {
        await gate.promise;
        return HttpResponse.json(refs([]));
      }),
    ]);
    const dialog = await openDeleteDialog(user);

    expect(within(dialog).getByText('이 연결을 쓰는 파이프라인을 확인하는 중…')).toBeInTheDocument();
    expect(confirmButton(dialog)).toBeDisabled();

    gate.release();
    await waitFor(() => expect(confirmButton(dialog)).toBeEnabled());
  });

  it('닫았다 다시 열면 지연 응답 동안 확정이 꺼져 있다(이전 결과로 켜진 채 보이지 않는다)', async () => {
    // 첫 조회는 0건으로 즉시 응답 → 확정이 켜진다. 두 번째 조회는 붙잡는다.
    let calls = 0;
    const gate = createGate();
    const { user } = renderList([
      http.get(`${API_CONNECTIONS_PATH}/1/references`, async () => {
        calls += 1;
        if (calls > 1) await gate.promise;
        return HttpResponse.json(refs([]));
      }),
    ]);
    const dialog = await openDeleteDialog(user);
    await waitFor(() => expect(confirmButton(dialog)).toBeEnabled());
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

    const reopened = await openDeleteDialog(user);
    expect(within(reopened).getByText('이 연결을 쓰는 파이프라인을 확인하는 중…')).toBeInTheDocument();
    expect(confirmButton(reopened)).toBeDisabled();
    gate.release();
    await waitFor(() => expect(confirmButton(reopened)).toBeEnabled());
  });

  it('쓰는 파이프라인이 전체보다 적게 내려와도 제목·「외 n개」는 totalCount 를 쓴다 (WD-1334 리뷰)', async () => {
    const { user } = renderList([referencesHandler(1, refs(pipelines(4), { totalCount: 7 }))]);
    const dialog = await openDeleteDialog(user);

    expect(await within(dialog).findByText('이 연결을 쓰는 파이프라인 7개')).toBeInTheDocument();
    expect(dialog).toHaveTextContent('외 4개');
    expect(confirmButton(dialog)).toBeDisabled();
  });
});

describe('API 연결 목록 — 서버 Base URL 거절 칸 오류 (WD-1249)', () => {
  const DNS_MESSAGE = '호스트 이름을 찾을 수 없습니다: api.example.com';
  const LOOPBACK_MESSAGE = '내부망 주소는 호출할 수 없습니다(루프백): 127.0.0.1';
  /** 서버 USERINFO_NEEDS_BASIC_MESSAGE 와 같은 문구 — API 키 인증인데 주소에 user:pw@ 가 들었을 때 */
  const USERINFO_MESSAGE = 'Base URL에 사용자 정보(아이디:비밀번호@)를 넣으려면 인증 방식을 BASIC 으로 고르세요';
  /** 서버가 내려 주는 Base URL 거절 400 본문 모양 */
  const baseUrlRejection = (message: string) => apiConnectionErrorBody(400, message, { error: 'Bad Request', errors: { baseUrl: message } });
  const reject = (message: string) => HttpResponse.json(baseUrlRejection(message), { status: 400 });

  /** 칸 오류(인라인 문구·aria-invalid·포커스)가 Base URL 칸에 달렸고 토스트는 없음을 확인한다 */
  async function expectBaseUrlFieldError(message: string) {
    await waitFor(() => expect(baseUrlInput()).toHaveAttribute('aria-invalid', 'true'));
    const inline = Array.from(document.querySelectorAll('p[id$="-error"]')).filter((p) => p.textContent?.includes(message));
    expect(inline).toHaveLength(1);
    expect(baseUrlInput()).toHaveFocus();
    const toasts = Array.from(document.querySelectorAll('[data-sonner-toast]')).filter((t) => t.textContent?.includes(message));
    expect(toasts).toHaveLength(0);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  }

  /** 대화상자를 열고 클라이언트 검증을 통과하는 값으로 채운다 */
  async function openAndFill(user: ReturnType<typeof renderList>['user'], baseUrl = 'https://api.example.com') {
    await openCreateDialog(user);
    await fillValidApiKeyForm(user);
    await fill(user, baseUrlInput(), baseUrl);
  }

  it('만들기 400 errors.baseUrl → Base URL 칸 인라인 오류·포커스, 토스트 없음, 고쳐 입력하면 오류 사라짐', async () => {
    const bodies: unknown[] = [];
    const { user } = renderList([
      http.post(API_CONNECTIONS_PATH, async ({ request }) => {
        bodies.push(await request.json());
        return reject(DNS_MESSAGE);
      }),
    ]);
    await openAndFill(user);
    await user.click(screen.getByRole('button', { name: '만들기' }));

    await expectBaseUrlFieldError(DNS_MESSAGE);
    // 입력한 값이 그대로 서버로 갔고(서버가 거절한 그 주소), 그 응답이 칸 오류가 됐다
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ name: '새 API 연결', baseUrl: 'https://api.example.com' });

    // Base URL 을 고쳐 입력하면 칸 오류가 사라진다
    await fill(user, baseUrlInput(), 'https://api.example.org');
    expect(document.querySelectorAll('p[id$="-error"]')).toHaveLength(0);
    expect(baseUrlInput()).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('루프백 차단 문구도 같은 칸 오류로 보인다', async () => {
    const { user } = renderList([http.post(API_CONNECTIONS_PATH, () => reject(LOOPBACK_MESSAGE))]);
    await openAndFill(user);
    await user.click(screen.getByRole('button', { name: '만들기' }));

    await expectBaseUrlFieldError(LOOPBACK_MESSAGE);
  });

  it('사용자 정보 규칙 거절 문구도 같은 칸 오류로 보인다 (리뷰 후속)', async () => {
    const created = capture('post', API_CONNECTIONS_PATH, baseUrlRejection(USERINFO_MESSAGE), 400);
    const { user } = renderList([created.handler]);
    await openAndFill(user, 'https://user:pw@api.example.com');
    await user.click(screen.getByRole('button', { name: '만들기' }));

    await expectBaseUrlFieldError(USERINFO_MESSAGE);
    expect(created.bodies[0]).toMatchObject({ baseUrl: 'https://user:pw@api.example.com' });
  });

  it('테스트 400 errors.baseUrl → 같은 칸 오류·포커스, 토스트 없음', async () => {
    const tested = capture('post', `${API_CONNECTIONS_PATH}/test`, baseUrlRejection(DNS_MESSAGE), 400);
    const { user } = renderList([tested.handler]);
    await openAndFill(user);
    await user.click(screen.getByRole('button', { name: '연결 테스트' }));

    await expectBaseUrlFieldError(DNS_MESSAGE);
    expect(tested.bodies).toHaveLength(1);
    expect(tested.bodies[0]).toMatchObject({ baseUrl: 'https://api.example.com' });
  });

  it('응답 전에 대화상자를 닫으면 토스트로 알리고, 다시 열면 빈 칸에 옛 오류가 없다 (코드 리뷰 후속)', async () => {
    // 칸에 달면 실패가 보이지 않고, 다시 열 때 빈 Base URL 칸에 옛 오류가 남는다
    const { user } = renderList([http.post(API_CONNECTIONS_PATH, async () => { await delay(300); return reject(DNS_MESSAGE); })]);
    await openAndFill(user);
    await user.click(screen.getByRole('button', { name: '만들기' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    expect(await screen.findByText(staleFailedToast(DNS_MESSAGE))).toBeInTheDocument();

    await openCreateDialog(user);
    expect(baseUrlInput()).toHaveValue('');
    expect(baseUrlInput()).not.toHaveAttribute('aria-invalid', 'true');
    expect(document.querySelectorAll('p[id$="-error"]')).toHaveLength(0);
  });

  it('응답 전에 닫았다가 다시 열어도 옛 요청의 칸 오류는 새 폼에 붙지 않고 토스트로 알린다 (/simplify 후속)', async () => {
    const { user } = renderList([http.post(API_CONNECTIONS_PATH, async () => { await delay(300); return reject(DNS_MESSAGE); })]);
    await openAndFill(user);
    await user.click(screen.getByRole('button', { name: '만들기' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await openCreateDialog(user);

    expect(await screen.findByText(staleFailedToast(DNS_MESSAGE))).toBeInTheDocument();
    expect(baseUrlInput()).not.toHaveAttribute('aria-invalid', 'true');
    expect(document.querySelectorAll('p[id$="-error"]')).toHaveLength(0);
  });

  // WD-1861: 만드는 중 화면을 떠나면 창은 닫히지 않은 채 언마운트된다 — 실패는 칸 대신 이름을 넣은 토스트로, 성공도 이름을 넣어 알린다.
  it.each([
    ['400 errors.baseUrl 실패', () => reject(DNS_MESSAGE), staleFailedToast(DNS_MESSAGE)],
    ['성공', () => createdResponse(), STALE_CREATED_TOAST],
  ])('만드는 중에 다른 화면으로 가면 %s 결과를 이름과 함께 알린다 (WD-1861)', async (_name, respond, expected) => {
    const gate = createGate();
    let received = 0;
    const { user } = renderRouted('/admin/api-connections', [
      listHandler(createApiConnections()),
      http.post(API_CONNECTIONS_PATH, async () => {
        received += 1;
        await gate.promise;
        return respond();
      }),
    ]);
    await openAndFill(user);
    await user.click(screen.getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(received).toBe(1));
    leaveTo('/admin/api-connections/1');
    expect(await screen.findByTestId('nav-state')).toBeInTheDocument();
    gate.release();

    expect(await screen.findByText(expected)).toBeInTheDocument();
  });

  it('errors 없는 400 은 여전히 토스트, 칸 오류 없음', async () => {
    const { user } = renderList([http.post(API_CONNECTIONS_PATH, () => HttpResponse.json(apiConnectionErrorBody(400, '그 밖의 잘못된 요청입니다.', { error: 'Bad Request' }), { status: 400 }))]);
    await openAndFill(user);
    await user.click(screen.getByRole('button', { name: '만들기' }));

    expect(await screen.findByText('그 밖의 잘못된 요청입니다.')).toBeInTheDocument();
    expect(baseUrlInput()).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('화면이 모르는 칸 오류가 섞인 400 은 칸 오류 없이 토스트로 모두 알린다 (최종 리뷰 후속)', async () => {
    // 아는 칸(baseUrl)과 화면이 모르는 칸(description) 문구가 함께 오면 모르는 칸 문구가 사라지지 않게 토스트로 모두 알린다(「(외 n건)」)
    const { user } = renderList([
      http.post(API_CONNECTIONS_PATH, () =>
        HttpResponse.json(
          apiConnectionErrorBody(400, '입력값 검증에 실패했습니다.', { error: 'Bad Request', errors: { baseUrl: DNS_MESSAGE, description: '설명은 500자 이하여야 합니다.' } }),
          { status: 400 },
        ),
      ),
    ]);
    await openAndFill(user);
    await user.click(screen.getByRole('button', { name: '만들기' }));

    expect(await screen.findByText(/\(외 1건\)/)).toBeInTheDocument();
    expect(baseUrlInput()).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('중복 이름 409 는 여전히 토스트, 칸 오류 없음', async () => {
    const { user } = renderList([http.post(API_CONNECTIONS_PATH, () => HttpResponse.json(apiConnectionErrorBody(409, '이미 있는 연결 이름입니다.', { error: 'Conflict' }), { status: 409 }))]);
    await openAndFill(user);
    await user.click(screen.getByRole('button', { name: '만들기' }));

    expect(await screen.findByText('이미 있는 연결 이름입니다.')).toBeInTheDocument();
    expect(baseUrlInput()).not.toHaveAttribute('aria-invalid', 'true');
  });
});

/** 상세 대신 받은 router state 를 그대로 찍는 자리 — 목록이 상세로 넘기는 state 를 단언하려고 쓴다 */
function StateProbe() {
  const state = useLocation().state;
  return <output data-testid="nav-state">{JSON.stringify(state)}</output>;
}

type Handlers = NonNullable<Parameters<typeof renderScreen>[1]>['handlers'];

/** 목록과 (state 만 찍는) 상세를 한 라우터에 올린다 — 주소 쿼리·이동 state 시험용 */
function renderRouted(path: string, handlers: Handlers = []) {
  return renderScreen(
    <Routes>
      <Route path="/admin/api-connections" element={<ApiConnectionListPage />} />
      <Route path="/admin/api-connections/:id" element={<StateProbe />} />
    </Routes>,
    { path, handlers: [...handlers, permissionsHandler(ADMIN_PERMISSIONS), referencesHandler(1)] },
  );
}

/** 목록 항목 n개(id 1..n, 이름 「연결 k」) */
const makeList = (n: number) =>
  Array.from({ length: n }, (_, k) => createApiConnection({ id: k + 1, name: `연결 ${k + 1}`, baseUrl: `https://api${k + 1}.example.com` }));

/** 닫힌 창의 요청이 끝났을 때의 알림 — 어느 연결인지 이름을 넣는다 (WD-1795) */
const STALE_CREATED_TOAST = '"새 API 연결" 연결이 생성되었습니다.';
const staleFailedToast = (reason: string) => `"새 API 연결" 연결 생성에 실패했습니다 — 사유: ${reason}`;

/** 「새 연결」 창을 열어 검증을 통과하는 값으로 채운다 */
async function openAndFill(user: ReturnType<typeof renderList>['user']) {
  await openCreateDialog(user);
  await fillValidApiKeyForm(user);
}

/** Escape 로 창을 닫고 사라질 때까지 기다린다 */
async function closeDialog(user: ReturnType<typeof renderList>['user']) {
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
}

/** 만들기 성공(201) 응답 */
const createdResponse = () => HttpResponse.json({ id: 10, name: '새 API 연결', authType: 'API_KEY' }, { status: 201 });

/**
 * n번째 만들기 요청을 n번째 관문 뒤에 붙잡고, 풀리면 n번째 응답을 주는 화면.
 * bodies 로 보낸 만들기 요청을, listRequests 로 성공 뒤 목록 재조회를 센다.
 */
function renderHeldCreates(...responses: (() => Response)[]) {
  const gates = responses.map(() => createGate());
  const bodies: unknown[] = [];
  const listRequests: URL[] = [];
  const rendered = renderList([
    listHandler(createApiConnections(), { requests: listRequests }),
    http.post(API_CONNECTIONS_PATH, async ({ request }) => {
      const nth = bodies.push(await request.json()) - 1;
      await gates[nth].promise;
      return responses[nth]();
    }),
  ]);
  return { ...rendered, gates, bodies, listRequests };
}

/**
 * 늦은 응답·옛 테스트 결과 (WD-1784) — 「새 연결」 창은 지금 입력과 상관없는 응답·테스트 결과를 화면에 반영하지 않는다.
 * 응답은 관문(createGate)으로 붙잡아 두고 시험이 원하는 순간에 푼다.
 */
describe('API 연결 목록 — 새 연결 창의 늦은 응답·옛 테스트 결과 (WD-1784)', () => {
  const TEST_PATH = `${API_CONNECTIONS_PATH}/test`;

  /** 연결 테스트 성공 응답 — latencyMs 로 어느 요청의 응답인지 가른다 */
  const testOk = (latencyMs: number) =>
    HttpResponse.json({
      ok: true,
      status: 200,
      latencyMs,
      errorMessage: null,
      requestUrl: 'https://api.example.com',
      responseBodyPreview: null,
      responseHeaders: {},
      responseContentType: null,
    });

  const testButton = () => screen.getByRole('button', { name: '연결 테스트' });
  const successResult = () => screen.queryByText(/연결 성공/);

  it('만드는 중에 닫고 다시 열어 입력하면 앞 요청이 성공해도 창과 입력이 남고 성공 알림·목록 재조회는 그대로다', async () => {
    const { user, gates, listRequests } = renderHeldCreates(createdResponse);
    await openAndFill(user);
    await user.click(screen.getByRole('button', { name: '만들기' }));
    await closeDialog(user);
    await openCreateDialog(user);
    await fill(user, nameInput(), '두 번째 연결');
    const before = listRequests.length;

    gates[0].release();

    expect(await screen.findByText(STALE_CREATED_TOAST)).toBeInTheDocument();
    await waitFor(() => expect(listRequests.length).toBeGreaterThan(before));
    await settleRender();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(nameInput()).toHaveValue('두 번째 연결');
  });

  it('만드는 중에 닫고 두면 성공 알림이 뜨고 나중에 연 창은 비어 있다', async () => {
    const { user, gates } = renderHeldCreates(createdResponse);
    await openAndFill(user);
    await user.click(screen.getByRole('button', { name: '만들기' }));
    await closeDialog(user);

    gates[0].release();

    expect(await screen.findByText(STALE_CREATED_TOAST)).toBeInTheDocument();
    await openCreateDialog(user);
    expect(nameInput()).toHaveValue('');
  });

  it('테스트 중에 닫고 다시 연 창에 옛 결과가 나오지 않고 새 테스트의 진행 표시·결과를 옛 응답이 건드리지 않는다', async () => {
    const first = createGate();
    const second = createGate();
    let count = 0;
    const { user } = renderList([
      http.post(TEST_PATH, async () => {
        count += 1;
        const nth = count;
        await (nth === 1 ? first : second).promise;
        return testOk(nth === 1 ? 11 : 22);
      }),
    ]);
    await openAndFill(user);
    await user.click(testButton());
    await closeDialog(user);
    await openAndFill(user);
    // 두 요청의 값이 같아도 옛 응답은 새 테스트를 건드리지 않아야 한다
    await user.click(testButton());
    await waitFor(() => expect(count).toBe(2));

    first.release();
    await settleRender();

    expect(successResult()).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '테스트 중...' })).toHaveAttribute('aria-disabled', 'true');
    second.release();
    expect(await screen.findByText(/22ms/)).toBeInTheDocument();
    expect(screen.queryByText(/11ms/)).not.toBeInTheDocument();
  });

  /** 테스트에 쓰는 값을 고치는 조작들 — 하나라도 고치면 앞 결과는 지금 입력의 것이 아니다 */
  const edits: [string, (user: ReturnType<typeof renderList>['user']) => Promise<void>][] = [
    ['API 키', (user) => fill(user, apiKeyInput(), 'another-key')],
    ['Base URL', (user) => fill(user, baseUrlInput(), 'https://api.example.org')],
    ['헬스체크 경로', (user) => fill(user, screen.getByPlaceholderText('/health'), '/status')],
    [
      '추가 헤더',
      async (user) => {
        await user.click(screen.getByRole('button', { name: '헤더 추가' }));
        await fill(user, screen.getByLabelText('추가 헤더 이름 1'), 'X-Extra');
        await fill(user, screen.getByLabelText('추가 헤더 값 1'), 'extra-value');
      },
    ],
    ['인증 유형', (user) => chooseOption(user, screen.getAllByRole('combobox')[0], 'Bearer Token')],
  ];

  it.each(edits)('테스트 뒤 %s 을(를) 고치면 결과가 사라지고, 이름·설명만 고치면 남는다', async (_label, edit) => {
    const { user } = renderList([http.post(TEST_PATH, () => testOk(11))]);
    await openAndFill(user);
    await user.click(testButton());
    expect(await screen.findByText(/연결 성공/)).toBeInTheDocument();

    await fill(user, nameInput(), '이름만 고침');
    await fill(user, screen.getByLabelText('설명 (선택)'), '설명만 고침');
    expect(successResult()).toBeInTheDocument();

    await edit(user);
    expect(successResult()).not.toBeInTheDocument();
  });

  it('도는 중에 값을 고치면 버튼이 바로 풀리고 옛 값의 결과는 나오지 않는다', async () => {
    const gate = createGate();
    let answered = false;
    const { user } = renderList([
      http.post(TEST_PATH, async () => {
        await gate.promise;
        answered = true;
        return testOk(11);
      }),
    ]);
    await openAndFill(user);
    await user.click(testButton());
    expect(screen.getByRole('button', { name: '테스트 중...' })).toHaveAttribute('aria-disabled', 'true');

    await fill(user, apiKeyInput(), 'another-key');

    // (WD-1867) 진행 중 잠금은 aria-disabled 다 — toBeEnabled 는 잠겨 있어도 통과한다
    expect(testButton()).not.toHaveAttribute('aria-disabled');
    gate.release();
    await waitFor(() => expect(answered).toBe(true));
    await settleRender();
    expect(successResult()).not.toBeInTheDocument();
    expect(testButton()).not.toHaveAttribute('aria-disabled');
  });

  it('테스트 중에 Base URL 을 고친 뒤 옛 요청이 errors.baseUrl 400 으로 실패하면 칸 오류 대신 토스트로 알린다', async () => {
    const message = '호스트 이름을 찾을 수 없습니다: api.example.com';
    const gate = createGate();
    const { user } = renderList([
      http.post(TEST_PATH, async () => {
        await gate.promise;
        return HttpResponse.json(
          apiConnectionErrorBody(400, message, { error: 'Bad Request', errors: { baseUrl: message } }),
          { status: 400 },
        );
      }),
    ]);
    await openAndFill(user);
    await user.click(testButton());
    await fill(user, baseUrlInput(), 'https://api.example.org');

    gate.release();

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(baseUrlInput()).not.toHaveAttribute('aria-invalid', 'true');
    expect(document.querySelectorAll('p[id$="-error"]')).toHaveLength(0);
  });

  it('값을 고쳐 새로 테스트한 뒤 옛 테스트가 실패하면 실패 알림 없이 새 결과만 남는다', async () => {
    const message = '호스트 이름을 찾을 수 없습니다: api.example.com';
    const gate = createGate();
    let count = 0;
    let oldAnswered = false;
    const { user } = renderList([
      http.post(TEST_PATH, async () => {
        count += 1;
        if (count > 1) return testOk(22);
        await gate.promise;
        oldAnswered = true;
        return HttpResponse.json(apiConnectionErrorBody(400, message, { error: 'Bad Request' }), { status: 400 });
      }),
    ]);
    await openAndFill(user);
    await user.click(testButton());
    await waitFor(() => expect(count).toBe(1));
    await fill(user, baseUrlInput(), 'https://api.example.org');
    await user.click(testButton());
    expect(await screen.findByText(/22ms/)).toBeInTheDocument();

    gate.release();
    await waitFor(() => expect(oldAnswered).toBe(true));
    await settleRender();

    expect(screen.queryByText(message)).not.toBeInTheDocument();
    expect(screen.getByText(/22ms/)).toBeInTheDocument();
  });

  // (WD-1861) 닫은 창의 테스트 실패는 지금 창(또는 목록 화면)에 섞이지 않는다
  it.each([
    ['다시 열어 다른 이름을 채웠으면', true],
    ['닫은 채 두었으면', false],
  ])('테스트 중에 창을 닫고 %s 옛 테스트가 errors.baseUrl 400 으로 실패해도 알리지 않는다', async (_label, reopen) => {
    const message = '호스트 이름을 찾을 수 없습니다: api.example.com';
    const gate = createGate();
    let answered = false;
    const { user } = renderList([
      http.post(TEST_PATH, async () => {
        await gate.promise;
        answered = true;
        return HttpResponse.json(
          apiConnectionErrorBody(400, message, { error: 'Bad Request', errors: { baseUrl: message } }),
          { status: 400 },
        );
      }),
    ]);
    await openAndFill(user);
    await user.click(testButton());
    await closeDialog(user);
    if (reopen) {
      await openCreateDialog(user);
      await fill(user, nameInput(), '두 번째 연결');
    }

    gate.release();
    await waitFor(() => expect(answered).toBe(true));
    await settleRender();

    expect(screen.queryByText(message)).not.toBeInTheDocument();
    if (reopen) {
      expect(nameInput()).toHaveValue('두 번째 연결');
      expect(baseUrlInput()).not.toHaveAttribute('aria-invalid', 'true');
    }
  });

  it('테스트 중에 다른 화면으로 가면 늦은 실패를 그 화면에 알리지 않는다 (WD-1861)', async () => {
    const message = '호스트 이름을 찾을 수 없습니다: api.example.com';
    const gate = createGate();
    let received = 0;
    let answered = false;
    const { user } = renderRouted('/admin/api-connections', [
      listHandler(createApiConnections()),
      http.post(TEST_PATH, async () => {
        received += 1;
        await gate.promise;
        answered = true;
        return HttpResponse.json(apiConnectionErrorBody(400, message, { error: 'Bad Request' }), { status: 400 });
      }),
    ]);
    await openAndFill(user);
    await user.click(testButton());
    await waitFor(() => expect(received).toBe(1));
    leaveTo('/admin/api-connections/1');
    expect(await screen.findByTestId('nav-state')).toBeInTheDocument();

    gate.release();
    await waitFor(() => expect(answered).toBe(true));
    await settleRender();

    expect(screen.queryByText(message)).not.toBeInTheDocument();
  });
});

/**
 * 만드는 중의 입력·다시 연 창 (WD-1795) — 만드는 동안에는 지금 창의 입력을 잠그고,
 * 닫았다 다시 연 창은 앞 요청의 진행·응답에 막히거나 풀리지 않는다.
 */
describe('API 연결 목록 — 만드는 중의 입력·다시 연 창 (WD-1795)', () => {
  const createButton = () => screen.getByRole('button', { name: '만들기' });
  const creatingButton = () => screen.getByRole('button', { name: '만드는 중...' });
  const failed = (status: number, message: string, errors?: Record<string, string>) =>
    HttpResponse.json(apiConnectionErrorBody(status, message, { errors }), { status });

  it('만드는 동안 입력칸이 모두 잠기고, 성공하면 창이 닫힌다', async () => {
    const { user, gates } = renderHeldCreates(createdResponse);
    await openAndFill(user);
    await user.click(createButton());

    for (const field of [
      nameInput(),
      screen.getByLabelText('설명 (선택)'),
      baseUrlInput(),
      screen.getByPlaceholderText('/health'),
      headerNameInput(),
      apiKeyInput(),
      ...screen.getAllByRole('combobox'),
      screen.getByRole('button', { name: '헤더 추가' }),
    ]) {
      expect(field).toBeDisabled();
    }
    expect(screen.getAllByRole('combobox')).toHaveLength(2);
    expect(creatingButton()).toHaveAttribute('aria-disabled', 'true');
    await user.type(nameInput(), '덧붙임');
    expect(nameInput()).toHaveValue('새 API 연결');

    gates[0].release();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('errors.baseUrl 400 이면 잠금이 풀리고 그 칸에 오류·포커스가 간다', async () => {
    const message = '호스트 이름을 찾을 수 없습니다: api.example.com';
    const { user, gates } = renderHeldCreates(() => failed(400, message, { baseUrl: message }));
    await openAndFill(user);
    await user.click(createButton());

    gates[0].release();

    await waitFor(() => expect(baseUrlInput()).toHaveAttribute('aria-invalid', 'true'));
    expect(baseUrlInput()).toBeEnabled();
    expect(baseUrlInput()).toHaveFocus();
  });

  it('칸을 지목하지 않은 실패(409) 뒤 입력이 풀리고 값이 남아 고쳐 다시 만들 수 있다', async () => {
    const { user, gates, bodies } = renderHeldCreates(() => failed(409, '이미 있는 연결 이름입니다.'), createdResponse);
    await openAndFill(user);
    await user.click(createButton());

    gates[0].release();

    expect(await screen.findByText('이미 있는 연결 이름입니다.')).toBeInTheDocument();
    expect(nameInput()).toBeEnabled();
    expect(nameInput()).toHaveValue('새 API 연결');
    expect(apiKeyInput()).toHaveValue('test-api-key-12345');
    await fill(user, nameInput(), '고친 이름');
    await user.click(createButton());
    gates[1].release();

    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({ name: '고친 이름' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('만드는 중에 닫고 다시 연 창은 입력·연결 테스트·만들기를 쓸 수 있다', async () => {
    const { user, gates } = renderHeldCreates(createdResponse);
    await openAndFill(user);
    await user.click(createButton());
    await closeDialog(user);
    await openCreateDialog(user);

    expect(createButton()).toBeEnabled();
    expect(screen.getByRole('button', { name: '연결 테스트' })).toBeEnabled();
    // (WD-1867) 진행 중 잠금은 aria-disabled 다 — toBeEnabled 는 잠겨 있어도 통과한다
    expect(createButton()).not.toHaveAttribute('aria-disabled');
    expect(screen.getByRole('button', { name: '연결 테스트' })).not.toHaveAttribute('aria-disabled');
    expect(nameInput()).toBeEnabled();
    expect(screen.queryByRole('button', { name: '만드는 중...' })).not.toBeInTheDocument();
    gates[0].release();
    expect(await screen.findByText(STALE_CREATED_TOAST)).toBeInTheDocument();
  });

  it.each([
    ['성공', createdResponse, STALE_CREATED_TOAST],
    ['실패(409)', () => failed(409, '이미 있는 연결 이름입니다.'), staleFailedToast('이미 있는 연결 이름입니다.')],
    ['사유 없는 실패(네트워크)', () => HttpResponse.error(), '"새 API 연결" 연결 생성에 실패했습니다.'],
  ])('다시 연 창에서 만드는 동안 앞 요청이 %s 로 끝나도 지금 창은 계속 만드는 중이다', async (_label, first, toastText) => {
    const { user, gates, bodies } = renderHeldCreates(first, createdResponse);
    await openAndFill(user);
    await user.click(createButton());
    await closeDialog(user);
    await openCreateDialog(user);
    await fillValidApiKeyForm(user, '두 번째 연결');
    await user.click(createButton());
    await waitFor(() => expect(bodies).toHaveLength(2));

    gates[0].release();

    expect(await screen.findByText(toastText)).toBeInTheDocument();
    await settleRender();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(creatingButton()).toHaveAttribute('aria-disabled', 'true');
    expect(nameInput()).toBeDisabled();
    gates[1].release();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  const DUPLICATE_PENDING = '같은 이름의 연결을 만드는 중입니다. 잠시 뒤 다시 시도하세요.';

  /** 만들기를 보낸 뒤 닫고, 다시 연 창에 대소문자·앞뒤 공백만 다른 이름을 채워 만들기를 누른다 */
  async function createSameNameAgain(user: ReturnType<typeof renderList>['user']) {
    await openAndFill(user);
    await user.click(createButton());
    await closeDialog(user);
    await openCreateDialog(user);
    await fillValidApiKeyForm(user, '  새 api 연결  ');
    await user.click(createButton());
  }

  it('앞 요청이 끝나기 전에 다시 연 창에서 같은 이름으로 만들면 요청하지 않고 이름 칸에 알린다', async () => {
    const { user, gates, bodies } = renderHeldCreates(createdResponse, createdResponse);
    await createSameNameAgain(user);

    await waitFor(() => expect(nameInput()).toHaveAttribute('aria-invalid', 'true'));
    expect(nameInput()).toHaveAccessibleDescription(DUPLICATE_PENDING);
    expect(nameInput()).toHaveFocus();
    await settleRender();
    expect(bodies).toHaveLength(1);
    gates[0].release();
    expect(await screen.findByText(STALE_CREATED_TOAST)).toBeInTheDocument();
  });

  it('앞 요청이 실패로 끝나면 같은 이름으로 다시 만들 수 있다', async () => {
    const { user, gates, bodies } = renderHeldCreates(() => failed(500, '서버 오류'), createdResponse);
    await createSameNameAgain(user);

    gates[0].release();
    expect(await screen.findByText(staleFailedToast('서버 오류'))).toBeInTheDocument();
    await user.click(createButton());

    await waitFor(() => expect(bodies).toHaveLength(2));
    gates[1].release();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('앞 요청이 끝나면 이름 칸의 「만드는 중」 안내가 사라진다', async () => {
    const { user, gates } = renderHeldCreates(createdResponse);
    await createSameNameAgain(user);
    await waitFor(() => expect(nameInput()).toHaveAccessibleDescription(DUPLICATE_PENDING));

    gates[0].release();

    await waitFor(() => expect(screen.queryByText(DUPLICATE_PENDING)).not.toBeInTheDocument());
    expect(nameInput()).not.toHaveAttribute('aria-invalid', 'true');
    expect(nameInput()).toHaveValue('  새 api 연결  ');
  });

  it('앞 요청이 끝나도 그사이 이름 칸에 붙은 다른 오류는 남는다', async () => {
    const { user, gates } = renderHeldCreates(createdResponse);
    await createSameNameAgain(user);
    await user.clear(nameInput());
    await user.click(createButton());
    await waitFor(() => expect(nameInput()).toHaveAttribute('aria-invalid', 'true'));
    const other = nameInput().getAttribute('aria-describedby');

    gates[0].release();

    expect(await screen.findByText(STALE_CREATED_TOAST)).toBeInTheDocument();
    await settleRender();
    expect(nameInput()).toHaveAttribute('aria-invalid', 'true');
    expect(nameInput()).toHaveAttribute('aria-describedby', other);
  });

  it('다른 이름의 요청이 먼저 끝나면 아직 만드는 중인 이름의 안내는 남는다', async () => {
    const { user, gates, bodies } = renderHeldCreates(createdResponse, createdResponse);
    await openAndFill(user);
    await user.click(createButton());
    await closeDialog(user);
    await openCreateDialog(user);
    await fillValidApiKeyForm(user, '두 번째 연결');
    await user.click(createButton());
    await waitFor(() => expect(bodies).toHaveLength(2));
    await closeDialog(user);
    await openCreateDialog(user);
    await fillValidApiKeyForm(user, '두 번째 연결');
    await user.click(createButton());
    await waitFor(() => expect(nameInput()).toHaveAccessibleDescription(DUPLICATE_PENDING));

    gates[0].release();
    expect(await screen.findByText(STALE_CREATED_TOAST)).toBeInTheDocument();
    await settleRender();
    expect(nameInput()).toHaveAccessibleDescription(DUPLICATE_PENDING);

    gates[1].release();
    await waitFor(() => expect(screen.queryByText(DUPLICATE_PENDING)).not.toBeInTheDocument());
  });

  it('만드는 중에 연결 테스트가 errors.baseUrl 400 으로 실패하면 잠긴 칸 대신 토스트로 알린다', async () => {
    const message = '호스트 이름을 찾을 수 없습니다: api.example.com';
    const testGate = createGate();
    const createGateHeld = createGate();
    const { user } = renderList([
      http.post(`${API_CONNECTIONS_PATH}/test`, async () => {
        await testGate.promise;
        return failed(400, message, { baseUrl: message });
      }),
      http.post(API_CONNECTIONS_PATH, async () => {
        await createGateHeld.promise;
        return createdResponse();
      }),
    ]);
    await openAndFill(user);
    await user.click(screen.getByRole('button', { name: '연결 테스트' }));
    await user.click(createButton());

    testGate.release();

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(baseUrlInput()).not.toHaveAttribute('aria-invalid', 'true');
    expect(creatingButton()).toHaveAttribute('aria-disabled', 'true');
    createGateHeld.release();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('API 연결 목록 — 쪽 나눔·이름 검색·주소 쿼리 (WD-1557)', () => {
  it('45건이면 한 쪽에 20행만 그리고 「총 45건」 문구와 쪽 이동을 보인다', async () => {
    const requests: URL[] = [];
    renderRouted('/admin/api-connections', [listHandler(makeList(45), { requests })]);

    await screen.findByText('연결 1', { exact: true });
    // 머리글 1행 + 데이터 20행
    expect(screen.getAllByRole('row')).toHaveLength(21);
    expect(screen.getByText(/총 45건/)).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: '페이지네이션' })).toBeInTheDocument();
    expect(requests[0].searchParams.get('page')).toBe('0');
    expect(requests[0].searchParams.get('size')).toBe('20');
    expect(requests[0].searchParams.has('search')).toBe(false);
  });

  it('2쪽을 누르면 page=1 로 다시 조회하고 주소에 ?page=1 이 남는다', async () => {
    const requests: URL[] = [];
    const { user, location } = renderRouted('/admin/api-connections', [listHandler(makeList(45), { requests })]);
    await screen.findByText('연결 1', { exact: true });

    await user.click(screen.getByRole('button', { name: '2 페이지' }));

    expect(await screen.findByText('연결 21', { exact: true })).toBeInTheDocument();
    expect(requests.at(-1)!.searchParams.get('page')).toBe('1');
    expect(location()).toBe('/admin/api-connections?page=1');
  });

  it('검색어를 치면 300ms 뒤 search 로 조회하고 주소에 ?q= 가 남으며 쪽은 처음으로 돌아간다', async () => {
    const requests: URL[] = [];
    const { user, location } = renderRouted('/admin/api-connections?page=1', [listHandler(makeList(45), { requests })]);
    await screen.findByText('연결 21', { exact: true });

    await fill(user, screen.getByPlaceholderText('이름으로 검색...'), '연결 3');

    await waitFor(() => expect(requests.at(-1)!.searchParams.get('search')).toBe('연결 3'));
    expect(requests.at(-1)!.searchParams.get('page')).toBe('0');
    expect(location()).toBe(`/admin/api-connections?${new URLSearchParams({ q: '연결 3' }).toString()}`);
    // 「연결 3」·「연결 30」~「연결 39」 11건
    expect(await screen.findByText('연결 30', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('연결 4', { exact: true })).not.toBeInTheDocument();
  });

  it('없는 검색어는 「결과가 없습니다」와 「검색 초기화」만 보이고 「새 API 연결 만들기」는 두지 않는다', async () => {
    const { user, location } = renderRouted('/admin/api-connections', [listHandler(makeList(5))]);
    await screen.findByText('연결 1', { exact: true });

    await fill(user, screen.getByPlaceholderText('이름으로 검색...'), 'xyz');

    const status = (await screen.findByText("'xyz'")).closest('[role="status"]');
    expect(status).toHaveTextContent("'xyz'에 대한 결과가 없습니다.");
    expect(screen.queryByText('등록된 API 연결이 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '새 API 연결 만들기' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '검색 초기화' }));
    expect(await screen.findByText('연결 1', { exact: true })).toBeInTheDocument();
    expect(location()).toBe('/admin/api-connections');
  });

  it('검색 없이 0건이면 기존 빈 문구와 「새 API 연결 만들기」를 보인다', async () => {
    renderRouted('/admin/api-connections', [listHandler([])]);

    expect(await screen.findByText('등록된 API 연결이 없습니다.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '새 API 연결 만들기' })).toBeInTheDocument();
    expect(screen.queryByText('검색 초기화')).not.toBeInTheDocument();
  });

  it('범위 밖 ?page=5(총 2쪽)는 마지막 쪽 ?page=1 로 옮겨 간다', async () => {
    const requests: URL[] = [];
    const { location } = renderRouted('/admin/api-connections?page=5', [listHandler(makeList(30), { requests })]);

    await waitFor(() => expect(location()).toBe('/admin/api-connections?page=1'));
    expect(await screen.findByText('연결 21', { exact: true })).toBeInTheDocument();
  });

  it.each(['abc', '-3'])('손으로 고친 ?page=%s 는 첫 쪽(page=0)으로 조회한다', async (value) => {
    const requests: URL[] = [];
    renderRouted(`/admin/api-connections?page=${value}`, [listHandler(makeList(3), { requests })]);
    await screen.findByText('연결 1', { exact: true });
    expect(requests.map((r) => r.searchParams.get('page'))).toEqual(['0']);
  });

  it('마지막 쪽의 마지막 연결을 지우면 마지막 쪽(여기서는 첫 쪽)으로 옮겨 간다', async () => {
    const items = makeList(21);
    const deleted = http.delete(`${API_CONNECTIONS_PATH}/21`, () => {
      items.pop();
      return new HttpResponse(null, { status: 204 });
    });
    const { user, location } = renderRouted('/admin/api-connections?page=1', [
      deleted,
      http.get(API_CONNECTIONS_PATH, ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get('page') ?? 0);
        return HttpResponse.json(
          createPageResponse(items.slice(page * 20, page * 20 + 20), { page, size: 20, totalElements: items.length }),
        );
      }),
      referencesHandler(21),
    ]);
    await user.click(await screen.findByRole('button', { name: '연결 21 삭제' }));
    const alert = await screen.findByRole('alertdialog');
    const confirm = within(alert).getByRole('button', { name: '삭제' });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);

    await waitFor(() => expect(location()).toBe('/admin/api-connections'));
    expect(await screen.findByText('연결 20', { exact: true })).toBeInTheDocument();
  });

  it('행을 누르면 상세로 가며 현재 목록 쿼리를 router state(listSearch)로 넘긴다', async () => {
    const { user } = renderRouted('/admin/api-connections?page=1&q=%EC%97%B0%EA%B2%B0', [listHandler(makeList(45))]);
    await user.click(await screen.findByText('https://api21.example.com'));

    expect(JSON.parse((await screen.findByTestId('nav-state')).textContent!)).toEqual({ listSearch: '?page=1&q=%EC%97%B0%EA%B2%B0' });
  });

  it('이름 링크로 가도 같은 router state 를 넘긴다', async () => {
    const { user } = renderRouted('/admin/api-connections?page=1', [listHandler(makeList(45))]);
    await user.click(await screen.findByRole('link', { name: '연결 21' }));

    expect(JSON.parse((await screen.findByTestId('nav-state')).textContent!)).toEqual({ listSearch: '?page=1' });
  });
});

describe('API 연결 목록 — 첫 사용 빈 상태 4요소 (WD-1586)', () => {
  resetConnectionAfterEach();

  const TITLE = '등록된 API 연결이 없습니다.';
  const WRITE_HINT = '새 API 연결을 만들어 시작하세요.';
  const READ_HINT = 'API 연결 만들기 권한이 없습니다.';

  /** 제목을 품은 빈 상태 라이브 리전 */
  async function findStatus(title: string) {
    const el = (await screen.findByText(title, { exact: true })).closest('[role="status"]');
    // 구조가 바뀌면 null 접근 TypeError 대신 어느 요소가 없는지 드러나게 먼저 단언한다
    expect(el).not.toBeNull();
    return el as HTMLElement;
  }

  /**
   * 빈 상태 셀에 장식 아이콘이 정확히 하나이고 그것이 iconClass 인지 단언한다.
   * 버튼 안 아이콘(「새 API 연결 만들기」의 + 등)은 빈 상태 요소가 아니라 뺀다.
   */
  function expectSingleEmptyIcon(inside: HTMLElement, iconClass: string) {
    const cell = inside.closest('[data-slot="table-visible-content"]') as HTMLElement;
    expect(cell).not.toBeNull();
    const icons = Array.from(cell.querySelectorAll('svg[aria-hidden="true"]')).filter((el) => !el.closest('button'));
    expect(icons).toHaveLength(1);
    expect(icons[0]).toHaveClass(iconClass);
  }

  it('쓰기 권한이 있으면 Plug 아이콘·굵은 제목·설명·만들기 버튼이 있고 아이콘·버튼은 status 밖이다', async () => {
    renderList([listHandler([])]);
    const status = await findStatus(TITLE);
    expect(within(status).getByText(TITLE, { exact: true })).toHaveClass('font-medium');
    expect(status.textContent?.trim()).toBe(TITLE + WRITE_HINT);
    expect(status.querySelector('svg')).toBeNull();
    expect(within(status).queryByRole('button')).not.toBeInTheDocument();
    expectSingleEmptyIcon(status, 'lucide-plug');
    expect(screen.getByRole('button', { name: '새 API 연결 만들기' })).toBeInTheDocument();
  });

  it('쓰기 권한이 없으면 같은 아이콘·제목과 권한 없음 설명이 있고 버튼은 없다', async () => {
    renderList([listHandler([])], ['apiconnection:read']);
    const status = await findStatus(TITLE);
    expect(status.textContent?.trim()).toBe(TITLE + READ_HINT);
    expectSingleEmptyIcon(status, 'lucide-plug');
    expect(screen.queryByRole('button', { name: '새 API 연결 만들기' })).not.toBeInTheDocument();
  });

  it('권한 조회가 실패해 권한을 모르면 「권한이 없습니다」 설명을 보이지 않는다 (WD-1586 리뷰)', async () => {
    // 빈 집합은 「없음」이 아니라 「모름」이다 — 쓰기 권한자에게 틀린 조회 전용 안내가 낭독되지 않게 한다(WD-1234 와 같은 갈래)
    renderList([http.get('/api/v1/auth/me/permissions', () => HttpResponse.json({ message: 'error' }, { status: 500 })), listHandler([])]);
    const status = await findStatus(TITLE);
    await settleRender();
    expect(status.textContent?.trim()).toBe(TITLE);
    expect(screen.queryByText(READ_HINT)).not.toBeInTheDocument();
    expectSingleEmptyIcon(status, 'lucide-plug');
  });

  it('검색 0건이면 SearchX 하나만 있고 Plug·설명은 없다', async () => {
    const { user } = renderRouted('/admin/api-connections', [listHandler(makeList(5))]);
    await screen.findByText('연결 1', { exact: true });
    await fill(user, screen.getByPlaceholderText('이름으로 검색...'), 'zzzz없는연결');
    const msg = await screen.findByText('에 대한 결과가 없습니다.');
    expectSingleEmptyIcon(msg, 'lucide-search-x');
    expect(screen.queryByText(WRITE_HINT)).not.toBeInTheDocument();
    expect(screen.queryByText(READ_HINT)).not.toBeInTheDocument();
  });

  it('오프라인 대기 행에는 아이콘·설명이 없다', async () => {
    setOnline(false);
    renderList([listHandler([])]);
    const msg = await screen.findByText(offlineListMessage('API 연결'));
    const cell = msg.closest('[data-slot="table-visible-content"]') as HTMLElement;
    expect(cell).not.toBeNull();
    expect(cell.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(0);
    expect(screen.queryByText(WRITE_HINT)).not.toBeInTheDocument();
    expect(screen.queryByText(READ_HINT)).not.toBeInTheDocument();
  });
});

describe('API 연결 목록 — 120행에서 다이얼로그가 행을 다시 그리지 않는다 (WD-1296)', () => {
  /** 목록 항목 n개(id 1..n) */
  const makeConnections = (n: number) =>
    Array.from({ length: n }, (_, k) => createApiConnection({ id: k + 1, name: `연결 ${k + 1}`, baseUrl: `https://api${k + 1}.example.com` }));
  const commits = () => {
    const c = (window as unknown as { __wd1296Commits?: { page?: number; row?: number } }).__wd1296Commits ?? {};
    return { page: c.page ?? 0, row: c.row ?? 0 };
  };

  async function openWith120() {
    delete (window as unknown as { __wd1296Commits?: unknown }).__wd1296Commits;
    const view = renderList([listHandler(makeConnections(120), { unpaged: true }), referencesHandler(57)]);
    await screen.findByText('연결 120');
    // canDelete 는 권한 응답에서 오므로 늦게 오면 120행 전체가 다시 그려진다 — 권한·목록 조회가 모두 끝난 뒤에 잰다
    await screen.findByRole('button', { name: '새 연결' });
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
    // 늦게 끝나는 렌더가 측정 구간에 섞이지 않게 한 박자 가라앉힌다
    await settleRender();
    return view;
  }

  it('카운터가 켜져 있다 — 첫 로드에 행 120개가 커밋된다', async () => {
    await openWith120();
    expect(commits().row).toBeGreaterThanOrEqual(120);
  });

  it('「새 연결」로 다이얼로그를 열어도 기존 행은 다시 렌더되지 않는다', async () => {
    const { user } = await openWith120();
    const before = commits();

    await user.click(screen.getByRole('button', { name: '새 연결' }));
    await screen.findByRole('dialog');
    await settleRender();

    const after = commits();
    expect(after.page - before.page).toBeGreaterThanOrEqual(1); // 측정 유효성: 페이지는 다시 그려졌다
    expect(after.row - before.row).toBe(0); // 수정 전엔 120
  });

  it('다이얼로그에서 입력하고 닫아도 기존 행은 다시 렌더되지 않는다', async () => {
    const { user } = await openWith120();
    await user.click(screen.getByRole('button', { name: '새 연결' }));
    await screen.findByRole('dialog');
    await settleRender();
    const before = commits();

    await user.click(nameInput());
    await user.paste('abc');
    expect(nameInput()).toHaveValue('abc');
    await settleRender();
    const typed = commits();
    expect(typed.page - before.page).toBeGreaterThanOrEqual(1);
    expect(typed.row - before.row).toBe(0);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await settleRender();
    expect(commits().row - before.row).toBe(0);
  });

  it('120행 중 id 57 삭제 — 확인 창을 거쳐 DELETE /api-connections/57 이 한 번 나가고 창은 57 번 연결을 가리킨다', async () => {
    const deleted = capture('delete', `${API_CONNECTIONS_PATH}/57`, undefined, 204);
    delete (window as unknown as { __wd1296Commits?: unknown }).__wd1296Commits;
    const { user } = renderList([deleted.handler, listHandler(makeConnections(120), { unpaged: true }), referencesHandler(57)]);

    await user.click(await screen.findByRole('button', { name: '연결 57 삭제' }));
    const alert = await screen.findByRole('alertdialog');
    // 확인 창이 다른 행이 아니라 57 번 연결을 가리킨다
    expect(alert).toHaveTextContent('ID: 57');
    const confirm = within(alert).getByRole('button', { name: '삭제' });
    await waitFor(() => expect(confirm).toBeEnabled());
    await user.click(confirm);

    await waitFor(() => expect(deleted.bodies).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('행의 이름 아닌 칸(생성일 칸)을 누르면 상세 주소로 이동한다 — 행 전체 onClick 이 낡은 props 를 쥐지 않는다', async () => {
    const { user, location } = renderList([listHandler(makeConnections(120), { unpaged: true })]);
    const row = (await screen.findByText('https://api7.example.com')).closest('tr')!;

    // 행 전체 onClick 으로 이동하는지 보려고 링크(이름)가 아닌 마지막 데이터 칸(생성일)을 누른다
    await user.click(within(row).getAllByRole('cell')[5]);
    await waitFor(() => expect(location()).toBe('/admin/api-connections/7'));
  });
});

describe('API 연결 목록 — 상태 배지 (점검 안 함·미확인, WD-753 리뷰)', () => {
  it('헬스체크 경로가 없으면 상태와 상관없이 「점검 안 함」, 경로가 있고 상태가 없으면 「미확인」', async () => {
    renderList([
      listHandler([
        createApiConnection({ id: 1, name: '점검 없는 연결', healthCheckPath: null, lastStatus: null, lastCheckedAt: null }),
        createApiConnection({ id: 2, name: '아직 안 본 연결', lastStatus: null, lastCheckedAt: null }),
        // 경로를 비우기 전 점검 결과(이상)가 남은 연결 — 점검하지 않으니 지난 「이상」 대신 「점검 안 함」(WD-753 리뷰)
        createApiConnection({ id: 3, name: '경로 비운 연결', healthCheckPath: null, lastStatus: 'DOWN' }),
      ]),
    ]);

    const rowOf = async (name: string) => (await screen.findByText(name)).closest('tr')!;
    const noCheckRow = await rowOf('점검 없는 연결');
    const badge = within(noCheckRow).getByText('점검 안 함', { exact: true });
    expect(badge).toHaveAttribute('title', '헬스체크 경로가 없어 자동 점검하지 않습니다');
    expect(within(await rowOf('아직 안 본 연결')).getByText('미확인', { exact: true })).toBeInTheDocument();
    const clearedRow = await rowOf('경로 비운 연결');
    expect(within(clearedRow).getByText('점검 안 함', { exact: true })).toBeInTheDocument();
    expect(within(clearedRow).queryByText('이상', { exact: true })).not.toBeInTheDocument();
  });
});

describe('API 연결 목록 — 첫 조회 실패 뒤 다시 시도 (WD-987)', () => {
  it('첫 조회 500 → 「다시 시도」 → 성공하면 목록 행이 보이고 실패 안내는 사라진다', async () => {
    // 첫 조회만 500, 「다시 시도」 뒤에는 성공 — 초점이 표로 가는 것은 happy-dom 이 못 재 E2E(@input)에 남겼다
    let fail = true;
    const { user } = renderList([
      http.get(API_CONNECTIONS_PATH, () => (fail ? HttpResponse.json({ message: '서버 오류' }, { status: 500 }) : HttpResponse.json(createPageResponse([createApiConnection({ id: 1, name: '재시도 연결' })], { size: 20 })))),
    ]);
    const retry = await screen.findByRole('button', { name: '다시 시도' });
    expect(screen.queryByText('등록된 API 연결이 없습니다.')).not.toBeInTheDocument();

    fail = false;
    await user.click(retry);

    expect(await screen.findByText('재시도 연결', { exact: true })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('API 연결 목록 — 새 연결 추가 헤더 (WD-753·WD-780·WD-804)', () => {
  const KEY_ID_HEADER = 'X-NCP-APIGW-API-KEY-ID';
  const EXTRA_KEY = `extraHeader:${KEY_ID_HEADER}`;

  /** 생성 대화상자를 열고 이름·Base URL·API 키 헤더 이름·키 값을 채운다 */
  async function openCreateFilled(user: ReturnType<typeof renderList>['user']) {
    await openCreateDialog(user);
    await fill(user, nameInput(), '네이버 API HUB');
    await fill(user, baseUrlInput(), 'https://naveropenapi.apigw.ntruss.com');
    await fill(user, headerNameInput(), 'X-NCP-APIGW-API-KEY');
    await fill(user, apiKeyInput(), 'secret-key-abcd');
  }
  const addHeader = () => screen.getByRole('button', { name: '헤더 추가' });

  it('만들기 — 추가 헤더 이름·값을 authConfig 의 extraHeader: 키로 보낸다', async () => {
    const created = capture('post', API_CONNECTIONS_PATH, { id: 9 });
    const { user } = renderList([created.handler]);
    await openCreateFilled(user);

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('추가 헤더', { exact: true })).toBeInTheDocument();
    expect(
      within(dialog).getByText('인증 헤더가 둘 이상 필요한 API(예: 네이버 API HUB 키 ID)에 씁니다. 값은 암호화해 저장하고 화면에는 가려 보입니다.'),
    ).toBeInTheDocument();
    await user.click(addHeader());
    await fill(user, screen.getByLabelText('추가 헤더 이름 1'), KEY_ID_HEADER);
    const value = screen.getByLabelText('추가 헤더 값 1');
    // 비밀 값이라 가린 입력이다
    expect(value).toHaveAttribute('type', 'password');
    await fill(user, value, 'keyid-4567');
    await user.click(screen.getByRole('button', { name: '만들기' }));

    await waitFor(() => expect(created.bodies).toHaveLength(1));
    expect(created.bodies[0]).toMatchObject({
      authType: 'API_KEY',
      authConfig: { headerName: 'X-NCP-APIGW-API-KEY', apiKey: 'secret-key-abcd', [EXTRA_KEY]: 'keyid-4567' },
    });
  });

  it('만들기 — 연결 테스트도 추가 헤더를 실어 보낸다', async () => {
    const tested = capture('post', `${API_CONNECTIONS_PATH}/test`, { ok: true, status: 200, latencyMs: 30, errorMessage: null, requestUrl: 'https://naveropenapi.apigw.ntruss.com', responseBodyPreview: null, responseHeaders: {}, responseContentType: null });
    const { user } = renderList([tested.handler]);
    await openCreateFilled(user);
    await user.click(addHeader());
    await fill(user, screen.getByLabelText('추가 헤더 이름 1'), KEY_ID_HEADER);
    await fill(user, screen.getByLabelText('추가 헤더 값 1'), 'keyid-4567');
    await user.click(screen.getByRole('button', { name: '연결 테스트' }));

    await waitFor(() => expect(tested.bodies).toHaveLength(1));
    expect(tested.bodies[0]).toMatchObject({ authConfig: { [EXTRA_KEY]: 'keyid-4567' } });
  });

  it('만들기 — 이름 없이 값만 넣거나 값이 비거나 이름이 겹치면 행에 오류를 달고 보내지 않는다', async () => {
    const created = capture('post', API_CONNECTIONS_PATH, {});
    const { user } = renderList([created.handler]);
    await openCreateFilled(user);

    await user.click(addHeader());
    await fill(user, screen.getByLabelText('추가 헤더 값 1'), 'value-only');
    await user.click(screen.getByRole('button', { name: '만들기' }));
    const name1 = screen.getByLabelText('추가 헤더 이름 1');
    await waitFor(() => expect(name1).toHaveAccessibleDescription('헤더 이름을 입력하세요'));
    expect(name1).toHaveFocus();

    await fill(user, name1, 'X-A');
    await user.click(addHeader());
    await fill(user, screen.getByLabelText('추가 헤더 이름 2'), 'x-a');
    await user.click(screen.getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(screen.getByLabelText('추가 헤더 이름 2')).toHaveAccessibleDescription('이름이 겹칩니다'));

    await fill(user, screen.getByLabelText('추가 헤더 이름 2'), 'X-B');
    await user.click(screen.getByRole('button', { name: '만들기' }));
    const value2 = screen.getByLabelText('추가 헤더 값 2');
    await waitFor(() => expect(value2).toHaveAccessibleDescription('값을 입력하세요'));
    expect(value2).toHaveFocus();
    await expectNoRequest(created.bodies);
  });

  it('만들기 — 한글 값은 행에 ASCII 오류를 달고 값 칸으로 포커스하며 보내지 않고, 탭이 든 값은 그대로 보낸다 (WD-780)', async () => {
    const created = capture('post', API_CONNECTIONS_PATH, { id: 9 });
    const { user } = renderList([created.handler]);
    await openCreateFilled(user);

    await user.click(addHeader());
    await fill(user, screen.getByLabelText('추가 헤더 이름 1'), KEY_ID_HEADER);
    const value = screen.getByLabelText('추가 헤더 값 1');
    // 서버(AuthConfigValidator)가 400 으로 거절할 값 — 화면이 먼저 그 행에 오류를 달고 값 칸으로 포커스한다
    await fill(user, value, '키아이디-4567');
    await user.click(screen.getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(value).toHaveAccessibleDescription('영문·숫자·기호(ASCII)만 쓸 수 있습니다'));
    expect(value).toHaveFocus();
    await expectNoRequest(created.bodies);

    // 값 가운데 탭은 HTTP 헤더 값으로 보낼 수 있어 서버처럼 통과한다 — user.paste 로 탭 문자를 그대로 넣는다
    await fill(user, value, 'keyid\t4567');
    expect(value).not.toHaveAccessibleDescription('영문·숫자·기호(ASCII)만 쓸 수 있습니다');
    await user.click(screen.getByRole('button', { name: '만들기' }));
    await waitFor(() => expect(created.bodies).toHaveLength(1));
    expect(created.bodies[0]).toMatchObject({ authConfig: { [EXTRA_KEY]: 'keyid\t4567' } });
  });

  it('만들기 — 추가 헤더 행은 10개까지, 빈 행도 세어 10행이면 「헤더 추가」가 꺼진다 (WD-804 반려)', async () => {
    const { user } = renderList();
    await openCreateFilled(user);
    // 「헤더 추가」는 빈 행까지 센 행 수로 꺼진다 — 빈 행을 끝없이 더하지 못하게 한다(저장 검사는 보낼 행 수로 본다)
    for (let i = 1; i <= 9; i += 1) {
      await user.click(addHeader());
      await fill(user, screen.getByLabelText(`추가 헤더 이름 ${i}`), `X-H${i}`);
    }
    expect(addHeader()).toBeEnabled();
    // 빈 행 1개를 더해 10행이 되면 이름이 비어 있어도 꺼진다
    await user.click(addHeader());
    expect(screen.getByLabelText('추가 헤더 이름 10')).toHaveValue('');
    expect(addHeader()).toBeDisabled();
    // 빈 행을 지우면 다시 켜진다
    await user.click(screen.getByRole('button', { name: '추가 헤더 10 삭제' }));
    expect(addHeader()).toBeEnabled();
  });
});

/**
 * 설명 길이 상한 (WD-520) — e2e/pages/description-length-limit.spec.ts 의 「API 연결」 중 생성 대화상자 부분을 옮긴 것이다(상세 부분은 상세 시험).
 */
describe('API 연결 생성 대화상자 — 설명 길이 상한 (WD-520)', () => {
  it('설명 입력란이 2,000자에서 잘린다', async () => {
    const { user } = renderList();
    const dialog = await openCreateDialog(user);
    expect(within(dialog).getByText('새 API 연결')).toBeInTheDocument();
    await expectCappedAt(user, within(dialog).getByLabelText('설명 (선택)'));
  });
});

/**
 * 체류 중 동기화 (WD-1607) — 목록은 60초마다 다시 조회해 다른 세션의 생성·삭제를 반영한다.
 * 재조회 주기만 가짜 시계로 앞당기고(setInterval 만 가짜), 응답은 실제 타이머로 받는다.
 */
describe('API 연결 목록 — 체류 중 동기화 (WD-1607)', () => {
  beforeEach(() => {
    fakeIntervals();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('머무는 동안 60초 뒤 다시 조회해 다른 세션이 지운 연결은 사라지고 만든 연결이 보인다', async () => {
    // 서버 쪽 목록을 제자리에서 바꿔 「다른 세션의 변경」을 흉내 낸다
    const items = [createApiConnection({ id: 1, name: '연결-N1' })];
    renderRouted('/admin/api-connections', [listHandler(items)]);
    await screen.findByText('연결-N1', { exact: true });

    items.splice(0, items.length, createApiConnection({ id: 3, name: '연결-N3' }));
    await advance(66_000);

    expect(await screen.findByText('연결-N3', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('연결-N1', { exact: true })).not.toBeInTheDocument();
  });

  it('2쪽을 보다가 폴링 응답의 totalPages 가 1 로 줄면 남은 마지막 쪽(첫 쪽)으로 옮긴다', async () => {
    const requests: URL[] = [];
    const items = makeList(21);
    const { location } = renderRouted('/admin/api-connections?page=1', [listHandler(items, { requests })]);
    await screen.findByText('연결 21', { exact: true });
    // 폴링은 지금 보는 조건(page=1)으로만 조회한다
    expect(requests.map((r) => r.searchParams.get('page'))).toEqual(['1']);

    // 다른 세션이 지워 1쪽 분량만 남는다
    items.splice(5);
    await advance(66_000);

    await waitFor(() => expect(location()).toBe('/admin/api-connections'));
    expect(requests[1].searchParams.get('page')).toBe('1');
    // 첫 쪽 조회는 주소가 바뀐 뒤에 나간다 — 바로 읽으면 부하가 높을 때 아직 앞 요청(page=1)이 마지막이라 기다린다
    await waitFor(() => expect(requests[requests.length - 1].searchParams.get('page')).toBe('0'));
    expect(await screen.findByText('연결 1', { exact: true })).toBeInTheDocument();
  });
});

describe('API 연결 목록 — 열기는 전환으로 (WD-1593)', () => {
  beforeEach(() => {
    vi.mocked(startTransition).mockClear();
  });

  it('머리말 「새 연결」은 startTransition 안에서 연다', async () => {
    const { user } = renderList();

    const dialog = await openCreateDialog(user);

    expect(dialog).toBeInTheDocument();
    expect(startTransition).toHaveBeenCalled();
  });

  it('빈 상태 「새 API 연결 만들기」도 startTransition 안에서 연다', async () => {
    const { user } = renderList([listHandler([])]);

    await user.click(await screen.findByRole('button', { name: '새 API 연결 만들기' }));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(startTransition).toHaveBeenCalled();
  });

  it('닫았다 다시 열면 입력이 비어 있다', async () => {
    const { user } = renderList();

    await openCreateDialog(user);
    await fill(user, nameInput(), '임시 이름');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await openCreateDialog(user);

    expect(nameInput()).toHaveValue('');
  });
});
