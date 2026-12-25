import { keepPreviousData, notifyManager, type QueryClient, skipToken, useMutation, useQuery, useQueryClient, type UseQueryOptions } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';

import type {
  CreateProactiveJobRequest,
  CreateReportTemplateRequest,
  ProactiveJob,
  ProactiveJobExecution,
  ProactiveJobExecutionSummary,
  ProactiveMessage,
  ReportListItem,
  ReportTemplate,
  UpdateProactiveJobRequest,
  UpdateReportTemplateRequest,
} from '../../api/proactive';
import { proactiveApi } from '../../api/proactive';
import { handleApiError, isNotFoundError } from '../../lib/api-error';
import { createWithUniqueCloneName } from '../../lib/clone-name';
import { fetchQueryForSave } from '../../lib/query-client';
import { isValidId } from '../../lib/route-id';
import { useConflictReload } from '../useConflictReload';
import { keepPreviousWhenOnlyPageChanged } from './keepPreviousWhenOnlyPageChanged';
import { keepPreviousWithinEntity } from './keepPreviousWithinEntity';
// 목록 선택 동기화 옵션은 데이터셋 목록(WD-1600)과 같은 타입을 쓴다 — 쿼리 키에 넣지 않고, 없으면 폴링하지 않는다(WD-1609)
import type { ListSyncOptions } from './listSync';
import { useInvalidateListsOnEntryNotFound } from './useInvalidateListsOnEntryNotFound';
import { useMyPermissions } from './useMyPermissions';

/**
 * 한 작업의 실행 목록만의 접두사(WD-667) — executionList(jobId) 는 끝에 params(undefined) 칸이 남아 접두사 비교에서
 * [..., 'list', {limit,offset}] 와 맞지 않는다. 「지금 실행」은 이것으로 목록만 무효화하고 단건 실행 캐시는 그대로 둔다.
 * 채팅 도구 실행 뒤 무효화(invalidationMap)도 같은 키를 쓰도록 내보낸다(WD-671) — 키 모양을 두 곳에 손으로 적지 않게.
 */
export const executionListPrefix = (jobId: number) => ['proactive', 'executions', jobId, 'list'] as const;

const KEYS = {
  jobs: ['proactive', 'jobs'] as const,
  // 워크스페이스 전체(관리자) 목록 — 'jobs' 접두사 아래에 두어 내 작업 변경 시 함께 무효화된다
  workspaceJobs: ['proactive', 'jobs', 'workspace'] as const,
  job: (id: number) => ['proactive', 'jobs', id] as const,
  // 목록은 'list' 조각으로 단건과 모양을 가른다(WD-661) — 해시가 undefined 를 null 로 바꿔
  // 예전 [..., jobId, undefined](파라미터 없는 목록)가 [..., jobId, null](실행 id 없는 단건)과 같은 캐시가 됐다
  executionList: (jobId: number | null, params?: { limit?: number; offset?: number }) =>
    ['proactive', 'executions', jobId, 'list', params] as const,
  executionListPrefix,
  execution: (jobId: number | null, executionId: number | null) =>
    ['proactive', 'executions', jobId, executionId] as const,
  // 실행 HTML 리포트 — 단건 실행 키 아래에 둬 execution(...) 접두사 무효화가 함께 닿게 한다(WD-667).
  // 예전 ['execution-html', ...] 는 proactive 바깥이라 실행 중에 열어 받은 빈 응답이 완료 뒤에도 staleTime 동안 남았다.
  executionHtml: (jobId: number | null, executionId: number | null) =>
    ['proactive', 'executions', jobId, executionId, 'html'] as const,
  recipients: (search: string) => ['proactive', 'recipients', search] as const,
  recipientsByIds: (userIds: number[]) => ['proactive', 'recipients', 'byIds', userIds] as const,
  messages: ['proactive', 'messages'] as const,
  unreadCount: ['proactive', 'unread-count'] as const,
  templates: ['proactive', 'templates'] as const,
  template: (id: number | null) => ['proactive', 'templates', id] as const,
  anomalyEvents: (jobId: number) => ['proactive', 'anomaly-events', jobId] as const,
  reports: (params?: { limit?: number; offset?: number }) =>
    ['proactive', 'reports', params] as const,
};

/**
 * 스마트 작업 목록 탭의 쿼리 키 (WD-1401).
 * 탭을 숨긴 채 마운트를 유지하면 돌아올 때 재마운트 재조회가 없어, 실패로 비어 있던 목록을 탭 전환으로 다시 부를 수 없다.
 * 탭 페이지가 전환 때 그 탭 목록만 골라 다시 부르도록 키를 내보낸다.
 */
export const proactiveJobListKeys = { mine: KEYS.jobs, workspace: KEYS.workspaceJobs } as const;

/** 같은 작업이 함께 들어 있을 수 있는 두 목록 — 변경 결과를 캐시에 먼저 반영할 때 둘 다 고친다 (WD-1904, WD-1918) */
const JOB_LIST_KEYS = [KEYS.jobs, KEYS.workspaceJobs] as const;

// ── Jobs ──────────────────────────────────────────────────────────────────────

/**
 * 스마트 작업·리포트 양식을 만들거나 바꿀 수 있는가 (WD-133).
 *
 * 생성·수정·삭제·지금 실행은 서버가 proactive:write 로 막는다. 권한이 없는데 버튼을 보여 주면 폼을 다 채운 뒤에야
 * 403 을 받으므로 화면은 이 값으로 진입점을 숨긴다. 서버에 관리자 우회가 없으므로(ADMIN 역할이 권한을 가짐) 권한 코드만 본다.
 */
export function useCanWriteProactive() {
  const { permissions, isLoading, isOfflinePaused, isFailedUnknown } = useMyPermissions();
  // permissionsKnown: 권한을 실제로 받았는가 — 불러오는 중·한 번도 받지 못한 채 실패한 동안은 빈 집합이라 「없음」이 아닌 「모름」이다(WD-1587)
  // isOfflinePaused: 권한 조회가 오프라인으로 멈춘 중 — 새 양식·새 작업 화면이 끝없는 골격 대신 연결 대기 안내를 보이게 한다(WD-1234)
  return {
    canWrite: permissions.has('proactive:write'),
    isLoading,
    isOfflinePaused,
    permissionsKnown: !isLoading && !isFailedUnknown,
  };
}

/**
 * 워크스페이스 전체 스마트 작업을 보고 끄거나 삭제할 수 있는가 (WD-192, proactive:admin).
 * 이 권한으로도 남의 작업 열람·편집·켜기·지금 실행은 할 수 없다(서버가 막는다) — 화면은 「워크스페이스 전체」 보기 노출에만 쓴다.
 */
export function useCanAdminProactive() {
  const { permissions, isLoading } = useMyPermissions();
  return { canAdmin: permissions.has('proactive:admin'), isLoading };
}

/** 실행 중 폴링 간격 — 실행 이력 탭(JobExecutionsTab)과 같은 5초. */
const RUN_POLL_MS = 5000;

/** 「지금 실행」 직전 기준 읽기의 시간 제한 — 이 조회가 응답 없이 멈춰도 실행 요청은 나가야 한다(WD-2009) */
const BASELINE_READ_TIMEOUT_MS = 3000;

