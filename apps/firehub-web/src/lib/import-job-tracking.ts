import type { QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

import { jobsApi } from '../api/jobs';
import { extractApiError, isClientError, isUnauthorizedError, isUserSwitchedError } from './api-error';

/** 작업 상태를 다시 묻는 간격(ms) */
const POLL_INTERVAL_MS = 2000;

/** 시험이 추적을 끊은 횟수 — 끊기 전에 시작한 추적은 다음 확인이나 응답에서 스스로 그만둔다 */
let generation = 0;

interface ImportJobTarget {
  jobId: string;
  datasetId: number;
  datasetName: string;
  queryClient: QueryClient;
}

/**
 * 임포트 창이 사라진 뒤에도 작업을 끝까지 추적해 결과를 토스트로 알리고, 그 데이터셋의 조회를 낡음으로 표시한다 (WD-1893).
 *
 * 왜 컴포넌트 훅이 아닌 모듈 함수인가: 창을 닫거나 다른 데이터셋으로 옮기면 진행을 보던 훅(useImportProgress)이 함께
 * 언마운트된다. 서버 작업은 계속되므로 추적도 컴포넌트 수명과 무관하게 이어 간다(내보내기 추적 WD-157 과 같은 까닭).
 *
 * 일시 장애(5xx·네트워크)는 다시 묻고, 다시 물어도 같은 4xx 는 멈춘다(useJobProgress 의 WD-203 과 같은 까닭).
 */
export function trackImportJob({ jobId, datasetId, datasetName, queryClient }: ImportJobTarget): void {
  const subject = `'${datasetName}' 데이터셋의 파일 임포트`;
  // 행·통계·이력이 모두 ['datasets', id] 아래에 있어 한 번에 낡음이 된다 — 실패도 이력을 바꾼다
  const markStale = () => void queryClient.invalidateQueries({ queryKey: ['datasets', datasetId] });

  const startedIn = generation;
  const poll = async () => {
    if (generation !== startedIn) return;
    try {
      const { data: job } = await jobsApi.getJobStatus(jobId);
      if (generation !== startedIn) return;
      if (job.stage === 'COMPLETED') {
        markStale();
        const errorRows = job.metadata?.errorRows;
        if (typeof errorRows === 'number' && errorRows > 0) {
          toast.warning(`${subject}가 완료되었습니다. 오류 ${errorRows.toLocaleString()}행은 제외되었습니다.`);
        } else {
          toast.success(`${subject}가 완료되었습니다.`);
        }
        return;
      }
      if (job.stage === 'FAILED') {
        markStale();
        toast.error(`${subject}에 실패했습니다: ${job.errorMessage || '알 수 없는 오류'}`);
        return;
      }
    } catch (error) {
      if (generation !== startedIn) return;
      // 로그아웃했거나 사용자가 바뀌었다 — 앞 사용자의 작업을 알리지 않는다
      if (isUnauthorizedError(error) || isUserSwitchedError(error)) return;
      if (isClientError(error)) {
        markStale();
        toast.error(`${subject} 결과를 확인할 수 없습니다: ${extractApiError(error, '작업을 찾을 수 없습니다.')}`);
        return;
      }
    }
    setTimeout(poll, POLL_INTERVAL_MS);
  };

  setTimeout(poll, POLL_INTERVAL_MS);
}

/** 시험 전용 — 화면과 함께 사라지지 않는 추적이 다음 시험으로 요청·토스트를 흘리지 않게 끊는다 */
export function resetImportJobTrackingForTest(): void {
  generation += 1;
}
