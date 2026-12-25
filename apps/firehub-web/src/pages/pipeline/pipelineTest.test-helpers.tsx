/* eslint-disable react-refresh/only-export-components -- 시험 도구 파일이라 빠른 새로고침과 무관 */
/**
 * 파이프라인 화면 시험 공용 도구(WD-1439) — 목록·편집기·실행 상세 화면 시험이 같이 쓴다.
 * 왜 따로 두나: 화면마다 「내 권한」 핸들러와 「라우터·인증·MSW 위에 화면 올리기」가 같은 모양으로 복제되기 쉽다.
 * 핸들러가 없는 요청은 MSW 받이가 시험을 실패시키므로(src/test/msw/server.ts) 화면이 늘 부르는 조회는 여기 한 곳에 모은다.
 * 페이지 모듈은 import 하지 않는다 — 화면은 호출한 시험이 넘긴다(영역이 묶이고 모듈 로딩이 무거워지는 것을 막는다).
 * 요청 붙잡기·「요청 없음」·토스트 단언 같은 범용 도구는 src/test/screenAssertions, 입력 도우미는 admin 공용 잎에서 다시 내보낸다.
 */
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { http, HttpResponse, type RequestHandler } from 'msw';
import type { ComponentType, ReactElement, ReactNode } from 'react';
import { Route, Routes } from 'react-router-dom';
import { expect, vi } from 'vitest';

import type { AuthContextValue } from '@/hooks/auth-context-value';
import { renderScreen, type ScreenResult } from '@/test/renderScreen';
import { captureRequests, expectNoRequest } from '@/test/screenAssertions';
import type { DatasetResponse } from '@/types/dataset';
import type { ExecutionDetailResponse, PipelineDeleteImpact, PipelineStepResponse, TriggerEventResponse, TriggerResponse } from '@/types/pipeline';

import { createCronPreview, TRIGGER_CRON_PREVIEW_PATH } from '../../../e2e/factories/cron-preview.factory';
import { createExecution, createPipelineDetail, createTrigger } from '../../../e2e/factories/pipeline.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import { fill, permissionsHandler } from '../admin/adminShared.test-helpers';

export { chooseOption, createGate, fill, permissionsHandler } from '../admin/adminShared.test-helpers';
export {
  type CapturedCall,
  captureRequests,
  expectNoRequest,
  expectNoToast,
  expectQueriesSettled,
  findToast,
  sleep,
} from '@/test/screenAssertions';

/** API 기본 경로 */
export const API = '/api/v1';

/**
 * 파이프라인 쓰기 진입점을 모두 쓰는 권한 묶음 — E2E pipeline.fixture 의 PIPELINE_ALL_PERMISSIONS 와 같다(WD-219).
 * 서버 PipelineController·TriggerController 의 @RequirePermission 과 같은 코드라 추가·삭제·실행·수정·트리거 버튼이 모두 보인다.
 */
export const PIPELINE_PERMISSIONS = [
  'pipeline:read',
  'pipeline:write',
  'pipeline:execute',
  'pipeline:delete',
  'trigger:read',
  'trigger:write',
  'trigger:delete',
];

/**
 * 파이프라인 화면 하나를 올린다 — 실제 라우터·React Query·MSW 위에서 이동·대화상자까지 본다.
 * @param ui 올릴 화면(시험이 import 한 페이지 요소)
 * @param opts.path 시작 주소(쿼리 포함)
 * @param opts.route 주면 `<Route path>` 로 감싼다(useParams 가 필요한 화면)
 * @param opts.handlers 이 시험의 핸들러(기본 조회보다 우선)
 * @param opts.permissions 내 권한 코드 — 기본은 모든 파이프라인 권한
 * @param opts.auth 인증 컨텍스트 덮어쓰기
 */
export function renderPipeline(
  ui: ReactElement,
  opts: { path: string; route?: string; handlers?: RequestHandler[]; permissions?: string[]; auth?: Partial<AuthContextValue> },
): ScreenResult {
  const { path, route, handlers = [], permissions, auth } = opts;
  return renderScreen(ui, {
    path,
    route,
    auth,
    // 화면이 마운트 때마다 읽는 「내 권한」 조회 — 시험 핸들러가 앞에 오도록 뒤에 둔다(MSW 는 server.use 순서대로 본다)
    handlers: [...handlers, permissionsHandler(permissions ?? PIPELINE_PERMISSIONS)],
  });
}