/**
 * 최근 실행이 아직 끝나지 않았는가.
 *
 * 「지금 실행」은 비동기라 직후 조회에는 실행 중 상태가 실린다. 끝날 때까지 다시 읽지 않으면
 * 목록의 실패 표시와 상세 「마지막 실행 상태」가 실행 중이나 이전 결과로 멈춰 있게 된다 (WD-134).
 */
function isRunInFlight(job: ProactiveJob): boolean {
  return isInFlightStatus(job.lastExecution?.status);
}

/** PENDING 도 진행 중이다 — 행이 막 만들어진 순간에 읽으면 「대기」에 멈춘다(WD-2009) */
export function isInFlightStatus(status: ProactiveJobExecution['status'] | undefined): boolean {
  return status === 'PENDING' || status === 'RUNNING';
}

/**
 * 「지금 실행」 뒤 새 실행이 아직 서버에 보이지 않는가 (WD-2009).
 * 실행 API 는 실행 id 를 주지 않으므로, 요청 직전의 마지막 실행 id(afterId, 실행이 없었으면 null)보다
 * 큰 id 가 올 때까지 기다린다. afterId 가 undefined 면 기다리는 실행이 없다.
 */
export function isAwaitingRun(job: ProactiveJob, afterId: number | null | undefined): boolean {
  if (afterId === undefined) return false;
  return (job.lastExecution?.id ?? 0) <= (afterId ?? 0);
}

/**
 * 작업의 마지막 실행이 새 실행으로 바뀌면 그 작업의 실행 이력 목록을 다시 읽게 한다 (WD-2009).
 * 「지금 실행」 직후의 무효화는 실행 행이 만들어지기 전일 수 있어, 그것만으로는 새 실행이 이력 표에 나오지 않는다.
 * lastExecutionId 는 작업을 읽기 전이면 undefined, 실행이 없으면 null 이다 — 처음 읽은 값은 바뀐 것으로 세지 않는다.
 */
export function useRefreshExecutionsOnNewRun(jobId: number, lastExecutionId: number | null | undefined) {
  const queryClient = useQueryClient();
  const seenRef = useRef<{ jobId: number; id: number | null } | null>(null);
  useEffect(() => {
    if (lastExecutionId === undefined) return;
    const seen = seenRef.current;
    seenRef.current = { jobId, id: lastExecutionId };
    if (seen?.jobId === jobId && seen.id !== lastExecutionId) {
      queryClient.invalidateQueries({ queryKey: KEYS.executionListPrefix(jobId) });
    }
  }, [queryClient, jobId, lastExecutionId]);
}

/**
 * 목록에 실행 중인 작업이 하나라도 있는가 — 5초 폴링 여부와, 숨겨 둔 「내 작업」 탭으로 돌아올 때
 * 폴링이 꺼져 있던 사이의 상태 변화를 따라잡으려 다시 부를지(WD-1401 리뷰 후속) 판단에 같이 쓴다.
 */
export function hasRunInFlight(jobs: ProactiveJob[] | undefined): boolean {
  return jobs?.some((job) => isRunInFlight(job)) ?? false;
}

/** 작업 목록 읽기 — 목록 화면과 복제의 이름 읽기(fetchQuery)가 같은 캐시 데이터 모양을 쓰게 한곳에 둔다(WD-837). */
const fetchJobs = () => proactiveApi.getJobs().then((r) => r.data);

/**
 * 스마트 작업 목록 조회.
 *
 * options.enabled 로 조회를 미룰 수 있다 — 리포트 목록처럼 "잡이 하나라도 있는가"를
 * 빈 상태에서만 알면 되는 화면이 불필요한 요청을 내지 않도록.
 * options.polling 이 false 면 실행 중 작업이 있어도 5초 폴링만 하지 않는다 — 숨겨 둔 탭 패널이 5초마다 다시
 * 부르지 않게 한다(WD-1401). 재연결 때의 기본 재조회는 그대로 돈다(창 포커스 재조회는 앱 전체에서 꺼져 있다). 기본은 true.
 * options.listSyncInterval(ms) 을 주면 실행 중 작업이 없을 때도 그 주기로 다시 부른다(WD-1608) — 목록 화면이 머무는 동안
 * 다른 세션의 생성·삭제를 반영하기 위해서다. 우선순위: polling=false(숨긴 탭)면 어느 주기도 돌지 않고, 실행 중이면 5초
 * 폴링이 앞서며, 실행이 끝나면 꺼지지 않고 이 주기로 바뀐다. 옵션이 없으면(다른 호출처) 예전처럼 실행 중일 때만 5초다.
 */
export function useProactiveJobs(options?: { enabled?: boolean; polling?: boolean; listSyncInterval?: number }) {
  return useQuery({
    queryKey: KEYS.jobs,
    queryFn: fetchJobs,
    enabled: options?.enabled ?? true,
    refetchInterval: (query) => {
      if (!(options?.polling ?? true)) return false;
      return hasRunInFlight(query.state.data) ? RUN_POLL_MS : (options?.listSyncInterval ?? false);
    },
  });
}

/** options.awaitRunAfter 를 주면 그 id 보다 새 실행이 올 때까지도 5초마다 다시 읽는다(WD-2009). */
export function useProactiveJob(id: number, options?: { awaitRunAfter?: number | null }) {
  return useQuery({
    queryKey: KEYS.job(id),
    queryFn: () => proactiveApi.getJob(id).then((r) => r.data),
    enabled: !!id,
    refetchInterval: (query) => {
      const job = query.state.data;
      return job && (isRunInFlight(job) || isAwaitingRun(job, options?.awaitRunAfter)) ? RUN_POLL_MS : false;
    },
  });
}

/**
 * 작업 시간대만 읽는다(WD-1175 — 실행 상세 「실행 시각」용). useProactiveJob 과 같은 캐시 키라 작업 상세에서 들어오면 추가 요청이 없고,
 * 바뀌지 않는 값이라 실행 중 폴링을 하지 않는다(실행 상세는 실행을 따로 폴링한다). select 로 시간대만 골라 다른 칸이 바뀌어도 다시 그리지 않는다.
 */
export function useProactiveJobTimezone(id: number) {
  return useQuery({
    queryKey: KEYS.job(id),
    queryFn: () => proactiveApi.getJob(id).then((r) => r.data),
    enabled: !!id,
    select: (job) => job.timezone,
  });
}

/**
 * 편집 충돌의 「다시 불러오기」용(WD-364) — 캐시를 무시하고 최신 작업을 서버에서 받아 캐시도 그 값으로 바꾼다.
 * 화면은 돌려받은 값으로 폼과 기준 버전을 직접 채운다(캐시 갱신만으로는 같은 내용일 때 폼이 다시 채워지지 않는다).
 * conflictOpen(충돌 창 열림)이 조회 중 닫히면 캐시를 쓰지 않고 undefined 를 돌려준다(WD-1740).
 */
export function useFetchLatestProactiveJob(conflictOpen: boolean) {
  const { fetchLatest } = useConflictReload(conflictOpen);
  return useCallback(
    (id: number) => fetchLatest(KEYS.job(id), () => proactiveApi.getJob(id).then((r) => r.data)),
    [fetchLatest],
  );
}

