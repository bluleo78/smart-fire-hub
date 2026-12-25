import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import { pipelinesApi } from '../../api/pipelines';
import { handleApiError, isConflictError, isNotFoundError } from '../../lib/api-error';
import { fetchAllPages } from '../../lib/fetch-all-pages';
import type { CreateTriggerRequest, PipelineExecutionResponse, UpdatePipelineRequest, UpdateTriggerRequest } from '../../types/pipeline';
import { keepPreviousWithinEntity } from './keepPreviousWithinEntity';
import type { ListSyncOptions } from './listSync';
import { useMyPermissions } from './useMyPermissions';
import { usePendingIds } from './usePendingIds';

/**
 * 파이프라인 목록(추가·삭제)과 상세 화면(헤더·실행 이력·트리거 탭·증분 처리)의 쓰기 진입점을 보일지 정하는 권한 묶음 (WD-219).
 * 화면은 권한 코드를 직접 읽지 않고 이 훅만 쓴다(데이터셋 상세의 useDatasetPermissions 와 같은 방식, WD-139·WD-144).
 *
 * 조회 권한만 있는 사용자(pipeline:read·trigger:read)에게 「실행」「수정」「트리거 추가」·⋯ 메뉴를 보여 주면
 * 눌러야 403 토스트를 받는다. 서버 컨트롤러(PipelineController·TriggerController)의 @RequirePermission 을 그대로 따라 나눈다 —
 * 정의 수정(pipeline:write)·실행/취소(pipeline:execute)·트리거 생성/수정/켜고 끄기(trigger:write)·트리거 삭제(trigger:delete)는
 * 서로 다른 권한이라 하나로 뭉치면 일부 사용자가 잘못 막히거나 열린다.
 * 권한을 불러오는 동안은 빈 집합이라 모두 false — 버튼이 나타났다 사라지는 깜빡임이 없다. 최종 판정은 서버이고 여기는 노출 결정용이다.
 */
export function usePipelinePermissions() {
  const { permissions, isLoading, isOfflinePaused, isFailedUnknown, refetch } = useMyPermissions();
  return {
    /** 파이프라인 목록·상세·실행 이력 조회(GET /pipelines…) — pipeline:read. 홈의 파이프라인 요약·바로가기도 이것으로 가린다(WD-272) */
    canReadPipeline: permissions.has('pipeline:read'),
    /** 「수정」(PUT /pipelines/{id})·증분 처리 재생성 예약/취소(POST·DELETE .../full-rebuild) — pipeline:write */
    canWritePipeline: permissions.has('pipeline:write'),
    /** 목록 행 삭제(DELETE /pipelines/{id}) — pipeline:delete. 「파이프라인 추가」·/pipelines/new 진입은 canWritePipeline(POST /pipelines 가 pipeline:write) */
    canDeletePipeline: permissions.has('pipeline:delete'),
    /** 「실행」·「재실행」(POST .../execute)·「실행 취소」(POST .../executions/{execId}/cancel) — pipeline:execute */
    canExecutePipeline: permissions.has('pipeline:execute'),
    /** 「트리거 추가」(POST)·편집(PUT)·활성화/비활성화(PATCH .../toggle) — trigger:write */
    canWriteTrigger: permissions.has('trigger:write'),
    /** 트리거 삭제(DELETE .../triggers/{triggerId}) — trigger:delete */
    canDeleteTrigger: permissions.has('trigger:delete'),
    isLoading,
    /** 권한 조회가 오프라인으로 멈춘 중 — 홈이 건강 상태줄을 골격으로 막지 않게 한다(WD-1234) */
    isOfflinePaused,
    /** 권한을 한 번도 받지 못한 채 조회가 실패함 — 「없음」이 아니라 「모름」이다(WD-1337) */
    isFailedUnknown,
    /** 권한 조회를 다시 시도 — 홈 건강 상태줄의 「권한을 불러오지 못했습니다」 다시 시도용(WD-1375) */
    refetchPermissions: refetch,
  };
}

/** 파이프라인 목록 쿼리 키 접두 — 목록 접두 규칙은 useInvalidateListsOnEntryNotFound 참고 */
export const PIPELINE_LIST_KEY = ['pipelines', 'list'] as const;

/**
 * 파이프라인 목록 조회 — options.refetchInterval 로 목록 화면이 체류 중 주기 재조회를 켠다(WD-1606).
 * 옵션을 넘기지 않는 호출은 폴링하지 않는다. 쿼리 키는 옵션과 무관해 무효화 규칙이 그대로 걸린다.
 */
