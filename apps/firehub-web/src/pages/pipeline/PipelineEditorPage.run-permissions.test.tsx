/**
 * 파이프라인 상세의 권한·실행 버튼 시험(WD-1439) — 아래 E2E(apps/firehub-web/e2e/pages/pipeline)에서 브라우저가 필요 없는 검증을 옮겼다.
 *  - pipeline-detail-permissions.spec.ts 의 상세 쪽(WD-219 — 헤더 실행·수정, 트리거 탭 추가·메뉴, 실행 이력·실행 상세의 실행 취소·재실행, 증분 재생성 예약).
 *    목록·/pipelines/new 권한은 PipelineListPage.test.tsx 의 「목록·생성 경로 권한」 이 맡는다.
 *  - pipeline-readonly-label.spec.ts (#442 — 읽기 전용 상세의 dangling label[for])
 *  - pipeline-execute-double-click.spec.ts (WD-208 — 실행·재실행 더블클릭 중복 방지)
 *  - pipeline-execute-error.spec.ts (WD-110·WD-825 — 실행·재실행 실패 안내)
 * 모두 포커스·기하가 없어 옮겼고 E2E 에는 남기지 않았다. 부재 단언이 공허하지 않도록 화면 내용이 그려지고 조회가 끝난 뒤에 판정하고,
 * 권한이 있는 대조군이 같은 절차에서 버튼을 보이는 것으로 절차가 버튼을 가리지 않음을 보인다.
 */
