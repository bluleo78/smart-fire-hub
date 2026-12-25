/**
 * 실행 상세 패널용 정의(usePipelineWithRunOutputs) 시험 (WD-1957 리뷰 후속) — 상세와 따로 읽은 정의 가운데 어느 쪽을 주는지와,
 * 다시 읽기가 실패했을 때를 본다. 화면에 보이는 결과는 PipelineEditorPage.execution-detail.test.tsx 가 본다.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { ReactNode } from 'react';
import { describe, expect, it } from 'vitest';

import { server } from '@/test/msw/server';
import { createTestQueryClient } from '@/test/renderScreen';
import type { PipelineDetailResponse } from '@/types/pipeline';

import { createExecutionDetail, createPipelineDetail, createStep, createStepExecution } from '../../../../e2e/factories/pipeline.factory';
import { API } from '../pipelineTest.test-helpers';
import { usePipelineWithRunOutputs } from './usePipelineWithRunOutputs';

/** 스텝 1·2 의 출력 데이터셋 id 와 수정 시각을 정한 정의 */
const definition = (outputs: [number | null, number | null], updatedAt: string | null = null): PipelineDetailResponse =>
  createPipelineDetail({
    updatedAt,
    steps: outputs.map((outputDatasetId, i) => createStep({ id: i + 1, name: `스텝${i + 1}`, outputDatasetId, outputDatasetName: null })),
  });

/** 앞에서부터 done 개의 스텝이 완료된 실행 */
const execution = (done: number, id = 1) =>
  createExecutionDetail({
    id,
    status: 'RUNNING',
    stepExecutions: [1, 2].map((stepId) => createStepExecution({ id: stepId, stepId, status: stepId <= done ? 'COMPLETED' : 'RUNNING' })),
  });

/** 훅을 올린다 — 서버는 respond 가 준 정의를, null 이면 500 을 돌려준다. reads 는 서버가 답한 횟수다 */
function setup(initial: { pipeline: PipelineDetailResponse; done: number }, respond: () => PipelineDetailResponse | null) {
  let reads = 0;
  server.use(
    http.get(`${API}/pipelines/1`, () => {
      reads += 1;
      const body = respond();
      return body ? HttpResponse.json(body) : HttpResponse.json({ message: '실패' }, { status: 500 });
    }),
  );
  const client = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  const view = renderHook(({ pipeline, exec }) => usePipelineWithRunOutputs(pipeline, exec), {
    wrapper,
    initialProps: { pipeline: initial.pipeline, exec: execution(initial.done) },
  });
  /** 서버가 n 번 답했고 도는 조회가 없을 때까지 기다린다 */
  const settledAfter = (n: number) =>
    waitFor(() => {
      expect(reads).toBe(n);
      expect(client.isFetching()).toBe(0);
    });
  return { ...view, settledAfter };
}

const outputs = (p: PipelineDetailResponse | undefined) => p?.steps.map((s) => s.outputDatasetId);

describe('usePipelineWithRunOutputs', () => {
  it('따로 읽은 정의보다 상세가 나중에 수정된 것이면 상세를 준다', async () => {
    const { result, rerender } = setup({ pipeline: definition([null, null]), done: 1 }, () => definition([null, null], '2024-01-01T00:00:00'));
    await waitFor(() => expect(result.current?.updatedAt).toBe('2024-01-01T00:00:00'));

    // 출력이 없는 스텝(DML)이라 상세를 다시 읽어도 따로 읽은 정의가 계속 후보로 남는다
    rerender({ pipeline: definition([null, null], '2024-01-02T00:00:00'), exec: execution(1) });
    expect(result.current?.updatedAt).toBe('2024-01-02T00:00:00');
  });

  it('상세보다 따로 읽은 정의가 나중에 수정된 것이면 따로 읽은 정의를 준다', async () => {
    const { result } = setup({ pipeline: definition([null, null], '2024-01-01T00:00:00'), done: 1 }, () => definition([null, null], '2024-01-02T00:00:00'));
    await waitFor(() => expect(result.current?.updatedAt).toBe('2024-01-02T00:00:00'));
  });

  it('다음 스텝이 끝난 뒤 다시 읽기가 실패해도 앞에서 읽은 출력을 유지한다', async () => {
    let fail = false;
    const pipeline = definition([null, null]);
    const { result, rerender, settledAfter } = setup({ pipeline, done: 1 }, () => (fail ? null : definition([77, null])));
    await waitFor(() => expect(outputs(result.current)).toEqual([77, null]));

    fail = true;
    rerender({ pipeline, exec: execution(2) });
    await settledAfter(2);
    expect(outputs(result.current)).toEqual([77, null]);
  });

  it('수정 시각이 같으면 완료된 스텝의 출력이 더 채워진 쪽을 준다', async () => {
    const { result, rerender, settledAfter } = setup({ pipeline: definition([null, null]), done: 1 }, () => definition([null, null]));
    await settledAfter(1);

    rerender({ pipeline: definition([null, 88]), exec: execution(2) });
    expect(outputs(result.current)).toEqual([null, 88]);
  });

  it('다른 실행으로 옮기면 앞 실행에서 읽은 정의를 쓰지 않는다', async () => {
    let fail = false;
    const pipeline = definition([null, null]);
    const { result, rerender, settledAfter } = setup({ pipeline, done: 1 }, () => (fail ? null : definition([77, null])));
    await waitFor(() => expect(outputs(result.current)).toEqual([77, null]));

    fail = true;
    rerender({ pipeline, exec: execution(1, 2) });
    await settledAfter(2);
    expect(outputs(result.current)).toEqual([null, null]);
  });
});