/**
 * 스마트 작업 만들기.
 *
 * 결과(성공·실패) 처리는 호출하는 화면이 `mutateAsync` 의 promise 로 한다 — `mutate(...)` 에 주는 콜백은 화면이
 * 언마운트되면 실행되지 않지만 promise 는 마운트와 무관하게 끝나, 이탈 뒤 늦게 온 결과도 알릴 수 있다(WD-1109, WD-1153).
 * 계약: `mutateAsync` 를 쓰는 호출처는 거부(rejection)를 반드시 자기가 잡고, 토스트·칸 오류를 직접 다루므로 기본 오류
 * 토스트와 겹치지 않도록 `silentError: true` 를 함께 넘긴다(현재 상세 페이지 호출처). 반면 `mutate()` 만 쓰는 호출처는
 * 아래 기본 onError 가 오류 토스트를 띄워 조용한 실패가 남지 않는다(WD-1156).
 * 목록 캐시 무효화는 여기서 맡는다.
 */
export function useCreateProactiveJob(options?: { silentError?: boolean }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateProactiveJobRequest) =>
      proactiveApi.createJob(data).then((r) => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: KEYS.jobs });
    },
    // 위 계약의 기본 오류 처리 — silentError 를 안 넘긴 호출처가 여기서 실패 토스트를 남긴다(WD-1156).
    // 문구는 handleApiError 로 감싼다 — 서버가 409·403 처럼 이유를 말한 응답이면 그 문구가 먼저 보이고,
    // 알 수 없는 오류일 때만 이 fallback 을 쓴다(리뷰 후속 지적 1).
    onError: options?.silentError ? undefined : (err) => handleApiError(err, '작업 생성에 실패했습니다.'),
  });
}

/**
 * 성공한 활성 전환을 두 목록(내 작업·워크스페이스 전체)과 작업 상세 캐시에 바로 반영한다(WD-511, WD-1918).
 * 재조회는 그대로 하지만, 그 재조회가 다른 전환에 취소되거나 실패해도 화면이 서버와 어긋난 옛 값으로 돌아가지 않게 한다.
 */
function setCachedJobEnabled(queryClient: ReturnType<typeof useQueryClient>, id: number, enabled: boolean) {
  // 접두사 일괄 갱신(setQueriesData)은 'jobs' 아래 다른 모양의 캐시까지 건드릴 수 있어,
  // 활성 여부를 보이는 두 목록과 그 작업 상세만 정확히 고친다. 나머지는 아래 invalidate 재조회로 맞춘다.
  for (const queryKey of JOB_LIST_KEYS) {
    queryClient.setQueryData<{ id: number; enabled: boolean }[]>(queryKey, (old) =>
      Array.isArray(old) ? old.map((j) => (j.id === id ? { ...j, enabled } : j)) : old,
    );
  }
  queryClient.setQueryData<ProactiveJob>(KEYS.job(id), (old) => (old ? { ...old, enabled } : old));
}

/**
 * 변경이 404(다른 세션이 이미 지운 대상)로 실패했으면 목록 캐시를 바로 다시 불러 지워진 행을 없앤다(WD-1608 리뷰 후속·WD-1500).
 * 60초 동기화를 기다리지 않게 하려는 것이다. 호출처의 mutate(…, { onError }) 토스트는 훅 onError 와 별개로 그대로 불린다.
 * 작업 쪽은 KEYS.jobs 접두 일치로 부른다 — 내 목록·워크스페이스 목록 둘 다 갱신해야 해서다.
 * exact 를 주면 목록 키만 무효화한다 — 접두 일치면 단건 키까지 다시 받아 같은 404 로 화면의 재조회 실패 처리를 한 번 더 타기 때문이다.
 */
function invalidateListIfGone(queryClient: QueryClient, err: unknown, queryKey: readonly unknown[], exact = false) {
  if (isNotFoundError(err)) queryClient.invalidateQueries({ queryKey, exact });
}

export function useUpdateProactiveJob() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: number; data: UpdateProactiveJobRequest }) =>
      proactiveApi.updateJob(id, data).then((r) => r.data),
    onSuccess: (data, variables) => {
      // 캐시의 수정 시각을 응답의 새 값으로 먼저 바꾼다(WD-364) — 상세 화면은 이 값을 다음 저장의 기준 버전으로 쓴다.
      // 재조회가 끝나기 전에 다시 고쳐 저장하면 낡은 기준으로 자기 저장과 충돌한다. 본문이 없으면(옛 서버·모킹) 그대로 둔다.
      const updatedAt = data?.updatedAt;
      if (updatedAt) {
        queryClient.setQueryData<ProactiveJob>(KEYS.job(variables.id), (old) => (old ? { ...old, updatedAt } : old));
      }
      // 활성 전환이면 목록·상세 캐시의 enabled 를 먼저 고친다(WD-511) — 재조회 전에 스위치 잠금이 풀려도 낡은 값이 보이지 않게.
      // (수정 응답은 updatedAt 만 돌려줘 서버의 enabled 를 알 수 없다 — 성공한 요청의 값이 곧 저장된 값이다)
      if (typeof variables.data.enabled === 'boolean') {
        setCachedJobEnabled(queryClient, variables.id, variables.data.enabled);
      }
      queryClient.invalidateQueries({ queryKey: KEYS.jobs });
      queryClient.invalidateQueries({ queryKey: KEYS.job(variables.id) });
    },
    onError: (err) => invalidateListIfGone(queryClient, err, KEYS.jobs),
  });
}

/**
 * 작업 mutation 키 — 진행 중인 요청을 mutation 캐시에서 찾는 데 쓴다. 조회 키(KEYS)와 겹치지 않는다 (WD-1895, WD-1904).
 * 삭제 키는 작성자 삭제와 관리자 삭제가 함께 쓴다 — 어느 쪽에서 지우든 같은 작업의 버튼이 잠겨야 한다.
 */
const DELETE_JOB_MUTATION_KEY = ['proactive', 'delete-job'] as const;
const CLONE_JOB_MUTATION_KEY = ['proactive', 'clone-job'] as const;
const EXECUTE_JOB_MUTATION_KEY = ['proactive', 'execute-job'] as const;
const ADMIN_DISABLE_JOB_MUTATION_KEY = ['proactive', 'admin-disable-job'] as const;

/**
 * 진행 중인 두 목록 조회를 끊는다 (WD-1904, WD-1918).
 * 변경 전에 떠난 조회가 늦게 도착해 방금 고친 캐시를 옛 값으로 덮지 않게 한다.
 * 끊긴 조회는 비동기로 이전 값을 되돌려 놓으므로 다 끝난 뒤에 캐시를 고친다.
 */
function cancelJobListQueries(queryClient: QueryClient) {
  return Promise.all(JOB_LIST_KEYS.map((queryKey) => queryClient.cancelQueries({ queryKey, exact: true })));
}

/**
 * 삭제에 성공한 작업을 두 목록 캐시에서 바로 뺀다 (WD-1904).
 * 요청이 끝나면 삭제 잠금이 풀리므로, 재조회가 끝날 때까지 지워진 작업의 버튼이 다시 눌리는 틈을 없앤다.
 * 캐시를 쓰면 무효화 표시가 풀리므로 무효화보다 먼저 부른다.
 */