export function usePipelines(params: { page?: number; size?: number }, options?: ListSyncOptions) {
  return useQuery({
    queryKey: [...PIPELINE_LIST_KEY, params],
    queryFn: () => pipelinesApi.getPipelines(params).then(r => r.data),
    refetchInterval: options?.refetchInterval,
  });
}

/** 서버가 목록 조회 size 에 @Max(200) 을 걸어 초과 시 400 을 주므로(PipelineController) 이 크기로 페이지를 순회한다. */
const ALL_PIPELINES_PAGE_SIZE = 200;

/**
 * 선택 목록(연쇄 트리거의 선행 파이프라인 등)용 전체 파이프라인 조회 (#737).
 *
 * 왜: `size: 1000` 한 번으로 받으려 하면 서버가 400 을 돌려 목록이 항상 비었다.
 * 서버 상한 이하 크기로 전 페이지를 순회해 모은다. queryKey 가 'pipelines' 로 시작하므로
 * 파이프라인 생성·삭제·수정 시의 기존 무효화에 함께 걸린다.
 */
export function useAllPipelines() {
  return useQuery({
    queryKey: [...PIPELINE_LIST_KEY, 'all'],
    queryFn: () =>
      fetchAllPages(
        (page, size) => pipelinesApi.getPipelines({ page, size }).then((r) => r.data),
        ALL_PIPELINES_PAGE_SIZE,
      ),
  });
}

/**
 * 파이프라인 단건 조회 캐시 키 (WD-759).
 * usePipeline 과 AI 화면 컨텍스트의 캐시 이름 조회(useAIChat)가 같은 키를 쓰도록 한곳에 둔다 — 키가 어긋나면 조용히 이름이 빠진다.
 */
export const pipelineDetailKey = (id: number) => ['pipelines', id] as const;

export function usePipeline(id: number) {
  return useQuery({
    queryKey: pipelineDetailKey(id),
    queryFn: () => pipelinesApi.getPipelineById(id).then(r => r.data),
    enabled: !!id,
  });
}

export function useCreatePipeline() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: pipelinesApi.createPipeline,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['pipelines'] }),
  });
}

export function useDeletePipeline() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: pipelinesApi.deletePipeline,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['pipelines'] });
      // 파이프라인이 만든 자동 생성 임시 데이터셋도 함께 지워지므로(WD-170) 데이터셋 목록도 다시 읽는다.
      queryClient.invalidateQueries({ queryKey: ['datasets'] });
    },
  });
}

/**
 * 파이프라인 삭제 영향(WD-170) — 삭제 확인 창 내용 안에서 쓰므로 창이 열려 있을 때만 마운트되어 조회한다.
 * gcTime 0: 창이 닫혀 언마운트되면 결과를 버린다 — 다시 열면 새로 조회한다(그 사이 실행으로 생긴 임시 데이터셋을 놓치지 않게).
 * retry false: 실패(시간 초과 포함)하면 바로 안내로 넘어간다(재시도 동안 삭제가 막혀 있지 않게). WD-86 useDeleteImpact 와 같은 규칙.
 */
export function usePipelineDeleteImpact(id: number) {
  return useQuery({
    queryKey: ['pipelines', id, 'delete-impact'],
    queryFn: ({ signal }) => pipelinesApi.getDeleteImpact(id, signal).then((r) => r.data),
    gcTime: 0,
    retry: false,
  });
}

export function useUpdatePipeline(pipelineId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: UpdatePipelineRequest) =>
      pipelinesApi.updatePipeline(pipelineId, data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['pipelines'] });
      queryClient.invalidateQueries({ queryKey: ['pipelines', pipelineId] });
      // 저장에서 뺀 스텝의 자동 생성 임시 데이터셋이 함께 지워지므로(WD-170) 데이터셋 목록도 다시 읽는다.
      queryClient.invalidateQueries({ queryKey: ['datasets'] });
    },
  });
}

export function useExecutePipeline(pipelineId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => pipelinesApi.executePipeline(pipelineId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['pipelines', pipelineId, 'executions'] });
    },
  });
}

/** 실행 취소 요청의 mutation 키 — 진행 중인 요청을 실행 id 별로 읽는 데 쓴다(WD-2020) */
const CANCEL_EXECUTION_MUTATION_KEY = ['pipelines', 'cancel-execution'] as const;

