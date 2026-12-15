/**
 * 파이프라인 편집기 — API 호출 스텝 설정 화면 시험(WD-1439)
 * pipeline-editor-api-call-step.spec.ts 에서 브라우저가 필요 없는 검증을 옮겼다(WD-1464·WD-1465 이전 WD-681·WD-906·WD-934·WD-935·WD-947·#163·#560).
 * 편집기 페이지를 실제 라우터·MSW 위에 올려 「스텝 추가 → 스텝 카드 선택 → 유형 API 호출 → 입력 → 저장 요청 본문」까지 본다.
 * 패널만 따로 그리지 않는 이유: 저장 본문·차단·스텝 전환이 패널과 편집기 상태가 맞물려야 나오고, 패널 props 가 실제 편집기와 어긋나지 않게 하기 위함이다.
 * E2E 에 남긴 것: 포커스 이동(toBeFocused)을 보는 저장 차단 4건과 CodeMirror 실제 입력이 필요한 1건 — 둘 다 @input.
 */
import { screen, waitFor } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { API_FULL_URL_PLACEHOLDER } from '@/lib/api-connection-form';
import type { ApiConnectionSelectable } from '@/types/api-connection';

import { createStep } from '../../../e2e/factories/pipeline.factory';
import PipelineEditorPage from './PipelineEditorPage';
import {
  API,
  captureCreate,
  captureRequests,
  chooseOption,
  clickAddStep,
  connectionsHandler,
  createGate,
  fill,
  pipelineEditorReadHandlers,
  renderPipeline,
  type SavedStep,
  savedSteps,
  selectStepNode,
  stepNodes,
} from './pipelineTest.test-helpers';

/** 모킹용 API 연결 목록 */
const CONNECTIONS: ApiConnectionSelectable[] = [
  { id: 1, name: '공공 데이터 API', authType: 'API_KEY', baseUrl: 'https://api.data.go.kr' },
  { id: 2, name: '내부 서비스 API', authType: 'BEARER', baseUrl: 'https://internal.example.com' },
];

/** 미리보기 성공 응답 기본 틀 — 시험이 덮을 필드만 넘긴다 */
function previewOk(overrides: Record<string, unknown> = {}) {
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
 * 새 파이프라인 편집기를 열고 스텝 하나를 API 호출 유형으로 바꿔 설정 패널까지 연다.
 * @param extra 시험이 더하는 핸들러(기본 조회보다 앞)
 */
async function openNewApiCallStep(extra: RequestHandler[] = []) {
  const view = renderPipeline(<PipelineEditorPage />, {
    path: '/pipelines/new',
    route: '/pipelines/new',
    handlers: [...extra, connectionsHandler(CONNECTIONS), ...pipelineEditorReadHandlers()],
  });
  const { user } = view;
  await clickAddStep(user);
  await selectStepNode();
  await chooseOption(user, await screen.findByRole('combobox', { name: '스크립트 타입' }), 'API 호출');
  // 지연 로드된 ApiCallStepConfig 의 「기본 설정」 절이 그려질 때까지 기다린다
  await screen.findByText('기본 설정');
  return view;
}

describe('API 호출 스텝 — 기본 설정 표시 (TC-1)', () => {
  it('스텝을 API 호출 유형으로 바꾸면 연결 선택칸·URL 칸·테스트 호출 버튼이 보인다', async () => {
    await openNewApiCallStep();
    expect(screen.getByRole('combobox', { name: /API 연결/ })).toHaveTextContent('직접 입력');
    expect(screen.getByPlaceholderText(API_FULL_URL_PLACEHOLDER)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '테스트 호출' })).toBeInTheDocument();
  });
});

/** 연결 선택칸을 열어 이름이 맞는 연결을 고른다 */
async function chooseConnection(user: UserEvent, name: string) {
  await user.click(screen.getByRole('combobox', { name: /^API 연결/ }));
  await user.click(await screen.findByRole('option', { name: new RegExp(name) }));
}

/** 스텝 이름·파이프라인 이름을 채우고 저장 버튼을 누른다 */
async function savePipeline(user: UserEvent, pipelineName: string, stepName = 'API 호출 스텝') {
  await fill(user, screen.getByRole('textbox', { name: '이름' }), stepName);
  await fill(user, screen.getByRole('textbox', { name: '파이프라인 이름' }), pipelineName);
  await user.click(screen.getByRole('button', { name: '저장' }));
}