import { act, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { describe, expect, it } from 'vitest';

import { createColumn, createDataset, createDatasetDetail } from '../../../e2e/factories/dataset.factory';
import {
  createExecution,
  createExecutionDetail,
  createPipelineDetail,
  createStep,
  createStepExecution,
  createTrigger,
} from '../../../e2e/factories/pipeline.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import PipelineEditorPage from './PipelineEditorPage';
import {
  API,
  captureRequests,
  createGate,
  expectNoNewRequests,
  expectQueriesSettled,
  findToast,
  PIPELINE_PERMISSIONS,
  pipelineEditorReadHandlers,
  renderPipeline,
  selectStepNode,
  triggerTabHandlers,
} from './pipelineTest.test-helpers';

/** 조회 전용 권한 — 쓰기·실행·삭제 진입점이 모두 숨는다 */
const READ_ONLY = ['pipeline:read', 'trigger:read', 'dataset:read'];
const PIPELINE_ID = 1;
const RUNNING_EXEC_ID = 7;
const FAILED_EXEC_ID = 8;
const SQL = 'SELECT code FROM src WHERE _updated_at >= {{last_run_at}}';
const OUTPUT_DATASET_ID = 10;

/** 편집기를 주소(상세 또는 실행 상세)에 맞게 올린다 */
function renderAt(path: string, handlers: RequestHandler[], permissions: string[]) {
  const route = path.includes('/executions/') ? '/pipelines/:id/executions/:execId' : '/pipelines/:id';
  return renderPipeline(<PipelineEditorPage />, { path, route, handlers, permissions });
}

/**
 * 상세 모킹 — 증분 SQL 스텝 하나(재생성 예약 컨트롤 대상), 진행 중·실패 실행 하나씩, 트리거 하나.
 * 진행 중 실행이 있어야 실행 이력 행의 「실행 취소」를, 증분 스텝이 있어야 「처음부터 다시 만들기」를 판정할 수 있다.
 */
function detailHandlers(): RequestHandler[] {
  const step = createStep({
    id: 5,
    scriptContent: SQL,
    outputDatasetId: OUTPUT_DATASET_ID,
    outputDatasetName: '출력 데이터셋',
    lastRunAt: '2026-09-19T01:00:00Z',
    fullRebuildPending: false,
    fullRebuildMode: 'REBUILD_OUTPUT',
  });
  return [
    http.get(`${API}/pipelines/${PIPELINE_ID}`, () => HttpResponse.json(createPipelineDetail({ id: PIPELINE_ID, steps: [step] }))),
    http.get(`${API}/pipelines/${PIPELINE_ID}/executions`, () =>
      HttpResponse.json(
        createPageResponse([
          createExecution({ id: RUNNING_EXEC_ID, pipelineId: PIPELINE_ID, status: 'RUNNING', completedAt: null }),
          createExecution({ id: FAILED_EXEC_ID, pipelineId: PIPELINE_ID, status: 'FAILED', completedAt: '2024-01-01T00:02:00Z' }),
        ]),
      ),
    ),
    http.get(`${API}/pipelines/${PIPELINE_ID}/executions/${RUNNING_EXEC_ID}`, () =>
      HttpResponse.json(
        createExecutionDetail({
          id: RUNNING_EXEC_ID,
          pipelineId: PIPELINE_ID,
          status: 'RUNNING',
          completedAt: null,
          cancelRequestedAt: null,
          cancelRequestedBy: null,
          stepExecutions: [createStepExecution({ id: 1, stepId: 5, status: 'RUNNING', completedAt: null, outputRows: null, log: null })],
        }),
      ),
    ),
    http.get(`${API}/pipelines/${PIPELINE_ID}/executions/${FAILED_EXEC_ID}`, () =>
      HttpResponse.json(
        createExecutionDetail({
          id: FAILED_EXEC_ID,
          pipelineId: PIPELINE_ID,
          status: 'FAILED',
          completedAt: '2024-01-01T00:02:00Z',
          stepExecutions: [createStepExecution({ id: 2, stepId: 5, status: 'FAILED' })],
        }),
      ),
    ),
    http.get(`${API}/datasets/${OUTPUT_DATASET_ID}`, () =>
      HttpResponse.json(
        createDatasetDetail({
          id: OUTPUT_DATASET_ID,
          name: '출력 데이터셋',
          columns: [createColumn({ id: 1, columnName: 'code', isPrimaryKey: true, columnOrder: 0 })],
        }),
      ),
    ),
    ...triggerTabHandlers({
      pipelineId: PIPELINE_ID,
      triggers: [createTrigger({ id: 3, pipelineId: PIPELINE_ID, name: '매일 실행' })],
      datasets: [createDataset({ id: OUTPUT_DATASET_ID, name: '출력 데이터셋', tableName: 'out_ds' })],
    }),
  ];
}

/** 상세(개요)를 열고 파이프라인 이름이 그려지고 조회가 끝날 때까지 기다린다 — 부재 단언 전 준비 절차 */
async function openOverview(permissions: string[]) {
  const view = renderAt(`/pipelines/${PIPELINE_ID}`, detailHandlers(), permissions);
  expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(createPipelineDetail().name);
  await expectQueriesSettled(view.queryClient);
  return view;
}

/** 트리거 탭을 열고 트리거 이름이 그려지고 조회가 끝날 때까지 기다린다 */
async function openTriggers(permissions: string[]) {
  const view = await openOverview(permissions);
  await view.user.click(screen.getByRole('tab', { name: '트리거' }));
  expect(await screen.findByText('매일 실행', { exact: true })).toBeVisible();
  await expectQueriesSettled(view.queryClient);
  return view;
}

/** 트리거 카드의 ⋯ 메뉴 버튼 */
const triggerMenuButton = () => screen.queryByRole('button', { name: '트리거 "매일 실행" 작업' });

describe('파이프라인 상세 — 권한별 쓰기 진입점 노출 (pipeline-detail-permissions.spec, WD-219)', () => {
  it('조회 전용이면 헤더 「실행」「수정」이 없고 이름·탭은 그대로 보인다', async () => {
    await openOverview(READ_ONLY);

    expect(screen.queryByRole('button', { name: '실행' })).toBeNull();
    expect(screen.queryByRole('button', { name: '수정' })).toBeNull();
    // 조회 동작은 그대로 — 탭 전환이 가능하다
    expect(screen.getByRole('tab', { name: '실행 이력' })).toBeVisible();
  });

  it('모든 권한이 있으면 같은 준비 후 헤더 「실행」「수정」이 보인다(대조군)', async () => {
    await openOverview(PIPELINE_PERMISSIONS);

    expect(await screen.findByRole('button', { name: '실행' })).toBeVisible();
    expect(screen.getByRole('button', { name: '수정' })).toBeVisible();
  });

  it('pipeline:execute 만 있으면 「실행」만, pipeline:write 만 있으면 「수정」만 보인다', async () => {
    const first = await openOverview([...READ_ONLY, 'pipeline:execute']);
    expect(await screen.findByRole('button', { name: '실행' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '수정' })).toBeNull();
    first.unmount();

    await openOverview([...READ_ONLY, 'pipeline:write']);
    expect(await screen.findByRole('button', { name: '수정' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '실행' })).toBeNull();
  });

  it('조회 전용이면 트리거 탭에 「트리거 추가」와 ⋯ 메뉴가 없고 트리거 목록은 보인다', async () => {
    await openTriggers(READ_ONLY);

    expect(screen.queryByRole('button', { name: '새 트리거' })).toBeNull();
    expect(triggerMenuButton()).toBeNull();
    expect(screen.getByText('최근 트리거 이벤트')).toBeVisible();
  });

  it('트리거 쓰기·삭제 권한이 있으면 「트리거 추가」와 ⋯ 메뉴(편집·비활성화·삭제)가 보인다(대조군)', async () => {
    const { user } = await openTriggers(PIPELINE_PERMISSIONS);

    expect(await screen.findByRole('button', { name: '새 트리거' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: '트리거 "매일 실행" 작업' }));
    expect(await screen.findByRole('menuitem', { name: '편집' })).toBeVisible();
    expect(screen.getByRole('menuitem', { name: '비활성화' })).toBeVisible();
    expect(screen.getByRole('menuitem', { name: '삭제' })).toBeVisible();
  });

  it('trigger:write 만 있으면 메뉴에 편집·비활성화만 있고 삭제는 없다', async () => {
    const { user } = await openTriggers([...READ_ONLY, 'trigger:write']);

    expect(await screen.findByRole('button', { name: '새 트리거' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: '트리거 "매일 실행" 작업' }));
    expect(await screen.findByRole('menuitem', { name: '편집' })).toBeVisible();
    expect(screen.getByRole('menuitem', { name: '비활성화' })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: '삭제' })).toBeNull();
  });

  it('trigger:delete 만 있으면 「트리거 추가」는 없고 메뉴에 삭제만 있다', async () => {
    const { user } = await openTriggers([...READ_ONLY, 'trigger:delete']);

    expect(screen.queryByRole('button', { name: '새 트리거' })).toBeNull();
    await user.click(await screen.findByRole('button', { name: '트리거 "매일 실행" 작업' }));
    expect(await screen.findByRole('menuitem', { name: '삭제' })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: '편집' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /활성화/ })).toBeNull();
  });

  it('실행 이력 행의 「실행 취소」는 pipeline:execute 가 있을 때만 보인다', async () => {
    const rowCancel = () => screen.queryByRole('button', { name: `실행 #${RUNNING_EXEC_ID} 실행 취소` });

    const first = await openOverview(READ_ONLY);
    await first.user.click(screen.getByRole('tab', { name: '실행 이력' }));
    expect(await screen.findByRole('cell', { name: String(RUNNING_EXEC_ID) })).toBeVisible();
    await expectQueriesSettled(first.queryClient);
    expect(rowCancel()).toBeNull();
    first.unmount();

    // 대조군 — 같은 절차에서 실행 권한이 있으면 진행 중 행에 버튼이 보인다
    const second = await openOverview([...READ_ONLY, 'pipeline:execute']);
    await second.user.click(screen.getByRole('tab', { name: '실행 이력' }));
    expect(await screen.findByRole('cell', { name: String(RUNNING_EXEC_ID) })).toBeVisible();
    expect(await screen.findByRole('button', { name: `실행 #${RUNNING_EXEC_ID} 실행 취소` })).toBeVisible();
  });

  it('실행 상세의 「재실행」「실행 취소」는 pipeline:execute 가 있을 때만 보인다', async () => {
    /** 실행 상세를 열고 그래프·이름이 그려지고 조회가 끝날 때까지 기다린다 */
    async function openExecution(execId: number, permissions: string[]) {
      const view = renderAt(`/pipelines/${PIPELINE_ID}/executions/${execId}`, detailHandlers(), permissions);
      expect(await screen.findByRole('heading', { level: 1 })).toHaveTextContent(createPipelineDetail().name);
      await waitFor(() => expect(document.querySelector('.react-flow__node')).not.toBeNull());
      await expectQueriesSettled(view.queryClient);
      return view;
    }
    const rerun = () => screen.queryByRole('button', { name: '현재 설정으로 다시 실행' });
    const cancel = () => screen.queryByRole('button', { name: '실행 취소' });

    // 끝난 실행 — 재실행
    const a = await openExecution(FAILED_EXEC_ID, READ_ONLY);
    expect(rerun()).toBeNull();
    a.unmount();
    // 진행 중 실행 — 실행 취소
    const b = await openExecution(RUNNING_EXEC_ID, READ_ONLY);
    expect(cancel()).toBeNull();
    b.unmount();

    // 대조군
    const c = await openExecution(FAILED_EXEC_ID, [...READ_ONLY, 'pipeline:execute']);
    expect(await screen.findByRole('button', { name: '현재 설정으로 다시 실행' })).toBeVisible();
    c.unmount();
    await openExecution(RUNNING_EXEC_ID, [...READ_ONLY, 'pipeline:execute']);
    expect(await screen.findByRole('button', { name: '실행 취소' })).toBeVisible();
  });

  it('증분 처리 「처음부터 다시 만들기」는 pipeline:write 가 있을 때만 보인다(조회 모드)', async () => {
    const rebuild = () => screen.queryByRole('button', { name: '처음부터 다시 만들기' });

    const first = await openOverview(READ_ONLY);
    await selectStepNode();
    expect(await screen.findByText(/마지막 처리 시점:/)).toBeVisible();
    await expectQueriesSettled(first.queryClient);
    expect(rebuild()).toBeNull();
    first.unmount();

    // 대조군 — 수정 모드로 들어가지 않은 조회 모드에서도 쓰기 권한이 있으면 예약할 수 있다
    await openOverview([...READ_ONLY, 'pipeline:write']);
    await selectStepNode();
    expect(await screen.findByText(/마지막 처리 시점:/)).toBeVisible();
    expect(await screen.findByRole('button', { name: '처음부터 다시 만들기' })).toBeVisible();
  });
});