/**
 * 삭제 영향 조회(GET /pipelines/{id}/delete-impact) 핸들러 — 삭제 확인 창이 열릴 때 부른다(WD-170).
 * E2E mockPipelineDeleteImpact 와 같은 값·같은 실패 응답 모양이다. 응답을 바꾸면 impact 의 일부만 넘긴다.
 * @param impact 기본값(임시 데이터셋 0·숨김 없음·진행 중 실행 없음·연쇄 트리거 없음)을 덮을 필드
 * @param status 200 이 아니면 그 상태로 실패시킨다
 */
export function deleteImpactHandler(impact: Partial<PipelineDeleteImpact> = {}, status = 200): RequestHandler {
  const body: PipelineDeleteImpact = {
    tempDatasetCount: 0,
    hasHiddenTempDatasets: false,
    activeExecution: 'NONE',
    downstreamChainTriggers: [],
    ...impact,
  };
  return http.get(`${API}/pipelines/:id/delete-impact`, () =>
    status === 200 ? HttpResponse.json(body) : HttpResponse.json({ status, error: 'Internal Server Error', message: '오류' }, { status }),
  );
}

/**
 * 편집기가 마운트 때마다 읽는 조회 핸들러 — 파이프라인 상세·실행 이력·트리거 목록·트리거 이벤트·데이터셋 목록.
 * E2E setupPipelineEditorMocks 와 같은 값이다(실행 2건: 완료·실패, 트리거 1건, 데이터셋 없음).
 * 상세의 스텝·데이터셋 목록만 시험이 바꿀 수 있다 — 나머지(실행·트리거)는 늘 같다.
 * @param pipelineId 상세를 줄 파이프라인 id
 * @param opts.steps 주면 상세가 이 스텝을 담는다(기본은 팩토리 기본 스텝 2개)
 * @param opts.datasets 주면 데이터셋 목록이 이 데이터셋을 담는다(기본 없음) — 출력·입력 선택에 쓰인다
 */
export function pipelineEditorReadHandlers(
  pipelineId = 1,
  opts: { steps?: PipelineStepResponse[]; datasets?: { id: number; name: string; tableName: string }[] } = {},
): RequestHandler[] {
  const { steps, datasets = [] } = opts;
  return [
    http.get(`${API}/pipelines/${pipelineId}`, () => HttpResponse.json(createPipelineDetail({ id: pipelineId, ...(steps ? { steps } : {}) }))),
    http.get(`${API}/pipelines/${pipelineId}/executions`, () =>
      HttpResponse.json(
        createPageResponse([
          createExecution({ id: 1, pipelineId }),
          createExecution({ id: 2, pipelineId, status: 'FAILED', completedAt: '2024-01-01T00:02:00Z' }),
        ]),
      ),
    ),
    http.get(`${API}/pipelines/${pipelineId}/triggers`, () => HttpResponse.json([createTrigger({ pipelineId })])),
    http.get(`${API}/pipelines/${pipelineId}/trigger-events`, () => HttpResponse.json([])),
    http.get(`${API}/datasets`, () => HttpResponse.json(createPageResponse(datasets, { size: 1000 }))),
  ];
}

/**
 * 트리거 탭이 마운트 때마다 읽는 조회 핸들러 — 트리거 목록·이벤트 목록·데이터셋 목록·「다음 5회」 미리보기(WD-391).
 * E2E setupTriggerTabMocks 와 같은 값이다(미리보기는 서울 09:00 5일치 기본 응답). 편집 창이 읽는 파이프라인 목록은 기본 빈 목록.
 * 시험이 같은 경로를 덮어쓰려면 이 목록보다 앞에 둔다.
 * @param opts.pipelineId 트리거를 읽을 파이프라인 id(기본 1)
 * @param opts.triggers 트리거 목록(기본 빈 목록)
 * @param opts.events 최근 트리거 이벤트(기본 빈 목록)
 * @param opts.datasets 데이터셋 선택 목록에 보일 데이터셋(기본 없음)
 */