async function removeCachedJob(queryClient: QueryClient, id: number) {
  await cancelJobListQueries(queryClient);
  // 접두사 일괄 갱신(setQueriesData)은 단건 캐시까지 건드리므로 두 목록만 정확히 고친다
  for (const queryKey of JOB_LIST_KEYS) {
    queryClient.setQueryData<{ id: number }[]>(queryKey, (old) =>
      Array.isArray(old) ? old.filter((job) => job.id !== id) : old,
    );
  }
}

/** 작성자 삭제와 관리자 삭제의 공통 처리 — 요청 경로만 다르고 잠금 키와 캐시 정리는 같다 (WD-1904) */
function useJobDeletion(deleteJob: (id: number) => Promise<unknown>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: DELETE_JOB_MUTATION_KEY,
    mutationFn: deleteJob,
    onSuccess: async (_data, id) => {
      await removeCachedJob(queryClient, id);
      queryClient.invalidateQueries({ queryKey: KEYS.jobs });
    },
    onError: (err) => invalidateListIfGone(queryClient, err, KEYS.jobs),
  });
}

export function useDeleteProactiveJob() {
  return useJobDeletion((id) => proactiveApi.deleteJob(id));
}

/**
 * 그 키의 요청이 진행 중인 대상(작업·양식) id 들 — 작업 목록은 행마다 이 목록에 있는지 본다 (WD-1904, WD-1903).
 * useMutation 의 isPending 은 그 화면이 언마운트되면 사라지므로, 목록에 갔다 와도 남는 mutation 캐시에서 읽는다.
 * useMutationState 를 쓰지 않는 이유: 첫 렌더와 구독 사이에 끝난 요청을 놓쳐, 캐시에 다음 변화가 있을 때까지 버튼이 잠긴 채 남는다.
 * useSyncExternalStore 는 구독 직후 값을 다시 읽는다. 스냅샷은 값으로 비교되게 문자열로 만든다.
 */
function usePendingIds(mutationKey: readonly unknown[]): number[] {
  const mutationCache = useQueryClient().getMutationCache();
  const subscribe = useCallback(
    (onChange: () => void) => mutationCache.subscribe(notifyManager.batchCalls(onChange)),
    [mutationCache],
  );
  const snapshot = useSyncExternalStore(subscribe, () =>
    mutationCache
      .findAll({ mutationKey, status: 'pending' })
      .map((mutation) => {
        // 복제는 작업 객체를, 삭제·실행은 id 를 변수로 받는다(양식 삭제도 id). 양식 저장은 { id, data }
        const variables = mutation.state.variables as number | { id: number };
        return typeof variables === 'number' ? variables : variables.id;
      })
      .join(','),
  );
  return snapshot ? snapshot.split(',').map(Number) : [];
}

/** 삭제 요청이 진행 중인 작업 id 들 (WD-1904) */
export const useDeletingProactiveJobIds = () => usePendingIds(DELETE_JOB_MUTATION_KEY);
/** 복제 요청이 진행 중인 원본 작업 id 들 (WD-1904) */
export const useCloningProactiveJobIds = () => usePendingIds(CLONE_JOB_MUTATION_KEY);
/** 「지금 실행」 요청이 진행 중인 작업 id 들 — 실행 자체가 아니라 시작 요청이다 (WD-1904) */
export const useExecutingProactiveJobIds = () => usePendingIds(EXECUTE_JOB_MUTATION_KEY);
/** 관리자 끄기 요청이 진행 중인 작업 id 들 (WD-1918) */
export const useAdminDisablingProactiveJobIds = () => usePendingIds(ADMIN_DISABLE_JOB_MUTATION_KEY);

/** 그 작업의 삭제 요청이 진행 중인가 — 상세 화면용 (WD-1895) */
export function useIsDeletingProactiveJob(jobId: number): boolean {
  return useDeletingProactiveJobIds().includes(jobId);
}

/**
 * 내 작업 끄기 (WD-192) — 쓰기 권한이 없는 작성자도 쓸 수 있도록 PUT(쓰기 권한) 대신 끄기 전용 엔드포인트를 쓴다.
 * 쓰기 권한이 있는 사람도 같은 경로로 끈다 — 끄기 경로를 하나로 둬 권한별 분기를 없앤다.
 */
export function useDisableProactiveJob() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => proactiveApi.disableJob(id),
    onSuccess: (_data, id) => {
      // 꺼졌음을 캐시에 먼저 반영한다(WD-511) — 재조회 전에 목록 스위치 잠금이 풀려도 켜짐으로 되돌아가 보이지 않게.
      setCachedJobEnabled(queryClient, id, false);
      queryClient.invalidateQueries({ queryKey: KEYS.jobs });
      queryClient.invalidateQueries({ queryKey: KEYS.job(id) });
    },
    onError: (err) => invalidateListIfGone(queryClient, err, KEYS.jobs),
  });
}

/** 워크스페이스 전체 스마트 작업 목록 (WD-192, proactive:admin 전용) — 권한이 있을 때만 enabled 로 부른다. */
export function useWorkspaceProactiveJobs(options?: { enabled?: boolean; refetchInterval?: number }) {
  return useQuery({
    queryKey: KEYS.workspaceJobs,
    queryFn: () => proactiveApi.getWorkspaceJobs().then((r) => r.data),
    enabled: options?.enabled ?? true,
    // 보이는 동안만 이 주기로 다시 부른다(WD-1608) — 안 주면(숨긴 탭) 폴링 없음
    refetchInterval: options?.refetchInterval,
  });
}

/** 관리자 끄기 (WD-192) — 남의 작업이라도 끈다. 켜기는 없다. */
export function useAdminDisableProactiveJob() {
  const queryClient = useQueryClient();
  return useMutation({
    // 떠났다 돌아온 표도 진행 중인 끄기를 찾아 그 행을 잠그게 한다 (WD-1918)
    mutationKey: ADMIN_DISABLE_JOB_MUTATION_KEY,
    mutationFn: (id: number) => proactiveApi.adminDisableJob(id),
    onSuccess: async (_data, id) => {
      // 요청이 끝나면 잠금이 풀리므로, 재조회 전에 「끄기」가 다시 눌리지 않게 꺼진 값을 먼저 넣는다 (WD-1918)
      await cancelJobListQueries(queryClient);
      setCachedJobEnabled(queryClient, id, false);
      // 내 작업 목록·상세에도 같은 작업이 있을 수 있어 jobs 접두사 전체를 무효화한다
      queryClient.invalidateQueries({ queryKey: KEYS.jobs });
    },
    onError: (err) => invalidateListIfGone(queryClient, err, KEYS.jobs),
  });
}

/** 관리자 삭제 (WD-192) — 남의 작업이라도 삭제한다. */
export function useAdminDeleteProactiveJob() {
  return useJobDeletion((id) => proactiveApi.adminDeleteJob(id));
}