/**
 * 취소 요청이 진행 중인 실행 id 들(WD-2020) — useCancelExecution 의 isPending 은 마지막 요청 하나라,
 * 그대로 쓰면 다른 실행 화면까지 「취소 중…」으로 잠기고 먼저 취소한 실행은 풀린다. 실행 id 는 파이프라인을 넘어 유일하다.
 */
export function useCancellingExecutionIds(): number[] {
  return usePendingIds(CANCEL_EXECUTION_MUTATION_KEY);
}

/**
 * 진행 중 실행 취소(WD-153) — 변수는 취소할 실행 id.
 *
 * 성공하면 실행 목록·상세(['pipelines', id, 'executions', ...] prefix)를 무효화한다. 무효화 Promise 를 돌려줘
 * 재조회가 끝날 때까지 요청 중 상태를 유지한다 — 그러지 않으면 서버의 cancelRequestedAt 이 도착하기 전 잠깐
 * 「실행 취소」 버튼이 다시 눌릴 수 있게 된다. RUNNING 으로 응답하면 상세/목록 폴링이 이어져 CANCELLED 전이를 잡는다.
 * 이미 끝난 실행이라 거절되면(409) 화면이 낡은 것이라 똑같이 다시 읽는다 — 두면 다음 폴링까지 버튼이 남는다(WD-2020).
 * 그 밖의 실패(5xx·연결 끊김)는 실행이 그대로라 다시 읽지 않는다 — 재조회까지 늦어지면 다시 취소할 수 없이 잠긴다.
 * 실패 안내는 여기서 한다 — mutateAsync 의 거절은 재조회가 끝난 뒤에야 와서 호출부에서 알리면 늦는다.
 */
export function useCancelExecution(pipelineId: number) {
  const queryClient = useQueryClient();
  const refreshExecutions = () =>
    queryClient.invalidateQueries({ queryKey: ['pipelines', pipelineId, 'executions'] });
  return useMutation({
    mutationKey: CANCEL_EXECUTION_MUTATION_KEY,
    mutationFn: (executionId: number) =>
      pipelinesApi.cancelExecution(pipelineId, executionId).then((r) => r.data),
    onSuccess: refreshExecutions,
    onError: (err) => {
      handleApiError(err, '실행 취소에 실패했습니다.');
      return isConflictError(err) ? refreshExecutions() : undefined;
    },
  });
}

// 증분 처리 스텝의 "처음부터 다시 만들기" 예약/취소 — 성공 시 파이프라인 상세를 무효화해
// StepConfigPanel이 최신 lastRunAt/fullRebuildPending/warnings를 다시 조회하게 한다.
// 실패하면 화면에 달라지는 것이 없어 토스트로 알린다. 화면을 벗어난 뒤에도 뜨도록 호출부가 아니라 훅에 둔다 (WD-1901).
export function useReserveFullRebuild(pipelineId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (stepId: number) => pipelinesApi.reserveFullRebuild(pipelineId, stepId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['pipelines', pipelineId] });
    },
    onError: (err) => handleApiError(err, '재생성 예약에 실패했습니다.'),
  });
}

export function useCancelFullRebuild(pipelineId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (stepId: number) => pipelinesApi.cancelFullRebuild(pipelineId, stepId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['pipelines', pipelineId] });
    },
    onError: (err) => handleApiError(err, '예약 취소에 실패했습니다.'),
  });
}

/** 실행이 끝난 상태(더 이상 바뀌지 않는 상태)인지 — PENDING/RUNNING 이 아니면 종료로 본다. */
function isTerminalExecution(e: PipelineExecutionResponse) {
  return e.status !== 'PENDING' && e.status !== 'RUNNING';
}

/** 실행 이력 탭 한 페이지 크기(WD-532) — 서버 기본값과 같다. */
export const EXECUTIONS_PAGE_SIZE = 20;

/** 실행 목록을 보는 동안 활성 실행이 없을 때의 재조회 주기(WD-1194) — 외부 트리거로 생긴 실행은 이 화면이 모르기 때문. */
export const EXECUTIONS_IDLE_REFETCH_MS = 30_000;