export function triggerTabHandlers(
  opts: {
    pipelineId?: number;
    triggers?: TriggerResponse[];
    events?: TriggerEventResponse[];
    datasets?: { id: number; name: string; tableName: string }[];
  } = {},
): RequestHandler[] {
  const { pipelineId = 1, triggers = [], events = [], datasets = [] } = opts;
  return [
    http.get(`${API}/pipelines/${pipelineId}/triggers`, () => HttpResponse.json(triggers)),
    http.get(`${API}/pipelines/${pipelineId}/trigger-events`, () => HttpResponse.json(events)),
    http.get(`${API}/datasets`, () => HttpResponse.json(createPageResponse(datasets, { size: 1000 }))),
    // 편집 창이 열릴 때 연쇄 폼의 선행 후보로 파이프라인 목록을 읽는다 — 기본은 빈 목록
    http.get(`${API}/pipelines`, () => HttpResponse.json(createPageResponse([], { size: 200 }))),
    http.get(TRIGGER_CRON_PREVIEW_PATH, () => HttpResponse.json(createCronPreview())),
  ];
}

/** 캔버스의 스텝 카드(xyflow 노드)들 — 화면에 있는 그대로, 기다리지 않는다 */
export function stepNodes(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('.react-flow__node'));
}

/**
 * 캔버스에 스텝 카드가 나타날 때까지 기다려 그 카드를 돌려준다.
 * @param name 카드에 보이는 스텝 이름 — 없으면 첫 카드
 * @param opts.exact true 면 카드 안 요소의 글자가 name 과 정확히 같은 카드만 — 설명에 이름이 섞인 카드가 잡히지 않게 한다(기본은 글자에 포함)
 */
export async function findStepNode(name?: string, opts: { exact?: boolean } = {}): Promise<HTMLElement> {
  return waitFor(() => {
    const nodes = stepNodes();
    const found =
      name === undefined
        ? nodes[0]
        : nodes.find((n) => (opts.exact ? within(n).queryByText(name, { exact: true }) !== null : n.textContent?.includes(name)));
    expect(found, `스텝 카드 ${name ?? '(첫)'} 없음`).toBeDefined();
    return found as HTMLElement;
  });
}

/**
 * 스텝 카드를 눌러 설정 패널을 연다 — 카드는 실제 xyflow 노드이고 클릭은 onNodeClick(SELECT_STEP)을 부른다.
 * 왜 fireEvent 인가: user-event 의 click 은 mousedown 을 내고 xyflow 의 d3-drag 가 happy-dom 에서 null window 로 터진다. 이 시험은 선택 뒤의 패널을 보는 것이지 끌기를 보는 게 아니다.
 * 카드 안 버튼(nodeButton)을 누르는 시험도 같은 이유로 fireEvent 를 쓴다.
 * @param name 카드에 보이는 스텝 이름 — 없으면 첫 카드
 * @param opts.exact 이름이 정확히 같은 카드만(findStepNode 참고)
 */
export async function selectStepNode(name?: string, opts: { exact?: boolean } = {}): Promise<void> {
  fireEvent.click(await findStepNode(name, opts));
}

/**
 * 스텝 카드 안 버튼(「스텝 삭제」·「다음 스텝 추가」 등)을 aria-label 로 찾는다 — 없으면 카드와 라벨을 밝힌 실패로 끝낸다.
 * 왜 role 조회가 아닌가: xyflow 는 노드 크기를 재기 전(happy-dom 은 못 잰다)까지 노드를 visibility:hidden 으로 둬 접근성 트리에서 빠진다.
 * 누르는 쪽은 selectStepNode 와 같은 이유로 fireEvent.click 을 쓴다.
 * @param node 스텝 카드
 * @param label 버튼의 aria-label
 */
export function nodeButton(node: HTMLElement, label: string): HTMLElement {
  const button = node.querySelector<HTMLElement>(`button[aria-label="${label}"]`);
  expect(button, `스텝 카드 안 「${label}」 버튼`).not.toBeNull();
  return button as HTMLElement;
}

