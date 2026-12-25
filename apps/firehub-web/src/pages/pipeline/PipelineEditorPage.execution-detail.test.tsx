/**
 * 파이프라인 편집기 — 실행 상세 화면 시험(WD-1439). 아래 E2E 에서 브라우저가 필요 없는 검증을 옮겼다.
 *  - pipeline-execution-detail.spec.ts (ExecutionStepPanel — 요약·스텝 현황·오류 상세·가림(WD-27)·건너뜀(WD-111)·실행 레코드 없음(#517)·삭제된 스텝(WD-108)·재실행(#84·WD-418))
 *  - pipeline-execution-cancel.spec.ts 의 상세 쪽(WD-153·WD-209 — 확인 창, 취소 요청 기록과 3초 폴링, 409, 취소 정보·취소된 스텝·반영 안내)
 * 편집기 페이지를 실제 라우터(앱과 같은 두 주소)·MSW 위에 올려 실행 상세 주소로 연다 — 패널이 받는 props 가 실제 편집기와 같다.
 * 실행 상세 폴링(3초)은 setInterval 만 가짜 타이머로 바꿔 시계를 앞당긴다.
 * E2E 에 남긴 것: 실행 탭에서 행을 눌러 요약이 뜨는 대표 흐름(@wiring), 실행 번호 링크로 Tab·Enter 이동(@input),
 *   취소 확정 → 「취소됨」 전환 대표 흐름(@flow), 가림 블록 스크린샷 증빙(@layout).
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse, type RequestHandler } from 'msw';
import { Route } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { leaveTo } from '@/test/leaveTo';
import type {
  ExecutionDetailResponse,
  PipelineDetailResponse,
  PipelineStepResponse,
  StepExecutionResponse,
  UpdatePipelineRequest,
} from '@/types/pipeline';

import {
  createExecution,
  createExecutionDetail,
  createPipelineDetail,
  createStep,
  createStepExecution,
} from '../../../e2e/factories/pipeline.factory';
import { createPageResponse } from '../../../e2e/fixtures/api-mock';
import PipelineEditorPage from './PipelineEditorPage';
import {
  advance,
  API,
  captureRequests,
  createGate,
  errorResponse,
  executionDetailHandler,
  expectNoRequest,
  expectNoToast,
  fakeIntervals,
  fill,
  findStepNode,
  findToast,
  renderEditorRoutes,
  selectStepNode,
  settled,
} from './pipelineTest.test-helpers';

/** 실행 상세 주소로 열고 요약 패널(「실행 정보」)이 그려질 때까지 기다린다 */
async function openExecution(detail: ExecutionDetailResponse, extra: RequestHandler[] = []) {
  const exec = executionDetailHandler(() => detail, detail.id);
  const view = renderEditorRoutes(PipelineEditorPage, { path: '/pipelines/1/executions/' + detail.id, handlers: [exec.handler, ...extra], readPipelineId: 1 });
  expect(await screen.findByText('실행 정보')).toBeVisible();
  return { ...view, exec };
}

afterEach(() => {
  vi.useRealTimers();
});

/** 가림 문구 블록이 제한 상태 스타일인지 — 원문 오류처럼 보이면 안 되므로 pre 아님·destructive 없음·role=alert 없음·Lock 아이콘 동반 */
function expectMutedMaskedBlock(maskedText: string) {
  const textNode = screen.getByText(maskedText, { exact: true });
  expect(textNode).toBeVisible();
  const block = textNode.parentElement as HTMLElement;
  expect(block.tagName).toBe('P');
  expect(block.className).toMatch(/bg-muted/);
  expect(block.className).toMatch(/text-muted-foreground/);
  expect(block.className).not.toMatch(/destructive/);
  expect(block.querySelectorAll('svg.lucide-lock')).toHaveLength(1);
  // 오류 섹션 안에 원문용 <pre>·오류색·경보 역할이 없어야 한다
  const section = block.parentElement as HTMLElement;
  expect(section.querySelectorAll('pre')).toHaveLength(0);
  expect(section.querySelectorAll('[class*="destructive"]')).toHaveLength(0);
  expect(section.querySelectorAll('[role="alert"]')).toHaveLength(0);
}

// ───────── pipeline-execution-detail.spec ─────────

describe('실행 상세 — 요약·스텝 현황 (pipeline-execution-detail.spec)', () => {
  it('실행 이력의 실행 번호는 실행 상세 주소를 가리키는 링크다 — Tab·Enter 이동은 E2E (WD-436)', async () => {
    const { user } = renderEditorRoutes(PipelineEditorPage, { path: '/pipelines/1', handlers: [], readPipelineId: 1 });
    await user.click(await screen.findByRole('tab', { name: '실행 이력' }));
    const link = await screen.findByRole('link', { name: '1' });
    expect(link).toHaveAttribute('href', '/pipelines/1/executions/1');
  });

  it('완료된 실행의 스텝 현황 요약이 「완료 2/2」 로 표시된다', async () => {
    await openExecution(
      createExecutionDetail({
        id: 1,
        status: 'COMPLETED',
        stepExecutions: [
          createStepExecution({ id: 1, stepName: '데이터 추출', status: 'COMPLETED' }),
          createStepExecution({ id: 2, stepId: 2, stepName: '데이터 변환', status: 'COMPLETED' }),
        ],
      }),
    );
    expect(screen.getByText('완료 2/2')).toBeVisible();
    expect(screen.getByText('testuser')).toBeVisible();
    expect(screen.getByText(/DAG에서 스텝을 클릭/)).toBeVisible();
    // 실패한 스텝이 없으면 실패 현황은 없다
    expect(screen.queryByText(/실패 \d+/)).toBeNull();
  });

  it('FAILED 실행의 스텝 목록에 실패 스텝이 있으면 실패 현황이 표시된다', async () => {
    await openExecution(
      createExecutionDetail({
        id: 2,
        status: 'FAILED',
        stepExecutions: [
          createStepExecution({ id: 1, stepName: '데이터 추출', status: 'COMPLETED' }),
          createStepExecution({ id: 2, stepId: 2, stepName: '데이터 변환', status: 'FAILED', errorMessage: '데이터 변환 오류: 타입 불일치', completedAt: '2024-01-01T00:00:45Z' }),
        ],
      }),
    );
    expect(screen.getByText('완료 1/2')).toBeVisible();
    expect(screen.getByText('실패 1')).toBeVisible();
  });
});

describe('실행 상세 — 재실행 버튼 (pipeline-execution-detail.spec, 이슈 #84·WD-418)', () => {
  it('RUNNING 실행에는 재실행 버튼이 없고 COMPLETED 실행에는 있다', async () => {
    const running = await openExecution(createExecutionDetail({ id: 1, status: 'RUNNING', stepExecutions: [] }));
    expect(screen.queryByRole('button', { name: '현재 설정으로 다시 실행' })).toBeNull();
    running.unmount();

    await openExecution(createExecutionDetail({ id: 1, status: 'COMPLETED', stepExecutions: [] }));
    expect(await screen.findByRole('button', { name: '현재 설정으로 다시 실행' })).toBeVisible();
  });

  it('실행 뒤 파이프라인이 수정됐으면 재실행 전에 「현재 설정으로 실행」 확인 창을 띄운다 (WD-418)', async () => {
    // 파이프라인은 실행(2024-01-01 00:00) 뒤인 01-02 에 수정됐다
    const execute = captureRequests('post', '/pipelines/1/execute', () =>
      createExecution({ id: 99, pipelineId: 1, status: 'RUNNING', startedAt: '2024-01-03T00:00:00Z', completedAt: null }),
    );
    const { user, location } = await openExecution(
      createExecutionDetail({ id: 2, pipelineId: 1, status: 'FAILED', createdAt: '2024-01-01T00:00:00Z', stepExecutions: [] }),
      [
        http.get(API + '/pipelines/1', () => HttpResponse.json(createPipelineDetail({ id: 1, updatedAt: '2024-01-02T00:00:00Z' }))),
        execute.handler,
        executionDetailHandler(() => createExecutionDetail({ id: 99, pipelineId: 1, status: 'RUNNING', stepExecutions: [] }), 99).handler,
      ],
    );
    const rerun = await screen.findByRole('button', { name: '현재 설정으로 다시 실행' });

    // 누르면 바로 실행하지 않고 확인 창 — 「취소」면 요청이 없다
    await user.click(rerun);
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByText('이 실행 뒤에 파이프라인이 수정되었습니다')).toBeVisible();
    expect(within(dialog).getByText(/그대로 재현하지\s*않으므로/)).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: '취소' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await expectNoRequest(execute.calls);

    // 「현재 설정으로 실행」을 고르면 실행하고 새 실행으로 이동한다
    await user.click(screen.getByRole('button', { name: '현재 설정으로 다시 실행' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '현재 설정으로 실행' }));
    await waitFor(() => expect(location()).toBe('/pipelines/1/executions/99'));
    expect(await findToast('현재 설정으로 파이프라인을 다시 실행했습니다.')).toBeVisible();
    expect(execute.calls).toHaveLength(1);
  });
});