/** 직접 입력 URL 을 채운다 */
async function fillUrl(user: UserEvent, url: string) {
  await fill(user, screen.getByPlaceholderText(API_FULL_URL_PLACEHOLDER), url);
}

/** 인증 방식 선택칸(기본값 「없음」) */
function authCombobox(): HTMLElement {
  const found = screen.getAllByRole('combobox').find((c) => c.textContent?.includes('없음'));
  expect(found, '인증 방식 선택칸(없음)').toBeDefined();
  return found as HTMLElement;
}

describe('API 호출 스텝 — 연결 선택 (TC-2~4)', () => {
  it('연결 선택칸에 저장된 연결 목록이 보이고 검색어로 걸러진다', async () => {
    const { user } = await openNewApiCallStep();
    await user.click(screen.getByRole('combobox', { name: 'API 연결 직접 입력' }));

    // WD-1256: 트리거는 「API 연결」 + 지금 값, 팝업(dialog)과 검색 칸은 「API 연결 검색」 이름을 가진다
    expect(await screen.findByRole('dialog', { name: 'API 연결 검색' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'API 연결 검색' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /공공 데이터 API/ })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: /내부 서비스 API/ })).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText('연결 검색...'), '공공');
    await waitFor(() => expect(screen.queryByRole('option', { name: /내부 서비스 API/ })).toBeNull());
    expect(screen.getByRole('option', { name: /공공 데이터 API/ })).toBeInTheDocument();
  });

  it('연결을 고르면 baseUrl 이 읽기 전용으로 보이고 트리거 이름에 고른 연결이 함께 읽힌다', async () => {
    const { user } = await openNewApiCallStep();
    await chooseConnection(user, '공공 데이터 API');

    // WD-1256: aria-label 로 값이 가려지지 않는다
    expect(
      await screen.findByRole('combobox', { name: 'API 연결 공공 데이터 API — https://api.data.go.kr' }),
    ).toBeInTheDocument();
    const baseUrl = screen.getByDisplayValue('https://api.data.go.kr');
    expect(baseUrl).toBeDisabled();
  });

  it('연결을 고른 뒤 추가 경로 칸에 값을 입력할 수 있다', async () => {
    const { user } = await openNewApiCallStep();
    await chooseConnection(user, '공공 데이터 API');

    // 필수 칸이라 「(선택)」이 없다(WD-1465)
    const pathInput = await screen.findByPlaceholderText('/v1/data');
    expect(pathInput).toBeEnabled();
    await fill(user, pathInput, '/v1/data/items');
    expect(pathInput).toHaveValue('/v1/data/items');
  });
});