/**
 * 서버처럼 size 를 상한(maxSize, 기본 100)으로 자르고 page 에 맞는 조각을 돌려주는 데이터셋 목록 핸들러(WD-1439) — #732·WD-754.
 * 서버처럼 includeTemp=true 가 없으면 임시(TEMP) 데이터셋을 빼고(건수·페이지도 뺀 결과 기준) 돌려준다.
 * 요청마다 size·includeTemp 를 남겨, 선택 목록이 상한 안에서 페이지를 돌고 임시까지 받으려 하는지 볼 수 있게 한다.
 * @param datasets 서버가 가진 전체 데이터셋
 * @param maxSize 서버 목록 조회 상한(기본 100 — DatasetController 의 Math.min(size, 100))
 */
export function pagedDatasetsHandler(datasets: DatasetResponse[], maxSize = 100) {
  const requestedSizes: number[] = [];
  const includeTempValues: Array<string | null> = [];
  const handler = http.get(`${API}/datasets`, ({ request }) => {
    const params = new URL(request.url).searchParams;
    const reqSize = Number(params.get('size') ?? 20);
    requestedSizes.push(reqSize);
    includeTempValues.push(params.get('includeTemp'));
    const visible = params.get('includeTemp') === 'true' ? datasets : datasets.filter((d) => d.originType !== 'TEMP');
    const size = Math.max(1, Math.min(reqSize, maxSize));
    const pageNo = Math.max(0, Number(params.get('page') ?? 0));
    return HttpResponse.json({
      content: visible.slice(pageNo * size, pageNo * size + size),
      page: pageNo,
      size,
      totalElements: visible.length,
      totalPages: Math.ceil(visible.length / size),
    });
  });
  return { handler, requestedSizes, includeTempValues };
}

/**
 * 실행 이력 목록(GET /pipelines/{id}/executions) 핸들러(WD-1439) — page 번호별로 응답을 정하고, 나간 요청의 주소를 calls 에 쌓는다.
 * 응답을 매 요청마다 시험이 정하므로(상태를 바꿔 가며) 폴링·재조회·오류 전환 시험이 요청 수·page 값을 그대로 센다.
 * @param respond page 번호를 받아 본문(JSON 이 될 값) 또는 Response(오류 응답 등)를 돌려준다
 * @param pipelineId 파이프라인 id(기본 1)
 */
export function executionListHandler(respond: (page: number) => unknown, pipelineId = 1) {
  const calls: URL[] = [];
  const handler = http.get(`${API}/pipelines/${pipelineId}/executions`, ({ request }) => {
    const url = new URL(request.url);
    calls.push(url);
    const result = respond(Number(url.searchParams.get('page') ?? 0));
    return result instanceof Response ? result : HttpResponse.json(result as Parameters<typeof HttpResponse.json>[0]);
  });
  return { handler, calls };
}

/**
 * 실행 상세(GET /pipelines/{id}/executions/{execId}) 핸들러(WD-1439) — 매 요청마다 get() 을 불러 상태 전이(취소 요청 → 취소됨)를 흉내 낸다.
 * @param get 지금 돌려줄 실행 상세
 * @param execId 실행 id
 * @param pipelineId 파이프라인 id(기본 1)
 */
export function executionDetailHandler(get: () => ExecutionDetailResponse, execId: number, pipelineId = 1) {
  const calls: URL[] = [];
  const handler = http.get(`${API}/pipelines/${pipelineId}/executions/${execId}`, ({ request }) => {
    calls.push(new URL(request.url));
    return HttpResponse.json(get());
  });
  return { handler, calls };
}

/** 서버 오류 응답(ErrorResponse 모양) — 시험이 실행 이력·취소 실패를 만들 때 쓴다 */
export function errorResponse(status: number, message: string): Response {
  return HttpResponse.json({ status, error: 'Error', message }, { status });
}

/**
 * 새 파이프라인 저장(POST /pipelines) 붙잡기 — 응답 id 는 저장 뒤 이동한 주소의 조회가 기본 핸들러(pipelineEditorReadHandlers)에 걸리게 한다.
 * @param id 저장 응답의 파이프라인 id(기본 1)
 */