/**
 * 「지금 실행」. options.readBaseline 이면 요청 직전의 마지막 실행 id 를 서버에서 새로 읽어
 * previousExecutionId 로 돌려준다(WD-2009) — 창 포커스 재조회가 꺼져 있어 화면의 값은 낡을 수 있고,
 * 낡은 기준이면 그사이 끝난 예약 실행을 새 실행으로 잘못 본다. 읽기가 실패해도 실행은 막지 않고 캐시 값을 쓴다.
 */
export function useExecuteProactiveJob(options?: { readBaseline?: boolean }) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: EXECUTE_JOB_MUTATION_KEY,
    mutationFn: async (id: number) => {
      let previousExecutionId: number | null = null;
      if (options?.readBaseline) {
        // 캐시에 쓰지 않고 읽기만 한다 — 화면 갱신은 아래 무효화 재조회가 맡는다. 실패하거나 시간 제한을 넘으면 캐시 값을 기준으로 쓴다
        const job = await proactiveApi
          .getJob(id, { signal: AbortSignal.timeout(BASELINE_READ_TIMEOUT_MS) })
          .then((r) => r.data)
          .catch(() => queryClient.getQueryData<ProactiveJob>(KEYS.job(id)));
        previousExecutionId = job?.lastExecution?.id ?? null;
      }
      await proactiveApi.executeJob(id);
      return { previousExecutionId };
    },
    onSuccess: (_data, id) => {
      queryClient.invalidateQueries({ queryKey: KEYS.jobs });
      // 실행 직후 실행 이력 목록을 즉시 갱신하여 "실행 중" 상태가 바로 보이도록 한다.
      // 목록 접두사만 무효화한다(WD-667) — 실행 접두사 전체로 하면 그 작업의 모든 단건 실행·HTML 캐시까지 다시 읽었다.
      // 끝난 실행의 단건·HTML 갱신은 useExecution 의 RUNNING 폴링과 상태 전환 무효화가 맡는다.
      queryClient.invalidateQueries({ queryKey: KEYS.executionListPrefix(id) });
    },
    onError: (err) => invalidateListIfGone(queryClient, err, KEYS.jobs),
  });
}

/**
 * 복제 성공 안내 — 복사본은 꺼진 채 만들어지므로(WD-300) 켜는 곳(상세에서는 켤 수 없고 목록의 스위치)을 함께 알린다.
 * 상세·목록 두 화면이 같은 문구를 쓰도록 한곳에 둔다. 예약·이상 탐지 모두 꺼져 있으므로 「예약」으로 한정하지 않는다.
 */
export function cloneSuccessMessage(name: string) {
  return `"${name}" 작업을 꺼진 상태로 복제했습니다. 확인한 뒤 작업 목록에서 켜세요.`;
}

/**
 * 복제를 미리 막을 이유 — 주기(cron)가 없는데 트리거가 이상 탐지 전용이 아니면(SCHEDULE·BOTH·미지정=서버 기본 SCHEDULE)
 * cron 없이 복제 요청을 보내도 서버가 400(정기 실행에는 실행 주기가 필요)으로 거절하므로, 요청 전에 이유를 알린다(WD-1026).
 * 주기를 웹이 지어내 채우면 사용자가 정하지 않은 일정이 생기므로 하지 않는다. 막을 이유가 없으면 null.
 */
export function cloneBlockedReason(job: Pick<ProactiveJob, 'cronExpression' | 'triggerType'>): string | null {
  if (job.triggerType !== 'ANOMALY' && !job.cronExpression?.trim()) {
    return '실행 주기가 없어 복제할 수 없습니다. 편집에서 실행 주기를 정해 저장한 뒤 복제하세요.';
  }
  return null;
}

export function useCloneProactiveJob() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: CLONE_JOB_MUTATION_KEY,
    // 서버에 복제 API 가 없어 이름을 웹이 만든다 — 같은 이름이 이미 있으면(409 DUPLICATE_NAME) 「(복사본 2)」… 로 번호를 올려 다시 시도한다(WD-824)
    mutationFn: (job: Pick<ProactiveJob, 'id' | 'name' | 'prompt' | 'templateId' | 'cronExpression' | 'timezone' | 'triggerType' | 'config'>) =>
      createWithUniqueCloneName(job.name, '복사본', (name) =>
        proactiveApi.createJob({
          // 200자에 가까운 이름도 복제되게 접미사가 들어갈 만큼 원래 이름을 자른다(WD-430)
          name,
          prompt: job.prompt,
          templateId: job.templateId,
          cronExpression: job.cronExpression ?? undefined,
          timezone: job.timezone,
          // triggerType을 넘기지 않으면 백엔드 기본값(SCHEDULE)으로 복제돼 원본이 이상 탐지
          // 트리거였어도 복사본은 조용히 스케줄 트리거로 바뀌는 문제가 있었다 (#655 관련 수정)
          triggerType: job.triggerType,
          config: job.config,
          // 복사본은 원본 상태와 상관없이 늘 꺼진 채로 만든다 — 기본값(활성)으로 만들면 원본과 같은 시각·같은
          // 수신자로 곧바로 예약돼, 편집하다 취소한 복제 한 번으로 같은 리포트가 두 번 발송된다 (WD-300)
          enabled: false,
        }).then((r) => r.data),
        // 첫 409 뒤 기존 작업 이름을 한 번 읽어 이미 쓰인 사본 번호를 건너뛴다 — 목록 조회가 실패하면 순차 재시도로 이어진다(WD-834)
        // 작업 목록 화면이 이미 읽어 둔 캐시(KEYS.jobs)가 30초 안이면 그대로 쓴다 — 복제는 목록 화면에서 일어나 같은 목록을 또 읽을 까닭이 없다(WD-837)
        () =>
          // 복제 저장이 기다리는 조회다. fetchQueryForSave 는 오프라인이면 거부하므로, 복제는 이름 번호를 하나씩 올려 시도하는 쪽으로 넘어간다(WD-1901)
          fetchQueryForSave(queryClient, { queryKey: KEYS.jobs, queryFn: fetchJobs, staleTime: 30_000 })
            .then((jobs) => jobs.map((j) => j.name)),
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: KEYS.jobs });
    },
  });
}

/** 작업의 실행 이력 목록. 작업 id 가 양의 정수가 아니면(null·undefined·0·NaN) skipToken 으로 조회하지 않는다(WD-661·WD-667). */
export function useJobExecutions(
  jobId: number | null | undefined,
  params?: { limit?: number; offset?: number },
  options?: {
    // number | false | 함수형 모두 수용 — RUNNING 상태 기반 동적 폴링 지원
    refetchInterval?: UseQueryOptions<ProactiveJobExecutionSummary[]>['refetchInterval'];
  },
) {
  return useQuery<ProactiveJobExecutionSummary[]>({
    // 잘못된 id 는 키도 null 로 맞춘다 — NaN 은 해시에서 어차피 null 이 되므로 꺼진 관찰자끼리만 같은 캐시를 본다
    queryKey: KEYS.executionList(isValidId(jobId) ? jobId : null, params),
    queryFn: isValidId(jobId) ? () => proactiveApi.getJobExecutions(jobId, params).then((r) => r.data) : skipToken,
    refetchInterval: options?.refetchInterval,
    // 「더 보기」로 limit 이 늘어 새 키가 되는 순간 보던 행이 스켈레톤으로 바뀌지 않게 이전 데이터를 유지한다(WD-965).
    // queryKey[2](jobId) 가드는 안전망이다 — 지금은 탭이 작업마다 재마운트되지만, 재마운트 없이 작업이 바뀌어도
    // 이전 작업의 행(남의 행)은 보이지 않게 undefined 로 둔다.
    placeholderData: isValidId(jobId)
      ? keepPreviousWithinEntity<ProactiveJobExecutionSummary[]>(jobId, 2)
      : undefined,
  });
}