describe('읽기 전용 파이프라인 상세 — 라벨 연결 (pipeline-readonly-label.spec, #442)', () => {
  /**
   * 화면 안의 모든 label[for] 가 실제로 존재하는 요소를 가리키는지 본다 — 「설명」 라벨이 읽기 전용에서 짝 입력 없이 남았던 결함(#442)의 회귀.
   * 설명 하나가 아니라 화면 전체를 훑어 같은 부류가 다른 곳에 생겨도 잡는다.
   */
  it('읽기 전용 파이프라인 상세에 dangling label[for] 이 없다', async () => {
    const { queryClient } = renderAt(
      '/pipelines/36',
      [
        http.get(`${API}/pipelines/36`, () =>
          HttpResponse.json(createPipelineDetail({ id: 36, name: '읽기 전용 파이프라인', description: '설명 텍스트', steps: [] })),
        ),
        ...pipelineEditorReadHandlers(36),
      ],
      PIPELINE_PERMISSIONS,
    );

    // 읽기 전용 진입 확인 — 「설명」 라벨 텍스트가 그려질 때까지 기다린다
    expect((await screen.findAllByText('설명', { exact: true }))[0]).toBeVisible();
    await expectQueriesSettled(queryClient);

    const dangling = Array.from(document.querySelectorAll<HTMLLabelElement>('label[for]'))
      .filter((l) => !document.getElementById(l.htmlFor))
      .map((l) => l.htmlFor);
    expect(dangling, `가리키는 id 가 DOM 에 없는 label[for]: ${dangling.join(', ')}`).toEqual([]);
  });
});