export function captureCreate(id = 1) {
  return captureRequests('post', '/pipelines', () => ({ id, name: '저장됨', steps: [] }));
}

/**
 * 저장 요청 본문의 스텝 — 화면 시험들이 읽는 필드의 합집합이다. 시험마다 필요한 필드만 좁혀 읽으므로 이름 말고는 모두 선택이다.
 * 왜 한 곳인가: 시험 파일마다 같은 모양을 조금씩 달리 다시 적던 것을 모아, 본문 모양이 바뀌면 한 곳만 고치게 한다.
 */
export interface SavedStep {
  id?: number;
  name: string;
  description?: string | null;
  scriptType?: string;
  scriptContent?: string | null;
  loadStrategy?: string;
  outputDatasetId?: number | null;
  inputDatasetIds?: number[];
  dependsOnStepNames?: string[];
  apiConnectionId?: number | null;
  apiConfig?: Record<string, unknown> & {
    path?: string;
    customUrl?: string;
    dataPath?: string;
    inlineAuth?: unknown;
    retry?: { maxRetries?: number };
    timeoutMs?: number;
    maxDurationMs?: number;
    fieldMappings?: Array<{ sourceField: string; targetColumn: string }>;
  };
  aiConfig?: { batchSize?: number; inputColumns?: string[] };
  pythonConfig?: { outputColumns: Array<{ name: string }> };
}

/** 붙잡힌 저장 요청(captureRequests 의 한 호출)의 본문에서 스텝들을 꺼낸다 */
export function savedSteps(call: { body: unknown }): SavedStep[] {
  return (call.body as { steps: SavedStep[] }).steps;
}

/** 툴바(또는 빈 캔버스)의 「스텝 추가」를 눌러 스텝을 더한다 — 새 스텝은 선택돼 패널이 열린다 */
export async function clickAddStep(user: UserEvent): Promise<void> {
  await user.click((await screen.findAllByRole('button', { name: '스텝 추가' }))[0]);
}

/** 스텝 설정 패널의 제목(「스텝 #n: 이름」) — 어느 스텝이 선택됐는지 읽는다 */
export const panelTitle = () => screen.getByTestId('step-config-panel-title');

/** 실행 이력 탭을 연다 */
export async function openExecutionsTab(user: UserEvent): Promise<void> {
  await user.click(await screen.findByRole('tab', { name: '실행 이력' }));
}

/**
 * API 연결 선택 목록(GET /api-connections/selectable) 핸들러 — API 호출 스텝의 연결 선택칸이 읽는다.
 * @param list 선택 목록(기본 빈 목록)
 */
export function connectionsHandler(list: unknown[] = []): RequestHandler {
  return http.get(`${API}/api-connections/selectable`, () => HttpResponse.json(list));
}

/** 실제 API 처럼 본문 없는 204 응답 — 저장·토글·삭제 성공 응답에 쓴다 */
export function noContent(): Response {
  return new HttpResponse(null, { status: 204 });
}

/**
 * 스텝 설명 칸만 바꾸고 저장 버튼을 누른다 — 저장 버튼은 변경이 있어야 켜진다.
 * @param text 설명 칸에 넣을 글자
 */
export async function changeDescriptionAndSave(user: UserEvent, text: string): Promise<void> {
  await fill(user, await screen.findByLabelText('설명', { selector: '#step-description' }), text);
  await user.click(screen.getByRole('button', { name: '저장' }));
}

/**
 * 가운데 버튼 누름 — 새 탭 판정을 타는 mousedown·mouseup·auxclick 한 벌.
 * 왜 한 벌인가: 화면마다 판정이 보는 이벤트가 달라(누름·뗌·보조 클릭) 일부만 내면 판정이 거짓으로 통과하거나 빗나간다.
 */
export function middleClick(el: Element): void {
  fireEvent.mouseDown(el, { button: 1 });
  fireEvent.mouseUp(el, { button: 1 });
  fireEvent(el, new MouseEvent('auxclick', { button: 1, bubbles: true, cancelable: true }));
}

