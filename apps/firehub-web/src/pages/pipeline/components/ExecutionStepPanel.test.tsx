/**
 * 실행 상세 요약 시험 — 끝남 안내(WD-1549)와 「스텝 현황」 점 색(WD-1948)
 *
 * 끝남 안내: 개요 상태 줄(ExecutionStatusLine.test.tsx)과 같은 useTerminalAnnounce 규칙을 요약에도 쓴다.
 * 그 시험은 요약(ExecutionStepPanel) 안의 role="status" 리전이 「이미 끝난 실행을 열 때」는
 * 조용하고(Review Focus 5 — 이중 낭독), 진행 중이던 실행이 끝나는 전이 때 한 번 채워지는지를 본다.
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { ExecutionDetailResponse, StepExecutionResponse } from '@/types/pipeline';

import { ExecutionStepPanel } from './ExecutionStepPanel';

/** 실행 상세 최소형 — 요약은 상태·스텝 기록·실행자·시각을 읽고, 시험마다 필요한 값만 덮어쓴다 */
function executionFixture(overrides: Partial<ExecutionDetailResponse> = {}): ExecutionDetailResponse {
  return {
    id: 7,
    pipelineId: 1,
    pipelineName: 'QA 파이프라인',
    status: 'PENDING',
    executedBy: 'tester',
    stepExecutions: [],
    startedAt: '2026-12-15T01:00:00',
    completedAt: null,
    createdAt: '2026-12-15T01:00:00',
    errorMessage: null,
    ...overrides,
  };
}

/** 스텝을 고르지 않으면 요약 화면이 그려진다 — 이 시험이 보는 리전은 그 안에 있다 */
function renderSummary(execution: ExecutionDetailResponse) {
  const view = render(<ExecutionStepPanel execution={execution} onClose={() => {}} />);
  const rerenderSummary = (next: ExecutionDetailResponse) =>
    view.rerender(<ExecutionStepPanel execution={next} onClose={() => {}} />);
  return { ...view, rerenderSummary };
}

describe('ExecutionStepPanel — 실행 요약의 role="status" 끝남 안내', () => {
  it('summary announces only on a transition to a terminal status', () => {
    // 이미 끝난 실행을 처음 열면 안내가 없다 — 완료 후 상세를 여는 사용자가 두 번 듣지 않게(Review Focus 5)
    const { rerenderSummary } = renderSummary(executionFixture({ status: 'COMPLETED' }));
    expect(screen.getByRole('status')).toHaveTextContent('');

    // 진행 중(PENDING)으로 되돌려도 조용하다
    rerenderSummary(executionFixture({ status: 'PENDING' }));
    expect(screen.getByRole('status')).toHaveTextContent('');

    // 끝남으로 바뀌는 순간 한 번 채워진다
    rerenderSummary(executionFixture({ status: 'COMPLETED', completedAt: '2026-12-15T01:05:00' }));
    expect(screen.getByRole('status')).toHaveTextContent('실행 #7 완료');
  });
});

/** 스텝 기록 최소형 — 요약의 상태 점 시험이 보는 것은 상태뿐이다 */
function stepFixture(id: number, status: StepExecutionResponse['status']): StepExecutionResponse {
  return {
    id,
    stepId: id,
    stepName: `스텝 ${id}`,
    status,
    outputRows: null,
    log: null,
    errorMessage: null,
    startedAt: null,
    completedAt: null,
  };
}

/** 스텝 현황 줄의 문구를 받아 그 앞의 상태 점 요소를 돌려준다 */
function dotOf(label: string) {
  return screen.getByText(label).previousElementSibling;
}

describe('ExecutionStepPanel — 스텝 현황 점 색 (WD-1948)', () => {
  it('상태마다 배지와 같은 뜻의 색을 쓴다', () => {
    renderSummary(
      executionFixture({
        status: 'RUNNING',
        stepExecutions: [
          stepFixture(1, 'COMPLETED'),
          stepFixture(2, 'FAILED'),
          stepFixture(3, 'RUNNING'),
          stepFixture(4, 'PENDING'),
          stepFixture(5, 'SKIPPED'),
          stepFixture(6, 'CANCELLED'),
        ],
      }),
    );
    expect(dotOf('완료 1/6')).toHaveClass('bg-success');
    expect(dotOf('실패 1')).toHaveClass('bg-destructive');
    expect(dotOf('실행 중 1')).toHaveClass('bg-info');
    expect(dotOf('대기 1')).toHaveClass('bg-muted-foreground/40');
    expect(dotOf('건너뜀 1')).toHaveClass('bg-muted-foreground/60');
    expect(dotOf('취소됨 1')).toHaveClass('bg-muted-foreground/60');
  });

  it('완료가 없어도 완료 줄은 남고 실패는 위험 색이다', () => {
    renderSummary(
      executionFixture({
        status: 'FAILED',
        stepExecutions: [stepFixture(1, 'FAILED')],
      }),
    );
    expect(dotOf('완료 0/1')).toHaveClass('bg-success');
    expect(dotOf('실패 1')).toHaveClass('bg-destructive');
  });

  it('모두 완료하면 실패·실행 중 줄이 없다', () => {
    renderSummary(
      executionFixture({
        status: 'COMPLETED',
        stepExecutions: [stepFixture(1, 'COMPLETED'), stepFixture(2, 'COMPLETED')],
      }),
    );
    expect(screen.getByText('완료 2/2')).toBeInTheDocument();
    expect(screen.queryByText(/^실패 /)).toBeNull();
    expect(screen.queryByText(/^실행 중 /)).toBeNull();
  });
});