/**
 * 실행 이력 조회 + 실행 종료 시 파이프라인 상세 무효화 (#733).
 *
 * 왜: 증분 스텝의 lastRunAt/fullRebuildPending 은 파이프라인 상세(['pipelines', id])의 steps 에서 오는데,
 * 실행은 비동기로 끝나고 서버가 그때 책갈피를 전진시키고 재생성 예약을 소비한다. 실행 목록만 다시 불러오면
 * 소비된 예약이 "다음 실행 시 전체 재생성 예정" 으로 남는다.
 *
 * 무엇을: "종료된 실행 목록"의 서명(id:status)이 바뀌는 순간 상세를 무효화한다. RUNNING → COMPLETED 전이뿐
 * 아니라, 실행이 너무 빨리 끝나 재조회가 곧바로 COMPLETED 를 받는(RUNNING 을 한 번도 못 본) 경우도
 * 새 종료 실행이 서명에 추가되므로 함께 잡힌다. 첫 로드는 기준값만 잡고 무효화하지 않는다.
 *
 * watching(WD-1194): 사용자가 실행 목록을 보는 중이면 true — 활성 실행이 없어도 EXECUTIONS_IDLE_REFETCH_MS 마다,
 * 그리고 목록이 화면에 나타날 때 다시 읽는다. 활성 실행이 있으면 보는 여부와 무관하게 5초 주기.
 */
export function useExecutions(
  pipelineId: number,
  page = 0,
  { size = EXECUTIONS_PAGE_SIZE, watching = false }: { size?: number; watching?: boolean } = {},
) {
  const queryClient = useQueryClient();
  const query = useQuery({
    // 페이지마다 따로 캐시한다(WD-532). 실행·취소 뒤의 무효화는 ['pipelines', id, 'executions'] 접두로 모든 페이지에 닿는다.
    queryKey: ['pipelines', pipelineId, 'executions', { page, size }],
    queryFn: () => pipelinesApi.getExecutions(pipelineId, { page, size }).then(r => r.data),
    enabled: !!pipelineId,
    // 같은 파이프라인의 다음 페이지를 받는 동안에만 이전 페이지를 보여 표가 깜빡이지 않게 한다 — 다른 파이프라인의 행·링크·취소 버튼·
    // 페이지 나눔이 새 응답 전까지 보이면 잘못된 실행 id 로 이동/취소(404)할 수 있다(WD-884 리뷰 후속). queryKey[1] 이 파이프라인 id 다.
    placeholderData: keepPreviousWithinEntity(pipelineId),
    refetchInterval: (query) => {
      // 404(파이프라인 없음)는 받은 목록이 남아 있어도 멈춘다 — 다시 읽어도 같은 404(+재시도)뿐이다(WD-1194 리뷰 후속).
      if (isNotFoundError(query.state.error)) return false;
      const data = query.state.data;
      const failed = query.state.status === 'error';
      // 받은 목록 없이 실패한 상태(오류 안내 화면)에서는 같은 오류를 되풀이하지 않게 멈춘다 — 「다시 시도」로 다시 받는다(WD-1194).
      if (failed && !data) return false;
      const hasActive = data?.content.some((e: PipelineExecutionResponse) => e.status === 'PENDING' || e.status === 'RUNNING');
      // 404 가 아닌 일시 오류(WD-1203 리뷰): 옛 목록이 남아 있으면 완전히 멈추지 않고 늦춘 주기로 계속 시도한다 —
      // 멈추면 화면 밖(개요·편집 탭, 실행 상세)에서도 RUNNING 폴링이 끊겨 종료 시 파이프라인 상세 갱신(#733)이 안 된다.
      if (failed) return hasActive || watching ? EXECUTIONS_IDLE_REFETCH_MS : false;
      if (hasActive) return 5000;
      return watching ? EXECUTIONS_IDLE_REFETCH_MS : false;
    },
  });

  // 목록이 화면에 나타날 때(watching false→true) 바로 다시 읽는다(WD-1194) — 30초 stale 캐시로는 외부 실행이 안 보인다.
  // 처음 렌더는 기준만 잡는다(첫 조회가 이미 있다). 이미 나간 요청(페이지 이동 등)은 끊지 않는다.
  // 404(파이프라인 없음)면 건너뛴다 — 페이지가 404 에는 「다시 시도」를 숨기므로 탭 진입 재조회도 같은 404 만 되풀이한다(WD-1194 리뷰 후속).
  const { refetch } = query;
  const notFound = isNotFoundError(query.error);
  const prevWatchingRef = useRef(watching);
  useEffect(() => {
    const wasWatching = prevWatchingRef.current;
    prevWatchingRef.current = watching;
    if (!wasWatching && watching && pipelineId && !notFound) void refetch({ cancelRefetch: false });
  }, [watching, pipelineId, notFound, refetch]);

  const terminalSignature = query.data
    ?.content.filter(isTerminalExecution)
    .map((e) => `${e.id}:${e.status}`)
    .join(',');
  // 이전 서명 — undefined 면 아직 기준값이 없는 상태(첫 로드 전)다. 파이프라인이나 페이지가 바뀌면 기준을 다시 잡는다
  // (WD-532 — 다른 페이지로 넘어가 서명이 바뀐 것은 실행이 끝난 것이 아니다).
  const prevSignatureRef = useRef<{ pipelineId: number; page: number; signature: string } | undefined>(undefined);
  useEffect(() => {
    if (terminalSignature === undefined || query.isPlaceholderData) return;
    const prev = prevSignatureRef.current;
    prevSignatureRef.current = { pipelineId, page, signature: terminalSignature };
    if (!prev || prev.pipelineId !== pipelineId || prev.page !== page || prev.signature === terminalSignature) return;
    // exact: 실행 목록(['pipelines', id, 'executions'])까지 prefix 로 다시 불러오지 않도록 상세만 무효화한다.
    queryClient.invalidateQueries({ queryKey: ['pipelines', pipelineId], exact: true });
  }, [terminalSignature, pipelineId, page, query.isPlaceholderData, queryClient]);

  return query;
}

