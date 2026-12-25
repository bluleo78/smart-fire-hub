/**
 * API 연결 상세 화면 테스트 (E2E api-connections.spec.ts 의 상세 시험과 api-connection-detail-server-field-error·
 * api-connection-edit-conflict·api-connection-delete-references(상세) spec 을 옮김)
 *
 * 기본 정보·인증 저장 payload, 클라이언트 검증·서버 칸 오류(WD-1333), 인증 편집 중 재조회 병합(WD-763·777·788·796·804),
 * 낙관적 잠금 충돌(WD-1446), 미저장 이탈 가드(#551·#634), 삭제 확인(WD-1334), 지금 확인 결과 카드를 MSW 위에서 검증한다.
 * 폭·초점 복원·호버·실제 SSE 처럼 happy-dom 이 재지 못하는 것은 E2E(@layout·@input·@platform)에 남겼다.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { Link, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';

import { API_CONNECTION_LIST_KEY, API_CONNECTIONS_QUERY_KEY } from '@/hooks/queries/useApiConnections';
import { isExtraHeaderKey } from '@/lib/api-connection-extra-headers';
import { API_BASE_URL_PLACEHOLDER } from '@/lib/api-connection-form';
import { holdNextGet, releaseHeldReload, reloadThenDismiss } from '@/test/heldReload';
import { authHandlers } from '@/test/msw/baseHandlers';
import { server } from '@/test/msw/server';
import { renderScreen, type ScreenResult } from '@/test/renderScreen';
import { expectCappedAt } from '@/test/screenAssertions';
import type { ApiConnectionResponse, UpdateApiConnectionRequest } from '@/types/api-connection';

import {
  createApiConnection,
  createApiConnectionReferences,
  createApiConnections,
  createBasicApiConnection,
} from '../../../e2e/factories/admin.factory';
import { chooseOption, createGate, expectNoRequest, fill, permissionsHandler, sleep } from './adminShared.test-helpers';
import {
  ADMIN_PERMISSIONS,
  API_CONNECTIONS_PATH,
  apiConnectionErrorBody,
  capture,
  listHandler,
  referencesHandler,
} from './apiConnection.test-helpers';
import ApiConnectionDetailPage from './ApiConnectionDetailPage';

const PATH = `${API_CONNECTIONS_PATH}/1`;
/** 지금 확인(POST /1/test) 기본 응답 — E2E setupApiConnectionDetailMocks 와 같다 */
const TEST_OK = {
  ok: true,
  status: 200,
  latencyMs: 120,
  errorMessage: null,
  requestUrl: 'https://api.example.com/health',
  responseBodyPreview: '{"status":"ok"}',
  responseHeaders: { 'content-type': 'application/json' },
  responseContentType: 'application/json',
};

/** E2E 기본 상세 연결(createApiConnections()[0], 공공 데이터 API — API_KEY, 가린 키 ***masked***) */
const defaultConnection = (): ApiConnectionResponse => ({ ...createApiConnections()[0], id: 1 });

type Handlers = NonNullable<Parameters<typeof renderScreen>[1]>['handlers'];

/**
 * 상세 화면을 올린다 — 시험별 핸들러가 기본 핸들러(권한·상세 조회·지금 확인·삭제 참조·목록)보다 앞선다.
 * 기본 상세 조회는 defaultConnection() 이고, 시험이 다른 연결을 쓰려면 앞에 GET 핸들러를 둔다.
 */
function renderDetail(handlers: Handlers = [], permissions = ADMIN_PERMISSIONS) {
  return renderScreen(<ApiConnectionDetailPage />, {
    path: '/admin/api-connections/1',
    route: '/admin/api-connections/:id',
    handlers: [
      ...(handlers ?? []),
      permissionsHandler(permissions),
      http.get(PATH, () => HttpResponse.json(defaultConnection())),
      http.post(`${PATH}/test`, () => HttpResponse.json(TEST_OK)),
      referencesHandler(1),
      listHandler(),
    ],
  });
}

type View = ReturnType<typeof renderDetail>;

/** 상세가 그려질 때까지 기다린다 */
async function waitForDetail() {
  return screen.findByRole('heading', { name: 'API 연결 상세' });
}

/** 상세가 그려지면 「이 연결 삭제」를 열고 확정한다 — 쓰는 파이프라인이 없는 연결(기본 참조 응답)일 때 쓴다 */
async function confirmDelete(user: View['user']) {
  await waitForDetail();
  await user.click(screen.getByRole('button', { name: '이 연결 삭제' }));
  const dialog = await screen.findByRole('alertdialog');
  await within(dialog).findByText('이 연결을 쓰는 파이프라인이 없습니다.');
  await user.click(within(dialog).getByRole('button', { name: '삭제' }));
}

/** 지워진 연결의 404 서버 문구 — 내부 번호가 있어 화면에 보이면 안 된다 */
const SERVER_MESSAGE = 'API 연결을 찾을 수 없습니다: 1';
/** 이미 지워진 연결에 대한 404 응답 */
const gone = () => HttpResponse.json(apiConnectionErrorBody(404, SERVER_MESSAGE), { status: 404 });

/**
 * 상태를 가진 연결 서버 — GET 은 conn 을, PUT 은 본문을 puts 에 쌓고 conn 을 돌려준다.
 * 재조회 시험이 「서버 값이 바뀐 뒤 다시 불러오기」를 만들려고 conn 을 바꾼다(E2E mockApi 를 나중에 다시 거는 것과 같다).
 * gate: 값이 있으면 GET 응답을 그 Promise 가 풀릴 때까지 붙든다(저장 전에 떠난 재조회·늦은 재조회 재현).
 * getStatus: 값이 있으면 GET 이 그 상태 코드로 실패한다.
 */
function connectionServer(initial: ApiConnectionResponse = defaultConnection()) {
  const state = {
    conn: initial,
    puts: [] as Record<string, unknown>[],
    gets: 0,
    /** 응답을 실제로 내보낸 GET 수(gate 로 붙든 요청은 풀린 뒤에 센다) */
    served: 0,
    gate: null as Promise<void> | null,
    /** 다음 GET 한 건만 붙들고, 풀리면 미리 정해 둔 body 로 응답한다(저장 전에 떠난 옛 재조회 재현 — 뒤따르는 GET 은 붙들지 않는다) */
    heldNext: null as { gate: Promise<void>; body: ApiConnectionResponse } | null,
    getStatus: null as number | null,
    putStatus: 200,
    putBody: null as unknown,
  };
  const handlers = [
    http.get(PATH, async () => {
      state.gets += 1;
      const held = state.heldNext;
      state.heldNext = null;
      if (held) {
        await held.gate;
        state.served += 1;
        return HttpResponse.json(held.body);
      }
      if (state.gate) await state.gate;
      state.served += 1;
      if (state.getStatus !== null) return HttpResponse.json(apiConnectionErrorBody(state.getStatus, 'boom'), { status: state.getStatus });
      return HttpResponse.json(state.conn);
    }),
    http.put(PATH, async ({ request }) => {
      state.puts.push((await request.json()) as Record<string, unknown>);
      return HttpResponse.json((state.putBody ?? state.conn) as never, { status: state.putStatus });
    }),
  ];
  /** GET 응답을 붙들고 풀어 주는 함수를 돌려준다 */
  const hold = () => {
    const gate = createGate();
    state.gate = gate.promise;
    return () => {
      state.gate = null;
      gate.release();
    };
  };
  /** 다음 GET 한 건만 붙들었다가, 풀리면 body(옛 응답)를 돌려주게 하고 풀어 주는 함수를 돌려준다 */
  const holdNext = (body: ApiConnectionResponse) => {
    const gate = createGate();
    state.heldNext = { gate: gate.promise, body };
    return gate.release;
  };
  return { state, handlers, hold, holdNext };
}

/** 칸 조회 도우미 — E2E 와 같은 기준(라벨·placeholder) */
const nameField = () => screen.getByLabelText(/^연결 이름/);
const descField = () => screen.getByLabelText('설명 (선택)');
const baseUrlField = () => screen.getByPlaceholderText(API_BASE_URL_PLACEHOLDER);
const healthField = () => screen.getByLabelText('헬스체크 경로 (선택)');
const headerNameField = () => screen.getByPlaceholderText('Authorization');
const newKeyField = () => screen.getByPlaceholderText('새 API 키를 입력하세요');
const newTokenField = () => screen.getByPlaceholderText('새 토큰을 입력하세요');
const saveInfoButton = () => screen.getByRole('button', { name: '저장' });
const saveAuthButton = () => screen.getByRole('button', { name: '인증 저장' });

/** 「인증 정보 변경」으로 인증 편집을 연다 */
async function openAuthEdit(user: View['user']) {
  await user.click(await screen.findByRole('button', { name: '인증 정보 변경' }));
}

/** 앱 안 링크(사이드바 메뉴·검색 등) 클릭을 흉내 내려고 문서에 앵커를 붙인다 — 미저장 가드가 document 클릭 캡처로 `<a>` 를 가로챈다 */
function addAppLink(href: string, text: string) {
  const link = document.createElement('a');
  link.href = href;
  link.textContent = text;
  document.body.appendChild(link);
  appLinks.push(link);
  return link;
}

/** 시험마다 붙인 앵커를 치운다 — 문서에 붙은 채 남으면 다음 시험의 가드가 낡은 링크를 본다 */
const appLinks: HTMLElement[] = [];
afterEach(() => {
  appLinks.splice(0).forEach((link) => link.remove());
});

/**
 * 미저장 가드가 앱 안 링크 이동을 막지 않는지 본다 — 합성 앵커는 라우터 Link 가 아니라 실제 이동은 일어나지 않으므로,
 * 가드가 클릭을 가로채면(preventDefault) 거짓이 되는 fireEvent.click 결과와 이탈 확인 창이 없음으로 판정한다.
 */
function expectLeaveNotBlocked(href = '/admin/users', text = '사용자 관리') {
  const notPrevented = fireEvent.click(addAppLink(href, text));
  expect(notPrevented).toBe(true);
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
}

/** 토스트(sonner)의 라이브 영역 — 지금 확인 결과 요약이 스크린리더에 읽히는 자리 */
const liveRegion = () => document.querySelector<HTMLElement>('[aria-live="polite"]')!;

/** 미저장 이탈 확인 창 문구 */
const LEAVE_PROMPT = '저장하지 않은 변경사항이 있습니다. 이탈하시겠습니까?';

/** 요청 본문에서 추가 헤더 키(extraHeader:…)만 꺼낸다 — 화면과 같은 isExtraHeaderKey 로 판정한다 */
function extraHeadersOf(body: Record<string, unknown>) {
  const authConfig = body.authConfig as Record<string, string>;
  return Object.fromEntries(Object.entries(authConfig).filter(([key]) => isExtraHeaderKey(key)));
}

/** 저장 성공 토스트가 n 개 떠 있는지 기다린다 */
async function expectSavedToasts(count: number) {
  await waitFor(() => expect(screen.queryAllByText('연결 정보가 업데이트되었습니다.')).toHaveLength(count));
}

/**
 * 인증 편집 중 기본 정보를 저장해 연결을 다시 불러오게 한다(WD-753 리뷰·WD-763) — 서버 상태를 refetched 로 바꾸고,
 * 이름 칸에 refetched.name 을 넣어 「저장」을 누른다. 저장 PUT·이후 GET 이 끝나고 저장 토스트가 뜰 때까지 기다린다.
 * successToasts: 앞 저장 토스트가 남은 연속 저장에서 같은 문구 토스트가 몇 개여야 하는지(WD-804 리뷰).
 */
async function saveInfoAndRefetch(
  user: View['user'],
  server: ReturnType<typeof connectionServer>,
  refetched: ApiConnectionResponse,
  successToasts = 1,
) {
  const putsBefore = server.state.puts.length;
  const getsBefore = server.state.gets;
  server.state.conn = refetched;
  await fill(user, nameField(), refetched.name);
  await user.click(saveInfoButton());
  await waitFor(() => expect(server.state.puts.length).toBe(putsBefore + 1));
  await waitFor(() => expect(server.state.gets).toBeGreaterThan(getsBefore));
  await expectSavedToasts(successToasts);
}

/** 한 박자 기다려 재조회 병합 같은 effect 가 반영되게 한다 — 「일어나지 않음」을 볼 때도 쓴다 */
const settle = () =>
  act(async () => {
    await sleep(60);
  });

/** 헤더 headerName·가린 키 apiKey·추가 헤더 extra 로 저장된 API_KEY 연결 */
function storedApiKeyWith(headerName = 'X-Old', apiKey = '****abcd', extra: Record<string, string> = {}) {
  return createApiConnection({ id: 1, maskedAuthConfig: { placement: 'header', headerName, apiKey, ...extra } });
}

/** 저장된 연결로 서버를 세우고 상세를 연 뒤 「인증 정보 변경」으로 인증 편집을 연다 */
async function openStoredAuthEdit(stored: ApiConnectionResponse = storedApiKeyWith()) {
  const server = connectionServer(stored);
  const view = renderDetail(server.handlers);
  await openAuthEdit(view.user);
  return { server, ...view, stored };
}

/** 「인증 저장」을 누르고 PUT 이 index 번째로 도착하면 그 본문을 돌려준다 */
async function saveAuthAndGetPut(user: View['user'], server: ReturnType<typeof connectionServer>, index = 1) {
  await user.click(saveAuthButton());
  await waitFor(() => expect(server.state.puts.length).toBeGreaterThan(index));
  return server.state.puts[index];
}


describe('API 연결 상세 — 조회·섹션·지금 확인', () => {
  it('기본 정보·인증 설정 카드와 저장·인증 정보 변경 버튼이 보이고 이름 칸에 연결 이름이 채워진다', async () => {
    renderDetail();

    expect(await waitForDetail()).toBeInTheDocument();
    expect(screen.getByText('기본 정보')).toBeInTheDocument();
    expect(screen.getByText('인증 설정')).toBeInTheDocument();
    expect(saveInfoButton()).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '인증 정보 변경' })).toBeInTheDocument();
    await waitFor(() => expect(nameField()).toHaveValue('공공 데이터 API'));
  });

  it('카드 제목이 h2 이고 결과 영역은 제목 id 로 이어진 「최근 테스트 결과」 region 이다 (WD-1361)', async () => {
    const { user } = renderDetail();
    await waitForDetail();

    // 최근 테스트 결과 카드는 「지금 확인」 후에만 나타나므로 먼저 한 번 실행한다
    await user.click(screen.getByRole('button', { name: '지금 확인' }));
    await screen.findByTestId('test-result-card');

    const names = ['연결 상태', '최근 테스트 결과', '기본 정보', '인증 설정'];
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(names);
    expect(screen.getByRole('region', { name: '최근 테스트 결과' })).toBeInTheDocument();
  });

  it('「지금 확인」을 누르면 결과 카드에 실패 상태·HTTP 코드·지연·요청 URL·응답 본문·헤더가 보인다 (#76)', async () => {
    const { user } = renderDetail([
      http.post(`${PATH}/test`, () =>
        HttpResponse.json({
          ok: false,
          status: 401,
          latencyMs: 87,
          errorMessage: 'HTTP 401',
          requestUrl: 'https://api.example.com/health?token=secret',
          responseBodyPreview: '{"error":"unauthorized","detail":"missing api key"}',
          responseHeaders: { 'content-type': 'application/json', authorization: '****' },
          responseContentType: 'application/json',
        }),
      ),
    ]);
    await waitForDetail();
    // 결과 카드는 누르기 전엔 보이지 않는다
    expect(screen.queryByTestId('test-result-card')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '지금 확인' }));

    const card = await screen.findByTestId('test-result-card');
    expect(within(card).getByTestId('test-result-status')).toHaveTextContent('실패');
    expect(card).toHaveTextContent('HTTP 401');
    expect(card).toHaveTextContent('87ms');
    expect(card).toHaveTextContent('https://api.example.com/health?token=secret');
    // 응답 본문은 보기 좋게 들여쓴 JSON 이다
    const body = within(card).getByTestId('test-result-body');
    expect(body).toHaveTextContent('"error": "unauthorized"');
    expect(body).toHaveTextContent('"detail": "missing api key"');
    // 헤더 상세 안의 가림 값
    const headers = within(card).getByTestId('test-result-headers');
    expect(headers).toHaveTextContent('authorization');
    expect(headers).toHaveTextContent('****');
  });

  it('「지금 확인」은 test API 를 호출하고 성공 요약을 토스트로 알리며 결과 카드는 「성공」이다 (WD-920)', async () => {
    const tested = capture('post', `${PATH}/test`, { ok: true, status: 200, latencyMs: 48, errorMessage: null });
    const { user } = renderDetail([tested.handler]);
    await waitForDetail();

    await user.click(screen.getByRole('button', { name: '지금 확인' }));

    // 결과 요약은 스크린리더가 읽는 라이브 영역(aria-live=polite) 안에 나타난다
    expect(await within(liveRegion()).findByText('연결 정상 (HTTP 200, 48ms)')).toBeInTheDocument();
    expect(tested.bodies).toHaveLength(1);
    const region = screen.getByRole('region', { name: '최근 테스트 결과' });
    expect(within(region).getByTestId('test-result-status')).toHaveTextContent('성공');
  });

  it('같은 결과로 두 번 확인하면 두 번째 안내가 다시 추가된다 (WD-920)', async () => {
    const { user } = renderDetail([http.post(`${PATH}/test`, () => HttpResponse.json({ ok: true, status: 200, latencyMs: 48, errorMessage: null }))]);
    await waitForDetail();

    await user.click(screen.getByRole('button', { name: '지금 확인' }));
    await waitFor(() => expect(screen.queryAllByText('연결 정상 (HTTP 200, 48ms)')).toHaveLength(1));
    // 첫 토스트가 떠 있는 동안 곧바로 두 번째를 눌러 두 개가 함께 보이는지 본다
    await user.click(screen.getByRole('button', { name: '지금 확인' }));
    await waitFor(() => expect(screen.queryAllByText('연결 정상 (HTTP 200, 48ms)')).toHaveLength(2));
  });

  it('결과가 실패(ok=false)면 오류 요약 토스트이고, 다시 확인한 요청이 500 이면 오류가 알려지고 낡은 결과 카드는 사라진다 (WD-920)', async () => {
    let fail = false;
    const { user } = renderDetail([
      http.post(`${PATH}/test`, () =>
        fail
          ? HttpResponse.json({ message: '서버 오류' }, { status: 500 })
          : HttpResponse.json({ ok: false, status: 503, latencyMs: 30, errorMessage: '업스트림 응답 없음' }),
      ),
    ]);
    await waitForDetail();

    await user.click(screen.getByRole('button', { name: '지금 확인' }));
    expect(await within(liveRegion()).findByText('연결 이상: 업스트림 응답 없음')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: '최근 테스트 결과' })).getByTestId('test-result-status')).toHaveTextContent('실패');

    fail = true;
    await user.click(screen.getByRole('button', { name: '지금 확인' }));
    expect(await within(liveRegion()).findByText('서버 오류')).toBeInTheDocument();
    // 실패하면 낡은 결과가 남지 않는다
    await waitFor(() => expect(screen.queryByRole('region', { name: '최근 테스트 결과' })).not.toBeInTheDocument());
  });

  it('존재하지 않는 ID(404)는 오류 토스트 뒤 목록 주소로 이동한다 (refs #37)', async () => {
    const { location } = renderDetail([http.get(PATH, () => HttpResponse.json({ message: '연결을 찾을 수 없습니다.' }, { status: 404 }))]);

    expect(await screen.findByText('연결을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')).toBeInTheDocument();
    await waitFor(() => expect(location()).toBe('/admin/api-connections'));
  });

  it('없는 연결(404)로 들어오면 목록 캐시를 무효화해 돌아간 목록이 다시 조회된다 (WD-1607)', async () => {
    const { queryClient } = renderDetail([http.get(PATH, () => HttpResponse.json({ message: '연결을 찾을 수 없습니다.' }, { status: 404 }))]);
    // 상세 응답이 오기 전에 목록 캐시를 미리 채워 둔다 — 다른 세션이 지운 행이 남아 있는 상태
    const listKey = [...API_CONNECTION_LIST_KEY, { page: 0 }];
    queryClient.setQueryData(listKey, { content: [], totalElements: 0 });

    expect(await screen.findByText('연결을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')).toBeInTheDocument();
    await waitFor(() => expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true));
  });

  it('권한이 사라진 연결(403)은 삭제 안내 대신 기존 실패 문구를 보인다 (WD-1607)', async () => {
    renderDetail([http.get(PATH, () => HttpResponse.json({ message: '권한이 없습니다.' }, { status: 403 }))]);

    expect(await screen.findByText('연결 정보를 불러오는 데 실패했습니다.')).toBeInTheDocument();
    expect(screen.queryByText('연결을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')).not.toBeInTheDocument();
  });

  it('뒤로가기(목록으로 돌아가기) 버튼은 목록 주소로 이동한다', async () => {
    const { user, location } = renderDetail();
    await waitForDetail();

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await waitFor(() => expect(location()).toBe('/admin/api-connections'));
  });
});