/** 실패한 실행 2번의 상세 — 「현재 설정으로 다시 실행」 이 보이는 화면 */
const failedExecutionHandler = () =>
  http.get(`${API}/pipelines/1/executions/2`, () =>
    HttpResponse.json(
      createExecutionDetail({
        id: 2,
        pipelineId: 1,
        status: 'FAILED',
        stepExecutions: [createStepExecution({ id: 1, stepName: '데이터 추출', status: 'FAILED' })],
        startedAt: '2024-01-01T00:00:00Z',
        completedAt: '2024-01-01T00:02:00Z',
      }),
    ),
  );

describe('파이프라인 실행 — 더블클릭 중복 방지 (pipeline-execute-double-click.spec, WD-208)', () => {
  const RUNNING_BODY = {
    id: 99,
    pipelineId: 1,
    status: 'RUNNING',
    triggeredBy: 'MANUAL',
    executedBy: 'testuser',
    startedAt: '2024-01-01T00:10:00Z',
    completedAt: null,
    errorMessage: null,
  };

  /** 실행이 시작되면 편집기가 새 실행(99)의 상세를 조회한다(WD-1549 실행 상태 줄) — 핸들러가 없으면 MSW 가 시험을 실패시킨다 */
  const runningDetailHandler = http.get(`${API}/pipelines/1/executions/99`, () =>
    HttpResponse.json(createExecutionDetail({ id: 99, pipelineId: 1, status: 'RUNNING', completedAt: null })),
  );

  /** POST /pipelines/1/execute — 첫 호출은 gate 가 풀릴 때까지 응답을 붙잡아 「요청 진행 중」 구간을 만든다. 두 번째부터는 곧바로 응답 */
  function executeHandler() {
    const gate = createGate();
    const state = { count: 0 };
    const handler = http.post(`${API}/pipelines/1/execute`, async () => {
      state.count += 1;
      if (state.count === 1) await gate.promise;
      return HttpResponse.json(RUNNING_BODY);
    });
    return { handler, state, release: gate.release };
  }

  /**
   * 한 act 안에서 클릭을 두 번 낸다 — 첫 클릭의 상태 변경(버튼 잠금)이 화면에 반영되기 전에 두 번째 클릭이 들어오는 경우다.
   * 왜 user.dblClick 이 아닌가: user-event 는 클릭 사이에 다시 그리기를 흘려 두 번째 클릭이 이미 잠긴 버튼에 닿아, 가드(ref)를 빼도 통과한다.
   */
  function doubleClickBeforeRerender(button: HTMLElement) {
    act(() => {
      button.click();
      button.click();
    });
  }

  it('「실행」 버튼을 더블클릭해도 실행 API 는 한 번만 호출된다', async () => {
    const exec = executeHandler();
    renderAt('/pipelines/1', [exec.handler, runningDetailHandler, ...pipelineEditorReadHandlers(1)], PIPELINE_PERMISSIONS);
    const executeBtn = await screen.findByRole('button', { name: '실행' });
    // 잠금은 aria-disabled 로만 걸려 toBeEnabled 는 늘 통과한다 — 속성으로 풀림을 본다
    await waitFor(() => expect(executeBtn).not.toHaveAttribute('aria-disabled'));

    doubleClickBeforeRerender(executeBtn);
    await waitFor(() => expect(exec.state.count).toBeGreaterThanOrEqual(1));
    exec.release();

    // 요청이 끝나 성공 토스트가 뜬 뒤에도 호출은 1회여야 한다
    await findToast('파이프라인 실행이 시작되었습니다.');
    await expectNoNewRequests(() => exec.state.count, 1);
  });

  it('요청이 끝난 뒤에는 「실행」을 다시 누를 수 있다', async () => {
    const exec = executeHandler();
    const { user } = renderAt('/pipelines/1', [exec.handler, runningDetailHandler, ...pipelineEditorReadHandlers(1)], PIPELINE_PERMISSIONS);
    const executeBtn = await screen.findByRole('button', { name: '실행' });

    await user.click(executeBtn);
    await waitFor(() => expect(exec.state.count).toBe(1));
    exec.release();
    // 첫 요청이 끝나 버튼 잠금이 풀리면 두 번째 실행이 정상적으로 나간다(플래그 해제 확인)
    // aria-disabled 로 잠근 버튼은 toBeEnabled 를 늘 통과해 기다림이 헛돌므로 속성이 사라지는지를 기다린다(WD-1980)
    await waitFor(() => expect(screen.getByRole('button', { name: '실행' })).not.toHaveAttribute('aria-disabled'));
    await user.click(screen.getByRole('button', { name: '실행' }));
    await waitFor(() => expect(exec.state.count).toBe(2));
  });

  it('「실행」 요청 중에는 disabled 가 아니라 aria-disabled 로 잠근다 (WD-1980)', async () => {
    const exec = executeHandler();
    const { user } = renderAt('/pipelines/1', [exec.handler, runningDetailHandler, ...pipelineEditorReadHandlers(1)], PIPELINE_PERMISSIONS);
    const executeBtn = await screen.findByRole('button', { name: '실행' });

    await user.click(executeBtn);
    await waitFor(() => expect(exec.state.count).toBe(1));
    // disabled 는 누른 버튼의 초점을 body 로 떨어뜨린다 — 잠금은 aria-disabled 로만 건다
    expect(executeBtn).toHaveAttribute('aria-disabled', 'true');
    expect(executeBtn).not.toHaveAttribute('disabled');

    exec.release();
    await waitFor(() => expect(executeBtn).not.toHaveAttribute('aria-disabled'));
  });

  it('「재실행」 요청 중에는 disabled 가 아니라 aria-disabled 로 잠근다 (WD-1980)', async () => {
    const exec = executeHandler();
    const { user, location } = renderAt(
      '/pipelines/1/executions/2',
      [exec.handler, failedExecutionHandler(), runningDetailHandler, ...pipelineEditorReadHandlers(1)],
      PIPELINE_PERMISSIONS,
    );
    const rerunBtn = await screen.findByRole('button', { name: '현재 설정으로 다시 실행' });

    await user.click(rerunBtn);
    await waitFor(() => expect(exec.state.count).toBe(1));
    // disabled 는 누른 버튼의 초점을 body 로 떨어뜨린다 — 잠금은 aria-disabled 로만 건다
    expect(rerunBtn).toHaveAttribute('aria-disabled', 'true');
    expect(rerunBtn).not.toHaveAttribute('disabled');

    exec.release();
    await waitFor(() => expect(location()).toMatch(/\/pipelines\/1\/executions\/99$/));
  });

  it('「재실행」 버튼을 더블클릭해도 실행 API 는 한 번만 호출된다', async () => {
    const exec = executeHandler();
    const { location } = renderAt(
      '/pipelines/1/executions/2',
      [
        exec.handler,
        failedExecutionHandler(),
        http.get(`${API}/pipelines/1/executions/99`, () =>
          HttpResponse.json(createExecutionDetail({ id: 99, pipelineId: 1, status: 'RUNNING', stepExecutions: [] })),
        ),
        ...pipelineEditorReadHandlers(1),
      ],
      PIPELINE_PERMISSIONS,
    );
    const rerunBtn = await screen.findByRole('button', { name: '현재 설정으로 다시 실행' });
    await waitFor(() => expect(rerunBtn).not.toHaveAttribute('aria-disabled'));

    doubleClickBeforeRerender(rerunBtn);
    await waitFor(() => expect(exec.state.count).toBeGreaterThanOrEqual(1));
    exec.release();

    await waitFor(() => expect(location()).toMatch(/\/pipelines\/1\/executions\/99$/));
    await expectNoNewRequests(() => exec.state.count, 1);
  });
});