export function useExecution(pipelineId: number, execId: number) {
  return useQuery({
    queryKey: ['pipelines', pipelineId, 'executions', execId],
    queryFn: () => pipelinesApi.getExecutionById(pipelineId, execId).then(r => r.data),
    enabled: !!pipelineId && !!execId,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (data && (data.status === 'PENDING' || data.status === 'RUNNING')) return 3000;
      return false;
    },
  });
}

// --- Trigger hooks ---

export function useTriggers(pipelineId: number) {
  return useQuery({
    queryKey: ['triggers', pipelineId],
    queryFn: () => pipelinesApi.getTriggers(pipelineId).then(r => r.data),
    enabled: pipelineId > 0,
  });
}

export function useCreateTrigger(pipelineId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateTriggerRequest) =>
      pipelinesApi.createTrigger(pipelineId, data).then(r => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['triggers', pipelineId] });
      queryClient.invalidateQueries({ queryKey: ['pipelines'] });
    },
  });
}

export function useUpdateTrigger(pipelineId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ triggerId, data }: { triggerId: number; data: UpdateTriggerRequest }) =>
      pipelinesApi.updateTrigger(pipelineId, triggerId, data),
    // 재조회가 끝난 뒤에 저장을 끝낸다(WD-576) — 수정 응답은 204 라 새 updatedAt 을 주지 않으므로, 다음 편집 창은 다시 받은 목록의 값을
    // 기준 버전으로 써야 한다. 기다리지 않으면 저장 직후 곧바로 다시 연 편집 창이 옛 버전을 들고 자기 저장과 충돌한다.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['triggers', pipelineId] }),
  });
}

export function useDeleteTrigger(pipelineId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (triggerId: number) =>
      pipelinesApi.deleteTrigger(pipelineId, triggerId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['triggers', pipelineId] });
      queryClient.invalidateQueries({ queryKey: ['pipelines'] });
    },
  });
}

export function useToggleTrigger(pipelineId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    // enabled = 사용자가 고른 상태(WD-435). 서버는 이 값으로 설정하고, 이미 그 상태면 그대로 둔다.
    mutationFn: ({ triggerId, enabled }: { triggerId: number; enabled: boolean }) =>
      pipelinesApi.toggleTrigger(pipelineId, triggerId, enabled),
    // 재조회가 끝난 뒤에 켜기/끄기를 끝낸다(WD-576) — 켜기/끄기는 트리거 updatedAt 을 바꾸므로, 끝나자마자 연 편집 창이 옛 목록의
    // updatedAt 을 기준 버전으로 들고 자기 변경과 충돌(409)하지 않게 한다.
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['triggers', pipelineId] }),
  });
}

export function useTriggerEvents(pipelineId: number) {
  return useQuery({
    queryKey: ['trigger-events', pipelineId],
    queryFn: () => pipelinesApi.getTriggerEvents(pipelineId, 20).then(r => r.data),
    enabled: pipelineId > 0,
  });
}
