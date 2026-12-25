import { useQuery } from '@tanstack/react-query';

import { pipelinesApi } from '@/api/pipelines';
import { keepPreviousWithinEntity } from '@/hooks/queries/keepPreviousWithinEntity';
import { pipelineDetailKey } from '@/hooks/queries/usePipelines';
import type { ExecutionDetailResponse, PipelineDetailResponse } from '@/types/pipeline';

import { findStepDefinition } from '../utils/step-execution';

/**
 * 실행 상세 패널에 줄 파이프라인 정의 — 실행이 도는 중에 만들어진 출력 데이터셋까지 채워 돌려준다(WD-1957).
 *
 * 자동 생성 출력은 첫 실행이 그 스텝을 돌릴 때 만들어져, 실행 전에 읽은 정의에는 비어 있다. 완료된 스텝의 출력이 비어 있으면
 * 정의를 따로 한 번 더 읽어 패널에만 준다. 출력이 원래 없는 스텝도 있어, 완료된 스텝이 늘 때만 다시 읽는다.
 *
 * 파이프라인 상세 쿼리를 무효화하지 않는 이유: 상세가 바뀌면 편집기가 스텝 카드를 모두 새로 만들어, 도는 중에 카드의 키보드 초점이 사라진다.
 */
export function usePipelineWithRunOutputs(
  pipeline: PipelineDetailResponse | undefined,
  execution: ExecutionDetailResponse | undefined,
): PipelineDetailResponse | undefined {
  const pipelineId = pipeline?.id ?? 0;

  // 완료됐는데 출력이 비어 있는 스텝 — 쿼리 키는 값으로 비교하므로 폴링마다 새 배열이어도 다시 읽지 않는다
  const missingIds = (execution?.stepExecutions ?? [])
    .filter((se) => se.status === 'COMPLETED' && findStepDefinition(pipeline?.steps, se.stepId)?.outputDatasetId === null)
    .map((se) => se.stepId);

  const { data: latest } = useQuery({
    queryKey: [...pipelineDetailKey(pipelineId), 'run-outputs', execution?.id ?? 0, missingIds],
    queryFn: () => pipelinesApi.getPipelineById(pipelineId).then((r) => r.data),
    enabled: missingIds.length > 0,
    // 같은 실행의 다음 스텝이 끝나 다시 읽는 동안 이미 보이던 링크가 깜빡이지 않게 한다 (키 3번째 자리 = 실행 id)
    placeholderData: keepPreviousWithinEntity(execution?.id ?? 0, 3),
  });

  return missingIds.length > 0 ? (latest ?? pipeline) : pipeline;
}
