/**
 * 실행 상세 요약의 끝남 안내 시험 (WD-1549)
 *
 * 개요 상태 줄(ExecutionStatusLine.test.tsx)과 같은 useTerminalAnnounce 규칙을 요약에도 쓴다.
 * 이 시험은 요약(ExecutionStepPanel) 안의 role="status" 리전이 「이미 끝난 실행을 열 때」는
 * 조용하고(Review Focus 5 — 이중 낭독), 진행 중이던 실행이 끝나는 전이 때 한 번 채워지는지를 본다.
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import type { ExecutionDetailResponse } from '@/types/pipeline';

import { ExecutionStepPanel } from './ExecutionStepPanel';

/** 실행 상세 최소형 — 요약은 상태·스텝 기록·실행자·시각을 읽고, 이 시험은 안내만 본다 */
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