/**
 * 리포트 목록 한 번에 받을 수 있는 최대 건수 — 서버 ProactiveReportController.MAX_LIMIT 과 같은 값이어야 한다.
 * 서버가 이보다 큰 limit 을 이 값으로 조용히 자르므로, 클라이언트도 이 크기로 나눠 요청한다(WD-1058).
 */
const REPORT_PAGE_MAX = 100;

/**
 * 요청 limit 이 서버 상한을 넘으면 REPORT_PAGE_MAX 건씩 차례로 받아 이어 붙인다(WD-1058).
 * - limit ≤ 상한이면 기존과 같은 요청 하나만 보낸다.
 * - 받은 조각이 요청한 크기보다 짧으면 서버 끝이므로 멈춘다.
 * - 조각 사이에 새 리포트가 생겨 offset 이 밀리면 같은 행이 다시 올 수 있어 executionId 로 중복을 거른다.
 * - 조각 하나라도 실패하면 오류를 던진다 — 부분 결과를 돌려주면 「더 보기 실패 → 이전 limit 복귀」(WD-956)을 못 탄다.
 */
async function fetchReportsChunked(params?: {
  limit?: number;
  offset?: number;
}): Promise<ReportListItem[]> {
  const limit = params?.limit;
  if (limit === undefined || limit <= REPORT_PAGE_MAX) {
    return proactiveApi.listReports(params).then((r) => r.data);
  }
  const baseOffset = params?.offset ?? 0;
  const seen = new Set<number>();
  const result: ReportListItem[] = [];
  // 중복 제거로 짧아지면 부족분을 더 받는다 — 조각 수를 미리 정하면 짧은 결과를 화면이 끝으로 오판한다.
  // 서버가 계속 겹치는 행만 주는 이상 상황에서 무한 반복하지 않도록 조각 수 상한을 둔다.
  const maxChunks = Math.ceil(limit / REPORT_PAGE_MAX) + 2;
  let nextOffset = baseOffset;
  for (let i = 0; i < maxChunks && result.length < limit; i++) {
    const size = Math.min(REPORT_PAGE_MAX, limit - result.length);
    const chunk = await proactiveApi
      .listReports({ limit: size, offset: nextOffset })
      .then((r) => r.data);
    // 다음 offset 은 중복 제거 전 받은 길이만큼 옮긴다(서버 기준 위치가 그만큼 소비됐다)
    nextOffset += chunk.length;
    for (const item of chunk) {
      if (!seen.has(item.executionId)) {
        seen.add(item.executionId);
        result.push(item);
      }
    }
    // 요청보다 짧은 조각은 서버 끝이다
    if (chunk.length < size) break;
  }
  // 안전망: 반복 조건상 limit 을 넘지 않지만, 서버가 요청보다 많이 돌려줘도 화면 건수를 지킨다
  return result.slice(0, limit);
}

/**
 * 잡 횡단 리포트 목록 조회 — 리포트 화면의 목록 탭에서 사용.
 *
 * params가 쿼리 키에 포함되므로 "더 보기"로 limit을 늘리면 새 캐시 엔트리가 된다.
 * keepPreviousData 없이는 그 순간 data가 undefined가 되어 이미 보고 있던 행들이
 * 스켈레톤으로 바뀐다 — 목록이 깜빡이지 않도록 이전 데이터를 유지한다.
 *
 * 서버가 limit 을 100 으로 자르므로 limit 이 100 을 넘으면 100건씩 나눠 받아 이어 붙인다 —
 * 그러지 않으면 「더 보기」가 100행에서 멈추고 화면이 그것을 목록 끝으로 오판한다(WD-1058).
 *
 * options.refetchInterval 을 주면 그 주기(ms)로 목록을 다시 받는다(WD-1609) — 리포트 탭에 머무는 동안 다른 세션의 생성·삭제를 반영한다.
 * 옵션은 쿼리 키에 넣지 않는다 — 같은 목록을 쓰는 다른 호출처의 캐시를 가르지 않는다. 옵션이 없으면 폴링하지 않는다.
 * 다시 받을 때도 limit 이 100 을 넘으면 fetchReportsChunked 가 같은 크기만큼 청크로 받는다.
 */
export function useReports(
  params?: { limit?: number; offset?: number },
  options?: ListSyncOptions,
) {
  return useQuery<ReportListItem[]>({
    placeholderData: keepPreviousData,
    queryKey: KEYS.reports(params),
    queryFn: () => fetchReportsChunked(params),
    refetchInterval: options?.refetchInterval,
  });
}

/**
 * 단건 실행 조회 훅 — 실행 상세 페이지·리포트 모달에서 사용.
 * 진행 중(PENDING·RUNNING)일 때 5초 간격으로 자동 폴링하여 완료를 감지한다.
 * 두 id 중 하나라도 양의 정수가 아니면(null·undefined·0·NaN) skipToken 으로 조회하지 않는다(WD-661·WD-667).
 * options.enabled 는 화면별 추가 조건이다 — 닫힌 리포트 모달이 조회·폴링하지 않게(WD-667).
 */
export function useExecution(
  jobId: number | null | undefined,
  executionId: number | null | undefined,
  options?: { enabled?: boolean },
) {
  const queryClient = useQueryClient();
  const valid = isValidId(jobId) && isValidId(executionId);
  const queryKey = KEYS.execution(valid ? jobId : null, valid ? executionId : null);
  return useQuery({
    queryKey,
    queryFn: valid
      ? async () => {
          // 직전 캐시가 진행 중이었는데 이번에 끝났으면 HTML 을 다시 읽게 한다(WD-667) — 실행 중에 연 모달·뷰어가
          // 받아 둔 빈 HTML 이 완료 뒤에도 staleTime 동안 남지 않게. 관찰자마다가 아니라 조회 한 번에 한 번만 판단한다.
          const prevStatus = queryClient.getQueryData<ProactiveJobExecution>(queryKey)?.status;
          const data = await proactiveApi.getExecution(jobId, executionId).then((r) => r.data);
          if (isInFlightStatus(prevStatus) && !isInFlightStatus(data.status)) {
            queryClient.invalidateQueries({ queryKey: KEYS.executionHtml(jobId, executionId), exact: true });
          }
          return data;
        }
      : skipToken,
    enabled: options?.enabled ?? true,
    refetchInterval: (query) => (isInFlightStatus(query.state.data?.status) ? 5000 : false),
  });
}

/**
 * 실행의 HTML 리포트 조회(WD-661) — 실행 상세·리포트 보기·리포트 모달이 같은 훅·캐시를 쓴다.
 * id 가 양의 정수가 아니면 skipToken 으로 끄고, options.enabled 는 화면별 추가 조건이다. 응답은 AxiosResponse 그대로다.
 * 키는 단건 실행 키 아래(KEYS.executionHtml)라 실행 접두사 무효화가 함께 닿는다(WD-667).
 */