describe('API 연결 상세 — 목록 위치로 돌아가기 (WD-1557)', () => {
  /** 목록 대신 상세로 가는 링크만 둔 자리 + 상세 — 링크가 목록에서 넘기는 router state(listSearch)를 흉내 낸다 */
  function renderFromList(startPath: string, handlers: Handlers = []) {
    return renderScreen(
      <Routes>
        <Route
          path="/admin/api-connections"
          element={<Link to="/admin/api-connections/1" state={{ listSearch: '?page=1' }}>상세로 가기</Link>}
        />
        <Route path="/admin/api-connections/:id" element={<ApiConnectionDetailPage />} />
      </Routes>,
      {
        path: startPath,
        handlers: [
          ...handlers,
          permissionsHandler(ADMIN_PERMISSIONS),
          http.get(PATH, () => HttpResponse.json(defaultConnection())),
          referencesHandler(1),
          listHandler(),
        ],
      },
    );
  }

  it('목록 쿼리 state 로 들어오면 「목록으로 돌아가기」가 그 쪽(?page=1)으로 돌아간다', async () => {
    const { user, location } = renderFromList('/admin/api-connections?page=1');
    await user.click(await screen.findByRole('link', { name: '상세로 가기' }));
    await waitForDetail();

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await waitFor(() => expect(location()).toBe('/admin/api-connections?page=1'));
  });

  it('목록 쿼리 state 로 들어와 삭제하면 그 쪽(?page=1)으로 돌아간다', async () => {
    const deleted = capture('delete', PATH, undefined, 204);
    const { user, location } = renderFromList('/admin/api-connections?page=1', [deleted.handler]);
    await user.click(await screen.findByRole('link', { name: '상세로 가기' }));
    await waitForDetail();

    await user.click(screen.getByRole('button', { name: '이 연결 삭제' }));
    const dialog = await screen.findByRole('alertdialog');
    await within(dialog).findByText('이 연결을 쓰는 파이프라인이 없습니다.');
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));

    await waitFor(() => expect(deleted.bodies).toHaveLength(1));
    await waitFor(() => expect(location()).toBe('/admin/api-connections?page=1'));
  });

  it('state 없이(새 탭·직접 주소) 들어오면 돌아가기가 /admin/api-connections 로 간다', async () => {
    const { user, location } = renderFromList('/admin/api-connections/1');
    await waitForDetail();

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await waitFor(() => expect(location()).toBe('/admin/api-connections'));
  });

  it('목록 쿼리 state 로 들어와 없는 연결(404)을 만나도 보던 쪽으로 돌아간다', async () => {
    const { user, location } = renderFromList('/admin/api-connections?page=1', [
      http.get(PATH, () => HttpResponse.json({ message: '연결을 찾을 수 없습니다.' }, { status: 404 })),
    ]);
    await user.click(await screen.findByRole('link', { name: '상세로 가기' }));

    await waitFor(() => expect(location()).toBe('/admin/api-connections?page=1'));
  });

  // 상세 기록이 남으면 뒤로 가기가 지워진 상세를 열었다가 다시 목록으로 튕긴다(WD-2002 리뷰 후속).
  // 시작 주소를 돌아가는 목록 주소(?page=1)와 다르게 둬, 뒤로 가기가 상세를 건너뛰었는지 주소로 가른다.
  it.each<[string, Handlers, (user: View['user']) => Promise<unknown>]>([
    ['상세 조회가 404', [http.get(PATH, gone)], async () => {}],
    [
      '「지금 확인」이 404',
      [http.post(`${PATH}/test`, gone)],
      async (user) => {
        await waitForDetail();
        await user.click(screen.getByRole('button', { name: '지금 확인' }));
      },
    ],
    ['삭제가 404', [http.delete(PATH, gone)], confirmDelete],
    ['삭제가 성공', [http.delete(PATH, () => new HttpResponse(null, { status: 204 }))], confirmDelete],
  ])('%s해 목록으로 온 뒤 뒤로 가면 지워진 상세가 아니라 그 앞 화면이 나온다', async (_name, handlers, leave) => {
    const { user, location } = renderFromList('/admin/api-connections?page=3', handlers);
    await user.click(await screen.findByRole('link', { name: '상세로 가기' }));
    await leave(user);
    await waitFor(() => expect(location()).toBe('/admin/api-connections?page=1'));

    act(() => window.history.back());
    await waitFor(() => expect(location()).toBe('/admin/api-connections?page=3'));
  });

  it('상세 조회가 일시 장애(500)로 실패해 목록으로 왔으면 뒤로 가기로 그 상세를 다시 열 수 있다 (WD-2002)', async () => {
    let down = true;
    const { user, location } = renderFromList('/admin/api-connections?page=3', [
      http.get(PATH, () =>
        down ? HttpResponse.json(apiConnectionErrorBody(500, '서버 오류'), { status: 500 }) : HttpResponse.json(defaultConnection()),
      ),
    ]);
    await user.click(await screen.findByRole('link', { name: '상세로 가기' }));
    await waitFor(() => expect(location()).toBe('/admin/api-connections?page=1'));

    down = false;
    act(() => window.history.back());
    await waitForDetail();
    expect(location()).toBe('/admin/api-connections/1');
  });
});