describe('API 호출 스텝 — 테스트 호출 미리보기 (TC-5·6, WD-947)', () => {
  it('테스트 호출 뒤 실제 호출 URL 과 추출 행 수가 보이고 요청에 연결·경로가 실린다', async () => {
    const preview = captureRequests('post', '/pipelines/api-call/preview', () =>
      previewOk({
        rawJson: '{"items":[{"id":1,"name":"테스트"}]}',
        rows: [{ id: '1', name: '테스트' }],
        columns: ['id', 'name'],
        totalExtractedRows: 1,
        resolvedUrl: 'https://api.data.go.kr/v1/data/items',
      }),
    );
    const { user } = await openNewApiCallStep([preview.handler]);
    await chooseConnection(user, '공공 데이터 API');
    await fill(user, screen.getByPlaceholderText('/v1/data'), '/v1/data/items');
    await user.click(screen.getByRole('button', { name: '테스트 호출' }));

    expect(await screen.findByText('호출 URL')).toBeInTheDocument();
    expect(screen.getByText('https://api.data.go.kr/v1/data/items')).toBeInTheDocument();
    // 「총 <b>1</b>개 행 추출」은 숫자가 별도 span 이라 문단 글자 전체로 맞춘다
    expect(screen.getByText((_, el) => el?.tagName === 'P' && /1.*개 행/.test(el.textContent ?? ''))).toBeInTheDocument();
    expect(preview.calls).toHaveLength(1);
    expect(preview.calls[0].body).toMatchObject({ apiConnectionId: 1, url: '/v1/data/items' });
  });

  // WD-947 리뷰: 원본 모드가 열을 100개에서 잘랐으면(totalColumns > columns 수) 전체 열 수를 알리고, 같으면 그 문구를 보이지 않는다
  it.each([
    [150, true],
    [100, false],
  ])('미리보기 열이 잘렸을 때만 전체 열 수 안내가 보인다 (totalColumns=%i)', async (total, shown) => {
    const columns = Array.from({ length: 100 }, (_, i) => `col_${i}`);
    const preview = captureRequests('post', '/pipelines/api-call/preview', () =>
      previewOk({ rawJson: '[{"col_0":1}]', rows: [{ col_0: 1 }], columns, totalColumns: total, totalExtractedRows: 1, resolvedUrl: 'https://example.com/wide' }),
    );
    const { user } = await openNewApiCallStep([preview.handler]);
    await fillUrl(user, 'https://example.com/wide');
    await user.click(screen.getByRole('button', { name: '테스트 호출' }));

    await screen.findByText('호출 URL');
    const note = screen.queryByText('열 150개 중 앞 100개만 표시합니다');
    if (shown) expect(note).toBeInTheDocument();
    else expect(note).toBeNull();
  });

  it('숨긴 열이 있으면 개수 안내가 보인다 (hiddenColumns=2, WD-947)', async () => {
    const preview = captureRequests('post', '/pipelines/api-call/preview', () =>
      previewOk({ rawJson: '[{"id":1}]', rows: [{ id: 1 }], columns: ['id'], totalColumns: 1, hiddenColumns: 2, totalExtractedRows: 1, resolvedUrl: 'https://example.com/hidden' }),
    );
    const { user } = await openNewApiCallStep([preview.handler]);
    await fillUrl(user, 'https://example.com/hidden');
    await user.click(screen.getByRole('button', { name: '테스트 호출' }));

    await screen.findByText('호출 URL');
    expect(screen.getByText('비밀 값이 들었거나 이름이 너무 긴 열 2개는 숨겼습니다')).toBeInTheDocument();
  });

  it('객체가 아닌 항목뿐이면 열로 보일 수 없다는 안내가 보인다 (WD-947)', async () => {
    const preview = captureRequests('post', '/pipelines/api-call/preview', () =>
      previewOk({ rawJson: '[1,2]', rows: [], columns: [], totalColumns: 0, hiddenColumns: 0, totalExtractedRows: 2, resolvedUrl: 'https://example.com/scalars' }),
    );
    const { user } = await openNewApiCallStep([preview.handler]);
    await fillUrl(user, 'https://example.com/scalars');
    await user.click(screen.getByRole('button', { name: '테스트 호출' }));

    await screen.findByText('호출 URL');
    expect(screen.getByText(/객체가 아닌 항목은 열로 보일 수 없습니다/)).toBeInTheDocument();
  });

  it('테스트 호출이 서버 오류로 실패하면 「호출 실패」가 보인다', async () => {
    const preview = http.post(`${API}/pipelines/api-call/preview`, () =>
      HttpResponse.json({ status: 500, error: 'Internal Server Error', message: '연결 시간이 초과되었습니다' }, { status: 500 }),
    );
    const { user } = await openNewApiCallStep([preview]);
    await fillUrl(user, 'https://api.example.com/v1/data');
    await user.click(screen.getByRole('button', { name: '테스트 호출' }));

    expect(await screen.findByText('호출 실패')).toBeInTheDocument();
  });
});