describe('실행·재실행 확인 창은 버튼과 함께 사라진다 (WD-1980)', () => {
  /** 파이프라인(01-02 에 수정됨)과 그 앞(2번)·뒤(3번)에 돈 끝난 실행 둘을 두고 주소 path 로 연다 */
  function openRoutes(path: string) {
    const finished = (id: number, createdAt: string) =>
      executionDetailHandler(() => createExecutionDetail({ id, pipelineId: 1, status: 'FAILED', createdAt, stepExecutions: [] }), id).handler;
    return renderEditorRoutes(PipelineEditorPage, {
      path,
      handlers: [
        http.get(API + '/pipelines/1', () => HttpResponse.json(createPipelineDetail({ id: 1, updatedAt: '2024-01-02T00:00:00Z' }))),
        finished(2, '2024-01-01T00:00:00Z'),
        finished(3, '2024-01-03T00:00:00Z'),
      ],
      readPipelineId: 1,
    });
  }

  it('재실행 창을 연 채 개요로 옮긴 뒤 끝난 실행을 다시 열어도 확인 창이 저절로 뜨지 않는다', async () => {
    const { user } = openRoutes('/pipelines/1/executions/2');
    await user.click(await screen.findByRole('button', { name: '현재 설정으로 다시 실행' }));
    expect(await screen.findByRole('alertdialog')).toBeVisible();

    leaveTo('/pipelines/1');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    leaveTo('/pipelines/1/executions/2');

    expect(await screen.findByText('실행 정보')).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('button', { name: '현재 설정으로 다시 실행' })).toBeVisible();
  });

  it('재실행 창을 연 채 이미 읽어 둔 다른 끝난 실행으로 바로 옮기면 창이 닫힌다', async () => {
    // 3번을 먼저 열어 캐시에 둔다 — 그래야 2번에서 옮길 때 재실행 버튼이 사라지지 않고 이어진다
    const { user, location } = openRoutes('/pipelines/1/executions/3');
    expect(await screen.findByRole('button', { name: '현재 설정으로 다시 실행' })).toBeVisible();
    leaveTo('/pipelines/1/executions/2');
    await waitFor(() => expect(location()).toBe('/pipelines/1/executions/2'));
    await user.click(await screen.findByRole('button', { name: '현재 설정으로 다시 실행' }));
    expect(await screen.findByRole('alertdialog')).toBeVisible();

    // 3번은 수정 뒤에 돈 실행이라 「이 실행 뒤에 수정되었습니다」 창이 남으면 틀린 안내다
    leaveTo('/pipelines/1/executions/3');
    await waitFor(() => expect(location()).toBe('/pipelines/1/executions/3'));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(screen.getByRole('button', { name: '현재 설정으로 다시 실행' })).toBeVisible();
  });

  it('「저장 후 실행」 창을 연 채 실행 상세를 다녀와도 창이 저절로 뜨지 않는다', async () => {
    const { user } = openRoutes('/pipelines/1');
    await user.click(await screen.findByRole('button', { name: '수정' }));
    await user.type(await screen.findByRole('textbox', { name: '파이프라인 이름' }), ' 고침');
    await user.click(screen.getByRole('button', { name: '실행' }));
    expect(await screen.findByRole('alertdialog')).toBeVisible();

    leaveTo('/pipelines/1/executions/2');
    expect(await screen.findByText('실행 정보')).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    leaveTo('/pipelines/1');

    expect(await screen.findByRole('button', { name: '실행' })).toBeVisible();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('실행 상세 — 스텝 오류·가림·건너뜀 (pipeline-execution-detail.spec, 이슈 #51·WD-27·WD-111·#517)', () => {
  it('FAILED 스텝 선택 시 오류 상세 제목과 사용자 친화적 안내 메시지가 표시되고 원문은 빨간 pre 로 보인다', async () => {
    // 서버가 저장하는 SQL 결과 컬럼명 오류 문구(WD-111) — 고칠 방법을 담은 한국어
    const technicalErrorMsg =
      "SQL 결과 컬럼 이름 '?column?' 은 쓸 수 없습니다. 계산 컬럼에는 AS 로 이름을 붙여 주세요(예: SELECT 1 AS value). 컬럼 이름은 영문 소문자로 시작하고 영문 소문자·숫자·밑줄만 쓸 수 있습니다.";
    await openExecution(
      createExecutionDetail({
        id: 1,
        pipelineId: 1,
        status: 'FAILED',
        stepExecutions: [createStepExecution({ id: 1, stepName: '데이터 추출', status: 'FAILED', errorMessage: technicalErrorMsg, completedAt: '2024-01-01T00:00:10Z' })],
        startedAt: '2024-01-01T00:00:00Z',
        completedAt: '2024-01-01T00:00:10Z',
      }),
    );
    await selectStepNode('데이터 추출');

    // "오류 상세" 섹션 제목 + 사용자 친화적 안내 메시지
    expect(await screen.findByText('오류 상세')).toBeVisible();
    expect(screen.getByText(/스텝 실행 중 오류가 발생했습니다/)).toBeVisible();
    // 기술적 원문은 그대로 표시된다(개발자 디버깅용, 숨기지 않음) — 가리지 않은 원문은 빨간 <pre> 다
    const original = screen.getByText(technicalErrorMsg);
    expect(original.tagName).toBe('PRE');
    expect(original.className).toMatch(/text-destructive/);
  });

  it('가려진 스텝 오류(errorMasked)에는 「아래 오류 정보를 참고」 안내가 빠지고 실패 사실과 가림 문구만 표시된다 (WD-27)', async () => {
    const maskedMsg = '이 스텝의 상세 오류는 관련 데이터를 볼 수 있는 사용자에게만 표시됩니다.';
    await openExecution(
      createExecutionDetail({
        id: 1,
        pipelineId: 1,
        status: 'FAILED',
        stepExecutions: [createStepExecution({ id: 1, stepName: '데이터 추출', status: 'FAILED', errorMessage: maskedMsg, errorMasked: true, completedAt: '2024-01-01T00:00:10Z' })],
      }),
    );
    await selectStepNode('데이터 추출');

    expect(await screen.findByText('오류 상세')).toBeVisible();
    expect(screen.getByText(maskedMsg)).toBeVisible();
    expect(screen.getByText('스텝 실행 중 오류가 발생했습니다.', { exact: true })).toBeVisible();
    // 참고 안내는 가렸을 때 렌더링되지 않는다(양성 대조는 위 「사용자 친화적 안내」 시험)
    expect(screen.queryByText(/아래 오류 정보를 참고하여/)).toBeNull();
    // 가림 문구는 빨간 원문 블록이 아니라 muted + Lock 제한 상태 블록이다
    expectMutedMaskedBlock(maskedMsg);
  });

  // 건너뜀(SKIPPED) 스텝은 오류가 아니라 「실행하지 않은 이유」다(WD-111) — 저장 문구가 새 한국어든 옛 영어든 가림 문구든 같은 중립 안내를 낸다
  it.each([
    { label: '새 한국어 문구', errorMessage: '선행 스텝이 실패하거나 건너뛰어져 이 스텝은 실행하지 않았습니다.', errorMasked: false },
    { label: '옛 영어 문구', errorMessage: 'Dependency failed or skipped', errorMasked: false },
    { label: '가림 문구', errorMessage: '이 스텝의 상세 오류는 관련 데이터를 볼 수 있는 사용자에게만 표시됩니다.', errorMasked: true },
  ])('SKIPPED 스텝($label)은 오류 안내 없이 건너뛴 이유를 중립 안내로 보여 준다 (WD-111)', async ({ errorMessage, errorMasked }) => {
    await openExecution(
      createExecutionDetail({
        id: 1,
        pipelineId: 1,
        status: 'FAILED',
        stepExecutions: [
          createStepExecution({ id: 1, stepName: '데이터 추출', status: 'SKIPPED', errorMessage, errorMasked, startedAt: null, completedAt: '2024-01-01T00:00:10Z' }),
        ],
      }),
    );
    await selectStepNode('데이터 추출');

    const notice = await screen.findByTestId('skipped-step-notice');
    expect(notice).toHaveTextContent('건너뛴 이유');
    expect(notice).toHaveTextContent('선행 스텝이 실패하거나 건너뛰어져 이 스텝은 실행하지 않았습니다.');
    // 중립 안내: 오류 문구·오류 제목·오류색·원문 블록이 없다
    expect(screen.queryByText(/스텝 실행 중 오류가 발생했습니다/)).toBeNull();
    expect(screen.queryByText('오류 상세')).toBeNull();
    expect(notice.querySelectorAll('pre')).toHaveLength(0);
    expect(notice.querySelectorAll('[class*="destructive"]')).toHaveLength(0);
    // 저장 문구(옛 영어·가림 문구)는 그대로 보이지 않는다
    expect(screen.queryByText('Dependency failed or skipped')).toBeNull();
    expect(screen.queryByText('이 스텝의 상세 오류는 관련 데이터를 볼 수 있는 사용자에게만 표시됩니다.')).toBeNull();
  });

  it('가려진 실행 단위 오류(errorMasked)에는 「아래 오류 정보를 참고하세요」 가 빠지고 실패 사실만 안내한다 (WD-27)', async () => {
    const maskedExecMsg = '이 실행의 상세 오류는 관련 데이터를 볼 수 있는 사용자에게만 표시됩니다.';
    await openExecution(
      createExecutionDetail({
        id: 1,
        pipelineId: 1,
        status: 'FAILED',
        stepExecutions: [],
        startedAt: '2024-01-01T00:00:00Z',
        completedAt: '2024-01-01T00:00:01Z',
        errorMessage: maskedExecMsg,
        errorMasked: true,
      }),
    );

    expect(screen.getByText(maskedExecMsg)).toBeVisible();
    expect(screen.getByText('스텝이 실행되기 전 파이프라인 실행 자체가 실패했습니다.', { exact: true })).toBeVisible();
    expect(screen.queryByText(/아래 오류 정보를 참고하세요/)).toBeNull();
    expectMutedMaskedBlock(maskedExecMsg);
  });

  it('스텝 실행 레코드가 없는 실행에서 DAG 노드를 클릭하면 「실행되지 않음」 빈 상태와 실행 단위 오류가 표시된다 (이슈 #517)', async () => {
    // 스텝 실행 레코드가 하나도 생성되기 전에 최상위 예외로 실패한 케이스 — pipeline_execution.error_message 에만 원인이 남는다
    const execErrorMsg = 'Topological sort failed: circular dependency detected';
    await openExecution(
      createExecutionDetail({
        id: 1,
        pipelineId: 1,
        status: 'FAILED',
        stepExecutions: [],
        startedAt: '2024-01-01T00:00:00Z',
        completedAt: '2024-01-01T00:00:01Z',
        errorMessage: execErrorMsg,
      }),
    );

    // ExecutionSummary 가 먼저 보이고, 실행 단위 오류도 요약 화면에 노출된다
    expect(screen.getByText(/완료 0\/0/)).toBeVisible();
    expect(screen.getByText(execErrorMsg)).toBeVisible();
    // 가리지 않은 실행 단위 원문은 빨간 <pre> 다
    expect(screen.getByText(execErrorMsg).tagName).toBe('PRE');
    expect(screen.getByText(execErrorMsg).className).toMatch(/text-destructive/);

    await selectStepNode();

    // 헤더는 「스텝: {name}」으로 바뀌고, 본문은 요약이 아니라 「실행되지 않음」 빈 상태 + 실행 단위 오류다
    expect(await screen.findByText(/^스텝: /)).toBeVisible();
    expect(screen.getByText(/이 스텝은 실행되지 않았습니다/)).toBeVisible();
    expect(screen.getByText(execErrorMsg)).toBeVisible();
    // ExecutionSummary 전용 안내 문구는 더 이상 보이지 않아야 한다
    expect(screen.queryByText(/DAG에서 스텝을 클릭/)).toBeNull();
  });
});

describe('실행 상세 — 정의를 고쳐도 남는 실행 기록 (pipeline-execution-detail.spec, WD-108)', () => {
  it('실행 이후 정의에서 삭제된 스텝의 기록이 요약에 「삭제된 스텝」으로 보이고, 눌러서 상태·오류·출력행을 볼 수 있다', async () => {
    // 현재 정의: 데이터 추출(1)·데이터 변환(2). 실행 당시에는 '옛 정제' 스텝이 더 있었고 지금은 지워졌다(stepId=null)
    const { user } = await openExecution(
      createExecutionDetail({
        id: 2,
        status: 'FAILED',
        stepExecutions: [
          createStepExecution({ id: 11, stepId: 1, stepName: '데이터 추출', status: 'COMPLETED' }),
          createStepExecution({ id: 12, stepId: 2, stepName: '데이터 변환', status: 'COMPLETED' }),
          createStepExecution({ id: 13, stepId: null, stepName: '옛 정제', status: 'FAILED', outputRows: 7, log: null, errorMessage: 'column "legacy" does not exist' }),
        ],
      }),
    );

    // 스텝 현황은 실행 당시 기록 전체 기준이다(삭제된 스텝 포함 3개)
    expect(screen.getByText('완료 2/3')).toBeVisible();
    expect(screen.getAllByText('삭제된 스텝', { exact: true })[0]).toBeVisible();
    const deletedEntry = screen.getByRole('button', { name: /옛 정제/ });
    expect(deletedEntry).toHaveTextContent('삭제된 스텝');
    expect(deletedEntry).toHaveTextContent('실패');

    await user.click(deletedEntry);
    expect(await screen.findByText('스텝: 옛 정제 (삭제된 스텝)')).toBeVisible();
    expect(screen.getByText('column "legacy" does not exist')).toBeVisible();
    expect(screen.getByText('7', { exact: true })).toBeVisible();
    expect(screen.queryByText('이 스텝은 실행되지 않았습니다', { exact: false })).toBeNull();

    // 닫으면 요약으로 돌아간다
    await user.click(screen.getByRole('button', { name: '스텝 상세 닫기' }));
    expect(await screen.findByText('실행 정보')).toBeVisible();
  });

  it('이름이 바뀐 기존 스텝도 스텝 id 로 실행 기록을 찾아 상태·오류를 보여 준다', async () => {
    // 실행 당시 이름은 '옛 변환'(스냅샷), 지금 정의의 같은 스텝(id=2) 이름은 '데이터 변환'
    await openExecution(
      createExecutionDetail({
        id: 2,
        status: 'FAILED',
        stepExecutions: [
          createStepExecution({ id: 21, stepId: 1, stepName: '데이터 추출', status: 'COMPLETED' }),
          createStepExecution({ id: 22, stepId: 2, stepName: '옛 변환', status: 'FAILED', outputRows: 95, errorMessage: '데이터 변환 오류: 타입 불일치' }),
        ],
      }),
    );
    // 현재 정의에 있는 스텝이라 「삭제된 스텝」 목록에는 나오지 않는다
    expect(screen.queryAllByText('삭제된 스텝', { exact: true })).toHaveLength(0);

    await selectStepNode('데이터 변환');
    expect(await screen.findByText('스텝: 데이터 변환')).toBeVisible();
    expect(screen.getByText('데이터 변환 오류: 타입 불일치')).toBeVisible();
    expect(screen.getByText('95', { exact: true })).toBeVisible();
    expect(screen.queryByText('이 스텝은 실행되지 않았습니다', { exact: false })).toBeNull();
  });

  it('실행 이후 새로 추가된 스텝은 지워진 동명 스텝의 기록과 섞이지 않고 「실행되지 않았습니다」를 보여 준다', async () => {
    // 현재 정의의 '데이터 변환'(id=3)은 실행 이후 새로 만든 스텝이다. 실행 당시의 '데이터 변환'(옛 id)은 지워져 stepId=null
    await openExecution(
      createExecutionDetail({
        id: 2,
        status: 'FAILED',
        stepExecutions: [
          createStepExecution({ id: 31, stepId: 1, stepName: '데이터 추출', status: 'COMPLETED' }),
          createStepExecution({ id: 32, stepId: null, stepName: '데이터 변환', status: 'FAILED', errorMessage: '옛 오류' }),
        ],
      }),
      [
        http.get(API + '/pipelines/1', () =>
          HttpResponse.json(
            createPipelineDetail({ steps: [createStep(), createStep({ id: 3, name: '데이터 변환', stepOrder: 1, dependsOnStepNames: ['데이터 추출'] })] }),
          ),
        ),
      ],
    );
    expect(screen.getByRole('button', { name: /데이터 변환.*삭제된 스텝/ })).toBeVisible();

    await selectStepNode('데이터 변환');
    expect(await screen.findByText(/이 스텝은 실행되지 않았습니다/)).toBeVisible();
    expect(screen.queryByText('옛 오류')).toBeNull();
  });

  it('편집 후 저장하면 기존 스텝의 id 를 함께 보내 서버가 같은 스텝을 제자리 갱신한다', async () => {
    const put = captureRequests('put', '/pipelines/1', () => new Response(null, { status: 204 }));
    const { user } = renderEditorRoutes(PipelineEditorPage, { path: '/pipelines/1', handlers: [put.handler], readPipelineId: 1 });
    await user.click(await screen.findByRole('button', { name: '수정' }));
    await selectStepNode('데이터 변환');
    await fill(user, await waitFor(() => {
      const el = document.querySelector<HTMLTextAreaElement>('#step-description');
      expect(el, '스텝 설명 칸').not.toBeNull();
      return el as HTMLTextAreaElement;
    }), '설명만 바꾼 저장');
    await user.click(screen.getByRole('button', { name: '저장' }));

    await waitFor(() => expect(put.calls).toHaveLength(1));
    const payload = put.calls[0].body as UpdatePipelineRequest;
    expect(payload.steps.map((st) => [st.id, st.name])).toEqual([
      [1, '데이터 추출'],
      [2, '데이터 변환'],
    ]);
  });
});

// ───────── pipeline-execution-cancel.spec — 실행 상세 ─────────

const EXEC_ID = 7;

/** 진행 중 실행 상세 — 첫 스텝 실행 중, 둘째 스텝 대기 */
function runningDetail(overrides?: Partial<ExecutionDetailResponse>): ExecutionDetailResponse {
  return createExecutionDetail({
    id: EXEC_ID,
    pipelineId: 1,
    status: 'RUNNING',
    completedAt: null,
    stepExecutions: [
      createStepExecution({ id: 1, stepId: 1, status: 'RUNNING', completedAt: null, outputRows: null, log: null }),
      createStepExecution({ id: 2, stepId: 2, stepName: '데이터 변환', status: 'PENDING', startedAt: null, completedAt: null, outputRows: null, log: null }),
    ],
    cancelRequestedAt: null,
    cancelRequestedBy: null,
    ...overrides,
  });
}

/** 취소 완료된 실행 상세 — 진행 중이던 스텝은 CANCELLED, 실행 전 스텝은 취소 사유가 담긴 SKIPPED */
function cancelledDetail(): ExecutionDetailResponse {
  return createExecutionDetail({
    id: EXEC_ID,
    pipelineId: 1,
    status: 'CANCELLED',
    completedAt: '2024-01-01T00:00:40Z',
    errorMessage: '사용자가 실행을 취소했습니다.',
    cancelRequestedAt: '2024-01-01T00:00:30Z',
    cancelRequestedBy: '홍길동',
    stepExecutions: [
      createStepExecution({
        id: 1,
        stepId: 1,
        status: 'CANCELLED',
        outputRows: 120,
        log: null,
        errorMessage: '사용자가 실행을 취소했습니다. 취소 전까지 120행 적재됨',
        completedAt: '2024-01-01T00:00:40Z',
      }),
      createStepExecution({
        id: 2,
        stepId: 2,
        stepName: '데이터 변환',
        status: 'SKIPPED',
        outputRows: null,
        log: null,
        startedAt: null,
        completedAt: null,
        errorMessage: '실행이 취소되어 이 스텝은 실행하지 않았습니다.',
      }),
    ],
  });
}

/** 상세 헤더의 취소 버튼 — 상세 화면에는 실행 이력 행 버튼(「실행 #N 실행 취소」)이 없어 이름 「실행 취소」 하나만 잡힌다 */
const headerCancelButton = () => screen.queryByRole('button', { name: '실행 취소' });

/** 취소 확인 창에서 「실행 취소」를 눌러 확정한다 */
async function confirmCancel(user: Awaited<ReturnType<typeof openExecution>>['user']) {
  await user.click(screen.getByRole('button', { name: '실행 취소' }));
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '실행 취소' }));
}

