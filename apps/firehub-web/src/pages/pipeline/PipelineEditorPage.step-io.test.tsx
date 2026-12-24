/**
 * 파이프라인 편집기 — 스텝 입출력(증분·숨김·임시·100개 초과)과 스텝 선택 화면 시험(WD-1439)
 * 아래 E2E 에서 브라우저가 필요 없는 검증을 옮겼다.
 *  - pipeline-editor-incremental.spec.ts (증분 처리·MERGE·레거시 로드 전략 저장값·재생성 예약·실행 뒤 갱신)
 *  - pipeline-editor-hidden-output.spec.ts (볼 수 없는 출력·입력 데이터셋 — 보안 등급 B1·WD-21·WD-222)
 *  - pipeline-editor-temp-output.spec.ts (출력 목록에서 남의 자동 생성 임시 데이터셋 제외 — WD-224)
 *  - pipeline-editor-many-datasets.spec.ts (데이터셋 100개 초과 — #732·WD-754)
 *  - pipeline-editor-step-select-deferred.spec.ts (스텝 선택 지연 렌더 — WD-1292·WD-1373 중 결과 상태·저장 본문)
 * 편집기 페이지를 실제 라우터·MSW 위에 올리고 스텝 카드(xyflow 노드)를 눌러 패널을 연다 — 패널 props 가 실제 편집기와 같다.
 * E2E 에 남긴 것: 포커스 이동(@input)과, 실제 브라우저의 지연 렌더 스케줄(CPU 늦추기·마이크로태스크 사이 관찰, @platform) —
 *   happy-dom 의 act 는 렌더를 즉시 끝내 지연 중 상태가 보이지 않아 거짓 통과한다. 스크린샷 찍기는 시험 단언이 아니라 옮기지 않았다.
 */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { createColumn, createDataset, createDatasetDetail } from '../../../e2e/factories/dataset.factory';
import { createExecution, createExecutionDetail, createPipelineDetail, createStep } from '../../../e2e/factories/pipeline.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import PipelineEditorPage from './PipelineEditorPage';
import {
  API,
  captureRequests,
  changeDescriptionAndSave,
  chooseOption,
  connectionsHandler,
  createGate,
  expectQueriesSettled,
  fill,
  findToast,
  pagedDatasetsHandler,
  pipelineEditorReadHandlers,
  renderPipeline,
  savedSteps,
  selectStepNode,
  stepNodes,
} from './pipelineTest.test-helpers';

/** 데이터셋 상세 핸들러 — id 별 컬럼을 준다. 목록에 없는 id 는 서버처럼 404 */
function datasetDetailsHandler(byId: Record<number, ReturnType<typeof createDatasetDetail>>) {
  return http.get(`${API}/datasets/:id`, ({ params }) => {
    const detail = byId[Number(params.id)];
    return detail
      ? HttpResponse.json(detail)
      : HttpResponse.json({ status: 404, error: 'Not Found', message: '데이터셋을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.' }, { status: 404 });
  });
}

/** 파이프라인 1 의 스텝 목록·데이터셋 목록 응답을 정해 편집기를 연다 — 저장(PUT)은 put.calls 에 쌓인다 */
function renderEditor(
  steps: ReturnType<typeof createStep>[],
  opts: { datasets?: ReturnType<typeof createDataset>[]; extra?: RequestHandler[] } = {},
) {
  const put = captureRequests('put', '/pipelines/1', () => ({}));
  const datasets = opts.datasets ?? [];
  const view = renderPipeline(<PipelineEditorPage />, {
    path: '/pipelines/1',
    route: '/pipelines/:id',
    handlers: [
      put.handler,
      ...(opts.extra ?? []),
      connectionsHandler(),
      ...pipelineEditorReadHandlers(1, { steps, datasets }),
    ],
  });
  return { ...view, put };
}

/** 「수정」을 눌러 편집 모드로 바꾸고 첫 스텝 카드를 눌러 패널을 연다 */
async function openStepForEdit(user: UserEvent) {
  await user.click(await screen.findByRole('button', { name: '수정' }));
  await selectStepNode();
  await screen.findByTestId('step-config-panel');
}

/** 보기 모드 그대로 첫 스텝 카드를 눌러 패널을 연다 — 재생성 예약은 조회 모드에서도 가능한 운영 동작 */
async function openStepForView() {
  await selectStepNode();
  await screen.findByTestId('step-config-panel');
}

const PK_HINT = '출력 데이터셋에 PK 컬럼을 지정해야 병합을 쓸 수 있습니다';
const SQL = 'SELECT code, name FROM src WHERE _updated_at >= {{last_run_at}}';
const OUTPUT_DATASET_ID = 10;
const OUTPUT_DATASET = createDataset({ id: OUTPUT_DATASET_ID, name: '출력 데이터셋', tableName: 'out_ds' });

/** 출력 데이터셋(10)을 목록·상세에 두고 편집기를 연다 — 출력이 조회자에게 보여야 「볼 수 없는 출력」으로 판정되지 않는다 */
function renderIncremental(step: ReturnType<typeof createStep>, columns: ReturnType<typeof createColumn>[], extra: RequestHandler[] = []) {
  return renderEditor([step], {
    datasets: [OUTPUT_DATASET],
    extra: [
      datasetDetailsHandler({ [OUTPUT_DATASET_ID]: createDatasetDetail({ id: OUTPUT_DATASET_ID, name: '출력 데이터셋', columns }) }),
      ...extra,
    ],
  });
}

function incrementalStep(overrides: Partial<ReturnType<typeof createStep>> = {}) {
  return createStep({
    id: 5,
    scriptContent: SQL,
    loadStrategy: 'MERGE',
    outputDatasetId: OUTPUT_DATASET_ID,
    outputDatasetName: '출력 데이터셋',
    ...overrides,
  });
}

const pkColumns = [createColumn({ id: 1, columnName: 'code', isPrimaryKey: true, columnOrder: 0 })];

