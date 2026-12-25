/**
 * 데이터 화면 시험 공용 도구(WD-1436) — 데이터셋 목록·상세·가져오기·매핑 화면 시험이 같이 쓴다.
 * 왜 따로 두나: 화면마다 「내 권한·카테고리·보안 등급·태그」 같은 기본 조회 핸들러와 「요청을 붙잡아 본문을 읽는」 코드가
 * 같은 모양으로 복제되기 쉽다. 핸들러가 없는 요청은 MSW 받이가 시험을 실패시키므로(src/test/msw/server.ts),
 * 화면이 늘 부르는 조회는 여기 한 곳에 모은다.
 * 권한 핸들러·기다리기·응답 붙잡는 문 같은 잎(leaf) 도구는 admin/adminShared.test-helpers 에 이미 있어 다시 만들지 않는다.
 */
import { screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { expect, vi } from 'vitest';

import type { AuthContextValue } from '@/hooks/auth-context-value';
import { renderScreen, type ScreenResult } from '@/test/renderScreen';
import type { DatasetDetailResponse } from '@/types/dataset';
import type { DataStoreCapabilities } from '@/types/dataset';

import { createCategories, createDatasetDetail } from '../../../e2e/factories/dataset.factory';
import { createLevels, createLevelUsage, createMyClearance } from '../../../e2e/factories/security-level.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { DATASET_WRITE_PERMISSIONS } from '../../../e2e/fixtures/dataset.fixture';
import { permissionsHandler, sleep } from '../admin/adminShared.test-helpers';
import DatasetDetailPage from './DatasetDetailPage';
import DatasetListPage from './DatasetListPage';
import type { RowRenderCounter } from './rowRenderCounter.test-helpers';
import { DatasetDataTab } from './tabs/DatasetDataTab';

/** API 기본 경로 — data 시험 파일이 같이 쓴다 */
export const API = '/api/v1';

/**
 * 데이터 화면이 마운트 때마다 읽는 조회 핸들러 — 내 권한·카테고리 두 종류·보안 등급·태그.
 * 시험 핸들러는 이 목록보다 앞에 둔다(MSW 는 server.use 에 넣은 순서대로 본다).
 * @param opts.permissions 내 권한 코드 — 기본은 데이터셋 쓰기 권한 전체(E2E grantDatasetPermissions 와 같은 값)
 */
export function dataBaseHandlers(opts: { permissions?: string[] } = {}): RequestHandler[] {
  const { permissions = DATASET_WRITE_PERMISSIONS } = opts;
  return [
    permissionsHandler(permissions),
    http.get(`${API}/dataset-categories`, () => HttpResponse.json(createCategories())),
    http.get(`${API}/categories`, () => HttpResponse.json([])),
    http.get(`${API}/security-levels`, () => HttpResponse.json([])),
    http.get(`${API}/datasets/tags`, () => HttpResponse.json([])),
    // 행 추가 대화상자가 마운트 때 저장소 기능을 읽는다
    http.get(`${API}/data-store/capabilities`, () => HttpResponse.json({})),
  ];
}

/** 붙잡은 요청 하나 — 주소(쿼리 포함)와 본문(JSON 이면 객체, 멀티파트면 FormData, 그 밖은 글자) */
export interface CapturedCall {
  url: URL;
  body: unknown;
}

type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

/** 요청 본문을 형식에 맞게 읽는다 — 본문이 없으면 undefined */
async function readBody(request: Request): Promise<unknown> {
  const type = request.headers.get('content-type') ?? '';
  if (type.includes('multipart/form-data')) return request.clone().formData();
  const text = await request.clone().text();
  if (text === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * 요청을 붙잡는 핸들러 — 나간 요청을 calls 에 쌓고 respond 의 응답(기본 200 {})을 돌려준다.
 * @param method HTTP 메서드(대소문자 무관)
 * @param path /api/v1 뒤의 경로(예: '/datasets/1/mapping')
 * @param respond 응답을 바꿀 때 — 호출 정보를 받는다. 기본은 200 빈 객체
 */
export function captureRequests(
  method: string,
  path: string,
  respond?: (call: CapturedCall) => Response | Promise<Response>,
): { handler: RequestHandler; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const handler = http[method.toLowerCase() as HttpMethod](`${API}${path}`, async ({ request }) => {
    const call: CapturedCall = { url: new URL(request.url), body: await readBody(request) };
    calls.push(call);
    return respond ? respond(call) : HttpResponse.json({});
  });
  return { handler, calls };
}

/**
 * 「요청이 나가지 않았다」를 단언한다 — 실제 시간으로 기다린 뒤 붙잡힌 요청이 0건인지 본다.
 * 왜 기다리나: 동기로 0건을 보면 늦게 나가는 요청(디바운스·재조회)을 놓쳐 거짓으로 통과한다.
 * 왜 배열 대신 함수도 받나: 여러 배열을 `[...a, ...b]` 로 미리 합쳐 넘기면 합친 사본만 보게 되어, 기다리는 동안 원본에 쌓인 늦은 요청을 놓친다.
 * 함수를 넘기면 기다린 뒤에 호출해 그 시점의 값을 읽는다.
 * @param calls 붙잡힌 요청 배열(그대로 넘기면 살아 있는 배열을 기다린 뒤 읽는다) 또는 기다린 뒤 읽을 함수
 * @param ms 기다릴 시간 — 기본 300ms
 */
export async function expectNoRequest(calls: readonly unknown[] | (() => readonly unknown[]), ms = 300): Promise<void> {
  await sleep(ms);
  expect(typeof calls === 'function' ? calls() : calls).toHaveLength(0);
}

/**
 * 데이터셋 상세 화면(DatasetDetailPage)을 route `/data/datasets/:id` 로 올린다 — 탭·떠나기 가드까지 실제 라우터 위에서 본다.
 * @param opts.path 시작 주소 — 기본 `/data/datasets/<id>`(탭은 `?tab=` 로 고른다)
 * @param opts.handlers 이 시험의 핸들러(기본 조회보다 우선)
 * @param opts.permissions 내 권한 코드(기본: 데이터셋 쓰기 권한 전체)
 * @param opts.auth 인증 컨텍스트 덮어쓰기(예: isAdmin) — 역할과 권한 코드가 별개임을 보일 때 쓴다
 */
export function renderDatasetDetail(
  id: number,
  opts: { path?: string; handlers?: RequestHandler[]; permissions?: string[]; auth?: Partial<AuthContextValue> } = {},
): ScreenResult {
  const { path = `/data/datasets/${id}`, handlers = [], permissions, auth } = opts;
  return renderScreen(<DatasetDetailPage />, {
    path,
    route: '/data/datasets/:id',
    auth,
    handlers: [...handlers, ...dataBaseHandlers({ permissions })],
  });
}

/**
 * 상세 화면(DatasetDetailPage)이 읽는 조회 핸들러 묶음 — E2E setupDatasetDetailMocks 와 같은 값(상세·행 두 건·통계·쿼리) + 쿼리 바로가기가 읽는 스키마 정보.
 * 왜 스키마도 두나: 「쿼리 작성」·「차트 만들기」가 클릭 때 스키마 방언을 읽는다 — 핸들러가 없으면 MSW 받이가 시험을 실패시킨다.
 * @param id 데이터셋 id (기본 1)
 * @param opts.detail 상세 응답 — 안 주면 createDatasetDetail({ id })
 * @param opts.schema 스키마 정보 응답 — 기본은 방언 없는 PG 형태({ tables: [] })
 */
export function datasetDetailHandlers(
  id = 1,
  opts: { detail?: ReturnType<typeof createDatasetDetail>; schema?: Record<string, unknown> } = {},
): RequestHandler[] {
  const detail = opts.detail ?? createDatasetDetail({ id });
  return [
    http.get(`${API}/datasets/${id}`, () => HttpResponse.json(detail)),
    http.get(`${API}/datasets/${id}/data`, () =>
      HttpResponse.json({
        columns: detail.columns,
        rows: [
          { id: 1, name: '항목 1', value: 100 },
          { id: 2, name: '항목 2', value: 200 },
        ],
        page: 0,
        size: 20,
        totalElements: 2,
        totalPages: 1,
      }),
    ),
    http.get(`${API}/datasets/${id}/stats`, () => HttpResponse.json([])),
    http.get(`${API}/datasets/${id}/queries`, () => HttpResponse.json(createPageResponse([]))),
    http.get(`${API}/analytics/queries/schema`, () => HttpResponse.json(opts.schema ?? { tables: [] })),
  ];
}

/**
 * 가상화 표(react-virtual)가 happy-dom 에서 행을 그리게 요소 크기를 큰 값으로 돌린다.
 * 왜: happy-dom 은 레이아웃이 없어 스크롤 상자 높이가 0 이라 가상화 표가 행을 하나도 그리지 않는다.
 * 권한·선택·편집 같은 행 의존 동작을 볼 때만 쓰고, 크기·위치 단언은 하지 않는다(기하는 E2E @layout).
 * @returns 원래 구현으로 되돌리는 함수 — afterEach 에서 부른다
 */
export function stubVirtualizerSize(): () => void {
  const spies = [
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(800),
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200),
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, bottom: 800, right: 1200, width: 1200, height: 800, toJSON: () => ({}),
    }),
  ];
  return () => spies.forEach((s) => s.mockRestore());
}