describe('API 호출 스텝 — 인증과 저장 본문 (WD-681·WD-934, TC-7)', () => {
  it('직접 입력 인증에서 Basic 을 고르면 아이디·비밀번호가 inlineAuth 로 전송된다 (WD-681)', async () => {
    const preview = captureRequests('post', '/pipelines/api-call/preview', () => previewOk({ resolvedUrl: 'https://api.example.com/v1/data' }));
    const { user } = await openNewApiCallStep([preview.handler]);
    await fillUrl(user, 'https://api.example.com/v1/data');

    await chooseOption(user, authCombobox(), 'Basic Auth');
    await fill(user, screen.getByLabelText('아이디'), 'svc-user');
    const password = screen.getByLabelText('비밀번호');
    expect(password).toHaveAttribute('type', 'password');
    await fill(user, password, 'secret-pw');
    await user.click(screen.getByRole('button', { name: '테스트 호출' }));

    await waitFor(() => expect(preview.calls).toHaveLength(1));
    expect((preview.calls[0].body as { inlineAuth?: unknown }).inlineAuth).toMatchObject({
      authType: 'BASIC',
      username: 'svc-user',
      password: 'secret-pw',
    });
  });

  it('직접 입력 인증을 넣은 뒤 저장된 연결로 바꾸면 저장 본문에 inlineAuth 가 없다 (WD-934)', async () => {
    const create = captureCreate();
    const { user } = await openNewApiCallStep([create.handler]);
    await chooseOption(user, authCombobox(), 'API Key');
    await fill(user, screen.getByPlaceholderText('API 키를 입력하세요'), 'secret-key');

    await chooseConnection(user, '공공 데이터 API');
    await fill(user, screen.getByPlaceholderText('/v1/data'), '/data');
    await savePipeline(user, 'API 파이프라인');

    await waitFor(() => expect(create.calls).toHaveLength(1));
    const step = savedSteps(create.calls[0])[0];
    expect(step.apiConnectionId).toBe(1);
    expect(step.apiConfig?.inlineAuth).toBeUndefined();
    expect(step.apiConfig?.path).toBe('/data');
    expect(JSON.stringify(create.calls[0].body)).not.toContain('secret-key');
  });

  it('연결을 골랐다가 직접 입력으로 돌아오면 인증은 없음으로 시작하고 이전 키는 남지 않는다 (WD-934)', async () => {
    const create = captureCreate();
    const { user } = await openNewApiCallStep([create.handler]);
    await chooseOption(user, authCombobox(), 'API Key');
    await fill(user, screen.getByPlaceholderText('API 키를 입력하세요'), 'secret-key');

    // 연결 선택 후 다시 직접 입력으로 복귀
    await chooseConnection(user, '공공 데이터 API');
    await user.click(screen.getByRole('combobox', { name: /^API 연결/ }));
    await user.click(await screen.findByRole('option', { name: /직접 입력/ }));

    expect(authCombobox()).toHaveTextContent('없음');
    await fillUrl(user, 'https://example.com/api');
    await savePipeline(user, 'API 파이프라인');

    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(savedSteps(create.calls[0])[0].apiConfig?.inlineAuth).toBeUndefined();
    expect(JSON.stringify(create.calls[0].body)).not.toContain('secret-key');
  });

  it('연결과 경로를 고른 API 호출 스텝은 올바른 본문으로 저장된다 (TC-7)', async () => {
    const create = captureCreate();
    const { user } = await openNewApiCallStep([create.handler]);
    await chooseConnection(user, '공공 데이터 API');
    await fill(user, screen.getByPlaceholderText('/v1/data'), '/v1/data');
    await savePipeline(user, 'API 파이프라인');

    await waitFor(() => expect(create.calls).toHaveLength(1));
    const body = create.calls[0].body as { name: string; steps: SavedStep[] };
    expect(body.name).toBe('API 파이프라인');
    expect(body.steps).toHaveLength(1);
    expect(body.steps[0].scriptType).toBe('API_CALL');
    expect(body.steps[0].apiConnectionId).toBe(1);
    expect(body.steps[0].apiConfig?.path).toBe('/v1/data');
  });
});