export function useExecutionHtml(
  jobId: number | null | undefined,
  executionId: number | null | undefined,
  options?: { enabled?: boolean },
) {
  const valid = isValidId(jobId) && isValidId(executionId);
  return useQuery({
    queryKey: KEYS.executionHtml(valid ? jobId : null, valid ? executionId : null),
    queryFn: valid ? () => proactiveApi.getExecutionHtml(jobId, executionId) : skipToken,
    enabled: options?.enabled ?? true,
    // 빈 응답(아직 리포트 없음)은 바로 낡은 것으로 본다(WD-667) — 실행 중에 연 리포트 보기·모달이 받아 둔 빈 HTML 이
    // 완료 뒤 실행 상세를 처음 열 때도 30초(staleTime) 동안 남지 않게. 실행을 관찰하지 않는 화면이 캐시한 경우도 덮는다.
    staleTime: (query) => (query.state.data?.data ? 30_000 : 0),
  });
}

export function useRecipientSearch(search: string) {
  return useQuery({
    queryKey: KEYS.recipients(search),
    queryFn: () => proactiveApi.searchRecipients(search).then((r) => r.data),
    enabled: search.length > 0,
  });
}

/**
 * ID로 수신자 정보를 벌크 조회한다 (#555).
 *
 * UserCombobox가 마운트 시 이미 채워진 selectedUserIds를 이름/이메일로 하이드레이션할 때 사용 —
 * 검색 결과로만 채워지는 로컬 캐시(userCache)와 달리 검색 없이 ID만으로 조회한다.
 */
export function useRecipientsByIds(userIds: number[]) {
  return useQuery({
    queryKey: KEYS.recipientsByIds(userIds),
    queryFn: () => proactiveApi.getRecipientsByIds(userIds).then((r) => r.data),
    enabled: userIds.length > 0,
  });
}

/** 특정 작업의 이상 탐지 이벤트 이력을 조회한다 */
export function useAnomalyEvents(jobId: number) {
  return useQuery({
    queryKey: KEYS.anomalyEvents(jobId),
    queryFn: () => proactiveApi.getAnomalyEvents(jobId).then((r) => r.data),
    enabled: !!jobId,
  });
}

// ── Messages ──────────────────────────────────────────────────────────────────

/**
 * 알림 목록 조회 (#351).
 *
 * queryKey에 params를 포함한다 — 예전에는 `['proactive','messages']` 고정이라
 * 서로 다른 limit을 쓰는 호출자가 생기면 같은 캐시를 덮어써 잘못된 페이지를 보게 된다.
 * 무효화(`markAsRead` 등)는 prefix `['proactive','messages']`로 걸리므로 여전히 전부 갱신된다.
 */
export function useProactiveMessages(params?: {
  limit?: number;
  offset?: number;
  unreadOnly?: boolean;
}) {
  return useQuery({
    queryKey: [...KEYS.messages, params ?? null] as const,
    queryFn: () => proactiveApi.getMessages(params).then((r) => r.data),
    // "더 보기"로 limit이 늘면 새 queryKey라 캐시가 비어 목록이 잠깐 빈 상태로 깜빡인다.
    // 이전 페이지를 유지해 리스트가 끊기지 않게 한다.
    // 단, limit 말고 다른 조건(필터 unreadOnly)이 바뀌면 남기지 않는다 — 「안 읽음」 탭 아래에 읽은 알림이 보인다.
    // 그때는 데이터 없는 첫 조회가 되어 패널의 스피너·오프라인 안내로 그려진다 (WD-1877)
    placeholderData: keepPreviousWhenOnlyPageChanged(params ?? {}, { ignoreKeys: ['limit'] }),
  });
}

export function useUnreadCount() {
  return useQuery({
    queryKey: KEYS.unreadCount,
    queryFn: () => proactiveApi.getUnreadCount().then((r) => r.data.count),
    refetchInterval: 60_000,
  });
}

/**
 * 읽음 처리 성공을 알림 캐시에 반영한다 — 하나 읽음·전체 읽음 공용 (WD-1877).
 * 보고 있지 않은 「안 읽음」 목록은 무효화만 하면 다음에 열 때 재조회가 끝날 때까지 방금 읽은 알림이 보이므로 먼저 뺀다.
 * 캐시를 통째로 지우지 않는 이유: 「더 보기」가 실패하면 앞 쪽 캐시로 돌아가는데, 그것까지 지우면 보던 목록이 실패 안내로 바뀐다.
 * 지금 보고 있는 목록(active)은 빼지 않고 다시 받기만 한다 — 누른 알림이 그 자리에서 갑자기 사라지지 않게.
 *
 * @param isRead 이번에 읽음 처리한 알림인지
 */
function syncMessagesAfterRead(queryClient: QueryClient, isRead: (message: ProactiveMessage) => boolean) {
  queryClient.setQueriesData<ProactiveMessage[]>(
    // 키는 부분 일치라 limit 이 달라도 「안 읽음」 목록이면 모두 걸린다
    { queryKey: [...KEYS.messages, { unreadOnly: true }], type: 'inactive' },
    (old) => old?.filter((message) => !isRead(message)),
  );
  // 빼는 것이 무효화보다 먼저다 — 캐시를 쓰면 무효화 표시가 풀려 다음에 열 때 다시 받지 않는다
  queryClient.invalidateQueries({ queryKey: KEYS.messages });
  queryClient.invalidateQueries({ queryKey: KEYS.unreadCount });
}

export function useMarkAsRead() {
  const queryClient = useQueryClient();
  return useMutation({
    // 읽음 표시는 앱 기본값(always)을 따르지 않는다 — 늦게 보내도 사용자의 뜻과 어긋나지 않고 여러 번 보내도 같으며,
    // 바로 실패시키면 알릴 곳 없이 읽음이 사라진다. 오프라인이면 멈춰 두었다가 연결되면 보낸다 (WD-1901)
    networkMode: 'online',
    mutationFn: (id: number) => proactiveApi.markAsRead(id),
    onSuccess: (_data, id) => syncMessagesAfterRead(queryClient, (message) => message.id === id),
  });
}

export function useMarkAllAsRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => proactiveApi.markAllAsRead(),
    onSuccess: () => syncMessagesAfterRead(queryClient, () => true),
    // 실패하면 화면에 달라지는 것이 없어 눌리지 않은 듯 보이므로 토스트로 알린다 (WD-1857)
    onError: (err) => handleApiError(err, '전체 읽음 처리에 실패했습니다.'),
  });
}

// ── Templates ─────────────────────────────────────────────────────────────────