/**
 * 데이터 탭(DatasetDataTab)을 행 목록과 함께 올린다 — 행 추가·편집·선택·삭제·정렬 시험이 같이 쓴다(WD-1436 행·데이터 탭).
 * 데이터 조회는 rows 를 한 쪽으로 돌려주고 통계는 빈 목록이다. 다른 응답(검색 반영·정밀도 문자열 등)이 필요하면 opts.handlers 에
 * 같은 경로의 핸들러를 넣는다(앞에 둔 핸들러가 먼저 받는다). 가상화 표는 호출한 시험이 stubVirtualizerSize 를 켜야 행을 그린다.
 * @param dataset 상세 응답(열 정의) — 데이터 응답의 columns 도 이 값을 쓴다
 * @param rows 데이터 조회가 돌려줄 행 — 비우면 0행 화면
 * @param opts.handlers 이 시험의 핸들러(아래 기본보다 우선)
 * @param opts.permissions 내 권한 코드(기본: 데이터셋 쓰기 권한 전체)
 */
export function renderDataTabScreen(
  dataset: DatasetDetailResponse,
  rows: Record<string, unknown>[],
  opts: { handlers?: RequestHandler[]; permissions?: string[] } = {},
): ScreenResult {
  const { handlers = [], permissions } = opts;
  return renderScreen(<DatasetDataTab dataset={dataset} datasetId={dataset.id} />, {
    handlers: [
      ...handlers,
      http.get(`${API}/datasets/${dataset.id}/data`, () =>
        HttpResponse.json({
          columns: dataset.columns,
          rows,
          page: 0,
          size: 50,
          totalElements: rows.length,
          totalPages: rows.length > 0 ? 1 : 0,
        }),
      ),
      http.get(`${API}/datasets/${dataset.id}/stats`, () => HttpResponse.json([])),
      // SQL 편집기를 열면 쿼리 이력을 읽는다
      http.get(`${API}/datasets/${dataset.id}/queries`, () => HttpResponse.json(createPageResponse([]))),
      ...dataBaseHandlers({ permissions }),
    ],
  });
}