describe('API 호출 스텝 — 스텝을 오가도 헤더 칸이 복원된다 (#163)', () => {
  it('API 스텝 → SQL 스텝 → API 스텝으로 돌아오면 헤더 KV 가 저장된 값으로 복원된다', async () => {
    const apiStep = createStep({
      id: 10,
      name: 'API 스텝',
      scriptType: 'API_CALL',
      scriptContent: '',
      outputDatasetId: undefined,
      outputDatasetName: undefined,
      stepOrder: 0,
      apiConfig: { headers: { 'X-Custom-Key': 'my-value' }, queryParams: {}, method: 'GET', customUrl: 'https://api.example.com' },
    });
    const sqlStep = createStep({ id: 11, name: 'SQL 스텝', scriptContent: 'SELECT 1', outputDatasetId: undefined, outputDatasetName: undefined, stepOrder: 1 });
    renderPipeline(<PipelineEditorPage />, {
      path: '/pipelines/1',
      route: '/pipelines/:id',
      handlers: [connectionsHandler(CONNECTIONS), ...pipelineEditorReadHandlers(1, { steps: [apiStep, sqlStep] })],
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '수정' }));

    await selectStepNode('API 스텝');
    await screen.findByText('기본 설정');
    // SQL 스텝으로 가면 API 호출 패널이 사라진다
    await selectStepNode('SQL 스텝');
    await waitFor(() => expect(screen.queryByText('기본 설정')).toBeNull());
    // 다시 API 스텝 — 패널이 key 로 재마운트돼 최신 apiConfig.headers 로 KV 가 초기화된다(예전엔 빈 상태로 굳었다)
    await selectStepNode('API 스텝');
    await screen.findByText('기본 설정');
    await user.click(screen.getByRole('button', { name: /^헤더$/ }));

    expect(await screen.findByPlaceholderText('Content-Type')).toHaveValue('X-Custom-Key');
    expect(screen.getByPlaceholderText('application/json')).toHaveValue('my-value');
  });
});

/** 고급 설정 절을 펴고 세 숫자 칸을 돌려준다 */
async function openAdvanced(user: UserEvent) {
  await user.click(screen.getByRole('button', { name: /^고급 설정$/ }));
  return {
    retries: await screen.findByLabelText('재시도 횟수'),
    timeout: screen.getByLabelText('요청 타임아웃 (ms)'),
    maxDuration: screen.getByLabelText('최대 실행 시간 (ms)'),
  };
}

/** 칸을 떠난다 — blur 보정(범위 맞추기)이 일어나게 한다 */
async function leave(user: UserEvent) {
  await user.tab();
}