describe('실행 상세 — 취소 확인과 결과 (pipeline-execution-cancel.spec, WD-153)', () => {
  it('확인 창에서 「계속 실행」을 누르면 취소 API 를 부르지 않는다', async () => {
    const cancel = captureRequests('post', '/pipelines/1/executions/' + EXEC_ID + '/cancel', () => ({}));
    const { user } = await openExecution(runningDetail(), [cancel.handler]);

    await user.click(screen.getByRole('button', { name: '실행 취소' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: '계속 실행' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    // 요청이 나갈 시간을 준 뒤에도 0건이어야 한다
    await expectNoRequest(cancel.calls);
    expect(screen.getByRole('button', { name: '실행 취소' })).not.toHaveAttribute('aria-disabled');
  });

  it('요청만 기록된 RUNNING 응답이면 「취소 요청됨」 비활성으로 바뀌고, 3초 폴링으로 CANCELLED 전이를 잡는다', async () => {
    fakeIntervals();
    // 0: 취소 전 / 1: 요청 기록(RUNNING + cancelRequestedAt) / 2: 실행기가 멈춤(CANCELLED)
    let phase = 0;
    let getsAfterRequest = 0;
    const detail = executionDetailHandler(() => {
      if (phase === 0) return runningDetail();
      getsAfterRequest += 1;
      // 첫 재조회는 아직 RUNNING(요청만 기록), 그 다음 폴링부터 CANCELLED
      return getsAfterRequest === 1 ? runningDetail({ cancelRequestedAt: '2024-01-01T00:00:30Z', cancelRequestedBy: '홍길동' }) : cancelledDetail();
    }, EXEC_ID);
    const cancel = captureRequests('post', '/pipelines/1/executions/' + EXEC_ID + '/cancel', () => {
      phase = 1;
      return new Response(JSON.stringify({ executionId: EXEC_ID, status: 'RUNNING', cancelRequestedAt: '2024-01-01T00:00:30Z' }), {
        status: 202,
        headers: { 'content-type': 'application/json' },
      });
    });
    const view = renderEditorRoutes(PipelineEditorPage, { path: '/pipelines/1/executions/' + EXEC_ID, handlers: [detail.handler, cancel.handler], readPipelineId: 1 });
    // 가짜 setInterval 아래에서는 RTL waitFor/findBy(내부 setInterval 폴링)를 쓰지 않고 vi.waitFor(setTimeout 기반)로 기다린다
    await vi.waitFor(() => expect(screen.getByText('실행 정보')).toBeVisible());
    await view.user.click(screen.getByRole('button', { name: '실행 취소' }));
    await vi.waitFor(() => expect(screen.getByRole('alertdialog')).toBeVisible());
    await view.user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '실행 취소' }));

    await vi.waitFor(() => {
      const toast = document.querySelector('[data-sonner-toast]');
      expect(toast?.textContent ?? '').toContain('취소를 요청했습니다. 진행 중인 작업이 끝나는 대로 멈춥니다.');
    });
    // 요청 기록 상태: 버튼은 「취소 요청됨」 비활성, 패널은 「취소 요청됨」 안내
    await vi.waitFor(() => expect(screen.getByRole('button', { name: '취소 요청됨' })).toHaveAttribute('aria-disabled', 'true'));
    expect(screen.getByTestId('execution-cancel-info')).toHaveTextContent('홍길동님이');
    expect(screen.getByTestId('execution-cancel-info')).toHaveTextContent('진행 중인 작업이 끝나는 대로 멈춥니다.');
    await settled(view.queryClient);

    // 상세 폴링(3초)으로 CANCELLED 를 받으면 버튼이 사라지고 「취소됨」이 된다
    await advance(3_000);
    await vi.waitFor(() => expect(screen.getByTestId('execution-cancel-info')).toHaveTextContent('취소했습니다.'));
    expect(screen.queryByRole('button', { name: '취소 요청됨' })).toBeNull();
    // 실행 요약 패널의 상태 배지가 「취소됨」
    const badge = screen.getAllByText('취소됨').find((el) => el.getAttribute('data-slot') === 'badge');
    expect(badge, '「취소됨」 배지').toBeDefined();
  });

  it('이미 끝난 실행(409)이면 서버 사유를 토스트로 보여 준다', async () => {
    const cancel = captureRequests('post', '/pipelines/1/executions/' + EXEC_ID + '/cancel', () => errorResponse(409, '이미 끝난 실행은 취소할 수 없습니다'));
    const { user } = await openExecution(runningDetail(), [cancel.handler]);
    await confirmCancel(user);

    expect(await findToast('이미 끝난 실행은 취소할 수 없습니다')).toBeVisible();
    expect(cancel.calls).toHaveLength(1);
  });

  it('409 로 거절되면 사유를 바로 알리고, 폴링을 기다리지 않고 상세를 다시 읽는 동안 버튼을 잠근다 (WD-2020)', async () => {
    fakeIntervals(); // 3초 폴링을 멈춰, 상태가 바뀌면 거절 뒤의 재조회 덕분임을 가린다
    let finished = false;
    const gate = createGate();
    const detail = captureRequests('get', '/pipelines/1/executions/' + EXEC_ID, async () => {
      if (!finished) return runningDetail();
      await gate.promise;
      return createExecutionDetail({ id: EXEC_ID, pipelineId: 1, status: 'COMPLETED' });
    });
    const cancel = captureRequests('post', '/pipelines/1/executions/' + EXEC_ID + '/cancel', () => {
      finished = true;
      return errorResponse(409, '이미 끝난 실행은 취소할 수 없습니다');
    });
    const { user } = renderEditorRoutes(PipelineEditorPage, { path: '/pipelines/1/executions/' + EXEC_ID, handlers: [detail.handler, cancel.handler], readPipelineId: 1 });
    await vi.waitFor(() => expect(screen.getByText('실행 정보')).toBeVisible());
    await user.click(screen.getByRole('button', { name: '실행 취소' }));
    await vi.waitFor(() => expect(screen.getByRole('alertdialog')).toBeVisible());
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '실행 취소' }));

    // 재조회가 늦어도 사유는 먼저 보이고, 버튼은 다시 눌리지 않는다
    await vi.waitFor(() => expect(document.querySelector('[data-sonner-toast]')?.textContent ?? '').toContain('이미 끝난 실행은 취소할 수 없습니다'));
    expect(screen.getByRole('button', { name: '취소 중…' })).toHaveAttribute('aria-disabled', 'true');

    gate.release();
    await vi.waitFor(() => expect(screen.getByRole('button', { name: '현재 설정으로 다시 실행' })).toBeVisible());
    expect(headerCancelButton()).toBeNull();
    expect(cancel.calls).toHaveLength(1);
  });

  it('서버 오류(500)로 실패하면 상세를 다시 읽지 않고 바로 다시 취소할 수 있다 (WD-2020)', async () => {
    fakeIntervals(); // 폴링이 섞이면 조회 횟수로 재조회 여부를 가릴 수 없다
    const cancel = captureRequests('post', '/pipelines/1/executions/' + EXEC_ID + '/cancel', () => errorResponse(500, '서버 오류'));
    const detail = executionDetailHandler(() => runningDetail(), EXEC_ID);
    const { user, queryClient } = renderEditorRoutes(PipelineEditorPage, { path: '/pipelines/1/executions/' + EXEC_ID, handlers: [detail.handler, cancel.handler], readPipelineId: 1 });
    await vi.waitFor(() => expect(screen.getByText('실행 정보')).toBeVisible());
    await user.click(screen.getByRole('button', { name: '실행 취소' }));
    await vi.waitFor(() => expect(screen.getByRole('alertdialog')).toBeVisible());
    const before = detail.calls.length;
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '실행 취소' }));

    await vi.waitFor(() => expect(cancel.calls).toHaveLength(1));
    await vi.waitFor(() => expect(headerCancelButton()).not.toBeNull());
    expect(headerCancelButton()).not.toHaveAttribute('aria-disabled');
    await settled(queryClient);
    expect(detail.calls).toHaveLength(before);
  });

  it('PENDING 은 취소 버튼이 보이고 재실행은 없다', async () => {
    await openExecution(runningDetail({ status: 'PENDING', startedAt: null }));
    expect(screen.getByRole('button', { name: '실행 취소' })).not.toHaveAttribute('aria-disabled');
    expect(screen.queryByRole('button', { name: '현재 설정으로 다시 실행' })).toBeNull();
  });

  it.each(['COMPLETED', 'FAILED', 'CANCELLED'] as const)('끝난 실행(%s)에는 취소 버튼이 없고 재실행이 보인다', async (status) => {
    await openExecution(createExecutionDetail({ id: EXEC_ID, pipelineId: 1, status }));
    // 재실행이 보이면 상세가 렌더된 것 — 그 시점에 취소 버튼은 없어야 한다
    expect(await screen.findByRole('button', { name: '현재 설정으로 다시 실행' })).toBeVisible();
    expect(headerCancelButton()).toBeNull();
    expect(screen.queryByRole('button', { name: '취소 요청됨' })).toBeNull();
  });

  it('마지막 점검 지점 뒤 취소(COMPLETED + cancelRequestedAt)는 취소 정보 없이 원래 결과를 보여 준다', async () => {
    await openExecution(
      createExecutionDetail({ id: EXEC_ID, pipelineId: 1, status: 'COMPLETED', cancelRequestedAt: '2024-01-01T00:00:55Z', cancelRequestedBy: '홍길동' }),
    );
    expect(await screen.findByRole('button', { name: '현재 설정으로 다시 실행' })).toBeVisible();
    expect(screen.queryByTestId('execution-cancel-info')).toBeNull();
    expect(headerCancelButton()).toBeNull();
    expect(screen.queryByRole('button', { name: '취소 요청됨' })).toBeNull();
  });

  it('취소된 스텝은 오류가 아니라 취소 내용으로, 취소로 건너뛴 스텝은 취소 사유로 보인다', async () => {
    await openExecution(cancelledDetail());

    // 진행 중이던 스텝(CANCELLED): 「취소 내용」 + 서버 문구(적재 행 수), 오류 상세·빨간 원문 없음
    await selectStepNode('데이터 추출');
    const cancelledNotice = await screen.findByTestId('cancelled-step-notice');
    expect(cancelledNotice).toHaveTextContent('취소 내용');
    expect(cancelledNotice).toHaveTextContent('사용자가 실행을 취소했습니다. 취소 전까지 120행 적재됨');
    expect(screen.queryByText('오류 상세')).toBeNull();
    expect(screen.queryByText(/스텝 실행 중 오류가 발생했습니다/)).toBeNull();

    // 실행 전이던 스텝(SKIPPED + 취소 문구): 고정 「선행 스텝 실패」 안내 대신 취소 사유
    await selectStepNode('데이터 변환');
    const skippedNotice = await screen.findByTestId('skipped-step-notice');
    expect(skippedNotice).toHaveTextContent('실행이 취소되어 이 스텝은 실행하지 않았습니다.');
    expect(skippedNotice).not.toHaveTextContent('선행 스텝이 실패');
  });

  it('원문이 가려진 조회자도 취소된 실행의 건너뜀 스텝은 취소 사유로 본다', async () => {
    const detail = cancelledDetail();
    detail.stepExecutions[1] = {
      ...detail.stepExecutions[1],
      errorMessage: '이 스텝의 상세 오류는 관련 데이터를 볼 수 있는 사용자에게만 표시됩니다.',
      errorMasked: true,
    };
    await openExecution(detail);
    await selectStepNode('데이터 변환');

    const skippedNotice = await screen.findByTestId('skipped-step-notice');
    expect(skippedNotice).toHaveTextContent('실행이 취소되어 이 스텝은 실행하지 않았습니다.');
    expect(skippedNotice).not.toHaveTextContent('선행 스텝이 실패');
  });

  it('확인 창은 실제 취소 동작을 안내한다 — 완료 스텝은 남고, 시작한 SQL 문장은 반영, 멈춘 Python·API REPLACE 는 미반영 (WD-209)', async () => {
    const { user } = await openExecution(runningDetail());
    await user.click(screen.getByRole('button', { name: '실행 취소' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('heading', { name: '실행을 취소할까요?' })).toBeVisible();
    const description = within(dialog).getByTestId('cancel-execution-description');
    expect(description).toHaveTextContent('실행 #7을(를) 멈춥니다.');
    expect(description).toHaveTextContent('취소해도 이미 반영된 데이터는 되돌리지 않습니다.');
    const items = within(description).getAllByRole('listitem').map((li) => li.textContent?.replace(/\s+/g, ' ').trim());
    expect(items).toEqual([
      '이미 완료된 스텝의 결과는 그대로 남습니다.',
      '이미 실행을 시작한 SQL 문장은 끝까지 실행되어 결과가 반영됩니다.',
      '진행 중인 Python·API 호출·AI 분류 스텝은 지금 하는 호출을 마친 뒤 멈춥니다. 이렇게 멈춘 스텝은 교체(REPLACE) 방식이면 교체를 반영하지 않아 기존 데이터가 유지되고, 추가(APPEND) 방식이면 멈추기 전까지 적재된 행이 남습니다.',
      '아직 시작하지 않은 스텝은 실행하지 않고 건너뜁니다.',
    ]);
    // 예전의 사실과 다른 문구(REPLACE 면 기존 데이터가 무조건 유지되는 것처럼 읽힘)는 없어야 한다
    expect(description).not.toHaveTextContent('교체(REPLACE) 방식 스텝은 기존 데이터가 그대로 유지');
  });

  it('취소된 실행 요약: 취소 전에 완료된 스텝이 있으면 스텝 → 출력 데이터셋을 반영 안내로 보여 준다 (WD-209)', async () => {
    // 정의: ① 데이터 추출(→ 원천 적재본) ② 데이터 변환(→ 출력 데이터셋)
    await openExecution(
      createExecutionDetail({
        id: EXEC_ID,
        pipelineId: 1,
        status: 'CANCELLED',
        errorMessage: '사용자가 실행을 취소했습니다.',
        cancelRequestedAt: '2024-01-01T00:00:30Z',
        cancelRequestedBy: '홍길동',
        // ① 완료 → ② 진행 중 취소, 그리고 실행 이후 정의에서 삭제된 완료 스텝 하나(출력 이름을 찾을 수 없음)
        stepExecutions: [
          createStepExecution({ id: 1, stepId: 1, stepName: '데이터 추출', status: 'COMPLETED', startedAt: '2024-01-01T00:00:00Z' }),
          createStepExecution({ id: 3, stepId: null, stepName: '옛 정리 스텝', status: 'COMPLETED', startedAt: '2024-01-01T00:00:10Z' }),
          createStepExecution({
            id: 2,
            stepId: 2,
            stepName: '데이터 변환',
            status: 'CANCELLED',
            outputRows: null,
            errorMessage: '사용자가 실행을 취소했습니다. 적재 중이던 데이터는 버리고 기존 데이터를 그대로 유지했습니다(REPLACE).',
            startedAt: '2024-01-01T00:00:20Z',
          }),
        ],
      }),
      [
        http.get(API + '/pipelines/1', () =>
          HttpResponse.json(
            createPipelineDetail({
              id: 1,
              steps: [
                createStep({ id: 1, name: '데이터 추출', outputDatasetId: 10, outputDatasetName: '원천 적재본' }),
                createStep({ id: 2, name: '데이터 변환', stepOrder: 1, dependsOnStepNames: ['데이터 추출'] }),
              ],
            }),
          ),
        ),
      ],
    );

    expect(screen.getByTestId('execution-cancel-info')).toHaveTextContent('홍길동님이');
    const applied = screen.getByTestId('cancel-applied-steps');
    expect(applied).toHaveTextContent('취소 전에 완료된 스텝 2개의 결과는 반영되어 있습니다:');
    // 실행 순서대로, 출력 데이터셋은 현재 정의에서 찾는다. 삭제된 스텝은 이름만, 진행 중이던(CANCELLED) 스텝은 넣지 않는다
    expect(within(applied).getAllByRole('listitem').map((li) => li.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      '데이터 추출 → 원천 적재본',
      '옛 정리 스텝',
    ]);
    expect(applied).not.toHaveTextContent('데이터 변환');
  });

  it('취소된 실행 요약: 취소 전에 완료된 스텝이 없으면 반영 안내를 보이지 않는다 (WD-209)', async () => {
    // 진행 중 스텝 CANCELLED + 남은 스텝 SKIPPED 뿐 — 완료 스텝 없음
    await openExecution(cancelledDetail());
    // 취소 정보가 그려진 뒤에도 반영 안내는 없어야 한다
    expect(screen.getByTestId('execution-cancel-info')).toHaveTextContent('취소했습니다.');
    expect(screen.queryByTestId('cancel-applied-steps')).toBeNull();
  });

  it('취소 요청만 기록된 RUNNING 실행에는 완료 스텝이 있어도 반영 안내를 아직 보이지 않는다 (WD-209)', async () => {
    await openExecution(
      runningDetail({
        cancelRequestedAt: '2024-01-01T00:00:30Z',
        cancelRequestedBy: '홍길동',
        stepExecutions: [
          createStepExecution({ id: 1, stepId: 1, status: 'COMPLETED' }),
          createStepExecution({ id: 2, stepId: 2, stepName: '데이터 변환', status: 'RUNNING', completedAt: null, outputRows: null, log: null }),
        ],
      }),
    );
    expect(screen.getByTestId('execution-cancel-info')).toHaveTextContent('진행 중인 작업이 끝나는 대로 멈춥니다.');
    expect(screen.queryByTestId('cancel-applied-steps')).toBeNull();
  });
});