/**
 * 표 조회 실패 행 — 서버 사유가 드러난 alert(aria-live=assertive)와 같은 셀의 동작 버튼을 함께 본다.
 * E2E expectTableErrorAlert 의 화면 단언을 같은 뜻으로 옮긴 것: happy-dom 은 접근성 트리를 만들지 않아
 * aria 스냅샷 대신 role·aria-live·DOM 위치로 본다(UserListPage 시험과 같은 방식).
 * @param message alert 에 드러날 서버 사유(또는 기본 문구)
 * @param action 같은 셀에 있어야 할 동작 버튼 이름 — 안 주면 버튼이 없어야 한다(403 처럼 다시 해도 같은 오류)
 * @returns 오류 행이 든 셀 — 그 안의 초기화 버튼을 찾는 시험이 쓴다
 */
export async function expectErrorRow(message: string, action?: string): Promise<HTMLElement> {
  const alert = await screen.findByRole('alert');
  expect(alert).toHaveAttribute('aria-live', 'assertive');
  // 낭독 지연(DelayedStatus) 뒤 숨기지 않은 노드로 문구가 드러난다
  await waitFor(() => expect(within(alert).getByText(message)).not.toHaveAttribute('aria-hidden'));
  const cell = alert.closest('td') as HTMLElement;
  if (action) expect(within(cell).getByRole('button', { name: action })).toBeInTheDocument();
  else expect(within(cell).queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  // 동작 버튼은 alert 밖 같은 셀에 있다 — DelayedStatus 갈아 끼우기가 초점을 끊지 않게 하는 규칙이다
  expect(within(alert).queryByRole('button')).not.toBeInTheDocument();
  return cell;
}

/**
 * 데이터셋 목록 GET(/datasets)을 붙잡는 핸들러 — respond 가 요청 주소(쿼리)를 보고 본문을 만들어 서버가 거르는 모양을 흉내 낸다 (WD-1436 목록 B).
 * @param respond 요청 주소를 받아 응답 본문을 돌려주는 함수
 */
export function listCapture(respond: (url: URL) => unknown) {
  return captureRequests('get', '/datasets', (call) => HttpResponse.json(respond(call.url) as Record<string, unknown>));
}

/**
 * 데이터셋 목록 화면(DatasetListPage)만 올린다 — 화면이 늘 부르는 조회(권한·카테고리 등)는 dataBaseHandlers 가 깐다.
 * 권한은 E2E 기본 인증처럼 빈 목록(조회 전용)으로 시작하고, 쓰기·삭제 시험만 permissions 를 준다.
 * @param path 시작 주소(쿼리 포함)
 * @param handlers 이 시험의 핸들러(기본 조회보다 우선)
 * @param opts.permissions 내 권한 코드 — 기본 빈 목록
 */
export function renderDatasetList(path: string, handlers: RequestHandler[], opts: { permissions?: string[] } = {}): ScreenResult {
  return renderScreen(<DatasetListPage />, {
    path,
    handlers: [...handlers, ...dataBaseHandlers({ permissions: opts.permissions ?? [] })],
  });
}

/**
 * 보안 등급 조회 핸들러 — 등급 목록·사용량·내 열람 자격 (WD-1436 기타 탭). 보안 탭·등급 변경 대화상자가 읽는다.
 * dataBaseHandlers 의 빈 등급 목록보다 앞에 두어야 이긴다(시험 handlers 로 넘기면 된다).
 * @param opts.myRank 내 열람 등급 rank — 기본 4(기밀). 이보다 높은 등급은 변경 대화상자에서 고를 수 없다
 */
export function securityLevelHandlers(opts: { myRank?: number } = {}): RequestHandler[] {
  return [
    http.get(`${API}/security-levels`, () => HttpResponse.json(createLevels())),
    http.get(`${API}/security-levels/usage`, () => HttpResponse.json(createLevelUsage())),
    http.get(`${API}/security-levels/my-clearance`, () => HttpResponse.json(createMyClearance(opts.myRank ?? 4))),
  ];
}

/** Tibero 저장소 기능 응답 — geometry·행 검색 미지원, VARCHAR 상한 4000 */
export const TIBERO_CAPS: DataStoreCapabilities = { backend: 'TIBERO', geometry: false, rowSearch: false, maxVarcharLength: 4000, defaultVarcharLength: 4000 };
/** MySQL 저장소 기능 응답 — geometry·행 검색 미지원, VARCHAR 상한 4000, 길이 미지정 VARCHAR 는 255 (WD-1512) */
export const MYSQL_CAPS: DataStoreCapabilities = { backend: 'MYSQL', geometry: false, rowSearch: false, maxVarcharLength: 4000, defaultVarcharLength: 255 };
/** PostgreSQL 저장소 기능 응답 — geometry·행 검색 지원, VARCHAR 상한 10000 */
export const PG_CAPS: DataStoreCapabilities = { backend: 'POSTGRESQL', geometry: true, rowSearch: true, maxVarcharLength: 10000, defaultVarcharLength: 255 };

/**
 * 진행 중인 조회가 모두 끝날 때까지 기다린다 — 권한·기능 응답까지 처리돼야 「없음」 단언이 로딩 전의 숨김이 아님을 보장한다.
 * @param queryClient renderScreen 이 돌려준 QueryClient(isFetching 만 쓴다)
 */
export async function expectQueriesSettled(queryClient: { isFetching: () => number }): Promise<void> {
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
}

/**
 * 조회가 모두 끝나고 행 렌더 수가 더 늘지 않을 때까지 기다린다.
 * 가라앉음 = 총 렌더 수가 이어서 두 번(사이에 이벤트 루프 한 바퀴) 같음 — 고정 대기가 아니라 상태 조건이다.
 */
export async function waitForRowRendersSettled(counter: RowRenderCounter, queryClient: { isFetching: () => number }) {
  await expectQueriesSettled(queryClient);
  let last = -1;
  await waitFor(async () => {
    const now = counter.total;
    const stable = now === last;
    last = now;
    await sleep(0);
    expect(stable).toBe(true);
  });
}

/** 토스트 글자가 뜰 때까지 기다린다 */
export const findToast = (text: string) =>
  waitFor(() => expect(document.querySelector('[data-sonner-toast]')?.textContent ?? '').toContain(text));

/**
 * 토스트가 하나도 없는지 — 토스트는 실패 처리와 같은 틱에 그려지므로 잠깐 흘려보낸 뒤 본다.
 * @param ms 흘려보낼 시간 — 기본 100ms
 */
export async function expectNoToast(ms = 100): Promise<void> {
  await sleep(ms);
  expect(document.querySelector('[data-sonner-toast]')).toBeNull();
}