describe('API 호출 스텝 — 고급 설정 숫자 칸 (#560·WD-906)', () => {
  it('재시도 횟수·타임아웃·최대 실행 시간에 범위를 벗어난 값을 쓰면 칸을 떠날 때 범위로 맞춰져 저장된다 (#560)', async () => {
    const create = captureCreate();
    const { user } = await openNewApiCallStep([create.handler]);
    await fillUrl(user, 'https://example.com/api');
    const { retries, timeout, maxDuration } = await openAdvanced(user);

    // 재시도 횟수 상한 초과 → 최대값(10). 음수는 정수 표기가 아니라 WD-906 에서 칸 오류로 처리된다
    await fill(user, retries, '99');
    await leave(user);
    expect(retries).toHaveValue('10');

    // 이미 10 인 칸에 100 을 쳐도(커밋값이 10 으로 클램핑돼 prop 불변) 칸을 떠나면 10 으로 돌아온다
    await fill(user, retries, '100');
    await leave(user);
    expect(retries).toHaveValue('10');

    // 0 타임아웃 → 최소값(1000ms)
    await fill(user, timeout, '0');
    await leave(user);
    expect(timeout).toHaveValue('1000');

    // 과도하게 큰 최대 실행 시간 → 최대값(86400000ms)
    await fill(user, maxDuration, '999999999');
    await leave(user);
    expect(maxDuration).toHaveValue('86400000');

    await savePipeline(user, '클램핑 테스트');
    await waitFor(() => expect(create.calls).toHaveLength(1));
    const apiConfig = savedSteps(create.calls[0])[0].apiConfig;
    expect(apiConfig?.retry?.maxRetries).toBe(10);
    expect(apiConfig?.timeoutMs).toBe(1000);
    expect(apiConfig?.maxDurationMs).toBe(86_400_000);
  });

  it('덜 된 숫자(1e, -)는 최솟값으로 바뀌지 않고 칸 오류가 보이며, 칸을 비우고 5000 을 쳐도 중간에 튀지 않는다 (WD-906)', async () => {
    const create = captureCreate();
    const { user } = await openNewApiCallStep([create.handler]);
    await fillUrl(user, 'https://example.com/api');
    const { retries, timeout } = await openAdvanced(user);

    // 덜 된 숫자 "1e" — 1000 으로 바뀌지 않고 원문 유지 + 오류 문구
    await fill(user, timeout, '1e');
    expect(timeout).toHaveValue('1e');
    expect(timeout).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('정수를 입력하세요')).toBeInTheDocument();

    // 비우고 5000 — 한 글자씩 쳐도 중간에 튀지 않고 5000 그대로
    await user.clear(timeout);
    await user.type(timeout, '5000');
    expect(timeout).toHaveValue('5000');
    expect(screen.queryByText('정수를 입력하세요')).toBeNull();

    // 재시도 칸 "-" — 오류·원문 유지
    await fill(user, retries, '-');
    expect(retries).toHaveValue('-');
    expect(screen.getByText('정수를 입력하세요')).toBeInTheDocument();
    await fill(user, retries, '2');

    await savePipeline(user, '숫자 칸 테스트');
    await waitFor(() => expect(create.calls).toHaveLength(1));
    const apiConfig = savedSteps(create.calls[0])[0].apiConfig;
    expect(apiConfig?.timeoutMs).toBe(5000);
    expect(apiConfig?.retry?.maxRetries).toBe(2);
  });

  it('하한 미만 값은 커밋되지 않고 칸 오류가 보이며 칸을 떠나면 하한으로 맞춰져 1000 이 저장된다 (WD-906)', async () => {
    const create = captureCreate();
    const { user } = await openNewApiCallStep([create.handler]);
    await fillUrl(user, 'https://example.com/api');
    const { timeout } = await openAdvanced(user);

    await fill(user, timeout, '5');
    expect(timeout).toHaveValue('5');
    expect(timeout).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText('1000 이상 입력하세요')).toBeInTheDocument();

    // 칸을 떠나면 하한(1000)으로 올려 맞춰지고 오류가 사라진다
    await leave(user);
    expect(timeout).toHaveValue('1000');
    expect(screen.queryByText('1000 이상 입력하세요')).toBeNull();

    await savePipeline(user, '하한 테스트');
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(savedSteps(create.calls[0])[0].apiConfig?.timeoutMs).toBe(1000);
  });

  it('칸에 들어갔다 나가기만 하면 저장 본문에 기본값(retry·timeoutMs·maxDurationMs)이 새로 실리지 않는다 (WD-906)', async () => {
    const create = captureCreate();
    const { user } = await openNewApiCallStep([create.handler]);
    await fillUrl(user, 'https://example.com/api');
    const { retries, timeout, maxDuration } = await openAdvanced(user);

    // 세 칸에 차례로 들어갔다가 아무것도 치지 않은 채 떠난다 — blur 보정이 갱신을 보내던 문제
    for (const input of [retries, timeout, maxDuration]) {
      await user.click(input);
      await leave(user);
    }

    await savePipeline(user, '탭 통과 테스트');
    await waitFor(() => expect(create.calls).toHaveLength(1));
    const apiConfig = savedSteps(create.calls[0])[0].apiConfig;
    expect(apiConfig?.retry).toBeUndefined();
    expect(apiConfig?.timeoutMs).toBeUndefined();
    expect(apiConfig?.maxDurationMs).toBeUndefined();
  });

  it('오류(1e) 칸이 있는 스텝을 삭제하면 저장 차단이 풀려 남은 스텝으로 저장된다 (WD-906 반려 수정)', async () => {
    const create = captureCreate();
    const { user } = await openNewApiCallStep([create.handler]);
    await fillUrl(user, 'https://example.com/api');
    await fill(user, screen.getByRole('textbox', { name: '이름' }), 'API 스텝 A');
    const { timeout } = await openAdvanced(user);
    await fill(user, timeout, '1e');

    // 두 번째 API 호출 스텝을 더한다 — 새 스텝이 선택돼 A 의 칸은 언마운트된다
    await user.click(screen.getAllByRole('button', { name: '스텝 추가' })[0]);
    await fill(user, await screen.findByRole('textbox', { name: '이름' }), 'API 스텝 B');
    await chooseOption(user, screen.getByRole('combobox', { name: '스크립트 타입' }), 'API 호출');
    await fill(user, await screen.findByPlaceholderText(API_FULL_URL_PLACEHOLDER), 'https://example.com/b');

    // 오류 스텝 A 를 골라 삭제한다
    await selectStepNode('API 스텝 A');
    await waitFor(() => expect(screen.getByRole('textbox', { name: '이름' })).toHaveValue('API 스텝 A'));
    const deleteButtons = screen.getAllByRole('button', { name: '스텝 삭제' });
    await user.click(deleteButtons[deleteButtons.length - 1]);
    await user.click(await screen.findByRole('button', { name: '삭제' }));
    await waitFor(() => expect(stepNodes()).toHaveLength(1));

    await fill(user, screen.getByRole('textbox', { name: '파이프라인 이름' }), '삭제 해제 테스트');
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(create.calls).toHaveLength(1));
    expect(savedSteps(create.calls[0]).map((s) => s.name)).toEqual(['API 스텝 B']);
    expect(screen.queryByText('스텝 설정의 숫자 칸 오류를 고친 뒤 저장하세요.')).toBeNull();
  });
});