// #632: 응답 타입이 ReportTemplate[] → ReportTemplateSummary[]로 바뀌었다(sections/style 제외).
// 이 훅을 쓰는 4개 화면 중 상세 구조가 필요한 ReportTemplateDetailPage는 별도로
// useProactiveTemplate(id)(단건 조회)를 함께 사용한다.
// options.refetchInterval(WD-1609)을 주면 그 주기로 목록을 다시 받는다 — 양식 탭에 머무는 동안 다른 세션의 생성·삭제를 반영한다.
// 옵션은 키에 넣지 않으며, 없으면 폴링하지 않는다.
export function useProactiveTemplates(options?: ListSyncOptions) {
  return useQuery({
    queryKey: KEYS.templates,
    refetchInterval: options?.refetchInterval,
    // 서버 기본 size=50 에서 잘리지 않게 모든 페이지를 읽는다(WD-1321)
    // 화면을 떠나거나 무효화로 다시 읽을 때 남은 페이지 요청을 끊도록 signal 을 넘긴다
    queryFn: ({ signal }) => proactiveApi.getAllTemplates(signal),
  });
}

/**
 * 리포트 양식 단건 조회. id 가 없으면(null·undefined — 새 양식 만들기 등) 조회하지 않는다(WD-652·WD-661).
 * 0 같은 대체값 + enabled 조건에 기대지 않고 skipToken 으로 끈다 — 없는 id 로는 조회 함수가 아예 만들어지지 않는다.
 */
export function useProactiveTemplate(id: number | null | undefined) {
  return useQuery({
    // 양의 정수가 아니면(0·NaN 포함) 조회하지 않는다(WD-667)
    queryKey: KEYS.template(isValidId(id) ? id : null),
    queryFn: isValidId(id) ? () => proactiveApi.getTemplate(id).then((r) => r.data) : skipToken,
  });
}

/**
 * 편집 충돌의 「다시 불러오기」용(WD-364) — 캐시를 무시하고 최신 양식을 서버에서 받아 캐시도 그 값으로 바꾼다.
 * 화면은 돌려받은 값으로 폼·섹션·기준 버전을 직접 채운다(편집 중에는 캐시가 바뀌어도 섹션을 다시 채우지 않는다).
 * conflictOpen(충돌 창 열림)이 조회 중 닫히면 캐시를 쓰지 않고 undefined 를 돌려준다(WD-1740).
 */
export function useFetchLatestProactiveTemplate(conflictOpen: boolean) {
  const { fetchLatest } = useConflictReload(conflictOpen);
  return useCallback(
    (id: number) => fetchLatest(KEYS.template(id), () => proactiveApi.getTemplate(id).then((r) => r.data)),
    [fetchLatest],
  );
}

export function useCreateProactiveTemplate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateReportTemplateRequest) =>
      proactiveApi.createTemplate(data).then((r) => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: KEYS.templates });
    },
  });
}

/**
 * 양식 상세 첫 조회가 404 면 양식 목록 캐시만 무효화한다(WD-1609) — 다른 세션이 지운 양식의 상세에 들어온 뒤 목록으로 돌아가면
 * 목록이 지워진 행을 그대로 보이지 않게 한다. 공용 `useInvalidateListsOnEntryNotFound` 에 exact 로 맡긴다.
 * exact 로 목록 키(['proactive','templates'])만 무효화한다(WD-1500과 같은 이유): 접두 일치면 단건 키(templates/:id)까지 다시 받아
 * 같은 404 로 화면의 재조회 실패 처리를 한 번 더 타기 때문이다.
 *
 * @param query 상세 useQuery 결과 — 받아 둔 데이터 없이 실패했는지(isLoadingError)와 오류만 본다(재조회 중 404 는 제외)
 */
export function useInvalidateTemplateListOnEntryNotFound(query: { isLoadingError: boolean; error: unknown }) {
  useInvalidateListsOnEntryNotFound(query, KEYS.templates, { exact: true });
}

const UPDATE_TEMPLATE_MUTATION_KEY = ['proactive', 'update-template'] as const;

/** 그 양식의 저장 요청이 진행 중인가 — 떠났다 다시 연 상세도 잠근다. 새 양식(null)은 늘 아니다 (WD-1932) */
export function useIsSavingProactiveTemplate(templateId: number | null): boolean {
  const savingIds = usePendingIds(UPDATE_TEMPLATE_MUTATION_KEY);
  return templateId != null && savingIds.includes(templateId);
}

export function useUpdateProactiveTemplate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: UPDATE_TEMPLATE_MUTATION_KEY,
    mutationFn: ({ id, data }: { id: number; data: UpdateReportTemplateRequest }) =>
      proactiveApi.updateTemplate(id, data).then((r) => r.data),
    onSuccess: async (data, variables) => {
      // 저장이 끝나면 잠금이 풀리므로, 재조회 전에 연 편집이 옛 값·옛 버전을 쓰지 않게 상세 캐시를 먼저 새 버전으로 바꾼다 (WD-1932)
      // 본문이 없으면(옛 서버·204) 새 버전을 몰라 무효화만 한다
      const updatedAt = data?.updatedAt;
      if (updatedAt) {
        const queryKey = KEYS.template(variables.id);
        // 저장 전에 떠난 조회가 늦게 도착해 덮지 않게 끊는다
        await queryClient.cancelQueries({ queryKey, exact: true });
        const sent = { ...variables.data };
        delete sent.expectedUpdatedAt; // 요청에만 쓰는 값이라 캐시에 넣지 않는다
        queryClient.setQueryData<ReportTemplate>(queryKey, (old) => old && { ...old, ...sent, updatedAt });
      }
      // 캐시를 쓰면 무효화 표시가 풀리므로 무효화는 뒤에 한다
      queryClient.invalidateQueries({ queryKey: KEYS.templates });
      queryClient.invalidateQueries({ queryKey: KEYS.template(variables.id) });
    },
    onError: (err) => invalidateListIfGone(queryClient, err, KEYS.templates, true),
  });
}

const DELETE_TEMPLATE_MUTATION_KEY = ['proactive', 'delete-template'] as const;

/** 그 양식의 삭제 요청이 진행 중인가 — 떠났다 다시 연 상세도 잠근다. 새 양식(null)은 늘 아니다 (WD-1903) */
export function useIsDeletingProactiveTemplate(templateId: number | null): boolean {
  const deletingIds = usePendingIds(DELETE_TEMPLATE_MUTATION_KEY);
  return templateId != null && deletingIds.includes(templateId);
}

export function useDeleteProactiveTemplate() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: DELETE_TEMPLATE_MUTATION_KEY,
    mutationFn: (id: number) => proactiveApi.deleteTemplate(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: KEYS.templates });
    },
    onError: (err) => invalidateListIfGone(queryClient, err, KEYS.templates, true),
  });
}

// ── SMTP ──────────────────────────────────────────────────────────────────────

// SMTP 조회·저장 훅은 없다. 두 조작 모두 SMTP 전용 엔드포인트가 아니라 <b>일반 설정 경로</b>를
// 쓰기 때문이다(P7-c1): 읽기는 `settingsApi.getByPrefix('smtp')`, 저장은 `settingsApi.update`
// (PUT /settings) 다. 폼 상태는 `useSmtpSettingsForm` 이 갖는다. SMTP 전용 읽기/쓰기 경로를
// 되살리면 화이트리스트·마스킹 규칙이 두 벌이 되고, 실제로 그 두 벌 때문에 "메일이 나가는 값과
// 화면이 보여주는 값이 다른" 어긋남이 생긴 전례가 있다.

export function useTestSmtpSettings() {
  return useMutation({
    mutationFn: () => proactiveApi.testSmtpSettings(),
  });
}