describe('API 연결 상세 — 삭제 (#647·WD-1334)', () => {
  it('「이 연결 삭제」 확인 창에 ID·Base URL 이 함께 보이고, 쓰는 파이프라인이 없으면 확정이 DELETE 를 보내고 목록으로 이동한다', async () => {
    const deleted = capture('delete', PATH, undefined, 204);
    const { user, location } = renderDetail([deleted.handler]);
    await waitForDetail();

    await user.click(screen.getByRole('button', { name: '이 연결 삭제' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('ID: 1');
    expect(dialog).toHaveTextContent('https://api.example.com');
    expect(await within(dialog).findByText('이 연결을 쓰는 파이프라인이 없습니다.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: '삭제' }));

    await waitFor(() => expect(deleted.bodies).toHaveLength(1));
    await waitFor(() => expect(location()).toBe('/admin/api-connections'));
  });

  it('삭제 응답이 오기 전에 다른 화면으로 떠났으면 성공해도 목록으로 끌고 오지 않는다 (WD-2002)', async () => {
    const gate = createGate();
    let deleted = false;
    let getsAfterDelete = 0;
    const { user, location } = renderDetail([
      http.delete(PATH, async () => {
        await gate.promise;
        deleted = true;
        return new HttpResponse(null, { status: 204 });
      }),
      // 삭제 성공은 아직 남은 이 상세도 다시 읽는다 — 그 404 도 끌고 오지 않아야 한다
      http.get(PATH, () => {
        if (!deleted) return HttpResponse.json(defaultConnection());
        getsAfterDelete += 1;
        return gone();
      }),
    ]);
    await confirmDelete(user);
    // 라우터 모르게 주소만 바꿔 다른 화면에 있는 것으로 둔다 — 목록으로 끌려오면 주소가 바뀐다
    window.history.pushState(null, '', '/data/datasets');
    gate.release();

    expect(await screen.findByText(`"${defaultConnection().name}" 연결이 삭제되었습니다.`)).toBeInTheDocument();
    await waitFor(() => expect(getsAfterDelete).toBeGreaterThan(0));
    await settle();
    expect(location()).toBe('/data/datasets');
    expect(screen.queryByText('연결을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')).not.toBeInTheDocument();
  });

  it('파이프라인 1개가 쓰면 배너·링크를 보이고 확정이 꺼져 있다 (WD-1334)', async () => {
    const { user } = renderDetail([
      referencesHandler(1, { apiConnectionId: 1, pipelines: [{ id: 74, name: '적재 파이프라인 1' }], totalCount: 1 }),
    ]);
    await waitForDetail();

    await user.click(screen.getByRole('button', { name: '이 연결 삭제' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(await within(dialog).findByText('이 연결을 쓰는 파이프라인 1개')).toBeInTheDocument();
    expect(within(dialog).getByRole('link', { name: '적재 파이프라인 1' })).toHaveAttribute('href', '/pipelines/74');
    expect(within(dialog).getByRole('button', { name: '삭제' })).toBeDisabled();
    expect(dialog).toHaveTextContent('ID: 1');
  });
});


describe('API 연결 상세 — 기본 정보 저장', () => {
  it('이름·설명을 고쳐 저장하면 PUT payload 에 실린다', async () => {
    const saved = capture('put', PATH, { id: 1, name: '수정된 API 이름', authType: 'API_KEY' });
    const { user } = renderDetail([saved.handler]);
    await waitForDetail();
    await waitFor(() => expect(nameField()).toHaveValue('공공 데이터 API'));

    await fill(user, nameField(), '수정된 API 이름');
    await fill(user, descField(), '새 설명 텍스트');
    await user.click(saveInfoButton());

    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect(saved.bodies[0]).toMatchObject({ name: '수정된 API 이름', description: '새 설명 텍스트' });
  });

  describe('저장 이름 유지 안내 (WD-1162)', () => {
    const KEPT_NAME_NOTICE = '같은 이름의 연결이 있어 앞뒤 공백을 다듬지 않고 저장된 이름 「결제 API 」을 유지했습니다.';
    const spaced = () => createApiConnection({ id: 1, name: '결제 API ' });

    it('이름 앞뒤 공백만 다른 저장을 서버가 저장 이름 유지로 돌려주면 다듬은 이름을 보내고 안내 토스트를 띄운다', async () => {
      const saved = capture('put', PATH, spaced());
      const { user } = renderDetail([saved.handler, http.get(PATH, () => HttpResponse.json(spaced()))]);
      await waitFor(() => expect(nameField()).toHaveValue('결제 API '));

      // 뒤 공백을 지워 저장 — 다듬은 이름이 나가고, 서버가 저장 이름을 유지하면 안내가 뜬다
      await fill(user, nameField(), '결제 API');
      await user.click(saveInfoButton());

      await waitFor(() => expect(saved.bodies).toHaveLength(1));
      expect((saved.bodies[0] as { name: string }).name).toBe('결제 API');
      expect(await screen.findByText('연결 정보가 업데이트되었습니다.')).toBeInTheDocument();
      expect(await screen.findByText(KEPT_NAME_NOTICE)).toBeInTheDocument();
    });

    it('설명만 고친 저장은 저장 이름을 그대로 보내고 안내를 띄우지 않는다', async () => {
      const saved = capture('put', PATH, spaced());
      const { user } = renderDetail([saved.handler, http.get(PATH, () => HttpResponse.json(spaced()))]);
      await waitFor(() => expect(nameField()).toHaveValue('결제 API '));

      await fill(user, descField(), '새 설명');
      await user.click(saveInfoButton());

      await waitFor(() => expect(saved.bodies).toHaveLength(1));
      expect((saved.bodies[0] as { name: string }).name).toBe('결제 API ');
      expect(await screen.findByText('연결 정보가 업데이트되었습니다.')).toBeInTheDocument();
      expect(screen.queryByText(/앞뒤 공백을 다듬지 않고/)).not.toBeInTheDocument();
    });

    it('이름을 고쳐 저장했고 서버가 다듬은 이름으로 저장하면 다듬은 이름을 보내고 안내를 띄우지 않는다', async () => {
      const saved = capture('put', PATH, createApiConnection({ id: 1, name: '환불 API' }));
      const { user } = renderDetail([saved.handler, http.get(PATH, () => HttpResponse.json(spaced()))]);
      await waitFor(() => expect(nameField()).toHaveValue('결제 API '));

      await fill(user, nameField(), '  환불 API ');
      await user.click(saveInfoButton());

      await waitFor(() => expect(saved.bodies).toHaveLength(1));
      expect((saved.bodies[0] as { name: string }).name).toBe('환불 API');
      expect(await screen.findByText('연결 정보가 업데이트되었습니다.')).toBeInTheDocument();
      expect(screen.queryByText(/앞뒤 공백을 다듬지 않고/)).not.toBeInTheDocument();
    });

    it('저장 뒤 재조회가 끝나기 전에 다시 저장해도 저장된 이름을 그대로 보내고 안내를 띄우지 않는다', async () => {
      // 저장 뒤 기준·칸 값은 서버가 저장한 이름이다 — 입력값(다듬기 전)을 기준으로 두면 두 번째 저장이 다듬지 않은 이름을 보내 유지 안내가 거짓으로 떴다
      const server = connectionServer(createApiConnection({ id: 1, name: '결제 API' }));
      server.state.putBody = createApiConnection({ id: 1, name: '환불 API' });
      const { user } = renderDetail(server.handlers);
      await waitFor(() => expect(nameField()).toHaveValue('결제 API'));

      // 첫 로드 뒤의 상세 재조회는 풀어 줄 때까지 응답하지 않는다
      const release = server.hold();
      await fill(user, nameField(), '  환불 API ');
      await user.click(saveInfoButton());
      await waitFor(() => expect(server.state.puts).toHaveLength(1));
      expect(server.state.puts[0].name).toBe('환불 API');
      await expectSavedToasts(1);
      // 칸 값도 서버가 저장한 이름으로 바뀐다(재조회는 아직 붙잡혀 있다)
      await waitFor(() => expect(nameField()).toHaveValue('환불 API'));

      // 재조회가 끝나기 전에 설명만 고쳐 다시 저장 — 이름은 저장된 이름 그대로 나가고 유지 안내는 없다
      await fill(user, descField(), '두 번째 저장');
      await user.click(saveInfoButton());
      await waitFor(() => expect(server.state.puts).toHaveLength(2));
      expect(server.state.puts[1]).toMatchObject({ name: '환불 API', description: '두 번째 저장' });
      await expectSavedToasts(2);
      expect(screen.queryByText(/앞뒤 공백을 다듬지 않고/)).not.toBeInTheDocument();
      release();
    });
  });

  it('헬스체크 경로를 비우고 저장하면 PUT payload 에 빈 문자열이 실린다 (#115 — 서버는 빈 문자열을 clear 로 읽는다)', async () => {
    const saved = capture('put', PATH, { id: 1, name: '기상청 ASOS', authType: 'API_KEY' });
    const { user } = renderDetail([saved.handler]);
    await waitFor(() => expect(healthField()).toHaveValue('/health'));

    await user.clear(healthField());
    await user.click(saveInfoButton());

    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect(saved.bodies[0]).toMatchObject({ healthCheckPath: '' });
  });

  it('공백만이거나 앞 공백이 있는 헬스체크 경로는 오류 없이 다듬어 보낸다 (WD-937)', async () => {
    const saved = capture('put', PATH, { id: 1 });
    const { user } = renderDetail([saved.handler]);
    await waitFor(() => expect(healthField()).toHaveValue('/health'));

    await fill(user, healthField(), '   ');
    await user.click(saveInfoButton());
    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect((saved.bodies[0] as { healthCheckPath?: string }).healthCheckPath).toBe('');
    expect(healthField()).not.toHaveAttribute('aria-invalid', 'true');

    await fill(user, healthField(), ' /health');
    await user.click(saveInfoButton());
    await waitFor(() => expect(saved.bodies).toHaveLength(2));
    expect((saved.bodies[1] as { healthCheckPath?: string }).healthCheckPath).toBe('/health');
    expect(healthField()).not.toHaveAttribute('aria-invalid', 'true');
  });
});

describe('API 연결 상세 — 인증 저장 payload', () => {
  it('인증 정보 변경 취소 — 편집 모드가 닫히고 읽기 보기로 돌아온다', async () => {
    const { user } = renderDetail();
    await openAuthEdit(user);
    expect(saveAuthButton()).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '취소' }));
    expect(screen.getByRole('button', { name: '인증 정보 변경' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '인증 저장' })).not.toBeInTheDocument();
  });

  it('API_KEY — 헤더 이름·새 키를 넣어 저장하면 PUT payload 에 실린다', async () => {
    const saved = capture('put', PATH, { id: 1, name: '공공 데이터 API', authType: 'API_KEY' });
    const { user } = renderDetail([saved.handler]);
    await openAuthEdit(user);

    await fill(user, headerNameField(), 'X-Custom-Key');
    await fill(user, newKeyField(), 'super-secret-key');
    await user.click(saveAuthButton());

    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect(saved.bodies[0]).toMatchObject({
      authType: 'API_KEY',
      authConfig: expect.objectContaining({ headerName: 'X-Custom-Key', apiKey: 'super-secret-key' }),
    });
  });

  it('인증 유형을 BEARER 로 바꾸면 token 이 PUT payload 에 실린다', async () => {
    const saved = capture('put', PATH, { id: 1, name: '공공 데이터 API', authType: 'BEARER' });
    const { user } = renderDetail([saved.handler]);
    await openAuthEdit(user);

    await chooseOption(user, screen.getByLabelText('인증 유형'), 'Bearer Token');
    await fill(user, newTokenField(), 'my-bearer-token-xyz');
    await user.click(saveAuthButton());

    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect(saved.bodies[0]).toMatchObject({ authType: 'BEARER', authConfig: expect.objectContaining({ token: 'my-bearer-token-xyz' }) });
  });

  it('API_KEY + Query 위치면 paramName 이 PUT payload 에 실린다', async () => {
    const saved = capture('put', PATH, { id: 1, name: '공공 데이터 API', authType: 'API_KEY' });
    const { user } = renderDetail([saved.handler]);
    await openAuthEdit(user);

    await chooseOption(user, screen.getByLabelText('위치'), 'Query Parameter');
    await fill(user, screen.getByPlaceholderText('api_key'), 'my_api_key_param');
    await fill(user, newKeyField(), 'secret-value-789');
    await user.click(saveAuthButton());

    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect(saved.bodies[0]).toMatchObject({
      authType: 'API_KEY',
      authConfig: expect.objectContaining({ placement: 'query', paramName: 'my_api_key_param', apiKey: 'secret-value-789' }),
    });
  });

  it('헤더 이름만 고치고 키 칸을 비우면 저장된 가린 값을 그대로 보내 키를 유지한다 (WD-480)', async () => {
    const saved = capture('put', PATH, { id: 1, name: '공공 데이터 API', authType: 'API_KEY' });
    const { user } = renderDetail([saved.handler]);
    await openAuthEdit(user);

    // 저장된 키가 있으면 비워 둬도 된다는 안내가 보인다
    expect(screen.getByText('비워 두면 저장된 키를 그대로 사용합니다.')).toBeInTheDocument();
    await fill(user, headerNameField(), 'X-Fixed-Key');
    await user.click(saveAuthButton());

    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    // apiKey 는 조회로 받은 가린 값 그대로다(서버가 저장 원문으로 채움)
    expect(saved.bodies[0]).toMatchObject({
      authType: 'API_KEY',
      authConfig: { placement: 'header', headerName: 'X-Fixed-Key', apiKey: '***masked***' },
    });
    expect(screen.queryByText('API 키를 입력하세요.')).not.toBeInTheDocument();
  });

  it('위치를 Query 로 바꾸고 파라미터 이름만 고쳐도 키 칸을 비워 저장된다 (WD-480)', async () => {
    const saved = capture('put', PATH, { id: 1, name: '공공 데이터 API', authType: 'API_KEY' });
    const { user } = renderDetail([saved.handler]);
    await openAuthEdit(user);

    await chooseOption(user, screen.getByLabelText('위치'), 'Query Parameter');
    await fill(user, screen.getByPlaceholderText('api_key'), 'token_param');
    await user.click(saveAuthButton());

    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect(saved.bodies[0]).toMatchObject({
      authType: 'API_KEY',
      authConfig: { placement: 'query', paramName: 'token_param', apiKey: '***masked***' },
    });
  });

  it('키를 새로 입력하면 가린 값이 아니라 입력한 값이 전송된다 (WD-480)', async () => {
    const saved = capture('put', PATH, { id: 1, name: '공공 데이터 API', authType: 'API_KEY' });
    const { user } = renderDetail([saved.handler]);
    await openAuthEdit(user);

    await fill(user, headerNameField(), 'X-Fixed-Key');
    await fill(user, newKeyField(), 'brand-new-key');
    await user.click(saveAuthButton());

    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect(saved.bodies[0]).toMatchObject({ authConfig: { apiKey: 'brand-new-key' } });
  });

  it('BEARER 로 저장된 연결을 API_KEY 로 바꿀 때는 유지할 키가 없어 키 칸이 비면 막히고 포커스가 간다 (WD-480)', async () => {
    const saved = capture('put', PATH, { id: 1, authType: 'API_KEY' });
    const { user } = renderDetail([
      saved.handler,
      http.get(PATH, () => HttpResponse.json(createApiConnection({ id: 1, authType: 'BEARER', maskedAuthConfig: { token: '***masked***' } }))),
    ]);
    await openAuthEdit(user);

    await chooseOption(user, screen.getByLabelText('인증 유형'), 'API Key');
    expect(screen.queryByText('비워 두면 저장된 키를 그대로 사용합니다.')).not.toBeInTheDocument();
    await fill(user, headerNameField(), 'X-Key');
    await user.click(saveAuthButton());

    await waitFor(() => expect(newKeyField()).toHaveAccessibleDescription('API 키를 입력하세요.'));
    expect(newKeyField()).toHaveFocus();
    await expectNoRequest(saved.bodies);
  });

  describe('저장된 Bearer 토큰 (WD-1346)', () => {
    /** 저장 토큰(가린 값 ****2345)이 있는 BEARER 연결 상세를 열고 인증 편집을 연다 */
    async function openBearerStoredTokenAuthEdit() {
      const saved = capture('put', PATH, { id: 1, authType: 'BEARER' });
      const view = renderDetail([
        saved.handler,
        http.get(PATH, () =>
          HttpResponse.json(createApiConnection({ id: 1, authType: 'BEARER', maskedAuthConfig: { authType: 'BEARER', token: '****2345' } })),
        ),
      ]);
      await openAuthEdit(view.user);
      return { saved, user: view.user };
    }

    it('토큰 칸을 비워도 가린 값을 보내 토큰을 유지한다', async () => {
      const { saved, user } = await openBearerStoredTokenAuthEdit();
      // 추가 헤더만 더하고 토큰 칸은 비워 둔다
      await user.click(screen.getByRole('button', { name: '헤더 추가' }));
      await fill(user, screen.getByLabelText('추가 헤더 이름 1'), 'X-Extra');
      await fill(user, screen.getByLabelText('추가 헤더 값 1'), 'extra-value');
      await user.click(saveAuthButton());

      await waitFor(() => expect(saved.bodies).toHaveLength(1));
      expect(saved.bodies[0]).toMatchObject({
        authType: 'BEARER',
        authConfig: expect.objectContaining({ token: '****2345', 'extraHeader:X-Extra': 'extra-value' }),
      });
      expect(screen.queryByText('Bearer 토큰을 입력하세요.')).not.toBeInTheDocument();
    });

    it('새 토큰을 입력하면 입력값이 전송된다', async () => {
      const { saved, user } = await openBearerStoredTokenAuthEdit();
      await fill(user, screen.getByLabelText(/Bearer Token/), 'new-token-abc');
      await user.click(saveAuthButton());

      await waitFor(() => expect(saved.bodies).toHaveLength(1));
      expect(saved.bodies[0]).toMatchObject({ authType: 'BEARER', authConfig: { token: 'new-token-abc' } });
    });

    it('필수 표시(*) 없이 유지 안내를 보이고 입력과 aria-describedby 로 잇는다', async () => {
      await openBearerStoredTokenAuthEdit();

      const hint = screen.getByText('비워 두면 저장된 토큰을 그대로 사용합니다.');
      expect(hint.id).toBeTruthy();
      const tokenInput = screen.getByLabelText(/Bearer Token/);
      // aria-describedby 는 공백으로 잇는 id 목록이다 — 목록에 안내 id 가 그대로 들어 있는지 본다
      expect((tokenInput.getAttribute('aria-describedby') ?? '').split(/\s+/)).toContain(hint.id);
      // 필수가 아니면 FormField 가 aria-required 를 붙이지 않는다(WD-908)
      expect(tokenInput).not.toHaveAttribute('aria-required', 'true');
      const tokenLabel = document.querySelector(`label[for="${tokenInput.id}"]`)!;
      expect(tokenLabel).not.toBeNull();
      expect(tokenLabel).not.toHaveTextContent('*');
    });

    it('API_KEY 연결을 BEARER 로 바꿀 때는 토큰 칸이 비면 막히고 유지 안내 없이 필수(*) 표시가 있다', async () => {
      const saved = capture('put', PATH, { id: 1, authType: 'BEARER' });
      const { user } = renderDetail([saved.handler]);
      await openAuthEdit(user);

      await chooseOption(user, screen.getByLabelText('인증 유형'), 'Bearer Token');
      await user.click(saveAuthButton());

      expect((await screen.findAllByText('Bearer 토큰을 입력하세요.')).length).toBeGreaterThan(0);
      await expectNoRequest(saved.bodies);
      expect(screen.queryByText('비워 두면 저장된 토큰을 그대로 사용합니다.')).not.toBeInTheDocument();
      expect(document.querySelector(`label[for="${screen.getByLabelText(/Bearer Token/).id}"]`)).toHaveTextContent('*');
    });
  });

  it('「Bearer 」 만 있는 토큰은 PUT 없이 안내하고, 접두어+실토큰은 그대로 보낸다 (WD-639)', async () => {
    const saved = capture('put', PATH, { id: 1, name: '공공 데이터 API', authType: 'BEARER' });
    const { user } = renderDetail([saved.handler]);
    await openAuthEdit(user);
    await chooseOption(user, screen.getByLabelText('인증 유형'), 'Bearer Token');

    await fill(user, newTokenField(), 'Bearer ');
    await user.click(saveAuthButton());
    expect((await screen.findAllByText('Bearer 토큰을 입력하세요.')).length).toBeGreaterThan(0);
    await expectNoRequest(saved.bodies);

    await fill(user, newTokenField(), 'Bearer fresh-token');
    await user.click(saveAuthButton());
    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect(saved.bodies[0]).toMatchObject({ authType: 'BEARER', authConfig: { token: 'Bearer fresh-token' } });
  });
});

describe('API 연결 상세 — 미저장 변경 이탈 가드 (#551·#634)', () => {
  it('설명 필드가 dirty 일 때 앱 안 링크를 누르면 이탈 확인 창이 뜨고 주소는 그대로다 (#551)', async () => {
    const { user, location } = renderDetail();
    await waitFor(() => expect(nameField()).toHaveValue('공공 데이터 API'));
    await fill(user, descField(), 'PE-TEST-unsaved-change-probe');

    await user.click(addAppLink('/admin/users', '사용자 관리'));

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText(LEAVE_PROMPT)).toBeInTheDocument();
    // 즉시 이동되지 않는다
    expect(location()).toBe('/admin/api-connections/1');
  });

  it('이탈 확인 창에서 취소하면 페이지에 머무르고 입력값이 보존된다 (#551)', async () => {
    const { user, location } = renderDetail();
    await waitFor(() => expect(nameField()).toHaveValue('공공 데이터 API'));
    await fill(user, descField(), 'PE-TEST-unsaved-change-probe');

    await user.click(addAppLink('/admin/users', '사용자 관리'));
    await screen.findByRole('alertdialog');
    await user.click(screen.getByRole('button', { name: '취소' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(location()).toBe('/admin/api-connections/1');
    expect(descField()).toHaveValue('PE-TEST-unsaved-change-probe');
  });

  it('이탈 확인 창에서 이탈을 누르면 목적지로 이동한다 (#551)', async () => {
    const { user, location } = renderDetail();
    await waitFor(() => expect(nameField()).toHaveValue('공공 데이터 API'));
    await fill(user, descField(), 'PE-TEST-unsaved-change-probe');

    await user.click(addAppLink('/admin/users', '사용자 관리'));
    await screen.findByRole('alertdialog');
    await user.click(screen.getByRole('button', { name: '이탈' }));

    await waitFor(() => expect(location()).toBe('/admin/users'));
  });

  it('저장 성공 뒤에는 앱 안 링크로 이동해도 이탈 확인 창이 뜨지 않는다 (#551)', async () => {
    const saved = capture('put', PATH, { id: 1, name: '공공 데이터 API', authType: 'API_KEY' });
    const { user } = renderDetail([saved.handler]);
    await waitFor(() => expect(nameField()).toHaveValue('공공 데이터 API'));
    await fill(user, descField(), '저장된 설명');
    await user.click(saveInfoButton());
    await expectSavedToasts(1);

    // dirty 가 해제되었으므로 가드가 가로채지 않는다
    expectLeaveNotBlocked();
  });

  it('dirty 상태에서 「목록으로 돌아가기」 버튼을 누르면 이탈 확인 창이 뜨고, 이탈을 고르면 목록으로 이동한다 (#634)', async () => {
    // 이 버튼은 <a> 가 아니라 navigate 를 부르는 button 이라 클릭 캡처 가드를 우회했었다 — requestNavigate 로 바뀐 뒤에도 가드가 동작해야 한다
    const { user, location } = renderDetail();
    await waitFor(() => expect(nameField()).toHaveValue('공공 데이터 API'));
    await fill(user, descField(), 'PE-TEST-back-button-probe');

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText(LEAVE_PROMPT)).toBeInTheDocument();
    expect(location()).toBe('/admin/api-connections/1');
    await user.click(screen.getByRole('button', { name: '이탈' }));
    await waitFor(() => expect(location()).toBe('/admin/api-connections'));
  });

  it('「목록으로 돌아가기」 이탈 확인 창에서 취소하면 입력값이 보존된다 (#634)', async () => {
    const { user, location } = renderDetail();
    await waitFor(() => expect(nameField()).toHaveValue('공공 데이터 API'));
    await fill(user, descField(), 'PE-TEST-back-button-probe');

    await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
    await screen.findByRole('alertdialog');
    await user.click(screen.getByRole('button', { name: '취소' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(location()).toBe('/admin/api-connections/1');
    expect(descField()).toHaveValue('PE-TEST-back-button-probe');
  });
});


describe('API 연결 상세 — 저장 서버 오류·클라이언트 검증', () => {
  it('서버 400 의 errors 한국어 문구가 토스트로 보이고 영문 「Validation failed」는 보이지 않는다 (#125)', async () => {
    const { user } = renderDetail([
      http.put(PATH, () =>
        HttpResponse.json(
          { status: 400, error: 'Bad Request', message: 'Validation failed', errors: { baseUrl: 'http:// 또는 https://로 시작하는 URL이어야 합니다' } },
          { status: 400 },
        ),
      ),
    ]);
    await waitFor(() => expect(nameField()).toHaveValue('공공 데이터 API'));

    await fill(user, baseUrlField(), 'https://rejected-by-server.example');
    await user.click(saveInfoButton());

    // 서버가 준 한국어 검증 문구를 그대로 보인다(영문 최상위 message 가 아니라 errors 값)
    expect(await screen.findByText('http:// 또는 https://로 시작하는 URL이어야 합니다')).toBeInTheDocument();
    expect(screen.queryByText('Validation failed')).not.toBeInTheDocument();
  });

  it('Base URL 을 비우고 저장하면 칸에 빈 값 안내가 뜨고 PUT 은 나가지 않는다 (#124)', async () => {
    const saved = capture('put', PATH, { id: 1 });
    const { user } = renderDetail([saved.handler]);
    await waitFor(() => expect(baseUrlField()).toHaveValue('https://api.example.com'));

    await user.clear(baseUrlField());
    await user.click(saveInfoButton());

    await waitFor(() => expect(baseUrlField()).toHaveAccessibleDescription('Base URL을 입력하세요.'));
    await expectNoRequest(saved.bodies);
  });

  it('Base URL 형식이 틀리면 인라인 오류·포커스로 막고 고치면 지워지며 저장된다 (WD-909)', async () => {
    const saved = capture('put', PATH, { id: 1 });
    const { user } = renderDetail([saved.handler]);
    await waitFor(() => expect(baseUrlField()).toHaveValue('https://api.example.com'));

    await fill(user, baseUrlField(), API_BASE_URL_PLACEHOLDER);
    await user.click(saveInfoButton());

    await waitFor(() => expect(baseUrlField()).toHaveAccessibleDescription('Base URL은 http 또는 https로 시작해야 합니다.'));
    expect(baseUrlField()).toHaveAttribute('aria-invalid', 'true');
    expect(baseUrlField()).toHaveFocus();
    await expectNoRequest(saved.bodies);

    // 정상 값으로 고치면 오류가 지워지고 그 값이 저장된다
    await fill(user, baseUrlField(), 'https://fixed.example.com');
    expect(baseUrlField()).not.toHaveAttribute('aria-invalid', 'true');
    await user.click(saveInfoButton());
    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect((saved.bodies[0] as { baseUrl?: string }).baseUrl).toBe('https://fixed.example.com');
  });

  it('헬스체크 경로가 /로 시작하지 않으면 인라인 오류·포커스로 막고(role=alert 없음) 고치면 지워진다 (WD-937)', async () => {
    const saved = capture('put', PATH, { id: 1 });
    const { user } = renderDetail([saved.handler]);
    await waitFor(() => expect(healthField()).toHaveValue('/health'));

    await fill(user, healthField(), 'health');
    await user.click(saveInfoButton());

    await waitFor(() => expect(healthField()).toHaveAttribute('aria-invalid', 'true'));
    // 도움말(#432)은 오류 문구와 함께 계속 읽혀야 한다 — 둘의 순서는 고정하지 않는다
    expect(healthField()).toHaveAccessibleDescription(/헬스체크 경로는 \/로 시작해야 합니다\./);
    expect(healthField()).toHaveAccessibleDescription(/10분마다 자동 상태 점검/);
    expect(healthField()).toHaveFocus();
    expect(screen.getByText('헬스체크 경로는 /로 시작해야 합니다.')).toBeInTheDocument();
    await expectNoRequest(saved.bodies);
    // 포커스가 첫 오류 칸으로 가 오류를 읽으므로 기본 정보 카드에 role=alert 가 겹쳐 뜨지 않는다
    const infoCard = healthField().closest('[data-slot="card"]') as HTMLElement;
    expect(within(infoCard).queryByRole('alert')).not.toBeInTheDocument();

    await fill(user, healthField(), '/health');
    expect(healthField()).not.toHaveAttribute('aria-invalid', 'true');
    await user.click(saveInfoButton());
    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect((saved.bodies[0] as { healthCheckPath?: string }).healthCheckPath).toBe('/health');
  });

  it('헬스체크 경로가 500자를 넘으면 인라인 오류·포커스로 막고 500자면 저장된다 (WD-937 리뷰 후속)', async () => {
    const saved = capture('put', PATH, { id: 1 });
    const { user } = renderDetail([saved.handler]);
    await waitFor(() => expect(healthField()).toHaveValue('/health'));

    // 501자(서버 @Size(max = 500) 초과) → PUT 없이 인라인 오류·포커스
    await fill(user, healthField(), '/' + 'a'.repeat(500));
    await user.click(saveInfoButton());
    await waitFor(() => expect(healthField()).toHaveAttribute('aria-invalid', 'true'));
    expect(healthField()).toHaveAccessibleDescription(/500자 이하/);
    expect(healthField()).toHaveAccessibleDescription(/10분마다 자동 상태 점검/);
    expect(healthField()).toHaveFocus();
    await expectNoRequest(saved.bodies);

    // 500자 → 저장된다
    await fill(user, healthField(), '/' + 'a'.repeat(499));
    expect(healthField()).not.toHaveAttribute('aria-invalid', 'true');
    await user.click(saveInfoButton());
    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect((saved.bodies[0] as { healthCheckPath?: string }).healthCheckPath).toHaveLength(500);
  });

  it('이름과 헬스체크 경로가 함께 틀리면 둘 다 오류, 포커스는 이름 (WD-937)', async () => {
    const saved = capture('put', PATH, { id: 1 });
    const { user } = renderDetail([saved.handler]);
    await waitFor(() => expect(nameField()).toHaveValue('공공 데이터 API'));

    await fill(user, nameField(), '');
    await fill(user, healthField(), 'health');
    await user.click(saveInfoButton());

    await waitFor(() => expect(nameField()).toHaveAttribute('aria-invalid', 'true'));
    expect(healthField()).toHaveAttribute('aria-invalid', 'true');
    expect(nameField()).toHaveFocus();
    await expectNoRequest(saved.bodies);
  });

  it('101자 이름·501자 Base URL 은 인라인 오류로 막고 100자·500자면 저장된다 (WD-1007)', async () => {
    const saved = capture('put', PATH, { id: 1 });
    const { user } = renderDetail([saved.handler]);
    await waitFor(() => expect(nameField()).toHaveValue('공공 데이터 API'));
    const urlOfLength = (n: number) => 'https://x.com/' + 'a'.repeat(n - 'https://x.com/'.length);

    await fill(user, nameField(), 'a'.repeat(101));
    await fill(user, baseUrlField(), urlOfLength(501));
    await user.click(saveInfoButton());
    expect(await screen.findByText('연결 이름은 100자 이하로 입력하세요.')).toBeInTheDocument();
    expect(screen.getByText('Base URL은 500자 이하로 입력하세요.')).toBeInTheDocument();
    expect(nameField()).toHaveAttribute('aria-invalid', 'true');
    expect(baseUrlField()).toHaveAttribute('aria-invalid', 'true');
    await expectNoRequest(saved.bodies);

    await fill(user, nameField(), 'a'.repeat(100));
    await fill(user, baseUrlField(), urlOfLength(500));
    await user.click(saveInfoButton());
    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect(saved.bodies[0]).toMatchObject({ name: 'a'.repeat(100), baseUrl: urlOfLength(500) });
  });
});

describe('API 연결 상세 — 인라인 오류 (WD-561·WD-666·WD-1007)', () => {
  it('이름·Base URL 을 비우고 저장하면 두 칸에 인라인 오류, 이름으로 포커스, PUT·토스트 없음이고 고치면 저장된다 (WD-561)', async () => {
    const saved = capture('put', PATH, { id: 1 });
    const { user } = renderDetail([saved.handler]);
    await waitFor(() => expect(nameField()).toHaveValue('공공 데이터 API'));

    await fill(user, nameField(), '   ');
    await user.clear(baseUrlField());
    await user.click(saveInfoButton());

    await waitFor(() => expect(nameField()).toHaveAttribute('aria-invalid', 'true'));
    expect(nameField()).toHaveAccessibleDescription('연결 이름을 입력하세요.');
    expect(baseUrlField()).toHaveAccessibleDescription('Base URL을 입력하세요.');
    expect(nameField()).toHaveFocus();
    expect(document.querySelector('[data-sonner-toast]')).toBeNull();
    await expectNoRequest(saved.bodies);

    // 고치면 오류가 사라지고 저장된다
    await fill(user, nameField(), '고친 이름');
    expect(nameField()).not.toHaveAttribute('aria-invalid', 'true');
    await fill(user, baseUrlField(), 'https://fixed.example.com');
    await user.click(saveInfoButton());
    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect(saved.bodies[0]).toMatchObject({ name: '고친 이름', baseUrl: 'https://fixed.example.com' });
  });

  it('인증 헤더 이름을 비우면 인라인 오류, 저장된 키가 있으면 키 칸 비움은 오류가 아니다 (WD-480 유지)', async () => {
    const saved = capture('put', PATH, { id: 1 });
    const { user } = renderDetail([saved.handler]);
    await openAuthEdit(user);

    await user.clear(headerNameField());
    await user.click(saveAuthButton());

    await waitFor(() => expect(headerNameField()).toHaveAccessibleDescription('헤더 이름을 입력하세요.'));
    expect(headerNameField()).toHaveFocus();
    // 저장된 키를 유지하므로 키 칸은 오류가 아니다
    expect(newKeyField()).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.getAllByText('헤더 이름을 입력하세요.')).toHaveLength(1);
    // 초점 이동 + aria-describedby 로 읽히므로 role=alert 는 뜨지 않는다(WD-1007)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(document.querySelector('[data-sonner-toast]')).toBeNull();
    await expectNoRequest(saved.bodies);

    await fill(user, headerNameField(), 'X-Fixed');
    expect(screen.queryByText('헤더 이름을 입력하세요.')).not.toBeInTheDocument();
    await user.click(saveAuthButton());
    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect(saved.bodies[0]).toMatchObject({ authConfig: { placement: 'header', headerName: 'X-Fixed', apiKey: '***masked***' } });
  });

  it('저장된 키가 없을 때 Bearer 토큰 칸을 비우면 오류 1개·aria-invalid·초점이 그 칸이고 role=alert 는 없다 (WD-1007)', async () => {
    const { user } = renderDetail();
    await openAuthEdit(user);

    // 인증 방식을 바꾸면 저장된 키를 유지할 수 없어 비밀 칸이 필수가 된다
    await chooseOption(user, screen.getByLabelText('인증 유형'), 'Bearer Token');
    await user.click(saveAuthButton());

    await waitFor(() => expect(newTokenField()).toHaveAttribute('aria-invalid', 'true'));
    expect(document.querySelectorAll('p[id$="-error"]')).toHaveLength(1);
    expect(newTokenField()).toHaveFocus();
    // announceError=false 라 초점 이동 + aria-describedby 로만 읽는다 — role=alert 가 겹쳐 뜨면 안 된다
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('저장된 키가 없을 때 API Key 키 값 칸을 비우면 오류 1개·aria-invalid·초점이 그 칸이고 role=alert 는 없다 (WD-1007)', async () => {
    // Bearer 로 저장된 연결을 API Key 로 바꾸면 유지할 저장 키가 없다
    const { user } = renderDetail([
      http.get(PATH, () => HttpResponse.json(createApiConnection({ id: 1, authType: 'BEARER', maskedAuthConfig: { token: '***masked***' } }))),
    ]);
    await openAuthEdit(user);
    await chooseOption(user, screen.getByLabelText('인증 유형'), 'API Key');
    await fill(user, headerNameField(), 'X-Key');
    await user.click(saveAuthButton());

    await waitFor(() => expect(newKeyField()).toHaveAttribute('aria-invalid', 'true'));
    expect(document.querySelectorAll('p[id$="-error"]')).toHaveLength(1);
    expect(newKeyField()).toHaveFocus();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('인증 편집을 취소하면 인증 칸 오류가 지워진다', async () => {
    const { user } = renderDetail();
    await openAuthEdit(user);
    await user.clear(headerNameField());
    await user.click(saveAuthButton());
    expect(await screen.findByText('헤더 이름을 입력하세요.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '취소' }));
    await openAuthEdit(user);
    expect(screen.queryByText('헤더 이름을 입력하세요.')).not.toBeInTheDocument();
  });

  it('연결을 다시 불러와 폼이 새 값으로 채워지면 이전 값의 인라인 오류가 남지 않는다 (WD-666·WD-777)', async () => {
    // 첫 조회는 이름이 빈 연결이다 — 재조회는 칸별 병합이라 고치지 않은 칸만 새 값을 받으므로, 오류도 「고치지 않은 칸」(서버가 준 빈 이름)에서 만든다
    const server = connectionServer(createApiConnection({ id: 1, name: '', updatedAt: '2024-01-01T00:00:00Z' }));
    const { user } = renderDetail(server.handlers);
    await waitFor(() => expect(baseUrlField()).toHaveValue('https://api.example.com'));
    expect(nameField()).toHaveValue('');

    // 기본 정보 오류(빈 이름)를 고치지 않은 채 저장해 만든다
    await user.click(saveInfoButton());
    await waitFor(() => expect(nameField()).toHaveAccessibleDescription('연결 이름을 입력하세요.'));

    // 인증만 새 키로 저장 → 성공 뒤 재조회가 기본 정보 폼을 서버 값으로 다시 채운다
    server.state.conn = createApiConnection({ id: 1, name: '서버 이름 2', updatedAt: '2024-01-02T00:00:00Z' });
    await openAuthEdit(user);
    await fill(user, headerNameField(), 'X-Key');
    await fill(user, newKeyField(), 'new-key');
    await user.click(saveAuthButton());

    await waitFor(() => expect(nameField()).toHaveValue('서버 이름 2'));
    // 채워진 이름 옆에 「연결 이름을 입력하세요.」가 남으면 안 된다
    expect(screen.queryByText('연결 이름을 입력하세요.')).not.toBeInTheDocument();
    expect(nameField()).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('재조회로 헬스체크 경로가 서버 값으로 바뀌면 이전 오류가 남지 않는다 (WD-937)', async () => {
    const server = connectionServer(createApiConnection({ id: 1, healthCheckPath: 'health', updatedAt: '2024-01-01T00:00:00Z' }));
    const { user } = renderDetail(server.handlers);
    await waitFor(() => expect(healthField()).toHaveValue('health'));

    // 고치지 않은 채 저장 → 칸 오류
    await user.click(saveInfoButton());
    expect(await screen.findByText('헬스체크 경로는 /로 시작해야 합니다.')).toBeInTheDocument();

    // 인증 저장 성공 뒤 재조회가 칸을 서버 값으로 채운다
    server.state.conn = createApiConnection({ id: 1, healthCheckPath: '/health', updatedAt: '2024-01-02T00:00:00Z' });
    await openAuthEdit(user);
    await fill(user, headerNameField(), 'X-Key');
    await fill(user, newKeyField(), 'new-key');
    await user.click(saveAuthButton());

    await waitFor(() => expect(healthField()).toHaveValue('/health'));
    expect(screen.queryByText('헬스체크 경로는 /로 시작해야 합니다.')).not.toBeInTheDocument();
    expect(healthField()).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('API_KEY 인데 저장된 키가 없으면 키 칸이 필수(*)로 보이고 유지 안내가 없으며, 비우면 키 칸 오류가 뜬다', async () => {
    const saved = capture('put', PATH, { id: 1 });
    const { user } = renderDetail([
      saved.handler,
      http.get(PATH, () =>
        HttpResponse.json(createApiConnection({ id: 1, authType: 'API_KEY', maskedAuthConfig: { placement: 'header', headerName: 'X-Key' } })),
      ),
    ]);
    await openAuthEdit(user);

    expect(screen.getByText('키 값', { selector: 'label' })).toHaveTextContent('*');
    expect(screen.queryByText('비워 두면 저장된 키를 그대로 사용합니다.')).not.toBeInTheDocument();

    await user.click(saveAuthButton());
    await waitFor(() => expect(newKeyField()).toHaveAccessibleDescription('API 키를 입력하세요.'));
    expect(newKeyField()).toHaveFocus();
    await expectNoRequest(saved.bodies);
  });

  it('저장된 키가 있으면 키 칸은 * 가 없고 유지 안내가 입력의 aria-describedby 로 이어진다', async () => {
    const { user } = renderDetail();
    await openAuthEdit(user);

    expect(screen.getByText('키 값', { selector: 'label' })).not.toHaveTextContent('*');
    expect(newKeyField()).toHaveAccessibleDescription('비워 두면 저장된 키를 그대로 사용합니다.');
  });

  it('필수·선택 표시가 생성 대화상자와 같다 — 필수 * · 선택 칸은 「(선택)」', async () => {
    const { user } = renderDetail();
    await waitForDetail();

    expect(screen.getByText('연결 이름', { selector: 'label' })).toHaveTextContent('*');
    expect(screen.getByText('Base URL', { selector: 'label' })).toHaveTextContent('*');
    // 선택 칸은 생성 대화상자처럼 라벨에 「(선택)」을 붙이고 * 는 없다
    expect(descField()).toBeInTheDocument();
    expect(healthField()).toBeInTheDocument();
    // 인증 편집도 같다 — 헤더 이름·Bearer 토큰은 필수
    await openAuthEdit(user);
    expect(screen.getByText('헤더 이름', { selector: 'label' })).toHaveTextContent('*');
    await chooseOption(user, screen.getByLabelText('인증 유형'), 'Bearer Token');
    expect(screen.getByText('Bearer Token', { selector: 'label' })).toHaveTextContent('*');
  });
});

describe('API 연결 상세 — BASIC 인증과 baseUrl 사용자 정보 (WD-681)', () => {
  const basicHandlers = () => [http.get(PATH, () => HttpResponse.json(createBasicApiConnection({ id: 1, name: 'Basic 인증 API' })))];

  it('BASIC 연결의 아이디·가린 비밀번호를 보이고, 비밀번호를 비운 채 저장하면 가린 값을 그대로 보내 유지한다', async () => {
    const saved = capture('put', PATH, createBasicApiConnection({ id: 1 }));
    const { user } = renderDetail([saved.handler, ...basicHandlers()]);
    await waitForDetail();
    // 읽기 전용 보기 — 아이디는 그대로, 비밀번호는 서버가 가린 고정 값(끝 글자 없음)
    expect(await screen.findByText('svc-user')).toBeInTheDocument();
    expect(screen.getByText('****', { exact: true })).toBeInTheDocument();

    await openAuthEdit(user);
    const username = screen.getByLabelText(/아이디/);
    expect(username).toHaveValue('svc-user');
    const password = screen.getByLabelText(/비밀번호/);
    expect(password).toHaveValue('');
    expect(password).toHaveAccessibleDescription('비워 두면 저장된 비밀번호를 그대로 사용합니다.');
    await fill(user, username, 'svc-user-2');
    await user.click(saveAuthButton());

    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    // 비워 둔 비밀번호 칸은 조회로 받은 고정 가림 값을 그대로 보내 서버가 저장 원문을 유지한다
    expect(saved.bodies[0]).toMatchObject({ authType: 'BASIC', authConfig: { username: 'svc-user-2', password: '****' } });
  });

  it('비밀번호를 새로 입력하면 입력값을 보내고, API Key 연결을 Basic 으로 바꿀 때는 비밀번호가 필수다(baseUrl 은 보내지 않는다)', async () => {
    const saved = capture('put', PATH, createBasicApiConnection({ id: 1 }));
    const { user } = renderDetail([saved.handler]);
    await openAuthEdit(user);

    await chooseOption(user, screen.getByLabelText('인증 유형'), 'Basic Auth');
    expect(screen.queryByText('비워 두면 저장된 비밀번호를 그대로 사용합니다.')).not.toBeInTheDocument();
    await fill(user, screen.getByLabelText(/아이디/), 'new-user');
    await user.click(saveAuthButton());
    const password = screen.getByLabelText(/비밀번호/);
    await waitFor(() => expect(password).toHaveAccessibleDescription('비밀번호를 입력하세요.'));
    expect(password).toHaveFocus();
    await expectNoRequest(saved.bodies);

    await fill(user, password, 'brand-new-pw');
    await user.click(saveAuthButton());
    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect(saved.bodies[0]).toMatchObject({ authType: 'BASIC', authConfig: { username: 'new-user', password: 'brand-new-pw' } });
    // 인증 저장은 baseUrl 을 보내지 않는다 — 서버가 입력한 아이디·비밀번호를 쓰고 저장된 사용자 정보는 baseUrl 에서 떼기만 한다(WD-681 리뷰)
    expect(saved.bodies[0]).not.toHaveProperty('baseUrl');
  });

  it('서버가 가린 baseUrl(아이디:****@)을 그대로 보이고, 고치지 않고 저장하면 그 값을 그대로 보낸다', async () => {
    const maskedBaseUrl = 'https://legacy-user:****@legacy.example.com/v1';
    const saved = capture('put', PATH, createApiConnection({ id: 1, name: '옛 연결 수정', baseUrl: maskedBaseUrl }));
    const { user } = renderDetail([
      saved.handler,
      http.get(PATH, () => HttpResponse.json(createApiConnection({ id: 1, name: '옛 연결', baseUrl: maskedBaseUrl }))),
    ]);
    await waitFor(() => expect(baseUrlField()).toHaveValue(maskedBaseUrl));

    // 다른 칸만 고쳐 저장 — 화면은 가린 baseUrl 을 막거나 고치지 않는다(서버가 저장된 원래 값을 유지)
    await fill(user, nameField(), '옛 연결 수정');
    await user.click(saveInfoButton());

    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect(saved.bodies[0]).toMatchObject({ name: '옛 연결 수정', baseUrl: maskedBaseUrl });
    expect(await screen.findByText('연결 정보가 업데이트되었습니다.')).toBeInTheDocument();
  });

  it('API Key 연결의 baseUrl 에 사용자 정보를 넣어 저장하면 서버 400 안내를 그대로 보인다', async () => {
    const message = 'baseUrl 에 사용자 정보(아이디:비밀번호@)를 넣으려면 인증 방식을 BASIC 으로 고르세요';
    const saved = capture('put', PATH, { status: 400, error: 'Bad Request', message, errors: { baseUrl: message } }, 400);
    const { user } = renderDetail([saved.handler]);
    await waitFor(() => expect(baseUrlField()).toHaveValue('https://api.example.com'));

    await fill(user, baseUrlField(), 'https://user:pass@api.example.com');
    await user.click(saveInfoButton());

    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    // 화면은 사용자 정보를 떼거나 막지 않고 그대로 보낸다 — 판정은 서버가 한다
    expect(saved.bodies[0]).toMatchObject({ baseUrl: 'https://user:pass@api.example.com' });
    expect(await screen.findByText(message)).toBeInTheDocument();
  });
});


describe('API 연결 상세 — 추가 헤더 (WD-753)', () => {
  const KEY_ID_HEADER = 'X-NCP-APIGW-API-KEY-ID';
  const EXTRA_KEY = `extraHeader:${KEY_ID_HEADER}`;
  const connectionWithExtraHeader = () =>
    createApiConnection({
      id: 1,
      name: '네이버 API HUB',
      maskedAuthConfig: { placement: 'header', headerName: 'X-NCP-APIGW-API-KEY', apiKey: '****abcd', [EXTRA_KEY]: '****4567' },
    });
  const extraServer = () => [http.get(PATH, () => HttpResponse.json(connectionWithExtraHeader()))];

  it('읽기 보기에 추가 헤더 이름과 가린 값만 보이고 원문은 없다', async () => {
    renderDetail(extraServer());
    await waitForDetail();

    expect(await screen.findByText('추가 헤더', { exact: true })).toBeInTheDocument();
    expect(screen.getByText(`${KEY_ID_HEADER}: ****4567`)).toBeInTheDocument();
    expect(screen.queryByText('keyid-4567')).not.toBeInTheDocument();
    // 추가 헤더 키가 메인 인증 칸(헤더 이름·키 값)으로 새지 않는다
    expect(screen.getByText('X-NCP-APIGW-API-KEY', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('****abcd', { exact: true })).toBeInTheDocument();
  });

  it('값을 비운 채 저장하면 가린 값을 그대로 보내 저장값을 유지한다', async () => {
    const saved = capture('put', PATH, connectionWithExtraHeader());
    const { user } = renderDetail([saved.handler, ...extraServer()]);
    await openAuthEdit(user);

    expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue(KEY_ID_HEADER);
    const value = screen.getByLabelText('추가 헤더 값 1');
    expect(value).toHaveValue('');
    expect(value).toHaveAttribute('placeholder', '저장된 값 유지 (****4567)');
    await user.click(saveAuthButton());

    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect(saved.bodies[0]).toMatchObject({ authType: 'API_KEY', authConfig: { apiKey: '****abcd', [EXTRA_KEY]: '****4567' } });
  });

  it('대소문자가 다른 접두어(ExtraHeader:)로 저장된 추가 헤더도 행으로 보이고, 인증 저장 payload 에 정식 키로 남는다 (WD-772 리뷰)', async () => {
    // AI 챗·API 로 접두어 대소문자를 달리 넣어 저장된 연결 — 서버는 이 키도 추가 헤더로 보내고 가린다(접두어 대소문자 무시)
    const legacy = createApiConnection({
      id: 1,
      name: '네이버 API HUB',
      maskedAuthConfig: { placement: 'header', headerName: 'X-NCP-APIGW-API-KEY', apiKey: '****abcd', [`ExtraHeader:${KEY_ID_HEADER}`]: '****4567' },
    });
    const saved = capture('put', PATH, legacy);
    const { user } = renderDetail([saved.handler, http.get(PATH, () => HttpResponse.json(legacy))]);

    // 읽기 보기에 추가 헤더로 보인다
    expect(await screen.findByText(`${KEY_ID_HEADER}: ****4567`)).toBeInTheDocument();
    await openAuthEdit(user);
    expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue(KEY_ID_HEADER);
    expect(screen.getByLabelText('추가 헤더 값 1')).toHaveAttribute('placeholder', '저장된 값 유지 (****4567)');
    await user.click(saveAuthButton());

    // 정식 접두어 키로 가린 값을 보내 서버가 저장값을 유지한다 — 예전엔 행이 없어 authConfig 에서 빠져 조용히 지워졌다
    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    // 대소문자 다른 옛 키가 메인 인증 칸 값으로 섞여 함께 나가지도 않는다(키 전체를 비교)
    expect((saved.bodies[0] as { authConfig: unknown }).authConfig).toEqual({
      authType: 'API_KEY',
      placement: 'header',
      headerName: 'X-NCP-APIGW-API-KEY',
      apiKey: '****abcd',
      [EXTRA_KEY]: '****4567',
    });
  });

  it('새 값을 넣으면 그 값을, 행을 지우면 키 없이 보낸다', async () => {
    const saved = capture('put', PATH, connectionWithExtraHeader());
    const { user } = renderDetail([saved.handler, ...extraServer()]);
    await openAuthEdit(user);

    await fill(user, screen.getByLabelText('추가 헤더 값 1'), 'keyid-9999');
    await user.click(saveAuthButton());
    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect(saved.bodies[0]).toMatchObject({ authConfig: { [EXTRA_KEY]: 'keyid-9999' } });

    await openAuthEdit(user);
    await user.click(screen.getByRole('button', { name: '추가 헤더 1 삭제' }));
    expect(screen.queryByLabelText('추가 헤더 이름 1')).not.toBeInTheDocument();
    await user.click(saveAuthButton());
    await waitFor(() => expect(saved.bodies).toHaveLength(2));
    const second = saved.bodies[1] as { authConfig: Record<string, string> };
    expect(second.authConfig).not.toHaveProperty(EXTRA_KEY);
    expect(second.authConfig).toMatchObject({ apiKey: '****abcd' });
  });

  it('저장된 헤더의 이름을 바꾸면 새 헤더라 저장값 유지가 풀리고 새 값을 요구한다', async () => {
    const saved = capture('put', PATH, connectionWithExtraHeader());
    const { user } = renderDetail([saved.handler, ...extraServer()]);
    await openAuthEdit(user);

    await fill(user, screen.getByLabelText('추가 헤더 이름 1'), 'X-Renamed');
    const value = screen.getByLabelText('추가 헤더 값 1');
    // 가린 값은 원래 이름의 저장값이라 새 이름으로 되돌릴 수 없다 — 유지 자리표시가 사라진다
    expect(value).toHaveAttribute('placeholder', '값을 입력하세요');
    await user.click(saveAuthButton());
    await waitFor(() => expect(value).toHaveAccessibleDescription('값을 입력하세요'));
    expect(value).toHaveFocus();
    await expectNoRequest(saved.bodies);
  });

  it('바꾼 이름을 원래 이름(앞뒤 공백 무시)으로 되돌리면 다시 「저장된 값 유지」가 되고 가린 값을 보낸다 (WD-753 리뷰)', async () => {
    const saved = capture('put', PATH, connectionWithExtraHeader());
    const { user } = renderDetail([saved.handler, ...extraServer()]);
    await openAuthEdit(user);

    const name = screen.getByLabelText('추가 헤더 이름 1');
    const value = screen.getByLabelText('추가 헤더 값 1');
    await fill(user, name, 'X-Renamed');
    expect(value).toHaveAttribute('placeholder', '값을 입력하세요');
    // 원래 이름으로 되돌린다 — 앞뒤 공백은 서버도 떼므로 같은 헤더다
    await fill(user, name, ` ${KEY_ID_HEADER} `);
    expect(value).toHaveAttribute('placeholder', '저장된 값 유지 (****4567)');
    await user.click(saveAuthButton());

    await waitFor(() => expect(saved.bodies).toHaveLength(1));
    expect(saved.bodies[0]).toMatchObject({ authConfig: { [EXTRA_KEY]: '****4567' } });
  });

  it('인증 편집 중 기본 정보를 저장해 연결이 다시 불러와져도 고치던 추가 헤더 행이 남는다 (WD-753 리뷰)', async () => {
    const server = connectionServer(connectionWithExtraHeader());
    const { user } = renderDetail(server.handlers);
    await openAuthEdit(user);
    await fill(user, screen.getByLabelText('추가 헤더 값 1'), 'keyid-new-1');
    await user.click(screen.getByRole('button', { name: '헤더 추가' }));
    await fill(user, screen.getByLabelText('추가 헤더 이름 2'), 'X-Tenant');
    await fill(user, screen.getByLabelText('추가 헤더 값 2'), 'tenant-1');

    // 기본 정보 저장 뒤 다시 불러온 연결은 이름만 바뀌었다(추가 헤더 저장값은 그대로)
    await saveInfoAndRefetch(user, server, { ...connectionWithExtraHeader(), name: '네이버 API HUB 2' });

    // 편집하던 행은 저장값으로 덮이지 않는다
    expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue(KEY_ID_HEADER);
    expect(screen.getByLabelText('추가 헤더 값 1')).toHaveValue('keyid-new-1');
    expect(screen.getByLabelText('추가 헤더 이름 2')).toHaveValue('X-Tenant');
    expect(screen.getByLabelText('추가 헤더 값 2')).toHaveValue('tenant-1');

    await user.click(saveAuthButton());
    await waitFor(() => expect(server.state.puts).toHaveLength(2));
    expect(server.state.puts[1]).toMatchObject({ authConfig: { [EXTRA_KEY]: 'keyid-new-1', 'extraHeader:X-Tenant': 'tenant-1' } });
  });

  it('헬스체크 경로가 없으면 지난 상태(이상)가 있어도 「점검 안 함」 배지를 보인다', async () => {
    renderDetail([
      http.get(PATH, () => HttpResponse.json(createApiConnection({ id: 1, healthCheckPath: null, lastStatus: 'DOWN', lastLatencyMs: null }))),
    ]);

    const badge = await screen.findByText('점검 안 함', { exact: true });
    expect(badge).toHaveAttribute('title', '헬스체크 경로가 없어 자동 점검하지 않습니다');
    expect(screen.queryByText('미확인', { exact: true })).not.toBeInTheDocument();
    expect(screen.queryByText('이상', { exact: true })).not.toBeInTheDocument();
  });
});

describe('API 연결 상세 — 인증 편집 중 재조회 (WD-763)', () => {
  const RENAMED = '이름만 바뀐 연결';
  /** 헤더 headerName·가린 키 apiKey 로 저장된 API_KEY 연결 */
  const storedApiKey = (headerName = 'X-Old', apiKey = '****abcd') =>
    createApiConnection({ id: 1, maskedAuthConfig: { placement: 'header', headerName, apiKey } });

  /** 저장된 연결로 서버를 세우고 상세를 연 뒤 인증 편집을 연다 */
  async function openStored(stored: ApiConnectionResponse = storedApiKey()) {
    const server = connectionServer(stored);
    const view = renderDetail(server.handlers);
    await openAuthEdit(view.user);
    return { server, ...view, stored };
  }

  /** 「인증 저장」을 누르고 두 번째 PUT(첫 PUT 은 앞선 기본 정보 저장) payload 가 expected 를 담는지 본다 */
  async function saveAuthAndExpectPayload(user: View['user'], server: ReturnType<typeof connectionServer>, expected: Record<string, unknown>) {
    await user.click(saveAuthButton());
    await waitFor(() => expect(server.state.puts).toHaveLength(2));
    expect(server.state.puts[1]).toMatchObject(expected);
  }

  it('API_KEY — 헤더 이름을 고치던 중 재조회돼도 그 값이 남고, 인증 저장 payload 에도 고친 값이 실린다', async () => {
    const { server, user, stored } = await openStored();
    expect(headerNameField()).toHaveValue('X-Old');
    await fill(user, headerNameField(), 'X-New');

    await saveInfoAndRefetch(user, server, { ...stored, name: RENAMED });

    // 재조회 뒤에도 고치던 헤더 이름이 저장값(X-Old)으로 돌아가지 않는다
    expect(headerNameField()).toHaveValue('X-New');
    await saveAuthAndExpectPayload(user, server, {
      authType: 'API_KEY',
      // 키 칸은 비워 뒀으니 가린 값을 그대로 보내 저장 키를 유지한다
      authConfig: { headerName: 'X-New', apiKey: '****abcd' },
    });
  });

  it('API_KEY — 키 위치를 Query 로 바꾸고 파라미터 이름을 고치던 중 재조회돼도 둘 다 남는다', async () => {
    const { server, user, stored } = await openStored();
    await chooseOption(user, screen.getByLabelText('위치'), 'Query Parameter');
    await fill(user, screen.getByPlaceholderText('api_key'), 'my_param');

    await saveInfoAndRefetch(user, server, { ...stored, name: RENAMED });

    // 위치가 header 로 되돌아가 파라미터 칸이 사라지면 안 된다
    expect(screen.getByPlaceholderText('api_key')).toHaveValue('my_param');
    await saveAuthAndExpectPayload(user, server, { authType: 'API_KEY', authConfig: { placement: 'query', paramName: 'my_param' } });
  });

  it('BASIC — 아이디를 고치던 중 재조회돼도 그 값이 남고, 인증 저장 payload 에 실린다', async () => {
    const { server, user, stored } = await openStored(createBasicApiConnection({ id: 1 }));
    expect(screen.getByLabelText(/아이디/)).toHaveValue('svc-user');
    await fill(user, screen.getByLabelText(/아이디/), 'svc-user-2');

    await saveInfoAndRefetch(user, server, { ...stored, name: RENAMED });

    expect(screen.getByLabelText(/아이디/)).toHaveValue('svc-user-2');
    await saveAuthAndExpectPayload(user, server, { authType: 'BASIC', authConfig: { username: 'svc-user-2', password: '****' } });
  });

  it('인증 방식을 API_KEY → BEARER 로 바꾸고 토큰을 넣던 중 재조회돼도 방식이 유지되고 BEARER 로 저장된다', async () => {
    const { server, user, stored } = await openStored();
    await chooseOption(user, screen.getByLabelText('인증 유형'), 'Bearer Token');
    await fill(user, newTokenField(), 'my-bearer-token-xyz');

    await saveInfoAndRefetch(user, server, { ...stored, name: RENAMED });

    // 방식이 저장값(API_KEY)으로 되돌아가 토큰 칸이 사라지면 안 된다
    expect(newTokenField()).toHaveValue('my-bearer-token-xyz');
    await saveAuthAndExpectPayload(user, server, { authType: 'BEARER', authConfig: { token: 'my-bearer-token-xyz' } });
  });

  it('인증 편집을 취소하면 고치던 값이 저장값으로 돌아가고, 닫힌 뒤 재조회는 저장값을 반영한다', async () => {
    const { server, user } = await openStored();
    await fill(user, headerNameField(), 'X-New');
    await user.click(screen.getByRole('button', { name: '취소' }));

    // 편집을 닫은 뒤 재조회로 서버 값이 X-Changed 로 바뀌면 다시 열었을 때 그 저장값이 보인다
    await saveInfoAndRefetch(user, server, { ...storedApiKey('X-Changed'), name: RENAMED });

    await openAuthEdit(user);
    expect(headerNameField()).toHaveValue('X-Changed');
  });

  it('인증 저장 뒤 재조회 응답이 오기 전에 편집을 다시 열어도, 응답이 오면 칸이 새 저장값으로 바뀌고 다시 저장해도 옛 값을 되써 넣지 않는다', async () => {
    const { server, user } = await openStored();
    await fill(user, headerNameField(), 'X-New');
    server.state.conn = storedApiKey('X-New');

    // 인증 저장 뒤 무효화로 오는 재조회 GET 을 붙잡아 둔다 — 저장 직후 편집을 다시 여는 틈을 만든다
    const release = server.hold();
    const getsBefore = server.state.gets;
    await user.click(saveAuthButton());
    expect(await screen.findByText('인증 정보가 업데이트되었습니다.')).toBeInTheDocument();
    await waitFor(() => expect(server.state.gets).toBeGreaterThan(getsBefore));

    // 재조회가 아직 안 와 다시 연 편집은 옛 저장값(X-Old)으로 시작한다 — 고치지 않은 채로 둔다
    await openAuthEdit(user);
    expect(headerNameField()).toHaveValue('X-Old');

    // 재조회 응답이 오면 고치지 않은 칸은 새 저장값을 받는다
    release();
    await waitFor(() => expect(headerNameField()).toHaveValue('X-New'));

    // 그대로 다시 저장하면 새 저장값이 실린다(옛 값 X-Old 를 되써 넣지 않는다)
    await user.click(saveAuthButton());
    await waitFor(() => expect(server.state.puts).toHaveLength(2));
    expect(server.state.puts[1]).toMatchObject({ authType: 'API_KEY', authConfig: { headerName: 'X-New', apiKey: '****abcd' } });
  });

  it('편집 중 아무것도 고치지 않았으면, 기본 정보 저장 재조회가 가져온 바뀐 인증 값(다른 관리자가 바꾼 헤더 이름)으로 칸이 바뀐다', async () => {
    const { server, user } = await openStored();
    expect(headerNameField()).toHaveValue('X-Old');

    // 그사이 다른 관리자가 헤더 이름을 X-Other 로 바꿨다 — 기본 정보 저장 뒤 재조회가 그 값을 가져온다
    await saveInfoAndRefetch(user, server, { ...storedApiKey('X-Other', '****wxyz'), name: RENAMED });

    // 편집은 열린 채, 고치지 않은 칸은 서버의 새 값으로 바뀐다
    expect(saveAuthButton()).toBeInTheDocument();
    await waitFor(() => expect(headerNameField()).toHaveValue('X-Other'));
    // 키 칸을 비워 두면 새로 받은 연결의 가린 키로 유지한다
    await saveAuthAndExpectPayload(user, server, { authType: 'API_KEY', authConfig: { headerName: 'X-Other', apiKey: '****wxyz' } });
  });

  it('인증 편집에서 헤더 이름만 고치고 앱 안 링크로 나가려 하면 미저장 경고가 뜨고, 취소하면 고치던 값이 남는다', async () => {
    const { user, location } = await openStored();
    await fill(user, headerNameField(), 'X-New');

    await user.click(addAppLink('/admin/users', '사용자 관리'));

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(screen.getByText(LEAVE_PROMPT)).toBeInTheDocument();
    expect(location()).toBe('/admin/api-connections/1');
    // 남기를 고르면 고치던 값이 그대로다
    await user.click(screen.getByRole('button', { name: '취소' }));
    expect(headerNameField()).toHaveValue('X-New');
  });

  it('인증 편집 중 앱 안에서 다른 연결 주소로 옮기면 편집이 닫히고, 입력하던 키가 새 연결에 남지 않는다', async () => {
    const first = createApiConnection({ id: 1, name: '첫 번째 연결', maskedAuthConfig: { placement: 'header', headerName: 'X-First', apiKey: '****abcd' } });
    const second = createApiConnection({ id: 2, name: '두 번째 연결', maskedAuthConfig: { placement: 'header', headerName: 'X-Second', apiKey: '****wxyz' } });
    const { user, location } = renderDetail([
      http.get(`${API_CONNECTIONS_PATH}/2`, () => HttpResponse.json(second)),
      http.get(PATH, () => HttpResponse.json(first)),
      referencesHandler(2),
    ]);
    await openAuthEdit(user);
    await fill(user, screen.getByLabelText('키 값'), 'secret-for-first');

    // 라우트 요소는 :id 로 key 되지 않는다 — 페이지가 본문을 새 id 로 다시 마운트하는지, 앱 안 링크(검색·AI 패널 등)로 옮기는 경우를 흉내 낸다
    await user.click(addAppLink('/admin/api-connections/2', '두 번째 연결로'));
    // 키를 입력 중이라 미저장 경고가 먼저 뜬다 — 이탈을 고른다
    await screen.findByRole('alertdialog');
    await user.click(screen.getByRole('button', { name: '이탈' }));

    await waitFor(() => expect(location()).toBe('/admin/api-connections/2'));
    await waitFor(() => expect(nameField()).toHaveValue('두 번째 연결'));
    // 편집이 닫혀 읽기 보기로 돌아온다
    expect(screen.getByRole('button', { name: '인증 정보 변경' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '인증 저장' })).not.toBeInTheDocument();
    // 다시 열면 새 연결 값으로 시작하고, 첫 연결용으로 입력하던 키는 비어 있다
    await openAuthEdit(user);
    expect(headerNameField()).toHaveValue('X-Second');
    expect(screen.getByLabelText('키 값')).toHaveValue('');
  });
});


describe('API 연결 상세 — 재조회 칸별 병합 (WD-777)', () => {
  const RENAMED = '이름만 바뀐 연결';
  const TENANT_HEADER = { 'extraHeader:X-Tenant': '****t001' };

  it('설명을 고친 채 인증 저장 → 재조회 뒤에도 설명은 내 값·미저장 경고, 고치지 않은 이름은 새 값', async () => {
    const { server, user, stored } = await openStoredAuthEdit();
    await fill(user, descField(), '저장 안 한 설명');

    // 인증 저장 뒤 재조회가 다른 관리자가 바꾼 이름을 가져온다(설명은 서버 값 그대로)
    server.state.conn = { ...stored, name: '다른 관리자가 바꾼 이름' };
    await user.click(saveAuthButton());
    expect(await screen.findByText('인증 정보가 업데이트되었습니다.')).toBeInTheDocument();

    // 고치지 않은 이름은 새 값을 받고, 고친 설명은 내 값이 남는다
    await waitFor(() => expect(nameField()).toHaveValue('다른 관리자가 바꾼 이름'));
    expect(descField()).toHaveValue('저장 안 한 설명');
    // 설명은 여전히 저장 안 한 변경 — 나가려 하면 경고가 뜬다
    await user.click(addAppLink('/admin/users', '사용자 관리'));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
  });

  it('새 키 저장 뒤 재조회가 늦을 때 편집을 열고 헤더 이름만 바꿔도, 재조회가 오면 저장 payload 가 새 가린 키를 보낸다', async () => {
    const { server, user, queryClient } = await openStoredAuthEdit();
    await fill(user, screen.getByLabelText('키 값'), 'brand-new-key-wxyz');

    // 새 키 저장 뒤 서버는 ****wxyz 로 가려 내려준다 — 재조회는 붙잡아 둔다
    server.state.conn = storedApiKeyWith('X-Old', '****wxyz');
    const release = server.hold();
    await user.click(saveAuthButton());
    expect(await screen.findByText('인증 정보가 업데이트되었습니다.')).toBeInTheDocument();
    await waitFor(() => expect(server.state.gets).toBeGreaterThan(1));

    // 재조회 전에 다시 연 편집에서 헤더 이름만 바꾼다(옛 응답 기준)
    await openAuthEdit(user);
    await fill(user, headerNameField(), 'X-New');
    const servedBefore = server.state.served;
    release();
    await waitFor(() => expect(server.state.served).toBeGreaterThan(servedBefore));
    // 응답이 캐시에 반영되고 재조회가 끝날 때까지 기다린 뒤(고정 대기만으로는 부하 시 모자란다) 병합 effect 를 흘려보낸다
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await settle();
    // 고친 헤더 이름은 남는다
    expect(headerNameField()).toHaveValue('X-New');

    const second = await saveAuthAndGetPut(user, server, 1);
    // 키 칸을 비웠으니 새 응답의 가린 키(****wxyz)를 보낸다 — 옛 ****abcd 를 보내면 서버가 400 으로 거절한다
    expect(second).toMatchObject({ authType: 'API_KEY', authConfig: { headerName: 'X-New', apiKey: '****wxyz' } });
  });

  it('헤더 추가 → 빈 행 삭제 뒤 다른 추가 헤더로 재조회되면 추가 헤더가 새 값으로 바뀐다', async () => {
    const { server, user, stored } = await openStoredAuthEdit();
    await user.click(screen.getByRole('button', { name: '헤더 추가' }));
    await user.click(screen.getByRole('button', { name: '추가 헤더 1 삭제' }));
    expect(screen.queryByLabelText('추가 헤더 이름 1')).not.toBeInTheDocument();

    await saveInfoAndRefetch(user, server, { ...stored, name: RENAMED, maskedAuthConfig: { ...stored.maskedAuthConfig, ...TENANT_HEADER } });

    // 행 내용이 처음과 같으니(빈 목록) 고치지 않은 것 — 새 추가 헤더를 받는다
    await waitFor(() => expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue('X-Tenant'));
  });

  it('헤더 이름을 고치는 중 재조회되면 헤더 이름은 내 값, 다른 칸은 새 값이고, 헤더 이름을 되돌려도 다시 채우지 않는다', async () => {
    const { server, user } = await openStoredAuthEdit();
    await fill(user, headerNameField(), 'X-New');

    // 서버가 헤더 이름과 추가 헤더를 바꿨다
    await saveInfoAndRefetch(user, server, { ...storedApiKeyWith('X-Server', '****abcd', TENANT_HEADER), name: RENAMED });

    expect(headerNameField()).toHaveValue('X-New');
    await waitFor(() => expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue('X-Tenant'));

    // 추가 헤더 값을 입력한 뒤 헤더 이름을 처음 값으로 되돌린다 — 되돌린 순간 칸을 다시 채우지 않는다
    await fill(user, screen.getByLabelText('추가 헤더 값 1'), 'tenant-typed');
    await fill(user, headerNameField(), 'X-Old');
    expect(headerNameField()).toHaveValue('X-Old');
    expect(screen.getByLabelText('추가 헤더 값 1')).toHaveValue('tenant-typed');
    // 지금 기준 값(재조회로 온 X-Server)으로 되돌려도 마찬가지다(WD-777 리뷰)
    await fill(user, headerNameField(), 'X-Server');
    await settle();
    expect(headerNameField()).toHaveValue('X-Server');
    expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue('X-Tenant');
    expect(screen.getByLabelText('추가 헤더 값 1')).toHaveValue('tenant-typed');
  });

  it('추가 헤더 행을 하나 더한 채 재조회돼도, 손대지 않은 저장 헤더는 새 가린 값으로 저장 요청에 실린다 (WD-777 리뷰)', async () => {
    const { server, user, stored } = await openStoredAuthEdit(storedApiKeyWith('X-Old', '****abcd', { 'extraHeader:X-Key-Id': '****k001' }));
    await user.click(screen.getByRole('button', { name: '헤더 추가' }));
    await fill(user, screen.getByLabelText('추가 헤더 이름 2'), 'X-Extra');
    await fill(user, screen.getByLabelText('추가 헤더 값 2'), 'extra-1');

    // 그사이 X-Key-Id 값이 새로 저장돼 재조회가 새 가린 값(****k002)을 가져온다
    await saveInfoAndRefetch(user, server, {
      ...stored,
      name: RENAMED,
      maskedAuthConfig: { ...stored.maskedAuthConfig, 'extraHeader:X-Key-Id': '****k002' },
    });
    // 행을 더해 고친 덩어리라 내가 더한 행은 남는다
    expect(screen.getByLabelText('추가 헤더 이름 2')).toHaveValue('X-Extra');

    const second = await saveAuthAndGetPut(user, server, 1);
    // 손대지 않은 X-Key-Id 는 새 가린 값을 보낸다 — 옛 ****k001 을 보내면 서버가 400 으로 거절한다
    expect(second).toMatchObject({ authConfig: { 'extraHeader:X-Key-Id': '****k002', 'extraHeader:X-Extra': 'extra-1' } });
  });

  it('빈 추가 헤더 행만 더해도 고친 것이라 나가려 하면 미저장 경고가 뜬다 (WD-777)', async () => {
    const { user, location } = await openStoredAuthEdit();
    await user.click(screen.getByRole('button', { name: '헤더 추가' }));
    expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue('');

    await user.click(addAppLink('/admin/users', '사용자 관리'));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
    expect(location()).toBe('/admin/api-connections/1');
  });

  it('헤더 이름 오류를 띄운 채 다른 칸만 바뀐 재조회가 와도 헤더 이름 오류가 남는다', async () => {
    // 헤더 이름이 비어 저장된 연결 — 칸을 비운 채 인증 저장을 눌러 인라인 오류를 띄운다
    const { server, user, stored } = await openStoredAuthEdit(storedApiKeyWith(''));
    expect(headerNameField()).toHaveValue('');
    await user.click(saveAuthButton());
    await waitFor(() => expect(headerNameField()).toHaveAccessibleDescription('헤더 이름을 입력하세요.'));

    // 재조회는 이름·추가 헤더만 바꾼다(헤더 이름은 그대로 빈 값)
    await saveInfoAndRefetch(user, server, { ...stored, name: RENAMED, maskedAuthConfig: { ...stored.maskedAuthConfig, ...TENANT_HEADER } });
    await waitFor(() => expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue('X-Tenant'));

    // 바뀌지 않은 헤더 이름 칸은 여전히 틀려 오류가 남는다
    expect(headerNameField()).toHaveAccessibleDescription('헤더 이름을 입력하세요.');
  });
});

describe('API 연결 상세 — 재조회 병합 후속 (WD-788)', () => {
  const RENAMED = '이름만 바뀐 연결';

  it('고친 추가 헤더 덩어리에서 다른 곳이 지운 헤더 — 손대지 않은 행은 빠지고, 손댄 행은 새 행이라 가린 값을 보내지 않는다', async () => {
    const { server, user, stored } = await openStoredAuthEdit(
      storedApiKeyWith('X-Old', '****abcd', {
        'extraHeader:X-Key-Id': '****k001',
        'extraHeader:X-Gone-A': '****a001',
        'extraHeader:X-Gone-B': '****b001',
      }),
    );
    expect(screen.getByLabelText('추가 헤더 이름 2')).toHaveValue('X-Gone-A');
    // X-Gone-B 는 이름 뒤에 공백만 붙여 손댄다 — 같은 헤더라 값을 비워도 가린 값(****b001)을 유지하려 든다
    await fill(user, screen.getByLabelText('추가 헤더 이름 3'), 'X-Gone-B ');

    // 그사이 다른 관리자가 X-Gone-A·X-Gone-B 를 지웠다
    await saveInfoAndRefetch(user, server, {
      ...stored,
      name: RENAMED,
      maskedAuthConfig: { placement: 'header', headerName: 'X-Old', apiKey: '****abcd', 'extraHeader:X-Key-Id': '****k001' },
    });

    // 목록을 맞췄다고 알린다
    expect(await screen.findByText(/다른 곳에서 추가 헤더\(X-Gone-A, X-Gone-B\)가 지워져 목록을 맞췄습니다/)).toBeInTheDocument();
    // 손대지 않은 X-Gone-A 는 빠지고, 손댄 X-Gone-B 는 이름을 지킨 채 남는다
    expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue('X-Key-Id');
    expect(screen.getByLabelText('추가 헤더 이름 2')).toHaveValue('X-Gone-B ');
    expect(screen.queryByLabelText('추가 헤더 이름 3')).not.toBeInTheDocument();

    // 손댄 행은 새 행이라 값이 비면 저장 때 「값 필수」로 잡고 보내지 않는다(지워진 헤더의 가린 값을 보내지 않는다)
    await user.click(saveAuthButton());
    await waitFor(() => expect(screen.getByLabelText('추가 헤더 값 2')).toHaveAccessibleDescription('값을 입력하세요'));
    expect(server.state.puts).toHaveLength(1);

    // 값을 넣으면 그 값으로 보내고, 지워진 X-Gone-A 는 싣지 않는다
    await fill(user, screen.getByLabelText('추가 헤더 값 2'), 'b-typed');
    const second = await saveAuthAndGetPut(user, server, 1);
    expect(extraHeadersOf(second)).toEqual({ 'extraHeader:X-Key-Id': '****k001', 'extraHeader:X-Gone-B': 'b-typed' });
  });

  it('이름 공백만 바꾸고 값을 비운 저장 행은 재조회의 새 가린 값을 보낸다(옛 가린 값을 보내 400 이 나지 않게)', async () => {
    const { server, user, stored } = await openStoredAuthEdit(storedApiKeyWith('X-Old', '****abcd', { 'extraHeader:X-Key-Id': '****k001' }));
    // 이름 뒤에 공백만 붙여 손댄다 — 같은 헤더라 값을 비우면 저장된 값을 유지하려고 가린 값을 보낸다
    await fill(user, screen.getByLabelText('추가 헤더 이름 1'), 'X-Key-Id ');

    // 그사이 다른 관리자가 X-Key-Id 값을 바꿔 저장해 가린 값이 ****k002 가 됐다
    await saveInfoAndRefetch(user, server, {
      ...stored,
      name: RENAMED,
      maskedAuthConfig: { placement: 'header', headerName: 'X-Old', apiKey: '****abcd', 'extraHeader:X-Key-Id': '****k002' },
    });
    await waitFor(() => expect(nameField()).toHaveValue(RENAMED));

    const second = await saveAuthAndGetPut(user, server, 1);
    // 옛 가린 값(****k001)이 아니라 새 기준의 가린 값을 보낸다
    expect((second.authConfig as Record<string, string>)['extraHeader:X-Key-Id']).toBe('****k002');
  });

  /** API_KEY 편집에서 헤더 이름을 고친 뒤, 다른 관리자가 BASIC 으로 바꾼 연결로 재조회되게 한다 */
  async function editHeaderThenRefetchAsBasic() {
    const view = await openStoredAuthEdit();
    await fill(view.user, headerNameField(), 'X-New');
    await saveInfoAndRefetch(view.user, view.server, createBasicApiConnection({ id: 1, name: RENAMED }));
    return view;
  }

  it('재조회로 인증 방식이 바뀌면 고친 딸린 칸도 새 값으로 바꾸고 알리며, 저장 payload 에 옛 방식 칸이 없다', async () => {
    const { server, user } = await editHeaderThenRefetchAsBasic();

    expect(await screen.findByText('다른 곳에서 인증 방식이 바뀌어(Basic Auth), 고친 인증 칸을 새 값으로 바꿨습니다.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText(/아이디/)).toHaveValue('svc-user'));

    const second = await saveAuthAndGetPut(user, server, 1);
    // 숨은 헤더 이름(X-New)이 남지 않고 새 기준의 BASIC 값만 보낸다(비밀번호는 비웠으니 가린 값으로 유지)
    expect(second).toEqual({
      authType: 'BASIC',
      authConfig: { authType: 'BASIC', username: 'svc-user', password: '****' },
      // 편집 기준 시각(WD-1446) — 저장은 늘 expectedUpdatedAt 을 함께 보낸다
      expectedUpdatedAt: '2024-01-01T00:00:00Z',
    });
  });

  it('재조회로 인증 방식이 바뀐 뒤 숨은 칸이 dirty 로 남지 않아, 나가도 미저장 경고가 뜨지 않는다', async () => {
    await editHeaderThenRefetchAsBasic();
    await waitFor(() => expect(screen.getByLabelText(/아이디/)).toHaveValue('svc-user'));

    expectLeaveNotBlocked();
  });
});

describe('API 연결 상세 — 재조회 병합 후속 (WD-796·WD-804)', () => {
  const RENAMED = '이름만 바뀐 연결';
  const MAIN_AUTH = { placement: 'header', headerName: 'X-Old', apiKey: '****abcd' };
  const withExtra = (extra: Record<string, string> = {}) => createApiConnection({ id: 1, maskedAuthConfig: { ...MAIN_AUTH, ...extra } });
  /** X-Id 를 지운 사용자에게 x-id 로 바뀌었다고 알리는 토스트 문구 전체(WD-804 반려) */
  const RENAME_NOTICE_X_ID = '지운 헤더 X-Id 이(가) 다른 곳에서 x-id(으)로 바뀌었습니다. 지운 대로 두며, 저장하면 서버에서도 지워집니다.';
  /** 「지운 헤더 … 바뀌었습니다」 안내가 뜨지 않았음을 확인한다 — 토스트는 병합 뒤 조금 늦게 그려질 수 있어 잠깐 기다린 뒤 센다 */
  async function expectNoRenameNotice() {
    await settle();
    expect(screen.queryAllByText(/지운 헤더 .* 바뀌었습니다/)).toHaveLength(0);
  }
  /** 저장 행 X-A·X-Id 로 인증 편집을 열고 X-Id 행(2번)을 지운다 — WD-804 반려 시험의 공통 준비 */
  async function openAuthEditAndDeleteXId() {
    const view = await openStoredAuthEdit(withExtra({ 'extraHeader:X-A': '****a001', 'extraHeader:X-Id': '****i001' }));
    expect(screen.getByLabelText('추가 헤더 이름 2')).toHaveValue('X-Id');
    await view.user.click(screen.getByRole('button', { name: '추가 헤더 2 삭제' }));
    expect(screen.queryByLabelText('추가 헤더 이름 2')).not.toBeInTheDocument();
    return view;
  }

  it('재조회로 인증 방식이 API Key 로 바뀌면 안내가 「바뀌어(API Key)」로 뜨고 「API Key으로」가 없다 (WD-796)', async () => {
    // BASIC 편집에서 아이디를 고친 뒤, 다른 관리자가 API_KEY 로 바꾼 연결로 재조회된다
    const { server, user } = await openStoredAuthEdit(createBasicApiConnection({ id: 1 }));
    await fill(user, screen.getByLabelText(/아이디/), 'other-user');
    await saveInfoAndRefetch(user, server, { ...withExtra(), name: RENAMED });

    expect(await screen.findByText('다른 곳에서 인증 방식이 바뀌어(API Key), 고친 인증 칸을 새 값으로 바꿨습니다.')).toBeInTheDocument();
    expect(screen.queryByText(/API Key으로/)).not.toBeInTheDocument();
    // 딸린 칸은 새 방식의 기준 값이다
    await waitFor(() => expect(headerNameField()).toHaveValue('X-Old'));
  });

  it('고친 추가 헤더 덩어리에서 다른 곳이 더한 헤더는 목록에 들어가고 알리며, 저장 payload 에 남는다 (WD-796)', async () => {
    const { server, user, stored } = await openStoredAuthEdit(withExtra({ 'extraHeader:X-A': '****a001' }));
    expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue('X-A');
    // X-A 값을 고쳐 덩어리를 「고침」으로 만든다
    await fill(user, screen.getByLabelText('추가 헤더 값 1'), 'a-typed');

    // 그사이 다른 관리자가 X-B 를 더했다
    await saveInfoAndRefetch(user, server, {
      ...stored,
      name: RENAMED,
      maskedAuthConfig: { ...MAIN_AUTH, 'extraHeader:X-A': '****a001', 'extraHeader:X-B': '****bbbb' },
    });

    expect(await screen.findByText('다른 곳에서 추가 헤더(X-B)가 더해져 목록에 넣었습니다.')).toBeInTheDocument();
    // 고친 X-A 는 그대로, 더한 X-B 는 새 기준 순서대로 X-A 뒤에 저장값 유지 행으로 들어간다
    expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue('X-A');
    expect(screen.getByLabelText('추가 헤더 값 1')).toHaveValue('a-typed');
    expect(screen.getByLabelText('추가 헤더 이름 2')).toHaveValue('X-B');
    expect(screen.getByLabelText('추가 헤더 값 2')).toHaveAttribute('placeholder', '저장된 값 유지 (****bbbb)');

    // 인증 저장 — X-B 는 가린 값(유지 의미)으로 실려 다른 곳에서 더한 헤더를 지우지 않는다
    const second = await saveAuthAndGetPut(user, server, 1);
    expect(extraHeadersOf(second)).toEqual({ 'extraHeader:X-A': 'a-typed', 'extraHeader:X-B': '****bbbb' });
  });

  it('다른 곳에서 이름을 바꾼 추가 헤더(X-Id → x-id)는 지워짐·더해짐을 함께 알리고, 새 이름 행이 남는다 (WD-796)', async () => {
    const { server, user, stored } = await openStoredAuthEdit(withExtra({ 'extraHeader:X-A': '****a001', 'extraHeader:X-Id': '****i001' }));
    expect(screen.getByLabelText('추가 헤더 이름 2')).toHaveValue('X-Id');
    // X-A 만 고친다 — X-Id 행은 손대지 않는다
    await fill(user, screen.getByLabelText('추가 헤더 값 1'), 'a-typed');

    // 그사이 다른 관리자가 X-Id 를 x-id 로 바꿔 저장했다(서버 키가 바뀐다)
    await saveInfoAndRefetch(user, server, {
      ...stored,
      name: RENAMED,
      maskedAuthConfig: { ...MAIN_AUTH, 'extraHeader:X-A': '****a001', 'extraHeader:x-id': '****i002' },
    });

    expect(await screen.findByText('다른 곳에서 추가 헤더(X-Id)가 지워져 목록을 맞췄습니다.')).toBeInTheDocument();
    expect(await screen.findByText('다른 곳에서 추가 헤더(x-id)가 더해져 목록에 넣었습니다.')).toBeInTheDocument();
    // 사용자가 지운 헤더가 아니므로 「지운 헤더 … 바뀌었습니다」 안내는 없다(WD-804 반려)
    await expectNoRenameNotice();
    // 손대지 않은 옛 이름 행은 빠지고 새 이름 행이 남는다
    expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue('X-A');
    expect(screen.getByLabelText('추가 헤더 이름 2')).toHaveValue('x-id');
    expect(screen.queryByLabelText('추가 헤더 이름 3')).not.toBeInTheDocument();

    // 저장 payload 에 옛 이름(X-Id)은 없고 새 이름이 새 가린 값으로 실린다
    const second = await saveAuthAndGetPut(user, server, 1);
    expect(extraHeadersOf(second)).toEqual({ 'extraHeader:X-A': 'a-typed', 'extraHeader:x-id': '****i002' });
  });

  it('사용자가 같은 이름의 새 행을 써 둔 채 그 헤더가 더해지면 행이 둘이 되어 저장이 중복 오류로 막힌다 (WD-796)', async () => {
    const { server, user, stored } = await openStoredAuthEdit(withExtra({ 'extraHeader:X-A': '****a001' }));
    // 사용자가 X-B 새 행을 써 둔다(저장 전)
    await user.click(screen.getByRole('button', { name: '헤더 추가' }));
    await fill(user, screen.getByLabelText('추가 헤더 이름 2'), 'X-B');
    await fill(user, screen.getByLabelText('추가 헤더 값 2'), 'b-typed');

    // 그사이 다른 관리자가 같은 이름 X-B 를 더했다
    await saveInfoAndRefetch(user, server, {
      ...stored,
      name: RENAMED,
      maskedAuthConfig: { ...MAIN_AUTH, 'extraHeader:X-A': '****a001', 'extraHeader:X-B': '****bbbb' },
    });

    expect(await screen.findByText('다른 곳에서 추가 헤더(X-B)가 더해져 목록에 넣었습니다.')).toBeInTheDocument();
    // 사용자 새 행과 합치지 않아 X-B 가 두 행이다
    expect(screen.getByLabelText('추가 헤더 이름 2')).toHaveValue('X-B');
    expect(screen.getByLabelText('추가 헤더 값 2')).toHaveValue('b-typed');
    expect(screen.getByLabelText('추가 헤더 이름 3')).toHaveValue('X-B');

    // 저장하면 뒤 행에 중복 오류가 붙고 인증 PUT 은 나가지 않는다 — 사용자가 어느 값을 남길지 고른다
    await user.click(saveAuthButton());
    await waitFor(() => expect(screen.getByLabelText('추가 헤더 이름 3')).toHaveAccessibleDescription('이름이 겹칩니다'));
    await settle();
    expect(server.state.puts).toHaveLength(1);
  });

  it('다른 곳이 더한 헤더는 새 기준 순서 자리에 들어가, 고친 행을 되돌리면 나가도 미저장 경고가 뜨지 않는다 (WD-796)', async () => {
    const { server, user, stored } = await openStoredAuthEdit(withExtra({ 'extraHeader:X-A': '****a001' }));
    expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue('X-A');
    // X-A 값을 고쳐 덩어리를 「고침」으로 만든다
    await fill(user, screen.getByLabelText('추가 헤더 값 1'), 'a-typed');

    // 그사이 다른 관리자가 X-0 을 더했다 — 응답 키 순서에서 X-0 이 X-A 앞이다
    await saveInfoAndRefetch(user, server, {
      ...stored,
      name: RENAMED,
      maskedAuthConfig: { ...MAIN_AUTH, 'extraHeader:X-0': '****0000', 'extraHeader:X-A': '****a001' },
    });
    expect(await screen.findByText('다른 곳에서 추가 헤더(X-0)가 더해져 목록에 넣었습니다.')).toBeInTheDocument();

    // 끝이 아니라 새 기준 순서 자리(X-A 앞)에 들어간다
    expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue('X-0');
    expect(screen.getByLabelText('추가 헤더 값 1')).toHaveAttribute('placeholder', '저장된 값 유지 (****0000)');
    expect(screen.getByLabelText('추가 헤더 이름 2')).toHaveValue('X-A');
    expect(screen.getByLabelText('추가 헤더 값 2')).toHaveValue('a-typed');

    // X-A 값을 비워 원래대로 되돌리면 새 기준과 순서까지 같아져, 나가도 미저장 경고가 뜨지 않는다
    await fill(user, screen.getByLabelText('추가 헤더 값 2'), '');
    expectLeaveNotBlocked();
  });

  it('사용자가 덩어리에서 지운 저장 헤더는 재조회로 되살아나지 않는다 (WD-796)', async () => {
    const { server, user, stored } = await openStoredAuthEdit(withExtra({ 'extraHeader:X-A': '****a001', 'extraHeader:X-Del': '****d001' }));
    expect(screen.getByLabelText('추가 헤더 이름 2')).toHaveValue('X-Del');
    // 사용자가 저장 헤더 X-Del 행을 지운다
    await user.click(screen.getByRole('button', { name: '추가 헤더 2 삭제' }));
    expect(screen.queryByLabelText('추가 헤더 이름 2')).not.toBeInTheDocument();

    // 재조회 응답에는 X-Del 이 (값이 바뀐 채) 여전히 있다 — 이전 기준에도 있던 헤더라 「더해진」 것이 아니다
    await saveInfoAndRefetch(user, server, {
      ...stored,
      name: RENAMED,
      maskedAuthConfig: { ...MAIN_AUTH, 'extraHeader:X-A': '****a001', 'extraHeader:X-Del': '****d002' },
    });
    await waitFor(() => expect(nameField()).toHaveValue(RENAMED));

    // 지운 행은 돌아오지 않고, 더해졌다는 안내도 없다
    expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue('X-A');
    expect(screen.queryByLabelText('추가 헤더 이름 2')).not.toBeInTheDocument();
    expect(screen.queryByText(/가 더해져 목록에 넣었습니다/)).not.toBeInTheDocument();
    // 같은 이름으로 돌아왔으니 이름 변경 안내도 없다(WD-804 반려)
    await expectNoRenameNotice();

    // 저장 payload 에도 X-Del 이 없다
    const second = await saveAuthAndGetPut(user, server, 1);
    expect(extraHeadersOf(second)).toEqual({ 'extraHeader:X-A': '****a001' });
  });

  it('재조회가 더한 헤더로 보낼 행이 11개가 되면 저장 전에 11번째 행에 상한 오류가 보이고 인증 PUT 은 나가지 않는다 (WD-804)', async () => {
    // 저장 헤더 X-1..X-9 (9개)
    const nine: Record<string, string> = {};
    for (let i = 1; i <= 9; i++) nine[`extraHeader:X-${i}`] = `****000${i}`;
    const { server, user, stored } = await openStoredAuthEdit(withExtra(nine));
    // 사용자가 10번째 새 행을 채운다(덩어리를 「고침」으로 만들어 재조회 때 병합 경로를 타게 한다)
    await user.click(screen.getByRole('button', { name: '헤더 추가' }));
    await fill(user, screen.getByLabelText('추가 헤더 이름 10'), 'X-User');
    await fill(user, screen.getByLabelText('추가 헤더 값 10'), 'u-typed');

    // 그사이 다른 관리자가 X-New 를 더했다 — 병합 결과가 11행이 된다
    await saveInfoAndRefetch(user, server, {
      ...stored,
      name: RENAMED,
      maskedAuthConfig: { ...MAIN_AUTH, ...nine, 'extraHeader:X-New': '****nnnn' },
    });
    expect(await screen.findByText('다른 곳에서 추가 헤더(X-New)가 더해져 목록에 넣었습니다.')).toBeInTheDocument();
    expect(screen.getByLabelText('추가 헤더 이름 11')).toHaveValue('X-New');

    // 저장을 누르면 요청 전에 11번째 행에 상한 오류가 붙고 인증 PUT 은 나가지 않는다
    await user.click(saveAuthButton());
    await waitFor(() => expect(screen.getByLabelText('추가 헤더 이름 11')).toHaveAccessibleDescription('추가 헤더는 최대 10개까지 넣을 수 있습니다'));
    expect(screen.getByLabelText('추가 헤더 이름 10')).not.toHaveAccessibleDescription(/최대 10개/);
    await settle();
    expect(server.state.puts).toHaveLength(1);

    // 넘친 행이 아닌 다른 행(X-1)을 지워 10개로 맞추면 넘친 행(이제 10번째)의 상한 오류도 사라진다 — 낡은 오류가 남지 않는다(WD-804 리뷰)
    await user.click(screen.getByRole('button', { name: '추가 헤더 1 삭제' }));
    expect(screen.getByLabelText('추가 헤더 이름 10')).toHaveValue('X-New');
    expect(screen.getByLabelText('추가 헤더 이름 10')).not.toHaveAccessibleDescription(/최대 10개/);
    expect(screen.queryByText('추가 헤더는 최대 10개까지 넣을 수 있습니다')).not.toBeInTheDocument();
    // 10행이면 「헤더 추가」는 꺼져 있다
    expect(screen.getByRole('button', { name: '헤더 추가' })).toBeDisabled();
  });

  it('사용자가 지운 X-Id 가 다른 곳에서 x-id 로 이름만 바뀌어 와도 되살아나지 않고, 이름이 바뀌었다는 안내가 한 번 뜬다 (WD-804 반려)', async () => {
    const { server, user, stored } = await openAuthEditAndDeleteXId();

    // 재조회 응답에는 같은 헤더가 대소문자만 바뀐 x-id 로 있다 — 같은 HTTP 헤더라 「더해진」 것이 아니다
    await saveInfoAndRefetch(user, server, {
      ...stored,
      name: RENAMED,
      maskedAuthConfig: { ...MAIN_AUTH, 'extraHeader:X-A': '****a001', 'extraHeader:x-id': '****i001' },
    });
    await waitFor(() => expect(nameField()).toHaveValue(RENAMED));

    expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue('X-A');
    expect(screen.queryByLabelText('추가 헤더 이름 2')).not.toBeInTheDocument();
    expect(screen.queryByText(/가 더해져 목록에 넣었습니다/)).not.toBeInTheDocument();
    // 되살리지는 않지만, 지운 헤더가 다른 곳에서 이름이 바뀌었음을 한 번 알린다
    await waitFor(() => expect(screen.getAllByText(RENAME_NOTICE_X_ID, { exact: true })).toHaveLength(1));

    const second = await saveAuthAndGetPut(user, server, 1);
    expect(extraHeadersOf(second)).toEqual({ 'extraHeader:X-A': '****a001' });
  });

  it('지운 X-Id 자리에 같은 이름의 새 행을 써 두면 x-id 로 바뀌어 와도 「서버에서도 지워집니다」 안내를 띄우지 않는다 (WD-804 반려)', async () => {
    const { server, user, stored } = await openAuthEditAndDeleteXId();
    // 같은 이름 X-Id 를 값과 함께 새 행으로 다시 넣는다 — 저장하면 이 행이 나간다
    await user.click(screen.getByRole('button', { name: '헤더 추가' }));
    await fill(user, screen.getByLabelText('추가 헤더 이름 2'), 'X-Id');
    await fill(user, screen.getByLabelText('추가 헤더 값 2'), 'typed-new');

    await saveInfoAndRefetch(user, server, {
      ...stored,
      name: RENAMED,
      maskedAuthConfig: { ...MAIN_AUTH, 'extraHeader:X-A': '****a001', 'extraHeader:x-id': '****i001' },
    });
    await waitFor(() => expect(nameField()).toHaveValue(RENAMED));

    // 사용자의 새 행이 그대로 남고, 서버에서 지워진다는 거짓 안내는 없다
    expect(screen.getByLabelText('추가 헤더 이름 2')).toHaveValue('X-Id');
    expect(screen.getByLabelText('추가 헤더 값 2')).toHaveValue('typed-new');
    expect(screen.queryByLabelText('추가 헤더 이름 3')).not.toBeInTheDocument();
    await expectNoRenameNotice();
  });

  it('지운 X-Id 자리에 다른 저장 행(X-A)의 이름을 X-Id 로 고쳐 두면 x-id 로 바뀌어 와도 이름 변경 안내를 띄우지 않는다 (WD-804 반려)', async () => {
    const { server, user, stored } = await openStoredAuthEdit(withExtra({ 'extraHeader:X-A': '****a001', 'extraHeader:X-Id': '****i001' }));
    // X-Id 행을 지우고, 저장 행 X-A 의 이름을 X-Id 로 고친다 — 저장하면 이 행이 X-Id 로 나간다
    await user.click(screen.getByRole('button', { name: '추가 헤더 2 삭제' }));
    expect(screen.queryByLabelText('추가 헤더 이름 2')).not.toBeInTheDocument();
    await fill(user, screen.getByLabelText('추가 헤더 이름 1'), 'X-Id');
    await fill(user, screen.getByLabelText('추가 헤더 값 1'), 'typed-new');

    // 그사이 다른 관리자가 X-Id 를 x-id 로 바꿨다
    await saveInfoAndRefetch(user, server, {
      ...stored,
      name: RENAMED,
      maskedAuthConfig: { ...MAIN_AUTH, 'extraHeader:X-A': '****a001', 'extraHeader:x-id': '****i001' },
    });
    await waitFor(() => expect(nameField()).toHaveValue(RENAMED));

    // 결정적 신호: 사용자가 고친 행이 그대로 남아 있다(병합이 끝났다)
    expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue('X-Id');
    expect(screen.getByLabelText('추가 헤더 값 1')).toHaveValue('typed-new');
    await expectNoRenameNotice();
  });

  it('지운 X-Id 가 있는 채 재조회가 X-Id 와 x-id 를 함께 돌려주면 이름 변경이 아니라 x-id 가 더해진 것이라 목록에 넣고 알리며, 저장 payload 에 x-id 가 남는다 (WD-804 반려)', async () => {
    const { server, user, stored } = await openAuthEditAndDeleteXId();

    // 다른 관리자가 X-Id 는 그대로 두고 x-id 를 더했다 — 사용자가 지운 X-Id 는 지운 대로 두되, 더해진 x-id 는 말없이 지워지면 안 된다
    await saveInfoAndRefetch(user, server, {
      ...stored,
      name: RENAMED,
      maskedAuthConfig: { ...MAIN_AUTH, 'extraHeader:X-A': '****a001', 'extraHeader:X-Id': '****i002', 'extraHeader:x-id': '****i003' },
    });
    await waitFor(() => expect(nameField()).toHaveValue(RENAMED));

    // 더해진 x-id 는 새 기준 순서대로 X-A 뒤(2번)에 저장값 유지 행으로 들어가고, 지운 X-Id 는 돌아오지 않는다
    expect(await screen.findByText('다른 곳에서 추가 헤더(x-id)가 더해져 목록에 넣었습니다.')).toBeInTheDocument();
    expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue('X-A');
    expect(screen.getByLabelText('추가 헤더 이름 2')).toHaveValue('x-id');
    expect(screen.getByLabelText('추가 헤더 값 2')).toHaveAttribute('placeholder', '저장된 값 유지 (****i003)');
    expect(screen.queryByLabelText('추가 헤더 이름 3')).not.toBeInTheDocument();
    // 이름이 바뀐 게 아니므로 이름 변경 안내는 없다
    await expectNoRenameNotice();

    // 인증 저장 — x-id 는 가린 값(유지 의미)으로 실리고, 사용자가 지운 X-Id 는 실리지 않는다
    const second = await saveAuthAndGetPut(user, server, 1);
    const headers = extraHeadersOf(second);
    expect(headers).toEqual({ 'extraHeader:X-A': '****a001', 'extraHeader:x-id': '****i003' });
    expect(headers).not.toHaveProperty('extraHeader:X-Id');
  });

  it('지운 X-Id 가 X-ID 로 바뀌고 x-id 가 더해져 대소문자 변형이 둘이면 모두 더해진 것이라 목록에 넣고, 저장은 이름 겹침으로 막히며 하나를 지우면 나머지가 저장된다 (WD-804 반려)', async () => {
    const { server, user, stored } = await openAuthEditAndDeleteXId();

    // 다른 관리자가 X-Id 를 X-ID 로 바꾸고 x-id 를 더했다 — 어느 쪽이 옛 헤더의 새 이름인지 알 수 없으니 둘 다 보여 준다(말없이 지우지 않는다)
    await saveInfoAndRefetch(user, server, {
      ...stored,
      name: RENAMED,
      maskedAuthConfig: { ...MAIN_AUTH, 'extraHeader:X-A': '****a001', 'extraHeader:X-ID': '****i002', 'extraHeader:x-id': '****i003' },
    });
    await waitFor(() => expect(nameField()).toHaveValue(RENAMED));

    expect(screen.getByLabelText('추가 헤더 이름 1')).toHaveValue('X-A');
    expect(screen.getByLabelText('추가 헤더 이름 2')).toHaveValue('X-ID');
    expect(screen.getByLabelText('추가 헤더 이름 3')).toHaveValue('x-id');
    expect(await screen.findByText(/가 더해져 목록에 넣었습니다/)).toBeInTheDocument();
    await expectNoRenameNotice();

    // 대소문자만 다른 두 헤더는 함께 저장할 수 없다 — 말없이 하나를 버리지 않고 「이름이 겹칩니다」로 저장을 막는다
    const putsBefore = server.state.puts.length;
    await user.click(saveAuthButton());
    expect((await screen.findAllByText('이름이 겹칩니다')).length).toBeGreaterThan(0);
    expect(server.state.puts.length).toBe(putsBefore);

    // 사용자가 X-ID 를 지우면 x-id 가 남아 저장된다 — 다른 곳에서 더한 헤더가 사용자 모르게 사라지지 않는다
    await user.click(screen.getByRole('button', { name: '추가 헤더 2 삭제' }));
    const second = await saveAuthAndGetPut(user, server, putsBefore);
    expect(extraHeadersOf(second)).toEqual({ 'extraHeader:X-A': '****a001', 'extraHeader:x-id': '****i003' });
  });

  it('지운 X-Id 자리에 x-id 새 행을 써 두면 재조회가 X-Id 와 x-id 를 함께 돌려줘도 사용자의 행 하나만 남고 중복 오류 없이 저장된다 (WD-804 반려)', async () => {
    const { server, user, stored } = await openAuthEditAndDeleteXId();
    await user.click(screen.getByRole('button', { name: '헤더 추가' }));
    await fill(user, screen.getByLabelText('추가 헤더 이름 2'), 'x-id');
    await fill(user, screen.getByLabelText('추가 헤더 값 2'), 'typed-new');

    await saveInfoAndRefetch(user, server, {
      ...stored,
      name: RENAMED,
      maskedAuthConfig: { ...MAIN_AUTH, 'extraHeader:X-A': '****a001', 'extraHeader:X-Id': '****i002', 'extraHeader:x-id': '****i003' },
    });
    await waitFor(() => expect(nameField()).toHaveValue(RENAMED));

    // 사용자의 행만 남는다 — 같은 이름(대소문자 무시)의 저장 행을 더 끼우면 중복 검증이 저장을 막는다
    expect(screen.getByLabelText('추가 헤더 이름 2')).toHaveValue('x-id');
    expect(screen.getByLabelText('추가 헤더 값 2')).toHaveValue('typed-new');
    expect(screen.queryByLabelText('추가 헤더 이름 3')).not.toBeInTheDocument();

    const second = await saveAuthAndGetPut(user, server, 1);
    const headers = extraHeadersOf(second);
    expect(headers).toEqual({ 'extraHeader:X-A': '****a001', 'extraHeader:x-id': 'typed-new' });
    expect(headers).not.toHaveProperty('extraHeader:X-Id');
  });

  it('지운 X-Id 가 x-id 로 바뀌고 X-New 가 더해진 재조회는 「더해져」 안내와 이름 변경 안내를 함께 보인다 (WD-804 반려)', async () => {
    const { server, user, stored } = await openAuthEditAndDeleteXId();

    await saveInfoAndRefetch(user, server, {
      ...stored,
      name: RENAMED,
      maskedAuthConfig: { ...MAIN_AUTH, 'extraHeader:X-A': '****a001', 'extraHeader:x-id': '****i001', 'extraHeader:X-New': '****n001' },
    });
    await waitFor(() => expect(nameField()).toHaveValue(RENAMED));

    expect(await screen.findByText('다른 곳에서 추가 헤더(X-New)가 더해져 목록에 넣었습니다.')).toBeInTheDocument();
    expect(await screen.findByText(RENAME_NOTICE_X_ID, { exact: true })).toBeInTheDocument();
    expect(screen.getByLabelText('추가 헤더 이름 2')).toHaveValue('X-New');
    expect(screen.queryByLabelText('추가 헤더 이름 3')).not.toBeInTheDocument();
  });

  it('연속 재조회가 서로 다른 헤더를 더하면 두 안내가 모두 보인다 — 같은 토스트 id 로 덮어쓰지 않는다 (WD-804)', async () => {
    // 토스트 자동 닫힘(sonner 기본 4초)을 멈춘다 — sonner 는 문서가 숨겨져 있으면 닫힘 타이머를 돌리지 않는다(WD-804 리뷰)
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    try {
      const { server, user, stored } = await openStoredAuthEdit(withExtra({ 'extraHeader:X-A': '****a001' }));
      // X-A 값을 고쳐 덩어리를 「고침」으로 만든다
      await fill(user, screen.getByLabelText('추가 헤더 값 1'), 'a-typed');

      // 첫 재조회: 다른 곳이 X-B 를 더했다
      await saveInfoAndRefetch(user, server, {
        ...stored,
        name: RENAMED,
        maskedAuthConfig: { ...MAIN_AUTH, 'extraHeader:X-A': '****a001', 'extraHeader:X-B': '****bbbb' },
      });
      expect(await screen.findByText('다른 곳에서 추가 헤더(X-B)가 더해져 목록에 넣었습니다.')).toBeInTheDocument();

      // 첫 안내가 떠 있는 동안 두 번째 재조회: 이번엔 X-C 가 더해졌다 — 첫 저장 토스트도 남아 있어 저장 토스트는 둘이다
      await saveInfoAndRefetch(
        user,
        server,
        {
          ...stored,
          name: `${RENAMED} 2`,
          maskedAuthConfig: {
            ...MAIN_AUTH,
            'extraHeader:X-A': '****a001',
            'extraHeader:X-B': '****bbbb',
            'extraHeader:X-C': '****cccc',
          },
        },
        2,
      );
      expect(await screen.findByText('다른 곳에서 추가 헤더(X-C)가 더해져 목록에 넣었습니다.')).toBeInTheDocument();
      // 첫 안내가 두 번째로 덮어써지지 않고 함께 남는다
      expect(screen.getByText('다른 곳에서 추가 헤더(X-B)가 더해져 목록에 넣었습니다.')).toBeInTheDocument();
    } finally {
      // 다른 시험에 영향이 없도록 문서 숨김 표시를 되돌린다
      delete (document as unknown as { hidden?: boolean }).hidden;
    }
  });
});

describe('API 연결 상세 — 저장 중 상태·저장 전에 떠난 재조회', () => {
  it('「인증 저장」 진행 중에는 「취소」가 잠겨(aria-disabled) 편집이 그대로 열려 있다 (WD-1048)', async () => {
    const gate = createGate();
    const { user } = renderDetail([
      http.put(PATH, async () => {
        await gate.promise;
        return HttpResponse.json({ id: 1, name: '공공 데이터 API', authType: 'BEARER' });
      }),
    ]);
    await openAuthEdit(user);
    await chooseOption(user, screen.getByLabelText('인증 유형'), 'Bearer Token');
    await fill(user, newTokenField(), 'my-bearer-token-xyz');

    await user.click(saveAuthButton());
    const cancel = await screen.findByRole('button', { name: '취소' });
    await waitFor(() => expect(cancel).toHaveAttribute('aria-disabled', 'true'));
    // aria-disabled 버튼이라 눌러도 핸들러가 막아야 한다
    await user.click(cancel);
    expect(screen.getByRole('button', { name: '저장 중...' })).toBeInTheDocument();
    expect(newTokenField()).toHaveValue('my-bearer-token-xyz');
    // 기본 정보 「저장」도 함께 잠기지만 「저장 중...」 문구는 누른 쪽에만 보인다
    expect(screen.getByRole('button', { name: '저장' })).toHaveAttribute('aria-disabled', 'true');
    gate.release();
    await waitFor(() => expect(screen.getByRole('button', { name: '인증 정보 변경' })).toBeInTheDocument());
  });

  it('저장 전에 떠난 재조회가 저장 뒤 옛 이름으로 도착해도 저장한 이름이 남고 미저장 경고가 없다 (WD-1173)', async () => {
    const stored = createApiConnection({ id: 1, name: '옛 이름' });
    const server = connectionServer(stored);
    const { user } = renderDetail(server.handlers);
    await waitFor(() => expect(nameField()).toHaveValue('옛 이름'));

    // 「지금 확인」의 무효화가 띄운 상세 GET 한 건을 저장이 끝날 때까지 붙잡는다. 확인 시각이 달라야 연결 참조가 바뀌어 칸별 병합이 돈다
    // (붙잡힌 요청은 풀릴 때 옛 값을 돌려주려고 응답 본문을 미리 고정해 둔다 — 저장 뒤 재조회는 붙잡지 않는다)
    const stale = { ...stored, lastCheckedAt: '2026-11-26T12:00:00Z' };
    const release = server.holdNext(stale);
    await user.click(screen.getByRole('button', { name: '지금 확인' }));
    await waitFor(() => expect(server.state.gets).toBeGreaterThan(1));

    // 저장 뒤 무효화 재조회는 새 이름을 받는다 — 이미 떠난 옛 GET 만 붙잡혀 있다
    server.state.conn = { ...stored, name: '새 이름' };
    await fill(user, nameField(), '새 이름');
    await user.click(saveInfoButton());
    await expectSavedToasts(1);

    // 저장 전에 떠난 재조회가 이제 옛 이름으로 도착한다
    const servedBefore = server.state.served;
    release();
    await waitFor(() => expect(server.state.served).toBeGreaterThan(servedBefore));

    // 「바뀌지 않음」은 한 번 보고 끝낼 수 없다 — 병합 효과가 늦게 돌아도 잡도록 거듭 본다
    for (let i = 0; i < 5; i += 1) {
      expect(nameField()).toHaveValue('새 이름');
      await settle();
    }
    // 저장한 값이 기준이 돼 미저장 경고 없이 다른 화면으로 이동한다
    expectLeaveNotBlocked();
  });
});


describe('API 연결 상세 저장 — 서버 필드 오류 칸 오류 (WD-1333)', () => {
  const DNS_MESSAGE = '호스트 이름을 찾을 수 없습니다: 33nonexistent.invalid';
  const BAD_URL = 'https://33nonexistent.invalid';
  const KEY_MESSAGE = 'API 키 형식이 올바르지 않습니다.';
  const USERINFO_MESSAGE = 'baseUrl 에 사용자 정보(아이디:비밀번호@)를 넣으려면 인증 방식을 BASIC 으로 고르세요';
  /** 재조회가 돌려줄, 다른 곳에서 바뀐 Base URL (리뷰 후속) */
  const CHANGED_URL = 'https://api.changed.example.com';

  /** 서버 400 본문 — errors 를 주면 칸을 지목한 거절, 없으면 칸 없는 거절(토스트 경로) */
  const rejection = (message: string, errors?: Record<string, string>) => ({ status: 400, error: 'Bad Request', message, ...(errors ? { errors } : {}) });

  /** PUT 이 400 rejection 으로 거절하는 상태 서버로 상세를 올린다 */
  function renderRejecting(body: unknown) {
    const server = connectionServer();
    server.state.putStatus = 400;
    server.state.putBody = body;
    return { server, ...renderDetail(server.handlers) };
  }

  /** 인라인 오류 문구(p#…-error) 중 message 를 가진 것 */
  const inlineErrors = (message: string) => Array.from(document.querySelectorAll('p[id$="-error"]')).filter((p) => p.textContent?.includes(message));
  /** 토스트(sonner) 중 message 를 가진 것 */
  const toastsWith = (message: string) => Array.from(document.querySelectorAll('[data-sonner-toast]')).filter((t) => t.textContent?.includes(message));

  /** 기본 정보 카드의 「저장」을 눌러 Base URL 을 BAD_URL 로 저장한다 */
  async function saveBadBaseUrl(user: View['user']) {
    await waitForDetail();
    await waitFor(() => expect(nameField()).toHaveValue('공공 데이터 API'));
    await fill(user, baseUrlField(), BAD_URL);
    await user.click(saveInfoButton());
  }

  /** 인증 편집을 열고 새 API 키를 입력한 뒤 「인증 저장」을 누른다 (기본 모킹 연결은 API_KEY) */
  async function saveAuthWithKey(user: View['user']) {
    await openAuthEdit(user);
    // 모킹 연결에는 헤더 이름이 없어 클라이언트 검증을 통과하도록 채운다
    await fill(user, headerNameField(), 'X-Api-Key');
    await fill(user, screen.getByLabelText(/키 값/), 'new-secret-key');
    await user.click(saveAuthButton());
  }

  it('기본 정보 저장 400 errors.baseUrl → Base URL 칸 인라인 오류·포커스, 토스트 없음, 고치면 오류 사라짐', async () => {
    const { server, user } = renderRejecting(rejection(DNS_MESSAGE, { baseUrl: DNS_MESSAGE }));
    await saveBadBaseUrl(user);

    await waitFor(() => expect(baseUrlField()).toHaveAttribute('aria-invalid', 'true'));
    expect(baseUrlField()).toHaveFocus();
    expect(baseUrlField()).toHaveValue(BAD_URL);
    expect(inlineErrors(DNS_MESSAGE)).toHaveLength(1);
    expect(toastsWith(DNS_MESSAGE)).toHaveLength(0);
    expect(server.state.puts[0]).toMatchObject({ baseUrl: BAD_URL });

    await fill(user, baseUrlField(), 'https://api.example.org');
    expect(inlineErrors(DNS_MESSAGE)).toHaveLength(0);
    expect(baseUrlField()).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('errors 없는 400 은 토스트, 칸 오류 없음', async () => {
    const { user } = renderRejecting(rejection('그 밖의 잘못된 요청입니다.'));
    await saveBadBaseUrl(user);

    expect(await screen.findByText('그 밖의 잘못된 요청입니다.')).toBeInTheDocument();
    expect(baseUrlField()).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('모르는 칸 오류가 섞이면 토스트로 모두 알린다', async () => {
    const { user } = renderRejecting(rejection('입력값 검증에 실패했습니다.', { baseUrl: DNS_MESSAGE, description: '설명은 500자 이하여야 합니다.' }));
    await saveBadBaseUrl(user);

    expect(await screen.findByText(/\(외 1건\)/)).toBeInTheDocument();
    expect(baseUrlField()).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('이름 칸 400 errors.name → 연결 이름 칸 오류·포커스', async () => {
    const { user } = renderRejecting(rejection('이미 있는 연결 이름입니다.', { name: '이미 있는 연결 이름입니다.' }));
    await saveBadBaseUrl(user);

    await waitFor(() => expect(nameField()).toHaveAttribute('aria-invalid', 'true'));
    expect(nameField()).toHaveFocus();
  });

  // ── 인증 저장 (WD-1333) ──

  it('인증 저장 400 errors.apiKey → 키 값 칸 인라인 오류·포커스, 토스트 없음, 편집 유지', async () => {
    const { user } = renderRejecting(rejection(KEY_MESSAGE, { apiKey: KEY_MESSAGE }));
    await waitForDetail();
    await saveAuthWithKey(user);

    const keyInput = await screen.findByLabelText(/키 값/);
    await waitFor(() => expect(keyInput).toHaveAttribute('aria-invalid', 'true'));
    expect(keyInput).toHaveFocus();
    expect(keyInput).toHaveValue('new-secret-key');
    expect(inlineErrors(KEY_MESSAGE)).toHaveLength(1);
    expect(toastsWith(KEY_MESSAGE)).toHaveLength(0);

    await fill(user, keyInput, 'another-key');
    expect(keyInput).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('인증 저장 400 errors.baseUrl → 기본 정보 Base URL 칸 인라인 오류·포커스, 토스트 없음', async () => {
    const { user } = renderRejecting(rejection(USERINFO_MESSAGE, { baseUrl: USERINFO_MESSAGE }));
    await waitForDetail();
    await saveAuthWithKey(user);

    await waitFor(() => expect(baseUrlField()).toHaveAttribute('aria-invalid', 'true'));
    expect(baseUrlField()).toHaveFocus();
    expect(inlineErrors(USERINFO_MESSAGE)).toHaveLength(1);
    expect(toastsWith(USERINFO_MESSAGE)).toHaveLength(0);
  });

  it('인증 저장 errors 없는 400 은 토스트, 칸 오류 없음', async () => {
    const { user } = renderRejecting(rejection('그 밖의 잘못된 요청입니다.'));
    await waitForDetail();
    await saveAuthWithKey(user);

    expect(await screen.findByText('그 밖의 잘못된 요청입니다.')).toBeInTheDocument();
    expect(screen.getByLabelText(/키 값/)).not.toHaveAttribute('aria-invalid', 'true');
    expect(baseUrlField()).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('인증 저장 400 인증 칸 + baseUrl 함께 → 포커스는 인증 칸, Base URL 칸에도 문구 (WD-1333)', async () => {
    const { user } = renderRejecting(rejection(KEY_MESSAGE, { apiKey: KEY_MESSAGE, baseUrl: USERINFO_MESSAGE }));
    await waitForDetail();
    await saveAuthWithKey(user);

    const keyInput = await screen.findByLabelText(/키 값/);
    await waitFor(() => expect(keyInput).toHaveAttribute('aria-invalid', 'true'));
    expect(keyInput).toHaveFocus();
    expect(baseUrlField()).toHaveAttribute('aria-invalid', 'true');
    expect(inlineErrors(USERINFO_MESSAGE)).toHaveLength(1);
  });

  it('보이지 않는 인증 칸 오류(API_KEY 연결에 token)는 칸 오류 없이 토스트 (WD-1333)', async () => {
    const { user } = renderRejecting(rejection('토큰이 올바르지 않습니다.', { token: '토큰이 올바르지 않습니다.' }));
    await waitForDetail();
    await saveAuthWithKey(user);

    expect(await screen.findByText('토큰이 올바르지 않습니다.')).toBeInTheDocument();
    expect(screen.getByLabelText(/키 값/)).not.toHaveAttribute('aria-invalid', 'true');
    expect(baseUrlField()).not.toHaveAttribute('aria-invalid', 'true');
  });

  /** 인증 저장이 errors.baseUrl 로 거절돼 Base URL 칸에 오류가 달린 상태를 만든다 (리뷰 후속) */
  async function seedAuthSaveBaseUrlError() {
    const seeded = renderRejecting(rejection(USERINFO_MESSAGE, { baseUrl: USERINFO_MESSAGE }));
    await waitForDetail();
    await saveAuthWithKey(seeded.user);
    await waitFor(() => expect(baseUrlField()).toHaveAttribute('aria-invalid', 'true'));
    return seeded;
  }

  it('인증 저장이 단 Base URL 오류는 두 번째 인증 저장이 성공하면 지워진다 (WD-1333)', async () => {
    const { server, user } = await seedAuthSaveBaseUrlError();

    // 원인을 고친 것으로 보고 이제 PUT 이 성공한다
    server.state.putStatus = 200;
    server.state.putBody = null;
    await user.click(saveAuthButton());

    expect(await screen.findByRole('button', { name: '인증 정보 변경' })).toBeInTheDocument();
    expect(baseUrlField()).not.toHaveAttribute('aria-invalid', 'true');
    expect(inlineErrors(USERINFO_MESSAGE)).toHaveLength(0);
  });

  it('인증 저장이 단 Base URL 오류는 인증 편집을 취소하면 지워진다 (WD-1333)', async () => {
    const { user } = await seedAuthSaveBaseUrlError();

    await user.click(screen.getByRole('button', { name: '취소' }));
    expect(await screen.findByRole('button', { name: '인증 정보 변경' })).toBeInTheDocument();
    expect(baseUrlField()).not.toHaveAttribute('aria-invalid', 'true');
    expect(inlineErrors(USERINFO_MESSAGE)).toHaveLength(0);
  });

  // 인증 저장은 baseUrl 을 보내지 않아 서버는 저장된 Base URL 을 거절한 것이다 — 칸에 저장 안 한 다른 값이 있으면
  // 그 값을 틀렸다고 보이지 않도록 칸 오류 대신 토스트로 알린다.
  it('Base URL 칸을 고쳐 두고 인증 저장이 errors.baseUrl 을 받으면 칸 오류 없이 토스트 (WD-1333)', async () => {
    const { user } = renderRejecting(rejection(USERINFO_MESSAGE, { baseUrl: USERINFO_MESSAGE }));
    await waitForDetail();
    await waitFor(() => expect(nameField()).toHaveValue('공공 데이터 API'));
    await fill(user, baseUrlField(), 'https://api.example.org');
    await saveAuthWithKey(user);

    expect(await screen.findByText(USERINFO_MESSAGE)).toBeInTheDocument();
    expect(baseUrlField()).not.toHaveAttribute('aria-invalid', 'true');
    expect(baseUrlField()).toHaveValue('https://api.example.org');
  });

  // 리뷰 후속(PR #1664 지적 2): 이름을 비워 요청을 보내지 않은 저장은 서버 판정을 바꾸지 않으므로 인증 저장이 단 Base URL 오류를 남긴다.
  it('인증 저장이 단 Base URL 오류는 클라이언트 검증으로 막힌 기본 정보 저장에선 남는다 (WD-1333 리뷰 후속)', async () => {
    const { server, user } = await seedAuthSaveBaseUrlError();
    expect(server.state.puts).toHaveLength(1);

    // 이름을 비우고 기본 정보 저장 → 클라이언트 검증에 막혀 PUT 을 보내지 않는다
    await fill(user, nameField(), '');
    await user.click(saveInfoButton());

    await waitFor(() => expect(nameField()).toHaveAttribute('aria-invalid', 'true'));
    expect(nameField()).toHaveFocus();
    // 서버가 실제로 거절한 Base URL 오류는 그대로 남는다
    expect(baseUrlField()).toHaveAttribute('aria-invalid', 'true');
    expect(inlineErrors(USERINFO_MESSAGE)).toHaveLength(1);
    expect(server.state.puts).toHaveLength(1);
  });

  // 리뷰 후속(자체 리뷰): 요청이 실패하면(500 등) 서버가 Base URL 을 다시 판정하지 않았을 수 있어 오류를 남긴다.
  it('인증 저장이 단 Base URL 오류는 기본 정보 저장이 500 으로 실패하면 남는다 (WD-1333 리뷰 후속)', async () => {
    const { server, user } = await seedAuthSaveBaseUrlError();

    // 이제 PUT 이 500 으로 실패한다
    server.state.putStatus = 500;
    server.state.putBody = apiConnectionErrorBody(500, '서버 오류');
    await fill(user, nameField(), '이름만 고침');
    await user.click(saveInfoButton());
    await waitFor(() => expect(server.state.puts).toHaveLength(2));

    await waitFor(() => expect(document.querySelectorAll('[data-sonner-toast]').length).toBeGreaterThan(0));
    expect(baseUrlField()).toHaveAttribute('aria-invalid', 'true');
    expect(inlineErrors(USERINFO_MESSAGE)).toHaveLength(1);
  });

  // 리뷰 후속(PR #1664 지적 1): 백그라운드 재조회로 Base URL 칸이 새 서버 값으로 바뀌면 옛 값에 단 거절 문구를 지운다.
  it('인증 저장이 단 Base URL 오류는 재조회로 Base URL 이 바뀌면 지워진다 (WD-1333 리뷰 후속)', async () => {
    const { server, queryClient } = await seedAuthSaveBaseUrlError();

    // 다른 곳에서 Base URL 이 바뀐 연결을 재조회가 받는다 — 재연결 refetch 대신 캐시 무효화로 재조회를 일으킨다
    server.state.conn = { ...defaultConnection(), baseUrl: CHANGED_URL };
    await act(async () => {
      await queryClient.invalidateQueries();
    });

    await waitFor(() => expect(baseUrlField()).toHaveValue(CHANGED_URL));
    expect(baseUrlField()).not.toHaveAttribute('aria-invalid', 'true');
    expect(inlineErrors(USERINFO_MESSAGE)).toHaveLength(0);
  });
});


describe('API 연결 상세 — 동시 수정 충돌 (낙관적 잠금, WD-1446)', () => {
  // 결함: 두 사람(또는 두 탭)이 같은 API 연결을 고쳐 저장하면 나중 저장이 먼저 저장된 변경(Base URL·인증 등)을 경고 없이 되돌렸다.
  // 이제 저장 요청이 편집 기준 시각(expectedUpdatedAt)을 싣고, 서버가 409 EDIT_CONFLICT 로 거부하면 충돌 안내 창이 뜬다.

  /** 서버 기준 시각 — 마이크로초까지 있는 문자열을 그대로 되돌려 보내는지 확인하려고 소수점 6자리를 쓴다 */
  const V1 = '2026-12-11T13:12:07.130653';

  /** 버전을 가진 가짜 서버. PUT 의 기준 시각이 다르면 실제 서버처럼 409 EDIT_CONFLICT, 같거나 없으면 반영하고 버전을 올린다 */
  function versionedServer() {
    let version = V1;
    let seq = 0;
    let baseUrl = 'https://api.example.com';
    let headerName = 'X-Api-Key';
    const puts: Record<string, unknown>[] = [];
    let getStatus: number | null = null;
    let getCount = 0;
    /** 값이 있으면 충돌 409 응답을 이 Promise 가 풀릴 때까지 붙든다(저장 중 입력을 고치는 경우 재현) */
    let holdConflict: Promise<void> | null = null;

    const nextVersion = () => {
      seq += 1;
      return `2026-12-11T13:12:0${8 + seq}.${String(seq).repeat(6)}`;
    };
    const detail = () =>
      createApiConnection({ id: 1, baseUrl, maskedAuthConfig: { placement: 'header', headerName, apiKey: '****abcd' }, updatedAt: version });

    const handlers = [
      http.get(PATH, () => {
        getCount += 1;
        if (getStatus !== null) return HttpResponse.json(apiConnectionErrorBody(getStatus, 'boom'), { status: getStatus });
        return HttpResponse.json(detail());
      }),
      http.put(PATH, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown> & { authConfig?: { headerName?: string }; baseUrl?: string };
        puts.push(body);
        if ('expectedUpdatedAt' in body && body.expectedUpdatedAt !== version) {
          if (holdConflict) await holdConflict;
          return HttpResponse.json(
            { status: 409, code: 'EDIT_CONFLICT', message: '이 API 연결은 편집을 시작한 뒤 다른 곳에서 변경되었습니다. 다시 불러온 뒤 저장하세요.' },
            { status: 409 },
          );
        }
        baseUrl = body.baseUrl ?? baseUrl;
        headerName = body.authConfig?.headerName ?? headerName;
        version = nextVersion();
        return HttpResponse.json(detail());
      }),
    ];
    return {
      puts,
      handlers,
      /** 다른 탭(다른 사람)이 먼저 저장했다 — 서버 Base URL 과 버전이 바뀐다 */
      otherTabSaves: (url: string) => {
        baseUrl = url;
        version = nextVersion();
      },
      /** 상세 GET 이 이 상태 코드로 실패하게 한다(null 이면 정상) */
      setGetStatus: (status: number | null) => {
        getStatus = status;
      },
      getCount: () => getCount,
      holdNextConflict: () => {
        const gate = createGate();
        holdConflict = gate.promise;
        return () => {
          holdConflict = null;
          gate.release();
        };
      },
      version: () => version,
      baseUrl: () => baseUrl,
      headerName: () => headerName,
    };
  }

  const conflictDialog = () => screen.findByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' });
  const conflictGone = () => waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());

  /** 상태 서버로 상세를 올리고 Base URL 이 채워질 때까지 기다린다 */
  async function renderVersioned() {
    const server = versionedServer();
    const view = renderDetail(server.handlers);
    await waitFor(() => expect(baseUrlField()).toHaveValue('https://api.example.com'));
    return { server, ...view };
  }

  /** 인증 편집을 열어 헤더 이름을 바꾼다 */
  async function openAuthAndEdit(user: View['user'], value: string) {
    await openAuthEdit(user);
    await fill(user, headerNameField(), value);
  }

  it('저장 요청에 불러온 기준 시각을 그대로 보낸다', async () => {
    const { server, user } = await renderVersioned();

    await fill(user, baseUrlField(), 'https://api.example.org');
    await user.click(saveInfoButton());
    await waitFor(() => expect(server.puts).toHaveLength(1));
    // 서버가 준 문자열 그대로(마이크로초 포함) — Date 로 바꾸면 잘려서 매번 충돌한다
    expect(server.puts[0].expectedUpdatedAt).toBe(V1);
  });

  it('기본 정보 저장 뒤 인증 저장은 응답 기준으로 이어진다', async () => {
    const { server, user } = await renderVersioned();

    await fill(user, baseUrlField(), 'https://api.example.org');
    await user.click(saveInfoButton());
    await waitFor(() => expect(server.puts).toHaveLength(1));
    const afterFirst = server.version();

    await openAuthAndEdit(user, 'X-Custom-Key');
    await user.click(saveAuthButton());
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expectedUpdatedAt).toBe(afterFirst);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(server.headerName()).toBe('X-Custom-Key');
  });

  it('다른 곳에서 먼저 바뀌면 충돌 창을 띄우고 오류 토스트는 없다', async () => {
    const { server, user } = await renderVersioned();

    await fill(user, baseUrlField(), 'https://mine.example.com');
    server.otherTabSaves('https://other.example.com');
    await user.click(saveInfoButton());

    const dialog = await conflictDialog();
    expect(dialog).toHaveTextContent('API 연결');
    expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(0);
    expect(server.baseUrl()).toBe('https://other.example.com');
  });

  it('「계속 편집」은 입력을 그대로 둔다', async () => {
    const { server, user } = await renderVersioned();

    await fill(user, baseUrlField(), 'https://mine.example.com');
    server.otherTabSaves('https://other.example.com');
    await user.click(saveInfoButton());
    const dialog = await conflictDialog();

    await user.click(within(dialog).getByRole('button', { name: '계속 편집' }));
    await conflictGone();
    expect(baseUrlField()).toHaveValue('https://mine.example.com');
  });

  it('「다시 불러오기」는 서버 값을 보여 주고 그 뒤 저장은 새 기준으로 성공한다', async () => {
    const { server, user } = await renderVersioned();

    await fill(user, baseUrlField(), 'https://mine.example.com');
    server.otherTabSaves('https://other.example.com');
    await user.click(saveInfoButton());
    const dialog = await conflictDialog();

    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await conflictGone();
    await waitFor(() => expect(baseUrlField()).toHaveValue('https://other.example.com'));

    const latest = server.version();
    await fill(user, baseUrlField(), 'https://after-reload.example.com');
    await user.click(saveInfoButton());
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expectedUpdatedAt).toBe(latest);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(server.baseUrl()).toBe('https://after-reload.example.com');
  });

  it('「내 변경으로 덮어쓰기」는 기준 시각 없이 다시 보내 저장한다', async () => {
    const { server, user } = await renderVersioned();

    await fill(user, baseUrlField(), 'https://mine.example.com');
    server.otherTabSaves('https://other.example.com');
    await user.click(saveInfoButton());
    const dialog = await conflictDialog();

    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect('expectedUpdatedAt' in server.puts[1]).toBe(false);
    // 기준 시각만 빠지고 나머지는 첫 저장과 같다
    expect(server.puts[1]).toEqual({ ...server.puts[0], expectedUpdatedAt: undefined });
    await conflictGone();
    expect(server.baseUrl()).toBe('https://mine.example.com');
  });

  it('인증 저장에서도 충돌 창이 뜨고, 다시 불러오기는 인증 칸을 서버 값으로 되돌린다', async () => {
    const { server, user } = await renderVersioned();

    await openAuthAndEdit(user, 'X-Mine');
    server.otherTabSaves('https://other.example.com');
    await user.click(saveAuthButton());

    const dialog = await conflictDialog();
    expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(0);

    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await conflictGone();
    await waitFor(() => expect(headerNameField()).toHaveValue('X-Api-Key'));
  });

  it('인증 저장 충돌을 다시 불러와도 고치는 중인 기본 정보의 기준은 그대로라, 이어지는 기본 정보 저장은 충돌한다', async () => {
    const { server, user } = await renderVersioned();

    // Base URL 을 고쳐 두고(미저장) 인증 편집도 연다
    await fill(user, baseUrlField(), 'https://mine.example.com');
    await openAuthAndEdit(user, 'X-Mine');
    // 다른 사람이 Base URL 을 바꿔 저장했다
    server.otherTabSaves('https://other.example.com');
    await user.click(saveAuthButton());
    const dialog = await conflictDialog();
    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await conflictGone();
    // 내가 고친 Base URL 은 그대로다
    expect(baseUrlField()).toHaveValue('https://mine.example.com');

    // 기본 정보 저장은 다른 사람의 Base URL 변경을 조용히 덮어쓰면 안 된다 — 충돌 창이 떠야 한다
    await user.click(saveInfoButton());
    await conflictDialog();
    expect(server.baseUrl()).toBe('https://other.example.com');
  });

  it('인증 저장 뒤 기본 정보 저장도 응답 기준으로 이어진다', async () => {
    const { server, user } = await renderVersioned();

    await openAuthAndEdit(user, 'X-Custom-Key');
    await user.click(saveAuthButton());
    await waitFor(() => expect(server.puts).toHaveLength(1));
    const afterFirst = server.version();

    await fill(user, baseUrlField(), 'https://api.example.org');
    await user.click(saveInfoButton());
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expectedUpdatedAt).toBe(afterFirst);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(server.baseUrl()).toBe('https://api.example.org');
  });

  it('다시 불러오기가 실패하면 창·다른 섹션의 입력을 그대로 두고 토스트는 하나, 목록으로 옮기지 않는다', async () => {
    const { server, user, location } = await renderVersioned();

    await fill(user, baseUrlField(), 'https://mine.example.com');
    await openAuthAndEdit(user, 'X-Mine');
    server.otherTabSaves('https://other.example.com');
    await user.click(saveAuthButton());
    const dialog = await conflictDialog();

    server.setGetStatus(500);
    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(screen.getAllByText(/불러오는 데 실패/)).toHaveLength(1));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(location()).toBe('/admin/api-connections/1');
    expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(1);
    // 창을 닫으면 고치던 입력이 그대로 있다
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '계속 편집' }));
    await conflictGone();
    expect(baseUrlField()).toHaveValue('https://mine.example.com');
    expect(headerNameField()).toHaveValue('X-Mine');
  });

  /** 「다시 불러오기」 조회를 붙든 채 창을 닫고, 새 값을 치고 다시 저장해 새 충돌 창을 연다(WD-1740) */
  async function dismissReloadThenConflictAgain(response: (version: string) => Response) {
    const { server, user, location } = await renderVersioned();
    await fill(user, baseUrlField(), 'https://mine.example.com');
    server.otherTabSaves('https://other.example.com');
    await user.click(saveInfoButton());
    const dialog = await conflictDialog();

    const held = await reloadThenDismiss(user, dialog, PATH, () => response(server.version()));

    await fill(user, baseUrlField(), 'https://second.example.com');
    await user.click(saveInfoButton());
    await conflictDialog();
    await releaseHeldReload(held.release);
    return { location };
  }

  it('조회 중 창을 닫으면 늦게 온 응답이 입력과 새 충돌 창을 건드리지 않는다 (WD-1740)', async () => {
    await dismissReloadThenConflictAgain((version) =>
      HttpResponse.json(createApiConnection({ id: 1, name: '남이 바꾼 이름', baseUrl: 'https://other.example.com', updatedAt: version })),
    );

    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(baseUrlField()).toHaveValue('https://second.example.com');
    expect(nameField()).not.toHaveValue('남이 바꾼 이름');
  });

  it('닫은 뒤 옛 조회가 404 로 끝나도 목록으로 옮기지 않는다 (WD-1740)', async () => {
    const { location } = await dismissReloadThenConflictAgain(() =>
      HttpResponse.json(apiConnectionErrorBody(404, 'gone'), { status: 404 }),
    );

    expect(location()).toBe('/admin/api-connections/1');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(baseUrlField()).toHaveValue('https://second.example.com');
    expect(document.querySelectorAll('[data-sonner-toast]')).toHaveLength(0);
  });

  it('덮어쓰기가 클라이언트 검증에 걸리면 창을 닫고 칸 오류를 보인다', async () => {
    const { server, user } = await renderVersioned();

    await fill(user, baseUrlField(), 'https://mine.example.com');
    server.otherTabSaves('https://other.example.com');
    const release = server.holdNextConflict();
    await user.click(saveInfoButton());
    // 충돌 응답을 기다리는 동안 Base URL 을 비운다 — 덮어쓰기 때 검증에 걸린다
    await waitFor(() => expect(server.puts).toHaveLength(1));
    await fill(user, baseUrlField(), '');
    release();
    const dialog = await conflictDialog();

    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await conflictGone();
    expect((await screen.findAllByText(/Base URL.*(입력|필수|비워)/))[0]).toBeInTheDocument();
    expect(server.puts).toHaveLength(1);
  });

  it('인증 편집 중 기본 정보를 덮어써 서버 값이 바뀐 뒤 편집을 닫고 다시 열어 저장해도 가짜 충돌이 없다', async () => {
    const { server, user } = await renderVersioned();

    // 인증 편집을 연 채(인증 기준 고정) 다른 곳이 바뀌고, 내가 기본 정보를 덮어써 재조회가 새 값을 가져온다
    await openAuthEdit(user);
    await fill(user, baseUrlField(), 'https://mine.example.com');
    server.otherTabSaves('https://other.example.com');
    await user.click(saveInfoButton());
    const dialog = await conflictDialog();
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    // 저장 뒤 무효화 재조회가 도착할 때까지 기다린다
    await waitFor(() => expect(server.getCount()).toBeGreaterThanOrEqual(2));
    await conflictGone();

    // 편집을 닫았다 다시 열면 칸은 지금 연결 값으로 채워진다 — 기준도 그 값이어야 한다
    await user.click(screen.getByRole('button', { name: '취소' }));
    const latest = server.version();
    await openAuthAndEdit(user, 'X-Reopened');
    await user.click(saveAuthButton());
    await waitFor(() => expect(server.puts).toHaveLength(3));
    expect(server.puts[2].expectedUpdatedAt).toBe(latest);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(server.headerName()).toBe('X-Reopened');
  });

  it('이미 받은 상세를 재조회했더니 404 면(다른 곳에서 삭제) 토스트와 함께 목록으로 간다', async () => {
    const { server, location, queryClient } = await renderVersioned();

    // WD-1607: 이미 받은 상세가 재조회 404 로 사라져도 돌아간 목록이 낡지 않도록 목록 캐시가 무효화되어야 한다
    const listKey = [...API_CONNECTION_LIST_KEY, { page: 0 }];
    queryClient.setQueryData(listKey, { content: [], totalElements: 0 });

    // 이미 받은 상세만 재조회하면 404 가 된다. 저장 뮤테이션은 목록 키도 함께 무효화해 이 검증을 가리므로,
    // 목록 키를 건드리지 않고 상세 쿼리만 직접 재조회한다(WD-1607)
    server.setGetStatus(404);
    void queryClient.refetchQueries({ predicate: (q) => q.queryKey[0] === 'apiConnections' && q.queryKey[1] !== 'list' });

    await waitFor(() => expect(location()).toBe('/admin/api-connections'));
    expect(await screen.findByText('연결을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')).toBeInTheDocument();
    await waitFor(() => expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true));
  });

  it('충돌 창의 다시 불러오기가 404 를 받으면 창을 닫고 목록으로 간다', async () => {
    const { server, user, location } = await renderVersioned();

    await fill(user, baseUrlField(), 'https://mine.example.com');
    server.otherTabSaves('https://other.example.com');
    await user.click(saveInfoButton());
    const dialog = await conflictDialog();

    server.setGetStatus(404);
    await user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(location()).toBe('/admin/api-connections'));
    expect(await screen.findByText('연결을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.')).toBeInTheDocument();
    await conflictGone();
  });

  /** 충돌 창의 「다시 불러오기」가 404 를 받고, 이어지는 상세 재조회를 붙든 상태를 만든다(WD-1740 리뷰 후속) */
  async function reloadGoneThenHoldDetail(detailStatus: number) {
    const view = await renderVersioned();
    await fill(view.user, baseUrlField(), 'https://mine.example.com');
    view.server.otherTabSaves('https://other.example.com');
    await view.user.click(saveInfoButton());
    const dialog = await conflictDialog();

    // 나중에 건 핸들러가 먼저 쓰인다 — 첫 GET(다시 불러오기)은 404, 그다음 GET(상세 재조회)은 붙든다
    const detail = holdNextGet(PATH, () => HttpResponse.json(apiConnectionErrorBody(detailStatus, 'boom'), { status: detailStatus }));
    const reload = holdNextGet(PATH, () => HttpResponse.json(apiConnectionErrorBody(404, 'gone'), { status: 404 }));
    reload.release();
    await view.user.click(within(dialog).getByRole('button', { name: '다시 불러오기' }));
    await waitFor(() => expect(detail.requested()).toBe(true));
    return { ...view, detail };
  }

  it('다시 불러오기가 404 면 상세 재조회가 끝날 때까지 창을 잠가 둔다 (WD-1740)', async () => {
    const { detail, location } = await reloadGoneThenHoldDetail(404);

    await sleep(20);
    const locked = within(screen.getByRole('alertdialog')).getByRole('button', { name: /불러오/ });
    expect(locked).toHaveAttribute('aria-disabled', 'true');
    expect(location()).toBe('/admin/api-connections/1');

    detail.release();
    await waitFor(() => expect(location()).toBe('/admin/api-connections'));
    await conflictGone();
  });

  it('다시 불러오기가 404 인데 상세 재조회가 500 이면 창을 닫지 않아 지워진 연결의 폼을 고치지 못한다 (WD-1740)', async () => {
    const { detail, location } = await reloadGoneThenHoldDetail(500);

    await releaseHeldReload(detail.release);
    await waitFor(() => expect(screen.getAllByText(/불러오는 데 실패/)).toHaveLength(1));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(location()).toBe('/admin/api-connections/1');
  });
});

/**
 * 저장 뒤 재조회가 실패했을 때의 기준 시각·안내 (main WD-1446 리뷰 후속 시험을 합쳤다)
 *
 * 1. 기본 정보를 저장하면 응답의 updatedAt(VER2)이 새 기준이 된다. 저장 성공은 캐시를 무효화만 하므로, 그 뒤 재조회가
 *    실패하면 캐시는 옛 값(VER1)이다. 예전엔 인증 편집을 열 때 기준을 캐시 값으로 덮어 VER1 로 낮췄고, 「인증 저장」이
 *    내 저장과 거짓 409 충돌했다. 이제 인증 저장은 VER2 를 보낸다.
 * 2. 보여 줄 연결이 있는데 재조회가 5xx 로 실패하면 목록으로 옮기지 않고 안내 토스트를 띄운다(예전엔 아무 신호 없음).
 */
const VERSIONED_PATH = '/api/v1/api-connections/1';
/** 서버 기준 시각 — 첫 조회 값(VER1)과 기본 정보 저장 응답 값(VER2) */
const VER1 = '2026-12-11T13:12:07.130653';
const VER2 = '2026-12-11T13:12:09.111111';
const VER3 = '2026-12-11T13:12:10.222222';

/**
 * 버전 서버 — 첫 GET 은 VER1, PUT 은 기준이 다르면 409, 같으면 반영하고 버전을 올린다.
 * failGets 가 켜지면 그 뒤 GET 은 500 으로 실패한다(저장 뒤 재조회 실패 재현).
 * opts.raceFirstRefetch: 첫 저장 뒤 재조회(R1)는 성공하되 두 번째 PUT 이 올 때까지 붙들었다가, 두 번째 PUT 응답보다 먼저 돌려준다 —
 * 두 번째 저장이 시작될 때의 캐시(VER1)와 그 응답이 올 때의 캐시(VER2)가 다른 경우를 만든다. 실패는 두 번째 저장 뒤부터다.
 */
function versionedServer(opts: { raceFirstRefetch?: boolean } = {}) {
  let version = VER1;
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
    http.get(VERSIONED_PATH, async () => {
      if (failGets) return HttpResponse.json({ status: 500, message: 'boom' }, { status: 500 });
      if (opts.raceFirstRefetch && puts.length === 1) {
        // 첫 저장 뒤 재조회 — 그때의 값(VER2)을 잡아 두고 두 번째 PUT 이 올 때까지 붙든다
        const body = detail();
        await secondPutArrived;
        r1Responded();
        return HttpResponse.json(body);
      }
      return HttpResponse.json(detail());
    }),
    http.put(VERSIONED_PATH, async ({ request }) => {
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
      // 첫 저장은 VER2, 그다음은 VER3
      version = version === VER1 ? VER2 : VER3;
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
    http.get(`${VERSIONED_PATH}/references`, () =>
      HttpResponse.json(createApiConnectionReferences([], { apiConnectionId: 1 })),
    ),
  ];
  return { handlers, puts };
}

/** 상세 화면을 그리고 기본 정보 칸이 고칠 수 있게 될 때까지 기다린다 */
async function renderVersionedDetail(server: ReturnType<typeof versionedServer>) {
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
async function saveVersionedInfo(user: ScreenResult['user'], baseUrl: HTMLElement, value: string) {
  await user.clear(baseUrl);
  await user.type(baseUrl, value);
  const infoCard = screen.getByText('기본 정보', { exact: true }).closest('[data-slot="card"]') as HTMLElement;
  await user.click(within(infoCard).getByRole('button', { name: /^저장$/ }));
}

/** 인증 편집을 열어 헤더 이름을 바꾼다 */
async function editVersionedAuthHeader(user: ScreenResult['user'], value: string) {
  await user.click(await screen.findByRole('button', { name: '인증 정보 변경' }));
  const header = screen.getByPlaceholderText('Authorization');
  await user.clear(header);
  await user.type(header, value);
}

describe('API 연결 상세 — 저장 뒤 재조회 실패 (WD-1446 리뷰 후속)', () => {
  it('기본 정보 저장 뒤 재조회가 실패해도 인증 저장은 저장 응답의 기준 시각을 보내고, 목록으로 옮기지 않고 안내한다', async () => {
    const server = versionedServer();
    const { user, location, baseUrl } = await renderVersionedDetail(server);
    expect(baseUrl).toHaveValue('https://api.example.com');

    // 기본 정보 저장 — 응답 VER2, 그 뒤 재조회는 500
    await saveVersionedInfo(user, baseUrl, 'https://api.example.org');
    await waitFor(() => expect(server.puts).toHaveLength(1));
    expect(server.puts[0].expectedUpdatedAt).toBe(VER1);

    // 재조회 실패 — 연결이 남아 있으니 목록으로 옮기지 않고 안내만 한다
    expect(await screen.findByText('연결 정보를 불러오는 데 실패했습니다.')).toBeInTheDocument();
    expect(location()).toBe('/admin/api-connections/1');

    // 인증 편집을 열어 저장 — 기준은 저장 전 VER1 이 아니라 내 저장 응답의 VER2
    await editVersionedAuthHeader(user, 'X-New-Key');
    await user.click(screen.getByRole('button', { name: '인증 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expectedUpdatedAt).toBe(VER2);
    // 거짓 충돌 창이 뜨지 않는다
    expect(screen.queryByRole('alertdialog', { name: '다른 곳에서 먼저 변경되었습니다' })).not.toBeInTheDocument();
  });

  it('인증 저장 뒤 재조회가 실패해도 인증 편집을 다시 열면 저장한 값으로 채워지고, 다시 저장해도 내 변경을 되돌리지 않는다', async () => {
    const server = versionedServer();
    const { user } = await renderVersionedDetail(server);

    // 인증 저장 — 헤더 이름을 바꾼다(응답 VER2), 그 뒤 재조회는 500
    await editVersionedAuthHeader(user, 'X-New-Key');
    await user.click(screen.getByRole('button', { name: '인증 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(1));
    expect(server.puts[0].expectedUpdatedAt).toBe(VER1);
    expect(await screen.findByText('연결 정보를 불러오는 데 실패했습니다.')).toBeInTheDocument();

    // 다시 열면 저장 전 값(X-Api-Key)이 아니라 저장한 값으로 채워진다
    await user.click(await screen.findByRole('button', { name: '인증 정보 변경' }));
    expect(screen.getByPlaceholderText('Authorization')).toHaveValue('X-New-Key');

    // 그대로 다시 저장 — 기준은 VER2, 저장한 헤더 이름을 그대로 보낸다
    await user.click(screen.getByRole('button', { name: '인증 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expectedUpdatedAt).toBe(VER2);
    expect(server.puts[1].authConfig?.headerName).toBe('X-New-Key');
  });

  it('앞 저장의 재조회가 두 번째 저장 도중 들어오고 그 뒤 재조회가 실패해도, 인증 편집은 두 번째 저장 응답으로 열린다', async () => {
    const server = versionedServer({ raceFirstRefetch: true });
    const { user, baseUrl } = await renderVersionedDetail(server);

    // 기본 정보 저장(VER2) — 그 뒤 재조회 R1 은 붙들린다
    await saveVersionedInfo(user, baseUrl, 'https://api.example.org');
    await waitFor(() => expect(server.puts).toHaveLength(1));

    // 인증 저장(VER3) — 응답 전에 R1(VER2)이 캐시에 들어오고, 그 뒤 재조회는 실패한다
    await editVersionedAuthHeader(user, 'X-New-Key');
    await user.click(screen.getByRole('button', { name: '인증 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(2));
    expect(server.puts[1].expectedUpdatedAt).toBe(VER2);
    expect(await screen.findByText('연결 정보를 불러오는 데 실패했습니다.')).toBeInTheDocument();

    // 다시 열면 R1(VER2, 옛 헤더)이 아니라 인증 저장 응답(VER3)으로 채워진다
    await user.click(await screen.findByRole('button', { name: '인증 정보 변경' }));
    expect(screen.getByPlaceholderText('Authorization')).toHaveValue('X-New-Key');
    await user.click(screen.getByRole('button', { name: '인증 저장' }));
    await waitFor(() => expect(server.puts).toHaveLength(3));
    expect(server.puts[2].expectedUpdatedAt).toBe(VER3);
  });
});

/**
 * 설명 길이 상한 (WD-520) — e2e/pages/description-length-limit.spec.ts 의 「API 연결」 중 상세 화면 부분을 옮긴 것이다.
 */
describe('API 연결 상세 — 설명 길이 상한 (WD-520)', () => {
  it('설명 입력란이 2,000자에서 잘린다', async () => {
    const { user } = renderDetail();
    await waitForDetail();
    await expectCappedAt(user, screen.getByLabelText('설명 (선택)'));
  });
});

/**
 * 상세를 연 사이 다른 곳에서 연결이 지워진 경우(WD-2002) — 저장·「지금 확인」·삭제의 404 를 받으면 안내하고 목록으로 간다.
 * 상세 GET 은 처음엔 200, 저장·확인·삭제가 404 를 준 뒤부터는 404 다.
 */
describe('API 연결 상세 — 연 사이 다른 곳에서 삭제됨 (WD-2002)', () => {
  const GONE_MESSAGE = '연결을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.';

  /** 상세를 올리고 채워질 때까지 기다린다. 「지금 확인」의 404 응답을 붙들려면 testGate 를 준다 */
  async function renderThenDelete(testGate?: Promise<void>) {
    let deleted = false;
    const mutationGone = () => {
      deleted = true;
      return gone();
    };
    const view = renderDetail([
      http.get(PATH, () => (deleted ? gone() : HttpResponse.json(defaultConnection()))),
      http.put(PATH, mutationGone),
      http.post(`${PATH}/test`, async () => {
        await testGate;
        return mutationGone();
      }),
      http.delete(PATH, mutationGone),
    ]);
    await waitFor(() => expect(baseUrlField()).toHaveValue(defaultConnection().baseUrl));
    return view;
  }

  it.each<[string, (user: View['user']) => Promise<void>]>([
    [
      '기본 정보 저장',
      async (user) => {
        await fill(user, baseUrlField(), 'https://mine.example.com');
        await user.click(saveInfoButton());
      },
    ],
    [
      '인증 저장',
      async (user) => {
        await openAuthEdit(user);
        // 기본 연결은 헤더 이름이 비어 있어 채워야 저장 요청이 나간다
        await fill(user, headerNameField(), 'X-Api-Key');
        await user.click(saveAuthButton());
      },
    ],
    ['지금 확인', (user) => user.click(screen.getByRole('button', { name: '지금 확인' }))],
    [
      '삭제',
      async (user) => {
        await user.click(screen.getByRole('button', { name: '이 연결 삭제' }));
        await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }));
      },
    ],
  ])('%s 요청이 404 면 번호 없는 안내 하나를 띄우고 목록으로 간다', async (_name, act404) => {
    const { user, location, queryClient } = await renderThenDelete();
    const listKey = [...API_CONNECTION_LIST_KEY, { page: 0 }];
    queryClient.setQueryData(listKey, { content: [], totalElements: 0 });

    await act404(user);

    await waitFor(() => expect(location()).toBe('/admin/api-connections'));
    expect(screen.getAllByText(GONE_MESSAGE)).toHaveLength(1);
    expect(screen.queryByText(new RegExp(SERVER_MESSAGE))).not.toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    // 목록과 상세 캐시가 모두 낡음 표시돼, 다음에 열 때 다시 읽는다 — 지운 연결이 목록에 남거나 뒤로 가기로 연 상세가 그대로 머물지 않는다
    expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState([API_CONNECTIONS_QUERY_KEY, 1])?.isInvalidated).toBe(true);
  });

  it('충돌 창의 덮어쓰기가 404 면 창을 닫고 목록으로 간다', async () => {
    const { user, location } = await renderThenDelete();
    // 첫 PUT 만 충돌 — 덮어쓰기 PUT 은 위의 404 핸들러로 간다
    server.use(
      http.put(
        PATH,
        () => HttpResponse.json(apiConnectionErrorBody(409, '충돌', { code: 'EDIT_CONFLICT' }), { status: 409 }),
        { once: true },
      ),
    );

    await fill(user, baseUrlField(), 'https://mine.example.com');
    await user.click(saveInfoButton());
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '내 변경으로 덮어쓰기' }));

    await waitFor(() => expect(location()).toBe('/admin/api-connections'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getAllByText(GONE_MESSAGE)).toHaveLength(1);
  });

  it.each([
    ['상세가 사라진 뒤', true],
    ['다음 화면을 받는 동안 상세가 아직 남아 있을 때', false],
  ])('404 가 오기 전에 다른 화면으로 떠났으면(%s) 끌고 오지 않고 연결 이름을 넣어 알린다', async (_name, unmounted) => {
    const gate = createGate();
    const { user, location } = await renderThenDelete(gate.promise);

    await user.click(screen.getByRole('button', { name: '지금 확인' }));
    if (unmounted) {
      await user.click(screen.getByRole('button', { name: '목록으로 돌아가기' }));
      await waitFor(() => expect(screen.queryByRole('heading', { name: 'API 연결 상세' })).not.toBeInTheDocument());
    }
    // 라우터 모르게 주소만 바꾼다 — 목록이 아닌 다른 화면에 있는 것으로 둔다 — 목록으로 끌려오면 주소가 바뀐다
    window.history.pushState(null, '', '/data/datasets');
    gate.release();

    expect(await screen.findByText(`"${defaultConnection().name}" ${GONE_MESSAGE}`)).toBeInTheDocument();
    expect(location()).toBe('/data/datasets');
  });

  it('저장이 500 이면 상세를 다시 읽지 않고 기존 오류 토스트만 띄운다', async () => {
    const api = connectionServer();
    api.state.putStatus = 500;
    api.state.putBody = apiConnectionErrorBody(500, '서버 오류');
    const { user, location } = renderDetail(api.handlers);
    await waitFor(() => expect(baseUrlField()).toHaveValue(defaultConnection().baseUrl));

    await fill(user, baseUrlField(), 'https://mine.example.com');
    await user.click(saveInfoButton());

    expect(await screen.findByText('서버 오류')).toBeInTheDocument();
    await act(() => sleep(20));
    expect(api.state.gets).toBe(1);
    expect(location()).toBe('/admin/api-connections/1');
    expect(screen.queryByText(GONE_MESSAGE)).not.toBeInTheDocument();
  });
});