describe('스텝 입출력 — 로드 전략과 병합 PK (증분 처리)', () => {
  // WD-1316 리뷰 후속: 레거시 소문자 저장값(merge)도 선택이 「병합」이면 PK 안내가 나와야 한다(원값이 아니라 표준 이름으로 판정)
  it('레거시 소문자 merge 저장값이어도 PK 안내가 보인다', async () => {
    const { user } = renderIncremental(incrementalStep({ loadStrategy: 'merge' }), pkColumns);
    await openStepForEdit(user);

    expect(await screen.findByRole('combobox', { name: '로드 전략' })).toHaveTextContent('병합 (Merge)');
    expect(await screen.findByText('PK: code')).toBeInTheDocument();
  });

  // WD-1316 리뷰 후속: 세 값이 아닌 레거시 저장값(upsert)은 러너와 같게 REPLACE 로 보이고 저장도 REPLACE 로 보낸다
  it('해석할 수 없는 레거시 저장값(upsert)은 전체 교체로 보이고 PUT 은 REPLACE 다', async () => {
    const { user, put } = renderIncremental(incrementalStep({ scriptContent: 'SELECT 1', loadStrategy: 'upsert' }), []);
    await openStepForEdit(user);

    expect(await screen.findByRole('combobox', { name: '로드 전략' })).toHaveTextContent('교체 (Replace)');
    expect(screen.getByText('출력 테이블을 비운 후 새로 생성합니다', { exact: false })).toBeInTheDocument();

    await changeDescriptionAndSave(user, '설명만 바꿈');
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(savedSteps(put.calls[0])[0].loadStrategy).toBe('REPLACE');
  });

  // WD-1316 리뷰 후속: API_CALL 실행기는 「REPLACE 가 아니면 추가」라 해석할 수 없는 저장값(upsert)을 APPEND 로 돌린다.
  // 화면·저장도 실행기와 같게 APPEND 여야 설명만 바꾼 저장 한 번에 쌓인 출력이 교체로 지워지지 않는다
  it('API_CALL 스텝의 해석할 수 없는 레거시 저장값(upsert)은 추가로 보이고 PUT 은 APPEND 다', async () => {
    const step = incrementalStep({
      scriptType: 'API_CALL',
      scriptContent: undefined,
      loadStrategy: 'upsert',
      apiConfig: { customUrl: 'https://example.com/api', method: 'GET', fieldMappings: [{ sourceField: 'a', targetColumn: 'code' }] },
    });
    const { user, put } = renderIncremental(step, [createColumn({ id: 1, columnName: 'code', isPrimaryKey: false, columnOrder: 0 })]);
    await openStepForEdit(user);

    expect(await screen.findByRole('combobox', { name: '로드 전략' })).toHaveTextContent('추가 (Append)');

    await changeDescriptionAndSave(user, '설명만 바꿈');
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(savedSteps(put.calls[0])[0].loadStrategy).toBe('APPEND');
  });

  // WD-1316 리뷰 후속: 운영 PYTHON 러너(실행기 켬)는 원문이 REPLACE 일 때만 맞바꾸므로 해석할 수 없는 저장값(upsert)은 추가로 돈다.
  it('PYTHON 스텝의 해석할 수 없는 레거시 저장값(upsert)은 추가로 보이고 PUT 은 APPEND 다', async () => {
    const step = incrementalStep({ scriptType: 'PYTHON', scriptContent: "print('[]')", loadStrategy: 'upsert' });
    const { user, put } = renderIncremental(step, []);
    await openStepForEdit(user);

    expect(await screen.findByRole('combobox', { name: '로드 전략' })).toHaveTextContent('추가 (Append)');

    await changeDescriptionAndSave(user, '설명만 바꿈');
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(savedSteps(put.calls[0])[0].loadStrategy).toBe('APPEND');
  });

  it('PK가 있는 출력이면 MERGE를 고를 수 있고 PK가 표시되며 저장 payload에 반영된다', async () => {
    const columns = [
      createColumn({ id: 1, columnName: 'code', isPrimaryKey: true, columnOrder: 0 }),
      createColumn({ id: 2, columnName: 'name', isPrimaryKey: false, columnOrder: 1 }),
    ];
    const { user, put } = renderIncremental(incrementalStep({ loadStrategy: 'APPEND' }), columns);
    await openStepForEdit(user);

    const strategy = await screen.findByRole('combobox', { name: '로드 전략' });
    await user.click(strategy);
    const merge = await screen.findByRole('option', { name: '병합 (Merge)' });
    expect(merge).not.toHaveAttribute('aria-disabled', 'true');
    await user.click(merge);

    expect(await screen.findByText('PK: code')).toBeInTheDocument();

    // 저장 → payload에 MERGE가 실제로 담겨야 한다 (값이 화면에만 보이고 안 나가는 결함 방지)
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(savedSteps(put.calls[0])[0].loadStrategy).toBe('MERGE');
  });

  it('PK가 없는 출력이면 MERGE가 비활성화된다', async () => {
    const columns = [
      createColumn({ id: 1, columnName: 'code', isPrimaryKey: false, columnOrder: 0 }),
      createColumn({ id: 2, columnName: 'name', isPrimaryKey: false, columnOrder: 1 }),
    ];
    const { user } = renderIncremental(incrementalStep({ loadStrategy: 'APPEND' }), columns);
    await openStepForEdit(user);

    expect(await screen.findByText(PK_HINT)).toBeInTheDocument();
    await user.click(screen.getByRole('combobox', { name: '로드 전략' }));
    expect(await screen.findByRole('option', { name: '병합 (Merge)' })).toHaveAttribute('aria-disabled', 'true');
  });

  /**
   * 회귀: MERGE PK 안내 문구는 MERGE가 실제로 적용 가능한 스텝(SQL + 출력 데이터셋 지정)에서만 떠야 한다.
   * 이전에는 hasPk가 useDataset(0) 비활성 조회로 인해 무조건 false가 되어, PYTHON/API_CALL/AI_CLASSIFY 스텝이나
   * SQL의 자동 임시 데이터셋 스텝에서도 이 문구가 무의미하게 노출됐다.
   */
  it('MERGE가 적용되지 않는 스텝(출력 데이터셋 미지정)에는 PK 안내 문구가 뜨지 않는다', async () => {
    const step = createStep({
      id: 5,
      scriptType: 'PYTHON',
      scriptContent: 'df = df',
      loadStrategy: 'APPEND',
      outputDatasetId: undefined,
      outputDatasetName: undefined,
    });
    const { user } = renderEditor([step]);
    await openStepForEdit(user);

    const strategy = await screen.findByRole('combobox', { name: '로드 전략' });
    // 출력 데이터셋이 없는 스텝이므로 MERGE 는 여전히 비활성이지만(PK를 정할 곳이 없음) MERGE 전용 PK 안내 문구는 뜨면 안 된다
    expect(screen.queryByText(PK_HINT)).toBeNull();
    await user.click(strategy);
    expect(await screen.findByRole('option', { name: '병합 (Merge)' })).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('스텝 입출력 — 증분 처리 섹션 (재생성 예약·경고)', () => {
  it('증분 스텝은 마지막 처리 시점을 보여주고 재생성을 예약·취소할 수 있다', async () => {
    const step = incrementalStep({ lastRunAt: '2026-09-19T01:00:00Z', fullRebuildPending: false, fullRebuildMode: 'REBUILD_OUTPUT' });
    const reserve = captureRequests('post', '/pipelines/1/steps/5/full-rebuild', () => new HttpResponse(null, { status: 204 }));
    const cancel = captureRequests('delete', '/pipelines/1/steps/5/full-rebuild', () => new HttpResponse(null, { status: 204 }));
    // 상세 조회는 서버처럼 「예약 상태」를 따라간다 — 예약 POST 가 취소 DELETE 보다 많은 동안에만 pending 을 돌려준다.
    // 요청을 먼저 기록한 뒤 응답하므로, 응답 뒤에 나가는 재조회는 항상 갱신된 상태를 본다.
    const pendingDetail = createPipelineDetail({ id: 1, steps: [{ ...step, fullRebuildPending: true }] });
    const stateful = http.get(`${API}/pipelines/1`, () =>
      reserve.calls.length > cancel.calls.length ? HttpResponse.json(pendingDetail) : undefined,
    );
    const { user } = renderIncremental(step, pkColumns, [reserve.handler, cancel.handler, stateful]);
    // 예약은 조회 모드에서도 가능한 운영 동작이라 「수정」 없이 스텝만 선택한다
    await openStepForView();

    expect(await screen.findByText(/마지막 처리 시점:/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '처음부터 다시 만들기' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText(/모든 행을 지우고/)).toBeInTheDocument();
    // WD-426: 출력을 비운 뒤 SQL 을 실행한다는 주의 — SQL 이 출력 자신을 읽는지와 상관없이 늘 보인다.
    expect(
      within(dialog).getByText(
        '이 스텝의 SQL이 출력 데이터셋 자신을 읽으면, 출력을 먼저 비운 뒤 읽습니다(이미 있는 행을 거르는 NOT IN·NOT EXISTS는 처음부터 다시 채워집니다).',
      ),
    ).toBeInTheDocument();
    // 주의는 설명 안에 있어 다이얼로그의 접근 가능한 설명(aria-describedby)으로도 읽힌다.
    expect(dialog).toHaveAccessibleDescription(/출력을 먼저 비운 뒤 읽습니다/);
    await user.click(within(dialog).getByRole('button', { name: '예약' }));

    await waitFor(() => expect(reserve.calls).toHaveLength(1));
    expect(reserve.calls[0].url.pathname).toBe('/api/v1/pipelines/1/steps/5/full-rebuild');

    // 예약 후 재조회(invalidate)는 위 상태형 핸들러가 pending=true 로 답한다
    expect(await screen.findByText('다음 실행 시 전체 재생성 예정')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: '예약 취소' }));
    await waitFor(() => expect(cancel.calls).toHaveLength(1));
    expect(cancel.calls[0].url.pathname).toBe('/api/v1/pipelines/1/steps/5/full-rebuild');
  });

  // WD-1901: 예약·취소가 실패하면 화면에 달라지는 것이 없어 눌리지 않은 듯 보인다 — 토스트로 알리는지 본다.
  // 서버가 이유를 말한 응답(409 message)이면 그 문구가, 응답이 없는 망 오류면 동작별 문구가 보여야 한다.
  const serverRefusal = () =>
    HttpResponse.json({ status: 409, error: 'Conflict', message: '실행 중에는 바꿀 수 없습니다.' }, { status: 409 });

  it.each([
    { name: '망 오류', respond: () => HttpResponse.error(), message: '재생성 예약에 실패했습니다.' },
    { name: '서버 409', respond: serverRefusal, message: '실행 중에는 바꿀 수 없습니다.' },
  ])('재생성 예약이 $name 로 실패하면 알린다', async ({ respond, message }) => {
    const reserve = captureRequests('post', '/pipelines/1/steps/5/full-rebuild', respond);
    const { user } = renderIncremental(
      incrementalStep({ fullRebuildPending: false, fullRebuildMode: 'REBUILD_OUTPUT' }),
      pkColumns,
      [reserve.handler],
    );
    await openStepForView();

    await user.click(await screen.findByRole('button', { name: '처음부터 다시 만들기' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '예약' }));

    expect(await findToast(message)).toBeInTheDocument();
    expect(screen.queryByText('다음 실행 시 전체 재생성 예정')).toBeNull();
  });

  it.each([
    { name: '망 오류', respond: () => HttpResponse.error(), message: '예약 취소에 실패했습니다.' },
    { name: '서버 409', respond: serverRefusal, message: '실행 중에는 바꿀 수 없습니다.' },
  ])('예약 취소가 $name 로 실패하면 알리고 예약 표시가 남는다', async ({ respond, message }) => {
    const cancel = captureRequests('delete', '/pipelines/1/steps/5/full-rebuild', respond);
    const { user } = renderIncremental(
      incrementalStep({ fullRebuildPending: true, fullRebuildMode: 'REBUILD_OUTPUT' }),
      pkColumns,
      [cancel.handler],
    );
    await openStepForView();

    await user.click(await screen.findByRole('button', { name: '예약 취소' }));

    expect(await findToast(message)).toBeInTheDocument();
    expect(screen.getByText('다음 실행 시 전체 재생성 예정')).toBeInTheDocument();
  });

  it('경고가 있으면 표시한다', async () => {
    renderIncremental(incrementalStep({ warnings: ['집계 함수가 포함된 SQL은 증분 처리 시 부분 집계가 될 수 있습니다'] }), pkColumns);
    await openStepForView();

    expect(await screen.findByText('집계 함수가 포함된 SQL은 증분 처리 시 부분 집계가 될 수 있습니다')).toBeInTheDocument();
  });

  it('fullRebuildMode가 null이면 재생성 예약 컨트롤을 제공하지 않는다', async () => {
    renderIncremental(incrementalStep({ lastRunAt: null, fullRebuildPending: false, fullRebuildMode: null }), pkColumns);
    await openStepForView();

    // 증분 처리 섹션 자체는 뜨지만({{last_run_at}} 사용), 예약 버튼은 없어야 한다
    expect(await screen.findByText('증분 처리', { exact: true })).toBeInTheDocument();
    expect(screen.getByText('저장된 SQL 기준으로는 증분 처리 대상이 아니어서 재생성 예약을 제공하지 않습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '처음부터 다시 만들기' })).toBeNull();
    expect(screen.queryByRole('button', { name: '원천 전체 다시 읽기' })).toBeNull();
  });

  /**
   * fullRebuildMode === 'READ_ALL' 전용 회귀. 사용자 DML 스텝은 예약해도 출력을 지우지 않고 원천만 다시 읽는다 —
   * 이 문구가 「출력이 지워지지 않는다」를 정확히 전달하지 못하면 DML 스텝 사용자에게 거짓 약속(출력 재생성)을 하게 된다.
   */
  it('fullRebuildMode가 READ_ALL이면 원천만 다시 읽고 출력은 지우지 않는다는 문구가 표시된다', async () => {
    const { user } = renderIncremental(
      incrementalStep({ lastRunAt: '2026-09-19T01:00:00Z', fullRebuildPending: false, fullRebuildMode: 'READ_ALL' }),
      pkColumns,
    );
    await openStepForView();

    // REBUILD_OUTPUT 라벨(「처음부터 다시 만들기」)이 아니라 READ_ALL 전용 라벨이어야 한다
    const readAll = await screen.findByRole('button', { name: '원천 전체 다시 읽기' });
    expect(screen.queryByRole('button', { name: '처음부터 다시 만들기' })).toBeNull();

    await user.click(readAll);
    const dialog = await screen.findByRole('alertdialog');
    // 출력이 지워지지 않는다는 문구가 있어야 하고, REBUILD_OUTPUT 의 「모든 행을 지우고」 약속이 섞여 들어오면 안 된다
    expect(within(dialog).getByText(/지워지지 않으며/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/모든 행을 지우고/)).toBeNull();
    // 출력을 비우지 않으므로 「먼저 비운 뒤 읽는다」 주의(WD-426)도 없다
    expect(within(dialog).queryByText(/출력을 먼저 비운 뒤 읽습니다/)).toBeNull();
  });
});

describe('스텝 입출력 — 실행이 끝난 뒤 증분 섹션 갱신 (#733)', () => {
  /**
   * 회귀 (#733): 실행이 끝나면 증분 섹션이 서버의 새 상태(예약 소비·책갈피 전진)를 보여줘야 한다.
   * 예전에는 실행 버튼이 실행 목록만 무효화하고 상세(steps 의 lastRunAt/fullRebuildPending)는 다시 불러오지 않아,
   * 이미 소비된 예약이 「다음 실행 시 전체 재생성 예정」 + 「예약 취소」 로 남았다.
   * 실행이 빨리 끝나 실행 목록 재조회가 곧바로 COMPLETED 를 받는(RUNNING 을 한 번도 못 보는) 경우를 재현한다.
   */
  it('실행이 곧바로 끝나도 소비된 재생성 예약이 사라지고 마지막 처리 시점이 갱신된다', async () => {
    const pendingStep = incrementalStep({ lastRunAt: '2026-09-19T01:00:00Z', fullRebuildPending: true, fullRebuildMode: 'REBUILD_OUTPUT' });
    const execute = captureRequests('post', '/pipelines/1/execute', () =>
      createExecution({ id: 474, status: 'PENDING', startedAt: null, completedAt: null }),
    );
    // 실행 POST 이후에는 서버처럼 「실행이 끝난 상태」를 돌려준다 — 실행 목록은 COMPLETED 1건, 상세는 예약이 소비되고 책갈피가 전진한 스텝
    const doneDetail = createPipelineDetail({
      id: 1,
      steps: [{ ...pendingStep, fullRebuildPending: false, lastRunAt: '2026-10-01T00:53:17Z' }],
    });
    const afterExecute = [
      http.get(`${API}/pipelines/1`, () => (execute.calls.length > 0 ? HttpResponse.json(doneDetail) : undefined)),
      http.get(`${API}/pipelines/1/executions`, () =>
        execute.calls.length > 0 ? HttpResponse.json(createPageResponse([createExecution({ id: 474, status: 'COMPLETED' })])) : undefined,
      ),
      // 새 실행(474)의 상세 — 편집기가 실행 상태 줄(WD-1549)에 쓰려고 조회한다
      http.get(`${API}/pipelines/1/executions/474`, () => HttpResponse.json(createExecutionDetail({ id: 474, pipelineId: 1, status: 'COMPLETED' }))),
    ];
    const { user } = renderIncremental(pendingStep, pkColumns, [execute.handler, ...afterExecute]);
    await openStepForView();
    expect(await screen.findByText('다음 실행 시 전체 재생성 예정')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '실행' }));
    await waitFor(() => expect(execute.calls).toHaveLength(1));

    // 소비된 예약 표시가 사라지고, 전진한 책갈피가 보여야 한다
    expect(await screen.findByText(/마지막 처리 시점: 2026-10-01/)).toBeInTheDocument();
    expect(screen.queryByText('다음 실행 시 전체 재생성 예정')).toBeNull();
    expect(screen.queryByRole('button', { name: '예약 취소' })).toBeNull();
  });

  /** 회귀 (#733): 실행 목록 폴링이 RUNNING → COMPLETED 전이를 보면 상세를 다시 불러와야 한다(페이지에 들어왔을 때 이미 실행 중이던 경우). */
  it('실행 중이던 실행이 폴링으로 끝나면 증분 섹션이 갱신된다', { timeout: 20_000 }, async () => {
    const step = incrementalStep({ lastRunAt: '2026-09-19T01:00:00Z', fullRebuildPending: false, fullRebuildMode: 'REBUILD_OUTPUT' });
    // 실행 목록: 첫 조회는 RUNNING, 그다음부터는 COMPLETED. 상세는 COMPLETED 를 본 뒤부터 새 책갈피.
    let listCalls = 0;
    const doneDetail = createPipelineDetail({ id: 1, steps: [{ ...step, lastRunAt: '2026-10-01T00:52:44Z' }] });
    const polling = [
      http.get(`${API}/pipelines/1/executions`, () => {
        listCalls += 1;
        return HttpResponse.json(createPageResponse([createExecution({ id: 475, status: listCalls === 1 ? 'RUNNING' : 'COMPLETED' })]));
      }),
      http.get(`${API}/pipelines/1`, () => (listCalls >= 2 ? HttpResponse.json(doneDetail) : undefined)),
    ];
    renderIncremental(step, pkColumns, polling);
    await openStepForView();
    expect(await screen.findByText(/마지막 처리 시점: 2026-09-19/)).toBeInTheDocument();

    // 폴링 주기(5초) 뒤 COMPLETED 를 받으면 상세가 다시 조회되어 새 책갈피가 보여야 한다
    expect(await screen.findByText(/마지막 처리 시점: 2026-10-01/, {}, { timeout: 12_000 })).toBeInTheDocument();
  });
});

// ───────────────────────── 볼 수 없는 출력·입력 데이터셋 ─────────────────────────

const HIDDEN_OUTPUT_ID = 77;
/** 목록에 없는(볼 수 없는) 입력 데이터셋 — 입력 선택칸이 모르는 id 를 조용히 버리면 저장 한 번에 입력 참조가 사라진다 */
const HIDDEN_INPUT_ID = 78;
const VISIBLE_DATASETS = [
  createDataset({ id: 1, name: '공개 데이터셋', tableName: 'pub' }),
  createDataset({ id: 2, name: '다른 공개 데이터셋', tableName: 'pub2' }),
];
const publicDetails = {
  1: createDatasetDetail({ id: 1, name: '공개 데이터셋', columns: [createColumn({ id: 1, columnName: 'v', columnOrder: 0 })] }),
  2: createDatasetDetail({ id: 2, name: '다른 공개 데이터셋', columns: [createColumn({ id: 1, columnName: 'v', columnOrder: 0 })] }),
};

/**
 * 서버는 볼 수 없는 출력 데이터셋의 이름만 null 로 주고 id 는 그대로 준다. 목록에도 없고 단건 조회는 404 다(핸들러가 없는 id 는 404).
 * @param stepOverrides 스텝 필드 덮어쓰기
 * @param extra 목록 응답을 붙잡는 등 시험이 더하는 핸들러
 */
function renderHiddenEditor(stepOverrides: Partial<ReturnType<typeof createStep>> = {}, extra: RequestHandler[] = []) {
  const step = createStep({
    id: 5,
    name: '숨김 출력 스텝',
    scriptContent: 'SELECT 1 AS v',
    loadStrategy: 'REPLACE',
    outputDatasetId: HIDDEN_OUTPUT_ID,
    outputDatasetName: null,
    inputDatasetIds: [HIDDEN_INPUT_ID, 1],
    ...stepOverrides,
  });
  return renderEditor([step], { datasets: VISIBLE_DATASETS, extra: [datasetDetailsHandler(publicDetails), ...extra] });
}

/**
 * 권한 부족은 오류가 아니다 — 오류 토스트·alert 없음. 저장 성공 토스트는 뜰 수 있어 오류 토스트만 본다.
 * 호출 전에 응답이 처리된 뒤여야 한다 — 저장은 보기 모드 복귀(「수정」 버튼), 조회는 expectQueriesSettled 로 기다린다.
 */
function expectNoErrorSurface() {
  expect(document.querySelector('[data-sonner-toast][data-type="error"]')).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
}

describe('스텝 입출력 — 볼 수 없는 출력·입력 데이터셋', () => {
  it('출력 Select·입력 칩이 잠금 표시되고, 다른 필드만 고쳐 저장해도 숨김 id 가 PUT 에 유지된다', async () => {
    const { user, put } = renderHiddenEditor();
    await openStepForEdit(user);

    // 출력 Select 트리거는 빈 칸·자동 생성 대신 「열람 권한 없음」
    const outputSelect = await screen.findByRole('combobox', { name: '출력 데이터셋' });
    await waitFor(() => expect(outputSelect).toHaveTextContent('열람 권한 없음'));
    expect(screen.queryByText('실행 시 스텝 결과에 맞는 임시 데이터셋이 자동 생성됩니다')).toBeNull();
    // 안내문 + aria-describedby 연결
    const notice = screen.getByText('이 출력 데이터셋을 볼 수 있는 권한이 없습니다. 다른 데이터셋으로 바꾸면 다시 선택할 수 없습니다.');
    expect(notice.id).not.toBe('');
    expect(outputSelect.getAttribute('aria-describedby')).toContain(notice.id);
    // 검증 오류가 아니다
    expect(outputSelect).not.toHaveAttribute('aria-invalid', 'true');

    // 입력 — 보이는 칩(공개 데이터셋) + 잠금 칩 1개, 잠금 칩에는 X 없음. 칩은 콤보박스 아래 선택 목록에 있다(WD-1231)
    const chipList = await screen.findByRole('list', { name: /^선택한 데이터셋/ });
    const lockChip = within(chipList).getByTestId('dataset-restricted');
    expect(lockChip).toHaveTextContent('열람 권한 없음');
    expect(within(lockChip).queryByRole('button')).toBeNull();
    expect(chipList).toHaveTextContent('공개 데이터셋');

    // 보이는 입력 칩을 X 로 제거해도 숨김 입력 id 는 남는다
    await user.click(within(chipList).getByRole('button', { name: '공개 데이터셋 선택 해제' }));
    await waitFor(() => expect(chipList).not.toHaveTextContent('공개 데이터셋'));
    expect(within(chipList).getByTestId('dataset-restricted')).toBeInTheDocument();

    // 다른 필드(스텝 설명)만 고친다
    await changeDescriptionAndSave(user, '설명만 바꾼 저장');
    await waitFor(() => expect(put.calls).toHaveLength(1));
    const saved = savedSteps(put.calls[0])[0];
    expect(saved.description).toBe('설명만 바꾼 저장');
    expect(saved.outputDatasetId).toBe(HIDDEN_OUTPUT_ID);
    expect(saved.inputDatasetIds).toEqual([HIDDEN_INPUT_ID]);
    await screen.findByRole('button', { name: '수정' });
    expectNoErrorSurface();
    expect(document.querySelector('[data-testid="dataset-restricted"].text-destructive')).toBeNull();
  });

  // WD-222: 서버는 첫 실행 뒤 자동 생성 스텝의 출력에 그 스텝의 임시 데이터셋 id 를 채워 주고 outputAutoGenerated 로 알린다.
  // 편집기가 그 id 를 그대로 되돌려 보내면 임시 데이터셋이 명시 출력으로 고정돼, SELECT 열을 바꿔도 다시 만들어지지 않았다.
  it('자동 생성 스텝은 임시 데이터셋 id 가 와도 「자동 생성」으로 보이고 PUT 에 출력 null 을 보낸다 (WD-222)', async () => {
    const { user, put } = renderHiddenEditor({
      outputDatasetId: 2,
      outputDatasetName: '다른 공개 데이터셋',
      outputAutoGenerated: true,
      inputDatasetIds: [1],
    });
    await openStepForEdit(user);

    expect(await screen.findByRole('combobox', { name: '출력 데이터셋' })).toHaveTextContent('자동 생성');
    expect(screen.getByText('실행 시 스텝 결과에 맞는 임시 데이터셋이 자동 생성됩니다')).toBeInTheDocument();

    await changeDescriptionAndSave(user, '열 추가 후 저장');
    await waitFor(() => expect(put.calls).toHaveLength(1));
    const saved = savedSteps(put.calls[0])[0];
    expect(saved.description).toBe('열 추가 후 저장');
    expect(saved.outputDatasetId).toBeNull();
  });

  it('저장된 MERGE 스텝의 숨김 출력 — MERGE 가 유지되고 「PK 지정」 대신 확인 불가 안내', async () => {
    const { user, put } = renderHiddenEditor({ loadStrategy: 'MERGE' });
    await openStepForEdit(user);

    const strategy = await screen.findByRole('combobox', { name: '로드 전략' });
    expect(strategy).toHaveTextContent('병합 (Merge)');
    expect(await screen.findByText('출력 데이터셋을 볼 수 없어 PK를 확인할 수 없습니다')).toBeInTheDocument();
    expect(screen.queryByText(PK_HINT)).toBeNull();
    // MERGE 항목은 현재 값이라 비활성화되지 않는다
    await user.click(strategy);
    const merge = await screen.findByRole('option', { name: '병합 (Merge)' });
    expect(merge).not.toHaveAttribute('data-disabled');
    expect(merge).not.toHaveAttribute('aria-disabled', 'true');
    await user.keyboard('{Escape}');

    await changeDescriptionAndSave(user, 'MERGE 유지 저장');
    await waitFor(() => expect(put.calls).toHaveLength(1));
    const saved = savedSteps(put.calls[0])[0];
    expect(saved.loadStrategy).toBe('MERGE');
    expect(saved.outputDatasetId).toBe(HIDDEN_OUTPUT_ID);
    await screen.findByRole('button', { name: '수정' });
    expectNoErrorSurface();
  });

  it('데이터셋 목록 로딩 중에는 숨김으로 판정하지 않는다(잠금 표시 깜빡임 없음)', async () => {
    // 목록 응답을 시험이 풀 때까지 붙잡는다 — 「로딩 중」 구간이 타이머 없이 고정된다
    const gate = createGate();
    const slowList = http.get(`${API}/datasets`, async () => {
      await gate.promise;
      return HttpResponse.json(createPageResponse(VISIBLE_DATASETS, { size: 1000 }));
    });
    const { user } = renderHiddenEditor({}, [slowList]);
    await openStepForEdit(user);

    // 목록이 아직 오지 않았다 — 잠금 표시·안내문이 없어야 한다
    const outputSelect = await screen.findByRole('combobox', { name: '출력 데이터셋' });
    expect(screen.queryByTestId('dataset-restricted')).toBeNull();
    // 입력 값은 이미 있으므로 로딩 중에도 트리거는 「선택 안 됨」(placeholder)이 아니라 개수 요약을 보인다(WD-1231 리뷰)
    const inputCombo = screen.getByRole('combobox', { name: '입력 데이터셋' });
    expect(inputCombo.textContent).toMatch(/^데이터셋 \d+개 선택됨$/);
    expect(document.querySelector('[data-testid="dataset-selected-list"]')).toBeNull();
    expect(screen.queryByText('이 출력 데이터셋을 볼 수 있는 권한이 없습니다.', { exact: false })).toBeNull();

    // 로드 후에는 잠금 표시
    gate.release();
    expect(await within(await screen.findByRole('list', { name: /^선택한 데이터셋/ })).findByTestId('dataset-restricted')).toBeInTheDocument();
    expect(outputSelect).toHaveTextContent('열람 권한 없음');
  });

  it('숨김 입력이 여럿이면 잠금 칩 하나에 개수를 합산한다', async () => {
    const { user } = renderHiddenEditor({ inputDatasetIds: [HIDDEN_INPUT_ID, 79] });
    await openStepForEdit(user);

    const chipList = await screen.findByRole('list', { name: /^선택한 데이터셋/ });
    expect(await within(chipList).findByTestId('dataset-restricted')).toHaveTextContent('열람 권한 없음 2개');
    expect(screen.getByRole('combobox', { name: '입력 데이터셋' })).toHaveTextContent('데이터셋 2개 선택됨'); // placeholder 대신 요약
  });

  it('AI 분류 스텝의 첫 입력이 숨김이면 「컬럼이 없습니다」 대신 볼 수 없음 안내', async () => {
    const { user, queryClient } = renderHiddenEditor({
      scriptType: 'AI_CLASSIFY',
      scriptContent: '',
      outputDatasetId: 1,
      outputDatasetName: '공개 데이터셋',
      inputDatasetIds: [HIDDEN_INPUT_ID],
      aiConfig: { prompt: '분류', outputColumns: [{ name: 'label', type: 'TEXT' }], inputColumns: ['secret_col'] },
    });
    await openStepForEdit(user);

    // 입력 컬럼 섹션을 펼친다
    await user.click(await screen.findByRole('button', { name: /입력 컬럼/ }));
    expect(await screen.findByTestId('ai-classify-input-restricted')).toHaveTextContent('입력 데이터셋을 볼 수 없어 컬럼을 표시할 수 없습니다');
    expect(screen.queryByText('데이터셋에 컬럼이 없습니다')).toBeNull();
    await expectQueriesSettled(queryClient);
    expectNoErrorSurface();
  });
});

// ───────────────────────── 출력 목록의 자동 생성 임시 데이터셋 ─────────────────────────

/** 다른 파이프라인 스텝이 만든 TEMP */
const FOREIGN_TEMP_ID = 90;
const FOREIGN_TEMP_NAME = '다른 파이프라인 > 추출 (자동생성)';
/** 이 스텝 자신의 TEMP — 목록에는 없다(자동 생성 표시만) */
const OWN_TEMP_ID = 91;

/**
 * 출력이 null 이면 자동 생성 스텝(서버 응답처럼 자기 TEMP id 를 채우고 outputAutoGenerated 로 알린다 — WD-222), 아니면 그 id 로 고정된 스텝.
 */
function renderTempEditor(outputDatasetId: number | null) {
  const foreignTemp = createDataset({ id: FOREIGN_TEMP_ID, name: FOREIGN_TEMP_NAME, tableName: 'ptmp_9_extract', originType: 'TEMP' });
  const step = createStep({
    id: 5,
    name: '쓰기',
    scriptContent: 'SELECT 1 AS v',
    loadStrategy: 'REPLACE',
    outputDatasetId: outputDatasetId ?? OWN_TEMP_ID,
    outputAutoGenerated: outputDatasetId == null,
    outputDatasetName: outputDatasetId === FOREIGN_TEMP_ID ? FOREIGN_TEMP_NAME : '쓰기 (자동생성)',
    inputDatasetIds: [],
  });
  return renderEditor([step], {
    datasets: [createDataset({ id: 1, name: '공개 데이터셋', tableName: 'pub' }), foreignTemp],
    extra: [datasetDetailsHandler({ [FOREIGN_TEMP_ID]: createDatasetDetail({ id: FOREIGN_TEMP_ID, name: FOREIGN_TEMP_NAME, columns: [] }) })],
  });
}

describe('스텝 입출력 — 출력 목록의 자동 생성 임시 데이터셋 (WD-224)', () => {
  // 결함: 출력 Select 에 다른 파이프라인 스텝이 만든 「(자동생성)」 임시 데이터셋이 그대로 나와, 고르면 두 파이프라인이 실행마다 서로의 결과를 덮어썼다.
  it('출력 목록에는 「(자동생성)」 TEMP 가 없고, 입력 목록에는 남아 있다', async () => {
    const { user } = renderTempEditor(null);
    await openStepForEdit(user);

    await user.click(await screen.findByRole('combobox', { name: '출력 데이터셋' }));
    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getByRole('option', { name: '공개 데이터셋' })).toBeInTheDocument();
    expect(within(listbox).getByRole('option', { name: '자동 생성 (임시)' })).toBeInTheDocument();
    expect(within(listbox).queryByText(/\(자동생성\)/)).toBeNull();
    await user.keyboard('{Escape}');

    // 입력 목록은 같은 데이터셋 목록을 그대로 쓴다 — 다른 스텝의 결과를 입력으로 읽는 것은 허용
    await user.click(screen.getByRole('combobox', { name: '입력 데이터셋' }));
    expect(await screen.findByRole('option', { name: /\(자동생성\)/ })).toBeInTheDocument();
  });

  it('이미 남의 TEMP 로 고정된 출력은 현재 값을 보이고 바꿀 방법을 안내한다', async () => {
    const { user } = renderTempEditor(FOREIGN_TEMP_ID);
    await openStepForEdit(user);

    const outputSelect = await screen.findByRole('combobox', { name: '출력 데이터셋' });
    await waitFor(() => expect(outputSelect).toHaveTextContent(FOREIGN_TEMP_NAME));
    const help = await screen.findByTestId('output-foreign-temp-help');
    expect(help).toHaveTextContent('다른 스텝이 자동으로 만든 임시 데이터셋은 출력으로 지정할 수 없습니다');
    expect(help.id).not.toBe('');
    expect(outputSelect.getAttribute('aria-describedby')).toContain(help.id);

    // 자동 생성으로 바꾸면 안내가 사라지고, 목록에서도 TEMP 가 빠진다
    await chooseOption(user, outputSelect, '자동 생성 (임시)');
    await waitFor(() => expect(screen.queryByTestId('output-foreign-temp-help')).toBeNull());
    await user.click(outputSelect);
    expect(within(await screen.findByRole('listbox')).queryByText(/\(자동생성\)/)).toBeNull();
  });
});

// ───────────────────────── 데이터셋 100개 초과 ─────────────────────────

/** 전체 데이터셋 102개 — 마지막 두 개(id 101, 102)는 두 번째 페이지에만 있다 */
const ALL_DATASETS = Array.from({ length: 102 }, (_, i) => createDataset({ id: i + 1, name: `데이터셋 ${i + 1}`, tableName: `ds_${i + 1}` }));
const OUTPUT_ID = 102;
const INPUT_ID = 101;

/** 서버 상한(100)으로 잘라 주는 목록 위에 출력 102·입력 101 을 가진 스텝 편집기를 연다 */
function renderManyDatasetsEditor(datasets = ALL_DATASETS) {
  const paged = pagedDatasetsHandler(datasets);
  const step = createStep({
    id: 5,
    scriptContent: 'SELECT 1 AS v',
    loadStrategy: 'REPLACE',
    outputDatasetId: OUTPUT_ID,
    outputDatasetName: '데이터셋 102',
    inputDatasetIds: [INPUT_ID],
  });
  const view = renderEditor([step], {
    extra: [
      paged.handler,
      datasetDetailsHandler({
        [OUTPUT_ID]: createDatasetDetail({ id: OUTPUT_ID, name: '데이터셋 102', columns: [createColumn({ id: 1, columnName: 'v', columnOrder: 0 })] }),
      }),
    ],
  });
  return { ...view, paged };
}

describe('스텝 입출력 — 데이터셋 100개 초과 (#732·WD-754)', () => {
  // 서버는 목록의 size 를 100 으로 조용히 자른다. 예전 편집기는 size=1000 한 번만 조회해 101 번째 이후 데이터셋이 빠졌고,
  // 그 데이터셋을 이미 출력/입력으로 쓰는 스텝은 빈 칸으로 보였다.
  it('두 번째 페이지에만 있는 출력/입력 데이터셋이 스텝에 이름으로 표시된다', async () => {
    const { user, paged } = renderManyDatasetsEditor();
    await openStepForEdit(user);

    // 이미 지정된 출력 데이터셋(두 번째 페이지)이 빈 칸이 아니라 이름으로 보여야 한다
    await waitFor(() => expect(screen.getByRole('combobox', { name: '출력 데이터셋' })).toHaveTextContent('데이터셋 102'));
    // 입력 데이터셋 콤보박스도 선택된 데이터셋(두 번째 페이지)을 이름으로 보여야 한다
    await waitFor(() => expect(screen.getByRole('list', { name: /^선택한 데이터셋/ })).toHaveTextContent('데이터셋 101'));

    // 서버 상한을 넘는 size 로 한 번에 받으려 하지 않는다(잘리는 것을 전제로 페이지를 순회)
    expect(paged.requestedSizes.length).toBeGreaterThan(1);
    expect(paged.requestedSizes.every((s) => s <= 100)).toBe(true);
  });

  it('출력 데이터셋 목록에 101번째 이후 데이터셋도 포함되어 고를 수 있다', async () => {
    const { user, put } = renderManyDatasetsEditor();
    await openStepForEdit(user);

    const outputSelect = await screen.findByRole('combobox', { name: '출력 데이터셋' });
    await user.click(outputSelect);
    // 첫 페이지 항목 + 두 번째 페이지 항목이 모두 옵션으로 있어야 한다
    expect(await screen.findByRole('option', { name: '데이터셋 1' })).toBeInTheDocument();
    await user.click(await screen.findByRole('option', { name: '데이터셋 101' }));
    expect(outputSelect).toHaveTextContent('데이터셋 101');

    // 선택이 저장 payload 로 실제 전달되는지 확인
    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    expect(savedSteps(put.calls[0])[0].outputDatasetId).toBe(101);
  });

  // WD-754: 서버가 목록에서 임시(TEMP) 데이터셋을 기본으로 숨기게 됐다. 파이프라인은 다른 단계의 임시 결과를 입력으로 읽으므로
  // 선택 목록(useAllDatasets)은 includeTemp=true 로 임시까지 받아야 한다 — 빠지면 임시 입력이 빈 칸이 된다.
  it('입력이 임시(TEMP) 데이터셋이어도 선택 목록이 includeTemp=true 로 받아 이름으로 표시한다 (WD-754)', async () => {
    const withTempInput = ALL_DATASETS.map((d) => (d.id === INPUT_ID ? { ...d, name: '임시 결과 101', originType: 'TEMP' as const } : d));
    const { user, paged } = renderManyDatasetsEditor(withTempInput);
    await openStepForEdit(user);

    await waitFor(() => expect(screen.getByRole('list', { name: /^선택한 데이터셋/ })).toHaveTextContent('임시 결과 101'));
    // 목록 요청(페이지 순회 전부)이 includeTemp=true 를 실었다
    expect(paged.includeTempValues.length).toBeGreaterThan(0);
    expect(paged.includeTempValues.every((v) => v === 'true')).toBe(true);
  });
});

// ───────────────────────── 스텝 선택 뒤 설정 패널 ─────────────────────────

const selectSteps = [
  createStep({ id: 1, name: '스텝-A', stepOrder: 0, dependsOnStepNames: [] }),
  createStep({ id: 2, name: '스텝-B', stepOrder: 1, dependsOnStepNames: ['스텝-A'] }),
];

/** 스텝 이름이 들어 있는 캔버스 카드 */
function nodesWith(text: string): HTMLElement[] {
  return stepNodes().filter((n) => n.textContent?.includes(text));
}

/** 패널이 선택을 따라잡았다 — 지연 렌더 중에는 패널 래퍼에 inert·aria-busy 가 걸린다(WD-1292) */
function expectStepPanelSettled() {
  const region = screen.getByTestId('step-config-panel-region');
  expect(region).not.toHaveAttribute('inert');
  expect(region).not.toHaveAttribute('aria-busy');
}

/** 스텝 둘짜리 편집기를 편집 모드로 열고 카드 둘이 그려질 때까지 기다린다 */
async function renderSelectEditor() {
  const view = renderEditor(selectSteps);
  await view.user.click(await screen.findByRole('button', { name: '수정' }));
  await waitFor(() => expect(stepNodes()).toHaveLength(2));
  return view;
}

/**
 * 스텝 클릭 때 캔버스 강조는 즉시 커밋하고 큰 설정 패널은 지연 값(useDeferredValue)으로 뒤따라 그린다. 지연이 사용자에게 새지 않아야 한다.
 * 지연 중의 inert 순간·초점 복구는 실제 브라우저가 필요해 E2E 에 남았다.
 */
describe('스텝 선택 — 지연 렌더가 끝난 뒤의 상태 (WD-1292)', () => {
  it('빠르게 A→B 클릭 후 바로 타이핑하면 B 의 이름이 바뀐다', async () => {
    const { user } = await renderSelectEditor();
    await selectStepNode('스텝-A');
    await selectStepNode('스텝-B');

    // 패널이 B 를 그릴 때까지 기다린 뒤 입력한다
    const name = await screen.findByDisplayValue('스텝-B');
    expect(name.id).toBe('step-name');
    await fill(user, name, '스텝-B2');

    await waitFor(() => expect(nodesWith('스텝-B2')).toHaveLength(1));
    expect(nodesWith('스텝-A')).toHaveLength(1);
  });

  it('스텝 클릭 뒤 패널이 따라잡으면 inert·aria-busy 가 없다', async () => {
    await renderSelectEditor();
    await selectStepNode('스텝-B');

    expect(await screen.findByDisplayValue('스텝-B')).toBeInTheDocument();
    expectStepPanelSettled();
    expect(document.querySelectorAll('.react-flow__node.selected')).toHaveLength(1);
    expect(nodesWith('스텝-B')[0]).toHaveClass('selected');
  });

  it('빈 캔버스 클릭으로 선택 해제하면 패널이 파이프라인 개요로 돌아가고 inert 가 없다', async () => {
    await renderSelectEditor();
    await selectStepNode('스텝-A');
    expect(await screen.findByTestId('step-config-panel-title')).toBeInTheDocument();

    fireEvent.click(document.querySelector('.react-flow__pane') as HTMLElement);

    await waitFor(() => expect(document.querySelector('#step-name')).toBeNull());
    expectStepPanelSettled();
  });

  it('스텝 2 이름만 바꿔 저장하면 payload 에서 스텝 2 이름만 바뀐다', async () => {
    const { user, put } = await renderSelectEditor();
    await selectStepNode('스텝-B');
    await fill(user, await screen.findByDisplayValue('스텝-B'), '스텝-B2');
    expectStepPanelSettled();

    await user.click(screen.getByRole('button', { name: '저장' }));
    await waitFor(() => expect(put.calls).toHaveLength(1));
    const saved = savedSteps(put.calls[0]);
    expect(saved.map((s) => s.name)).toEqual(['스텝-A', '스텝-B2']);
    // 스텝 1 의 나머지 값은 원래대로다
    expect(saved[0].scriptContent).toBe(selectSteps[0].scriptContent);
  });
});
