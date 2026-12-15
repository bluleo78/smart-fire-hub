/**
 * 개요 실행 상태 줄·끝남 안내 시험 (WD-1549)
 *
 * 「실행」을 누르면 시작 토스트뿐이라 스크린리더로는 완료를 알 수 없었다(WCAG 4.1.3).
 * 이 파일은 개요 헤더 아래 줄(ExecutionStatusLine)과, 끝남 문구를 전이 때 한 번만
 * 만들어 내는 useTerminalAnnounce 훅을 함께 시험한다 — 훅은 실행 상세 요약(ExecutionStepPanel
 * 시험 파일)과 공유하는 단일 규칙이라 같은 원수(원인)를 두 파일에서 같이 지킨다.
 *
 * 안내는 텍스트로 찾고 role=status 를 단언한다 — 이 화면엔 다른 role 자리가 있어
 * getByRole('status') 단독은 우연히 다른 요소에 걸 수 있기 때문이다.
 */
import { render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import type { ExecutionDetailResponse, StepExecutionResponse } from '@/types/pipeline';

import { ExecutionStatusLine, useTerminalAnnounce, useTerminalAnnounceWith } from './ExecutionStatusLine';

/** 스텝 실행 기록 최소형 — 이 시험이 보는 것은 이름·상태뿐이라 나머지는 비워 둔다 */
function stepExecution(
  overrides: Pick<StepExecutionResponse, 'stepName' | 'status'> & Partial<StepExecutionResponse>,
): StepExecutionResponse {
  return {
    id: 1,
    stepId: 1,
    outputRows: null,
    log: null,
    errorMessage: null,
    startedAt: null,
    completedAt: null,
    ...overrides,
  };
}

/** 실행 상세 최소형 — 훅은 id·status·stepExecutions 만 읽는다 */
function executionFixture(overrides: Partial<ExecutionDetailResponse> = {}): ExecutionDetailResponse {
  return {
    id: 42,
    pipelineId: 7,
    pipelineName: 'QA 파이프라인',
    status: 'RUNNING',
    executedBy: 'tester',
    stepExecutions: [],
    startedAt: '2026-12-15T01:00:00',
    completedAt: null,
    createdAt: '2026-12-15T01:00:00',
    errorMessage: null,
    ...overrides,
  };
}

describe('useTerminalAnnounce — 끝남 안내는 전이 때 한 번만', () => {
  it('announce stays empty while RUNNING then is set exactly once', () => {
    const { result, rerender } = renderHook(({ execution }) => useTerminalAnnounce(execution), {
      initialProps: { execution: executionFixture({ status: 'RUNNING' }) },
    });
    // 진행 중에는 아무것도 읽히지 않는다 — 실행 중 토스트·안내가 겹쳐 낭독되면 안 되기 때문
    expect(result.current).toBe('');

    rerender({ execution: executionFixture({ status: 'COMPLETED', completedAt: '2026-12-15T01:05:00' }) });
    expect(result.current).toBe('실행 #42 완료');

    // 3초 폴링이 같은 완료 상태로 다시 불러와도 문구가 바뀌지 않아야 한다 —
    // 스크린리더가 같은 안내를 두 번 읽지 않게(Review Focus 1)
    rerender({ execution: executionFixture({ status: 'COMPLETED', completedAt: '2026-12-15T01:05:00' }) });
    expect(result.current).toBe('실행 #42 완료');
  });

  it('FAILED 안내는 첫 실패 스텝 이름을 붙인다', () => {
    const { result, rerender } = renderHook(({ execution }) => useTerminalAnnounce(execution), {
      initialProps: { execution: executionFixture({ status: 'RUNNING' }) },
    });
    rerender({
      execution: executionFixture({
        status: 'FAILED',
        completedAt: '2026-12-15T01:05:00',
        stepExecutions: [
          stepExecution({ stepName: 'SQL 단계1', status: 'FAILED' }),
          stepExecution({ id: 2, stepName: 'SQL 단계2', status: 'SKIPPED' }),
        ],
      }),
    });
    expect(result.current).toBe('실행 #42 실패 — SQL 단계1');
  });

  it('실패 스텝이 없으면 스텝 이름 없이 실패만 읽는다', () => {
    const { result, rerender } = renderHook(({ execution }) => useTerminalAnnounce(execution), {
      initialProps: { execution: executionFixture({ status: 'RUNNING' }) },
    });
    rerender({ execution: executionFixture({ status: 'FAILED', completedAt: '2026-12-15T01:05:00' }) });
    expect(result.current).toBe('실행 #42 실패');
  });

  it('취소된 실행은 취소됨으로 읽는다', () => {
    const { result, rerender } = renderHook(({ execution }) => useTerminalAnnounce(execution), {
      initialProps: { execution: executionFixture({ status: 'RUNNING' }) },
    });
    rerender({ execution: executionFixture({ status: 'CANCELLED', completedAt: '2026-12-15T01:05:00' }) });
    expect(result.current).toBe('실행 #42 취소됨');
  });

  it('a new execution id clears the previous announcement', () => {
    const { result, rerender } = renderHook(({ execution }) => useTerminalAnnounce(execution), {
      initialProps: { execution: executionFixture({ status: 'RUNNING' }) },
    });
    rerender({ execution: executionFixture({ status: 'COMPLETED' }) });
    expect(result.current).toBe('실행 #42 완료');

    // 「실행」을 다시 눌러 새 런(43)이 시작됐다 — 99 완료 안내가 100 실행에 남으면 안 된다(Review Focus 2)
    rerender({ execution: executionFixture({ id: 43, status: 'COMPLETED' }) });
    expect(result.current).toBe('');
  });
});

describe('useTerminalAnnounceWith — 끝남 판정·문구를 인자로 받는 일반형', () => {
  /** 이 시험의 끝남 판정 — FAILED 만 끝남으로 보는 최소 규칙(문구 주입이 전이 로직과 맞물리는지만 본다) */
  const isFailed = (status: string) => status === 'FAILED';

  it('커스텀 문구 함수로 끝남을 안내한다', () => {
    const { result, rerender } = renderHook(
      ({ execution }) => useTerminalAnnounceWith(execution, isFailed, (e) => `${e.id} 실패함`),
      { initialProps: { execution: { id: 7, status: 'RUNNING' } } },
    );
    // 진행 중에는 안내 없음 — 전이(실행중 → 끝남)가 있어야 문구를 만든다
    expect(result.current).toBe('');

    rerender({ execution: { id: 7, status: 'FAILED' } });
    // messageOf 가 만든 문구가 그대로 안내로 나온다 — 파이프라인 기본 문구와 섞이지 않는 근거
    expect(result.current).toBe('7 실패함');
  });

  it('실행중 상태가 유지되면 안내가 없다', () => {
    const { result, rerender } = renderHook(
      ({ execution }) => useTerminalAnnounceWith(execution, isFailed, (e) => `${e.id} 실패함`),
      { initialProps: { execution: { id: 7, status: 'RUNNING' } } },
    );
    // 같은 id 로 상태 변경 없이 계속 갱신(폴링 재현)돼도 안내가 생기지 않는다 —
    // 폴링마다 안내가 늘어나 스크린리더가 되풀이 읽으면 안 되기 때문이다(Review Focus 1)
    rerender({ execution: { id: 7, status: 'RUNNING' } });
    rerender({ execution: { id: 7, status: 'RUNNING' } });
    expect(result.current).toBe('');
  });

  it('새 실행 id 로 바뀌면 이전 안내가 지워진다', () => {
    const { result, rerender } = renderHook(
      ({ execution }) => useTerminalAnnounceWith(execution, isFailed, (e) => `${e.id} 실패함`),
      { initialProps: { execution: { id: 7, status: 'RUNNING' } } },
    );
    rerender({ execution: { id: 7, status: 'FAILED' } });
    expect(result.current).toBe('7 실패함');

    // 새 런(8)이 시작됐다 — 7 실패 안내가 8 실행에 남으면 안 된다
    rerender({ execution: { id: 8, status: 'RUNNING' } });
    expect(result.current).toBe('');
  });
});

/** 라우터가 필요한 줄(실행 상세 링크)을 올린다 — 링크 없이는 href 단언을 할 수 없다 */
function renderLine(execution: ExecutionDetailResponse | undefined, onDismiss = vi.fn()) {
  const view = render(
    <MemoryRouter>
      <ExecutionStatusLine execution={execution} onDismiss={onDismiss} />
    </MemoryRouter>,
  );
  const rerenderLine = (next: ExecutionDetailResponse | undefined) =>
    view.rerender(
      <MemoryRouter>
        <ExecutionStatusLine execution={next} onDismiss={onDismiss} />
      </MemoryRouter>,
    );
  return { ...view, onDismiss, rerenderLine };
}

describe('ExecutionStatusLine — 개요 헤더 아래 실행 상태 줄', () => {
  it('실행 id·상태 배지·단계 진행·실행 상세 링크·닫기 버튼을 한 줄에 보여 준다', () => {
    const { onDismiss } = renderLine(
      executionFixture({
        status: 'PENDING',
        stepExecutions: [
          stepExecution({ stepName: 'SQL 단계1', status: 'COMPLETED' }),
          stepExecution({ id: 2, stepName: 'SQL 단계2', status: 'PENDING' }),
        ],
      }),
    );

    expect(screen.getByText('실행 #42')).toBeInTheDocument();
    // 상태 낱말은 실행 이력 배지와 같은 함수(getStatusLabel)에서 나온다 — PENDING 은 「대기」
    expect(screen.getByText('대기')).toBeInTheDocument();
    // 끝난 수 = PENDING·RUNNING 이 아닌 스텝 수(1), 전체 = 스텝 수(2)
    expect(screen.getByText('단계 1/2')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '실행 상세' })).toHaveAttribute(
      'href',
      '/pipelines/7/executions/42',
    );
    expect(screen.getByRole('button', { name: '실행 상태 닫기' })).toBeInTheDocument();

    screen.getByRole('button', { name: '실행 상태 닫기' }).click();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('role="status" 영역은 진행 중에는 비어 있고 끝나면 완료 문구로 채워진다', () => {
    const { rerenderLine } = renderLine(executionFixture({ status: 'PENDING' }));
    expect(screen.getByRole('status')).toHaveTextContent('');

    rerenderLine(executionFixture({ status: 'COMPLETED', completedAt: '2026-12-15T01:05:00' }));
    expect(screen.getByRole('status')).toHaveTextContent('실행 #42 완료');
  });

  it('실행이 없으면(null) 아무것도 그리지 않는다 — 실행 요청 실패 때 줄이 생기지 않는 근거', () => {
    renderLine(undefined);
    expect(screen.queryByText(/실행 #\d+/)).toBeNull();
    expect(screen.queryByRole('button', { name: '실행 상태 닫기' })).toBeNull();
  });
});