describe('실행 상세 — 재조회 실패 (WD-2037)', () => {
  const PATH = '/pipelines/1/executions/' + EXEC_ID;
  const FAILED_TOAST = '실행 정보를 불러오는 데 실패했습니다.';
  const STALE_TEXT = '실행 정보를 새로 받지 못했습니다. 표시된 실행 상태가 최신이 아닐 수 있습니다.';

  /** 실행 상세 응답을 시험이 도중에 바꿀 수 있게 연다 — 처음 응답은 first, 나간 요청 수는 count() */
  function openWithResponse(first: () => Response | Promise<Response>) {
    let respond = first;
    const detail = captureRequests('get', PATH, () => respond());
    const view = renderEditorRoutes(PipelineEditorPage, { path: PATH, handlers: [detail.handler], readPipelineId: 1 });
    return { ...view, count: () => detail.calls.length, setResponse: (next: () => Response | Promise<Response>) => (respond = next) };
  }

  /** RUNNING 상세를 읽은 뒤 응답을 failure 로 바꿔 폴링 한 번이 실패할 때까지 기다린다 */
  async function failRefetch(failure: () => Response) {
    fakeIntervals();
    const view = openWithResponse(() => HttpResponse.json(runningDetail()));
    await vi.waitFor(() => expect(screen.getByText('실행 정보')).toBeVisible());
    await settled(view.queryClient);
    const before = view.count();
    view.setResponse(failure);
    await advance(3_000);
    // 시험용 QueryClient 는 재시도를 끄므로(renderScreen) 실패한 요청은 1건이다
    await vi.waitFor(() => expect(view.count()).toBe(before + 1));
    await settled(view.queryClient);
    return view;
  }

  it.each([
    ['500', () => errorResponse(500, '서버 오류')],
    ['연결 오류', () => HttpResponse.error()],
  ])('이미 읽은 상세는 재조회가 %s로 실패해도 안내 배너와 함께 그대로 있고, 서버가 돌아오면 새 상태를 보인다', async (_label, failure) => {
    const view = await failRefetch(failure);
    await expectNoToast();
    expect(view.location()).toBe(PATH);
    expect(screen.getByText('실행 정보')).toBeVisible();
    // 지속 안내라 role=status 다 — 옛 상태의 「실행 취소」는 그대로 둔다
    expect(screen.getByText(STALE_TEXT).closest('[role="status"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: '실행 취소' })).toBeVisible();

    // 폴링이 이어져 서버가 돌아오면 새 상태가 보인다
    view.setResponse(() => HttpResponse.json(cancelledDetail()));
    await advance(3_000);
    await vi.waitFor(() => expect(screen.getByTestId('execution-cancel-info')).toHaveTextContent('취소했습니다.'));
    expect(screen.queryByText(STALE_TEXT)).toBeNull();
  });

  it('재조회가 실패하지 않으면 안내 배너가 없다', async () => {
    await openExecution(runningDetail());
    expect(screen.queryByText(STALE_TEXT)).toBeNull();
  });

  it('배너의 「다시 시도」는 누른 재시도 중에만 초점을 지킨 채 잠기고, 성공하면 배너가 사라지며 초점이 화면 제목으로 간다', async () => {
    const view = await failRefetch(() => errorResponse(500, '서버 오류'));
    const retry = () => screen.getByRole('button', { name: '다시 시도' });
    const gate = createGate();
    await vi.waitFor(() => expect(retry()).toBeVisible());
    // 다시 시도가 또 실패하면 배너가 남고 다시 누를 수 있다
    const before = view.count();
    await view.user.click(retry());
    await vi.waitFor(() => expect(view.count()).toBe(before + 1));
    await settled(view.queryClient);
    await vi.waitFor(() => expect(retry()).not.toHaveAttribute('aria-disabled'));
    expect(screen.getByText(STALE_TEXT)).toBeVisible();

    view.setResponse(async () => {
      await gate.promise;
      return HttpResponse.json(runningDetail());
    });
    await view.user.click(retry());
    await vi.waitFor(() => expect(retry()).toHaveAttribute('aria-disabled', 'true'));
    expect(retry()).toHaveFocus();
    gate.release();
    await vi.waitFor(() => expect(screen.queryByText(STALE_TEXT)).toBeNull());
    await vi.waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
    expect(view.location()).toBe(PATH);
  });

  it.each([
    ['404(실행 삭제)', () => errorResponse(404, '실행을 찾을 수 없습니다.')],
    ['403(권한 회수)', () => errorResponse(403, '권한이 없습니다.')],
  ])('보는 중에 %s 가 오면 알리고 파이프라인 화면으로 보낸다', async (_label, failure) => {
    const view = await failRefetch(failure);
    await vi.waitFor(() => expect(view.location()).toBe('/pipelines/1'));
    await vi.waitFor(() => expect(document.querySelector('[data-sonner-toast]')?.textContent ?? '').toContain(FAILED_TOAST));
  });

  it.each([
    ['지워진 실행', PATH],
    ['숫자가 아닌 실행 id', '/pipelines/1/executions/abc'],
  ])('%s 주소에서 내보내진 뒤 뒤로 가면 들어오기 전 화면으로 간다', async (_label, target) => {
    const detail = captureRequests('get', PATH, () => errorResponse(404, '실행을 찾을 수 없습니다.'));
    const view = renderEditorRoutes(PipelineEditorPage, {
      path: '/before',
      handlers: [detail.handler],
      readPipelineId: 1,
      extraRoutes: <Route path="/before" element={<p>들어오기 전 화면</p>} />,
    });
    leaveTo(target);
    await waitFor(() => expect(view.location()).toBe('/pipelines/1'));
    expect(await findToast(FAILED_TOAST)).toBeVisible();

    act(() => window.history.back());
    expect(await screen.findByText('들어오기 전 화면')).toBeVisible();
    expect(view.location()).toBe('/before');
  });

  it('첫 조회가 500 으로 실패하면 알리고 파이프라인 화면으로 보낸다', async () => {
    const view = openWithResponse(() => errorResponse(500, '서버 오류'));
    await waitFor(() => expect(view.location()).toBe('/pipelines/1'));
    expect(await findToast(FAILED_TOAST)).toBeVisible();
  });
});

describe('취소 상태는 요청한 실행에만 보인다 (WD-2020)', () => {
  /** 진행 중 실행 2·3번을 두고 취소 POST 를 붙잡은 채 2번 상세를 연다 — 요청 상태가 화면을 옮겨도 남는지 본다 */
  async function openRunningPair() {
    // gate 를 요청마다 따로 둬 한쪽 응답만 풀 수 있게 한다
    const gates = [createGate(), createGate()];
    const held = [2, 3].map((id, index) =>
      captureRequests('post', '/pipelines/1/executions/' + id + '/cancel', async () => {
        await gates[index].promise;
        return { executionId: id, status: 'CANCELLED', cancelRequestedAt: '2024-01-01T00:00:30Z' };
      }),
    );
    const view = await openExecution(runningDetail({ id: 2 }), [
      executionDetailHandler(() => runningDetail({ id: 3 }), 3).handler,
      http.get(API + '/pipelines/1/executions', () =>
        HttpResponse.json(createPageResponse([2, 3].map((id) => createExecution({ id, pipelineId: 1, status: 'RUNNING', completedAt: null })))),
      ),
      ...held.map((h) => h.handler),
    ]);
    const releaseAll = () => gates.forEach((gate) => gate.release());
    return { ...view, gates, releaseAll, calls: held.map((h) => h.calls) };
  }

  /** 다른 실행의 상세로 옮긴다 — 머리글 취소 버튼은 두 화면이 똑같이 생겨 주소로 옮긴 것을 확인한다 */
  async function goTo(location: () => string, id: number) {
    leaveTo('/pipelines/1/executions/' + id);
    await waitFor(() => expect(location()).toBe('/pipelines/1/executions/' + id));
  }

  /** 머리글 버튼이 「취소 중…」으로 잠겼다 */
  async function expectHeaderCancelling() {
    expect(await screen.findByRole('button', { name: '취소 중…' })).toHaveAttribute('aria-disabled', 'true');
  }

  it('2번 취소가 늦는 동안 3번을 열면 3번의 「실행 취소」는 잠기지 않는다', async () => {
    const { user, location, releaseAll, calls } = await openRunningPair();
    await confirmCancel(user);
    await expectHeaderCancelling();
    await waitFor(() => expect(calls[0]).toHaveLength(1));

    await goTo(location, 3);
    expect(await screen.findByRole('button', { name: '실행 취소' })).not.toHaveAttribute('aria-disabled');
    expect(screen.queryByRole('button', { name: '취소 중…' })).toBeNull();

    await goTo(location, 2);
    await expectHeaderCancelling();
    releaseAll();
  });

  it('3번도 취소하면 2번·3번 둘 다 「취소 중…」으로 남는다 — 상세 머리글과 실행 이력 행', async () => {
    const { user, location, gates, releaseAll, calls } = await openRunningPair();
    await confirmCancel(user);
    await expectHeaderCancelling();
    await goTo(location, 3);
    await screen.findByRole('button', { name: '실행 취소' });
    await confirmCancel(user);
    await expectHeaderCancelling();
    await waitFor(() => expect(calls.map((c) => c.length)).toEqual([1, 1]));

    await goTo(location, 2);
    await expectHeaderCancelling();
    await goTo(location, 3);
    await expectHeaderCancelling();

    leaveTo('/pipelines/1');
    await user.click(await screen.findByRole('tab', { name: '실행 이력' }));
    expect(await screen.findByRole('button', { name: '실행 #2 취소 중' })).toBeVisible();
    expect(screen.getByRole('button', { name: '실행 #3 취소 중' })).toBeVisible();

    // 2번 응답만 풀면 2번 행은 풀리고 3번 행은 잠긴 채다
    gates[0].release();
    expect(await screen.findByRole('button', { name: '실행 #2 실행 취소' })).not.toHaveAttribute('aria-disabled');
    expect(screen.getByRole('button', { name: '실행 #3 취소 중' })).toHaveAttribute('aria-disabled', 'true');
    releaseAll();
  });
});

describe('취소 확인 창은 실행이 바뀌면 닫힌다 (WD-2020)', () => {
  /** 진행 중 실행 2·3번 — 3번 상세를 먼저 열어 캐시에 둔 뒤 2번 상세로 옮긴다(옮겨도 취소 버튼이 바로 보인다) */
  async function openSecondAfterThird() {
    const cancel = [2, 3].map((id) =>
      captureRequests('post', '/pipelines/1/executions/' + id + '/cancel', () => ({ executionId: id, status: 'CANCELLED' })),
    );
    const view = await openExecution(runningDetail({ id: 3 }), [
      executionDetailHandler(() => runningDetail({ id: 2 }), 2).handler,
      executionDetailHandler(() => runningDetail({ id: 4 }), 4).handler,
      http.get(API + '/pipelines/1/executions', () =>
        HttpResponse.json(createPageResponse([createExecution({ id: 2, pipelineId: 1, status: 'RUNNING', completedAt: null })])),
      ),
      ...cancel.map((c) => c.handler),
    ]);
    leaveTo('/pipelines/1/executions/2');
    await waitFor(() => expect(view.location()).toBe('/pipelines/1/executions/2'));
    await view.user.click(await screen.findByRole('button', { name: '실행 취소' }));
    expect(await screen.findByRole('alertdialog')).toBeVisible();
    return { ...view, calls: cancel.flatMap((c) => c.calls) };
  }

  it.each(['/pipelines/1/executions/3', '/pipelines/1'])(
    '확인 창을 연 채 %s 로 옮기면 창이 닫히고 취소 요청이 나가지 않는다',
    async (path) => {
      const view = await openSecondAfterThird();
      leaveTo(path);
      await waitFor(() => expect(view.location()).toBe(path));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      await expectNoRequest(view.calls);
      await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
    },
  );

  it('실행 이력에서 연 창을 둔 채 실행 상세로 옮기면 창이 닫히고 초점은 화면 제목에 있다', async () => {
    const view = await openSecondAfterThird();
    await view.user.keyboard('{Escape}');
    leaveTo('/pipelines/1');
    await view.user.click(await screen.findByRole('tab', { name: '실행 이력' }));
    await view.user.click(await screen.findByRole('button', { name: /실행 #\d+ 실행 취소/ }));
    expect(await screen.findByRole('alertdialog')).toBeVisible();

    // 처음 여는 실행(캐시 없음) — 상세를 읽는 동안 목록이 잠깐 남는 경우다
    leaveTo('/pipelines/1/executions/4');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
    await expectNoRequest(view.calls);
  });
});

describe('실행 상세 — 결과 데이터셋 (WD-1957)', () => {
  /** 현재 정의의 「데이터 추출」 스텝 출력(과 파이프라인 수정 시각 등)을 바꿔 실행 상세를 열고 DAG 에서 그 스텝을 고른다 */
  async function openStep(
    output: Partial<PipelineStepResponse>,
    record: Partial<StepExecutionResponse> = {},
    pipeline: Partial<PipelineDetailResponse> = {},
  ) {
    await openExecution(createExecutionDetail({ stepExecutions: [createStepExecution(record)] }), [
      http.get(API + '/pipelines/1', () => HttpResponse.json(createPipelineDetail({ steps: [createStep(output)], ...pipeline }))),
    ]);
    await selectStepNode('데이터 추출');
    expect(await screen.findByText('출력행')).toBeVisible();
  }

  /** 볼 수 있는 자동 생성 출력 — 없음을 단언하는 시험도 이 정의를 써 상태·stepId 만이 줄을 숨기는 이유가 되게 한다 */
  const visibleOutput = {
    outputDatasetId: 77,
    outputDatasetName: '매출 > 데이터 추출 (자동생성)',
    outputAutoGenerated: true,
  };

  it('완료된 스텝에 결과 데이터셋 이름이 보이고 데이터셋 상세로 가는 링크다', async () => {
    await openStep(visibleOutput);
    expect(await screen.findByRole('link', { name: '매출 > 데이터 추출 (자동생성)' })).toHaveAttribute('href', '/data/datasets/77');
  });

  it('볼 수 없는 결과 데이터셋은 이름·링크 없이 「열람 권한 없음」만 보인다 (WD-1306)', async () => {
    await openStep({ outputDatasetId: 77, outputDatasetName: null });
    const row = await screen.findByTestId('step-output-dataset');
    expect(row).toHaveTextContent('열람 권한 없음');
    expect(within(row).queryByRole('link')).toBeNull();
    expect(row).not.toHaveTextContent('77');
  });

  it('출력이 없는 완료 스텝에는 데이터셋 줄이 없다', async () => {
    await openStep({ outputDatasetId: null, outputDatasetName: null });
    expect(screen.queryByTestId('step-output-dataset')).toBeNull();
  });

  it.each(['FAILED', 'CANCELLED', 'SKIPPED', 'RUNNING'] as const)('완료되지 않은 스텝(%s)에는 데이터셋 줄이 없다', async (status) => {
    await openStep(visibleOutput, { status });
    expect(screen.queryByTestId('step-output-dataset')).toBeNull();
  });

  it('실행 뒤 삭제된 스텝의 기록에는 데이터셋 줄이 없다', async () => {
    const { user } = await openExecution(
      // 지금 정의의 스텝과 이름이 같아도 삭제된 기록에는 그 출력을 붙이지 않는다
      createExecutionDetail({ stepExecutions: [createStepExecution({ stepId: null, stepName: '데이터 추출' })] }),
      [http.get(API + '/pipelines/1', () => HttpResponse.json(createPipelineDetail({ steps: [createStep(visibleOutput)] })))],
    );
    // 현재 정의가 실린 뒤에 확인해야 「줄이 없다」가 의미를 가진다
    await findStepNode('데이터 추출');
    await user.click(screen.getByRole('button', { name: /데이터 추출/ }));
    expect(await screen.findByText('스텝: 데이터 추출 (삭제된 스텝)')).toBeVisible();
    expect(screen.queryByTestId('step-output-dataset')).toBeNull();
  });

  /** 실행(2024-01-01) 뒤 수정된 파이프라인 */
  const modifiedAfterRun = { updatedAt: '2024-01-02T00:00:00Z' };
  const changedNotice = '실행 뒤 파이프라인이 수정되어, 지금 설정의 출력 데이터셋을 보여 줍니다.';

  it('실행 뒤 파이프라인이 수정됐으면 지금 설정의 출력이라고 알린다', async () => {
    await openStep(visibleOutput, {}, modifiedAfterRun);
    expect(await screen.findByTestId('step-output-dataset')).toHaveTextContent(changedNotice);
  });

  // 서버는 수정한 적이 없어도 updatedAt 에 만든 시각을 준다 — 실행보다 앞선 시각도 「수정되지 않음」이다
  it.each([null, '2023-12-31T00:00:00Z'])('실행 뒤 수정되지 않았으면(updatedAt %s) 그 안내가 없다', async (updatedAt) => {
    await openStep(visibleOutput, {}, { updatedAt });
    expect(await screen.findByRole('link', { name: '매출 > 데이터 추출 (자동생성)' })).toBeVisible();
    expect(screen.queryByText(changedNotice)).toBeNull();
  });

  it('볼 수 없는 결과 데이터셋에는 수정된 파이프라인이어도 그 안내가 없다', async () => {
    await openStep({ outputDatasetId: 77, outputDatasetName: null }, {}, modifiedAfterRun);
    expect(await screen.findByTestId('step-output-dataset')).toHaveTextContent('열람 권한 없음');
    expect(screen.queryByText(changedNotice)).toBeNull();
  });

  it('기록 id 가 아니라 stepId 로 그 스텝의 출력을 찾는다', async () => {
    await openExecution(
      createExecutionDetail({
        stepExecutions: [
          // 기록 id 를 상대 스텝의 id 로 둬, 기록 id 로 찾으면 다른 스텝의 데이터셋이 나온다
          createStepExecution({ id: 2, stepId: 1, stepName: '데이터 추출' }),
          createStepExecution({ id: 1, stepId: 2, stepName: '데이터 변환' }),
        ],
      }),
      [
        http.get(API + '/pipelines/1', () =>
          HttpResponse.json(
            createPipelineDetail({
              steps: [
                createStep({ id: 1, name: '데이터 추출', outputDatasetId: 77, outputDatasetName: '추출 결과' }),
                createStep({ id: 2, name: '데이터 변환', outputDatasetId: 88, outputDatasetName: '변환 결과' }),
              ],
            }),
          ),
        ),
      ],
    );
    await selectStepNode('데이터 변환');
    expect(await screen.findByRole('link', { name: '변환 결과' })).toHaveAttribute('href', '/data/datasets/88');
    expect(screen.queryByRole('link', { name: '추출 결과' })).toBeNull();
  });

  /** 실행은 계속 RUNNING 이고 첫 스텝만 폴링 사이에 끝난다 — 끝난 뒤의 정의에는 after 가 실린다 */
  async function finishStepWhileRunning(after: Partial<PipelineStepResponse>, pipelineAfter: Partial<PipelineDetailResponse> = {}) {
    fakeIntervals();
    let done = false;
    let definitionReads = 0;
    let polls = 0;
    const exec = executionDetailHandler(
      () =>
        createExecutionDetail({
          status: 'RUNNING',
          completedAt: null,
          stepExecutions: [
            createStepExecution({ status: done ? 'COMPLETED' : 'RUNNING' }),
            // 도는 스텝의 값이 폴링마다 달라져야 조회 결과의 참조도 바뀐다 — 같으면 되풀이 여부를 재지 못한다
            createStepExecution({ id: 2, stepId: 2, stepName: '데이터 변환', status: 'RUNNING', outputRows: (polls += 1) }),
          ],
        }),
      1,
    );
    const definition = http.get(API + '/pipelines/1', () => {
      definitionReads += 1;
      return HttpResponse.json(
        createPipelineDetail({ steps: [createStep({ outputDatasetId: null, outputDatasetName: null, ...(done ? after : {}) })], ...(done ? pipelineAfter : {}) }),
      );
    });
    const view = renderEditorRoutes(PipelineEditorPage, { path: '/pipelines/1/executions/1', handlers: [exec.handler, definition], readPipelineId: 1 });
    // 가짜 setInterval 아래라 vi.waitFor 로 기다린다
    await vi.waitFor(() => expect(screen.getByText('실행 정보')).toBeVisible());
    await settled(view.queryClient);
    await selectStepNode('데이터 추출');
    expect(screen.queryByTestId('step-output-dataset')).toBeNull();
    const nodeBefore = await findStepNode('데이터 추출');
    const readsBefore = definitionReads;
    done = true;
    await advance(3_000);
    return { view, nodeBefore, extraReads: () => definitionReads - readsBefore };
  }

  it('첫 실행이 도는 중에 스텝이 끝나면 새로고침하지 않아도 자동 생성된 데이터셋 링크가 나온다', async () => {
    const { nodeBefore } = await finishStepWhileRunning(visibleOutput);
    await vi.waitFor(() =>
      expect(screen.getByRole('link', { name: '매출 > 데이터 추출 (자동생성)' })).toHaveAttribute('href', '/data/datasets/77'),
    );
    // 도는 중에 스텝 카드를 새로 만들지 않는다 — 새로 만들면 카드에 있던 키보드 초점이 사라진다
    expect(await findStepNode('데이터 추출')).toBe(nodeBefore);
  });

  it('실행이 도는 중에 파이프라인이 수정됐으면, 새로 읽은 출력에도 지금 설정의 출력이라고 알린다', async () => {
    await finishStepWhileRunning(visibleOutput, modifiedAfterRun);
    await vi.waitFor(() => expect(screen.getByTestId('step-output-dataset')).toHaveTextContent(changedNotice));
  });

  it('출력이 없는 스텝이 끝나면 정의를 한 번만 다시 읽고, 폴링마다 되풀이하지 않는다', async () => {
    const { view, extraReads } = await finishStepWhileRunning({});
    await vi.waitFor(() => expect(extraReads()).toBe(1));
    await settled(view.queryClient);
    await advance(3_000);
    await advance(3_000);
    await settled(view.queryClient);
    expect(extraReads()).toBe(1);
  });
});