/** 테스트 호출 응답을 붙잡아 두고 호출이 서버에 닿은 상태까지 간다 — 시간 지연 대신 시험이 고친 뒤 풀어 결정적으로 재현한다 */
async function startGatedPreview(preview: Record<string, unknown>) {
  const gate = createGate();
  const previewCapture = captureRequests('post', '/pipelines/api-call/preview', async () => {
    await gate.promise;
    return preview;
  });
  const create = captureCreate();
  const view = await openNewApiCallStep([previewCapture.handler, create.handler]);
  await fillUrl(view.user, 'https://example.com/old');
  await view.user.click(screen.getByRole('button', { name: '테스트 호출' }));
  await waitFor(() => expect(previewCapture.calls).toHaveLength(1));
  return { ...view, gate, create };
}

/** 붙잡은 응답을 풀고 「호출 URL」 표시를 기다린 뒤 저장해 저장된 apiConfig 를 돌려준다 */
async function releaseAndSave(ctx: Awaited<ReturnType<typeof startGatedPreview>>) {
  ctx.gate.release();
  await screen.findByText('호출 URL');
  await savePipeline(ctx.user, '미리보기 병합');
  await waitFor(() => expect(ctx.create.calls).toHaveLength(1));
  return savedSteps(ctx.create.calls[0])[0].apiConfig!;
}

/** 붙잡을 미리보기 성공 응답 — 'id' 는 시스템 예약어라 저장 검증에 막혀 item_id 를 쓴다 */
const PREVIEW_OK = previewOk({
  rawJson: '{"items":[{"item_id":1,"name":"a"}]}',
  rows: [{ item_id: '1', name: 'a' }],
  columns: ['item_id', 'name'],
  totalExtractedRows: 1,
  resolvedUrl: 'https://example.com/old',
});

