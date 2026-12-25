import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

import { pipelinesApi } from '@/api/pipelines';
import { pipelineDetailKey } from '@/hooks/queries/usePipelines';
import { parseUtcDate } from '@/lib/formatters';
import type { ExecutionDetailResponse, PipelineDetailResponse } from '@/types/pipeline';

import { findStepDefinition } from '../utils/step-execution';

/** 완료됐는데 정의에 출력이 비어 있는 스텝의 id */
function missingOutputIds(pipeline: PipelineDetailResponse | undefined, execution: ExecutionDetailResponse | undefined) {
  return (execution?.stepExecutions ?? [])
    .filter((se) => se.status === 'COMPLETED' && findStepDefinition(pipeline?.steps, se.stepId)?.outputDatasetId === null)
    .map((se) => se.stepId);
}

/** 정의의 수정 시각 — 수정한 적이 없으면(null) 가장 이르다 */
const modifiedAt = (pipeline: PipelineDetailResponse) => (pipeline.updatedAt ? parseUtcDate(pipeline.updatedAt).getTime() : 0);

/**
 * 실행 상세 화면이 쓸 파이프라인 정의 — 실행이 도는 중에 만들어진 출력 데이터셋까지 채워 돌려준다(WD-1957).
 *
 * 자동 생성 출력은 첫 실행이 그 스텝을 돌릴 때 만들어져, 실행 전에 읽은 정의에는 비어 있다. 완료된 스텝의 출력이 비어 있으면
 * 정의를 따로 한 번 더 읽는다. 출력이 원래 없는 스텝도 있어, 완료된 스텝이 늘 때만 다시 읽는다.
 *
 * 파이프라인 상세 쿼리를 무효화하지 않는 이유: 상세가 바뀌면 편집기가 스텝 카드를 모두 새로 만들어, 도는 중에 카드의 키보드 초점이 사라진다.
 *
 * 따로 읽은 정의는 상세보다 오래될 수도 있어(재실행 전 「수정됨」 확인이 빠진다) 둘 가운데 나중에 수정된 것을 돌려준다.
 */
export function usePipelineWithRunOutputs(
  pipeline: PipelineDetailResponse | undefined,
  execution: ExecutionDetailResponse | undefined,
): PipelineDetailResponse | undefined {
  const pipelineId = pipeline?.id ?? 0;
  const executionId = execution?.id ?? 0;
  const missingIds = missingOutputIds(pipeline, execution);

  const { data } = useQuery({
    // 쿼리 키는 값으로 비교하므로 폴링마다 새 배열이어도 다시 읽지 않는다
    queryKey: [...pipelineDetailKey(pipelineId), 'run-outputs', executionId, missingIds],
    queryFn: () => pipelinesApi.getPipelineById(pipelineId).then((r) => r.data),
    enabled: missingIds.length > 0,
  });

  // 같은 실행에서 마지막으로 읽은 정의를 남겨 둔다 — 다음 스텝이 끝나 다시 읽는 동안이나 그 읽기가 실패했을 때 이미 보이던 링크가 사라지지 않게 한다
  const [lastRead, setLastRead] = useState<{ executionId: number; definition: PipelineDetailResponse } | null>(null);
  if (data && data !== lastRead?.definition) setLastRead({ executionId, definition: data });
  const reread = lastRead?.executionId === executionId ? lastRead.definition : undefined;

  if (!pipeline || !reread) return pipeline;
  const diff = modifiedAt(reread) - modifiedAt(pipeline);
  // 출력이 만들어져도 수정 시각은 그대로일 수 있다 — 시각이 같으면 완료된 스텝의 출력이 더 채워진 쪽을 쓴다
  const preferReread = diff > 0 || (diff === 0 && missingOutputIds(reread, execution).length < missingIds.length);
  return preferReread ? reread : pipeline;
}