describe('파이프라인 실행 — 실패 안내 (pipeline-execute-error.spec, WD-110·WD-825)', () => {
  const INACTIVE_MESSAGE = '비활성 파이프라인은 실행할 수 없습니다. 파이프라인 편집에서 활성화한 뒤 다시 실행하세요.';
  const RUNNING_MESSAGE = '이미 실행 중인 파이프라인입니다. 끝나면 실행 이력에서 결과를 확인하세요.';
  const RUNNING_409_BODY = { status: 409, error: 'Conflict', code: 'PIPELINE_ALREADY_RUNNING', message: RUNNING_MESSAGE };
  const DENIED = '이 파이프라인이 읽는 데이터셋의 보안 등급이 내 등급보다 높아 실행할 수 없습니다.';

  it('비활성 파이프라인을 실행하면 서버 사유가 토스트에 보인다', async () => {
    const exec = captureRequests('post', '/pipelines/1/execute', () =>
      HttpResponse.json({ status: 409, error: 'Conflict', message: INACTIVE_MESSAGE }, { status: 409 }),
    );
    const { user } = renderAt('/pipelines/1', [exec.handler, ...pipelineEditorReadHandlers(1)], PIPELINE_PERMISSIONS);
    await user.click(await screen.findByRole('button', { name: '실행' }));

    await waitFor(() => expect(exec.calls).toHaveLength(1));
    await findToast(INACTIVE_MESSAGE);
    expect(screen.queryByText('파이프라인 실행에 실패했습니다.')).toBeNull();
  });

  it('사유 없는 실패는 고정 문구로 안내한다', async () => {
    const exec = captureRequests('post', '/pipelines/1/execute', () => HttpResponse.json({}, { status: 500 }));
    const { user } = renderAt('/pipelines/1', [exec.handler, ...pipelineEditorReadHandlers(1)], PIPELINE_PERMISSIONS);
    await user.click(await screen.findByRole('button', { name: '실행' }));

    await findToast('파이프라인 실행에 실패했습니다.');
  });

  it('재실행이 보안 등급으로 거부되면 서버 사유가 토스트에 보인다', async () => {
    const exec = captureRequests('post', '/pipelines/1/execute', () =>
      HttpResponse.json({ status: 403, error: 'Forbidden', message: DENIED }, { status: 403 }),
    );
    const { user } = renderAt(
      '/pipelines/1/executions/2',
      [exec.handler, failedExecutionHandler(), ...pipelineEditorReadHandlers(1)],
      PIPELINE_PERMISSIONS,
    );
    await user.click(await screen.findByRole('button', { name: '현재 설정으로 다시 실행' }));

    await findToast(DENIED);
    expect(screen.queryByText('재실행에 실패했습니다.')).toBeNull();
  });

  // WD-825: 이미 대기·실행 중인 파이프라인을 다시 실행하면 서버가 409(PIPELINE_ALREADY_RUNNING)로 막는다.
  // 웹은 서버 message 를 그대로 토스트로 보여 주므로(handleApiError) 그 동작이 깨지지 않도록 고정한다.
  it('이미 실행 중이면 서버 안내가 토스트에 보인다 (WD-825)', async () => {
    const exec = captureRequests('post', '/pipelines/1/execute', () => HttpResponse.json(RUNNING_409_BODY, { status: 409 }));
    const { user } = renderAt('/pipelines/1', [exec.handler, ...pipelineEditorReadHandlers(1)], PIPELINE_PERMISSIONS);
    await user.click(await screen.findByRole('button', { name: '실행' }));

    await waitFor(() => expect(exec.calls).toHaveLength(1));
    await findToast(RUNNING_MESSAGE);
    expect(screen.queryByText('파이프라인 실행에 실패했습니다.')).toBeNull();
  });

  // WD-825: 실행 상세의 「현재 설정으로 다시 실행」 경로에서도 같은 409 안내가 보여야 한다.
  it('재실행이 이미 실행 중이라 거부되면 같은 안내가 토스트에 보인다 (WD-825)', async () => {
    const exec = captureRequests('post', '/pipelines/1/execute', () => HttpResponse.json(RUNNING_409_BODY, { status: 409 }));
    const { user } = renderAt(
      '/pipelines/1/executions/2',
      [exec.handler, failedExecutionHandler(), ...pipelineEditorReadHandlers(1)],
      PIPELINE_PERMISSIONS,
    );
    await user.click(await screen.findByRole('button', { name: '현재 설정으로 다시 실행' }));

    await findToast(RUNNING_MESSAGE);
    expect(screen.queryByText('재실행에 실패했습니다.')).toBeNull();
  });
});