describe('API 호출 스텝 — 테스트 호출 중 고친 설정 (WD-935·WD-1464)', () => {
  it('요청에 들어가지 않는 설정(최대 실행 시간)을 고치면 응답 뒤 고친 값이 남고 매핑이 채워진다', async () => {
    const ctx = await startGatedPreview(PREVIEW_OK);
    // 최대 실행 시간은 미리보기 payload 에 없는 필드 — 요청이 그대로이므로 자동 채움이 일어나야 한다
    const { maxDuration } = await openAdvanced(ctx.user);
    await fill(ctx.user, maxDuration, '7200000');

    const cfg = await releaseAndSave(ctx);
    expect(cfg.customUrl).toBe('https://example.com/old');
    expect(cfg.maxDurationMs).toBe(7_200_000);
    expect(cfg.fieldMappings).toEqual([
      { sourceField: 'item_id', targetColumn: 'item_id' },
      { sourceField: 'name', targetColumn: 'name' },
    ]);
  });

  it('데이터 경로를 고치면 응답 뒤 고친 값이 남고 옛 요청 컬럼으로 매핑을 채우지 않는다', async () => {
    const ctx = await startGatedPreview(PREVIEW_OK);
    await fill(ctx.user, screen.getByPlaceholderText('$.data.items'), '$.edited');

    const cfg = await releaseAndSave(ctx);
    expect(cfg.customUrl).toBe('https://example.com/old');
    expect(cfg.dataPath).toBe('$.edited');
    expect(cfg.fieldMappings ?? []).toEqual([]);
  });

  it('URL 을 고치면 응답 뒤 고친 URL 이 남고 옛 대상 컬럼으로 매핑을 채우지 않는다', async () => {
    const ctx = await startGatedPreview(PREVIEW_OK);
    await fillUrl(ctx.user, 'https://example.com/edited-during-call');

    const cfg = await releaseAndSave(ctx);
    expect(cfg.customUrl).toBe('https://example.com/edited-during-call');
    expect(cfg.fieldMappings ?? []).toEqual([]);
  });

  it('매핑을 직접 채우면 응답 뒤 덮지 않는다', async () => {
    const ctx = await startGatedPreview(PREVIEW_OK);
    // 필드 매핑 절은 기본으로 열려 있고 새 스텝에는 매핑 행이 없다 — 전제를 확인한 뒤 행을 추가한다
    expect(screen.queryByLabelText('응답 필드 1')).toBeNull();
    await ctx.user.click(screen.getByRole('button', { name: '매핑 추가' }));
    await fill(ctx.user, screen.getByLabelText('응답 필드 1'), 'mine');
    await fill(ctx.user, screen.getByLabelText('대상 컬럼 1'), 'my_col');

    const cfg = await releaseAndSave(ctx);
    expect(cfg.fieldMappings?.[0]).toEqual({ sourceField: 'mine', targetColumn: 'my_col' });
    expect(cfg.fieldMappings?.some((m) => m.sourceField === 'item_id' || m.sourceField === 'name')).toBe(false);
  });

  it('자동 채움이 대상 컬럼을 저장 규칙(이름 형식·예약어·중복)에 맞게 정규화해 그대로 저장이 통과한다 (WD-1464)', async () => {
    const ctx = await startGatedPreview(
      previewOk({
        rawJson: '{"items":[{"userId":1,"id":7,"title":"a"}]}',
        rows: [{ userId: '1', id: '7', title: 'a' }],
        columns: ['userId', 'id', 'title'],
        totalExtractedRows: 1,
        resolvedUrl: 'https://example.com/todos',
      }),
    );

    // 저장 요청이 나가야 검증을 통과한 것이다 — 검증에 막히면 releaseAndSave 가 넘지 않는다
    const cfg = await releaseAndSave(ctx);
    expect(cfg.fieldMappings).toEqual([
      { sourceField: 'userId', targetColumn: 'user_id' },
      { sourceField: 'id', targetColumn: 'id_1' },
      { sourceField: 'title', targetColumn: 'title' },
    ]);
  });
});

describe('API 호출 스텝 — 두 API 호출 스텝 사이를 오가면 헤더 칸이 스텝마다 다시 만들어진다 (#163)', () => {
  it('스텝 A 의 헤더를 본 뒤 스텝 B 를 고르면 B 의 헤더가 보인다(재마운트로 옛 칸 상태가 남지 않는다)', async () => {
    const make = (id: number, name: string, header: string) =>
      createStep({
        id,
        name,
        scriptType: 'API_CALL',
        scriptContent: '',
        outputDatasetId: undefined,
        outputDatasetName: undefined,
        stepOrder: id,
        apiConfig: { headers: { [header]: `v-${id}` }, queryParams: {}, method: 'GET', customUrl: 'https://api.example.com' },
      });
    renderPipeline(<PipelineEditorPage />, {
      path: '/pipelines/1',
      route: '/pipelines/:id',
      handlers: [connectionsHandler(CONNECTIONS), ...pipelineEditorReadHandlers(1, { steps: [make(1, '스텝 A', 'X-A'), make(2, '스텝 B', 'X-B')] })],
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: '수정' }));

    await selectStepNode('스텝 A');
    await screen.findByText('기본 설정');
    await user.click(screen.getByRole('button', { name: /^헤더$/ }));
    expect(await screen.findByPlaceholderText('Content-Type')).toHaveValue('X-A');

    // 같은 유형(API 호출)의 다른 스텝으로 바로 간다 — key 가 없으면 같은 인스턴스가 남아 A 의 헤더 칸이 그대로 보인다
    await selectStepNode('스텝 B');
    await waitFor(() => expect(screen.getByRole('textbox', { name: '이름' })).toHaveValue('스텝 B'));
    if (!screen.queryByPlaceholderText('Content-Type')) await user.click(await screen.findByRole('button', { name: /^헤더$/ }));
    await waitFor(() => expect(screen.getByPlaceholderText('Content-Type')).toHaveValue('X-B'));
    expect(screen.getByPlaceholderText('application/json')).toHaveValue('v-2');
  });
});