/**
 * 편집기 화면을 앱(App.tsx)과 같은 세 주소(/pipelines/new·/pipelines/:id·/pipelines/:id/executions/:execId)로 올린다.
 * 왜 Routes 인가: 주소가 바뀌어도 같은 라우트 요소가 유지되는 앱 안 이동(행 클릭·재실행·다른 파이프라인)을 그대로 만들기 위해서다.
 * 페이지 모듈은 이 파일이 import 하지 않으므로 시험이 컴포넌트를 넘긴다.
 * @param Page 편집기 페이지 컴포넌트
 * @param opts.path 시작 주소 — 기본은 파이프라인 1 의 편집기
 * @param opts.handlers 이 시험의 핸들러(기본 조회보다 우선)
 * @param opts.readPipelineId 주면 그 파이프라인의 편집기 기본 조회(pipelineEditorReadHandlers)를 핸들러 뒤에 붙인다
 * @param opts.permissions 내 권한 코드 — 기본은 모든 파이프라인 권한
 * @param opts.extraRoutes 같은 Routes 안에 더할 Route 요소(예: 목록 화면 자리)
 * @param opts.outside Routes 밖에 더할 요소(예: 다른 파이프라인으로 가는 링크)
 */
export function renderEditorRoutes(
  Page: ComponentType,
  opts: {
    path?: string;
    handlers: RequestHandler[];
    readPipelineId?: number;
    permissions?: string[];
    extraRoutes?: ReactNode;
    outside?: ReactNode;
  },
): ScreenResult {
  const { path = '/pipelines/1', handlers, readPipelineId, permissions, extraRoutes, outside } = opts;
  return renderPipeline(
    <>
      <Routes>
        {extraRoutes}
        <Route path="/pipelines/new" element={<Page />} />
        <Route path="/pipelines/:id" element={<Page />} />
        <Route path="/pipelines/:id/executions/:execId" element={<Page />} />
      </Routes>
      {outside}
    </>,
    {
      path,
      permissions,
      handlers: readPipelineId === undefined ? handlers : [...handlers, ...pipelineEditorReadHandlers(readPipelineId)],
    },
  );
}

/**
 * 「이 사이에 새 요청이 나가지 않음」 — 요청 수를 읽는 함수가 from 에서 변하지 않음을 본다(expectNoRequest 위임).
 * 왜 따로 두나: 요청 기록이 배열이 아니라 횟수(count)로만 있을 때 임시 배열을 만들어 넘기던 것을 걷어낸다.
 * @param count 지금까지 나간 요청 수를 돌려주는 함수
 * @param from 기다리기 전에 이미 나가 있어야 하는 요청 수
 * @param ms 기다릴 시간 — 기본 300ms
 */
export async function expectNoNewRequests(count: () => number, from: number, ms = 300): Promise<void> {
  await expectNoRequest(() => Array.from({ length: count() }), ms, { from });
}

/** 테스트 호출(미리보기) 성공 응답 기본 틀 — 시험이 덮을 필드만 넘긴다 */
export function previewOk(overrides: Record<string, unknown> = {}) {
  return {
    success: true,
    rawJson: '[]',
    rows: [],
    columns: [],
    totalExtractedRows: 0,
    errorMessage: null,
    resolvedUrl: 'https://example.com/api',
    ...overrides,
  };
}

/**
 * setInterval 만 가짜 타이머로 바꾼다 — 재조회 주기(react-query refetchInterval)만 시계로 앞당기고, 응답·waitFor 가 쓰는 setTimeout 은 실제로 둔다.
 * 반드시 화면을 올리기 전에 부른다(주기는 마운트 때 걸린다). 시험이 끝나면 vi.useRealTimers() 로 되돌려야 한다(afterEach).
 */
export function fakeIntervals(): void {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
}

/** 가짜 시계를 ms 만큼 앞당긴다 — 주기 콜백이 불러 낸 요청이 처리되도록 act 로 감싼다 */
export async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** 진행 중인 조회가 끝날 때까지 기다린다 — waitFor 의 setInterval 이 가짜라 vi.waitFor(안전한 실제 타이머)를 쓴다 */
export async function settled(queryClient: { isFetching: () => number }): Promise<void> {
  await vi.waitFor(() => expect(queryClient.isFetching()).toBe(0), { timeout: 5000 });
}
