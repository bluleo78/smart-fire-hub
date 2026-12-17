import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

import { type ApiConnectionListParams, apiConnectionsApi } from '../../api/api-connections';
import { isValidId } from '../../lib/route-id';
import type { ApiConnectionResponse, CreateApiConnectionRequest, UpdateApiConnectionRequest } from '../../types/api-connection';
import type { JobProgress } from '../../types/job';
import { keepPreviousWhenOnlyPageChanged } from './keepPreviousWhenOnlyPageChanged';
import type { ListSyncOptions } from './useDatasets';
import { useJobProgress } from './useJobProgress';

/** TanStack Query 키 루트 — API 연결 도메인(목록·상세 공용, AI 도구 무효화 맵도 같은 값을 쓴다) */
export const API_CONNECTIONS_QUERY_KEY = 'apiConnections';

/** API 연결 목록 쿼리 키 접두 — params 를 뒤에 붙여 쓴다(WD-1607: 상세 404 때 목록만 무효화하는 데도 쓴다) */
export const API_CONNECTION_LIST_KEY = [API_CONNECTIONS_QUERY_KEY, 'list'] as const;

/** Job 진행 stage 중 종료 상태 (완료/실패) */
const TERMINAL_STAGES = new Set(['COMPLETED', 'FAILED']);

/**
 * API 연결 목록(쪽 나눔·이름 검색, WD-1557).
 * 키를 [API_CONNECTIONS_QUERY_KEY, 'list', params] 로 두어 상세 키([API_CONNECTIONS_QUERY_KEY, id])·selectable 키와 겹치지 않게 하고,
 * 생성·수정·삭제의 [API_CONNECTIONS_QUERY_KEY] 접두 무효화가 모든 params 의 목록에 먹게 한다.
 * placeholderData: 쪽만 바뀐 조회는 이동 중 이전 쪽을 유지해 표·쪽 이동의 초점이 사라지지 않게 한다(검색어가 바뀌면 유지하지 않는다).
 */
export function useApiConnections(params: ApiConnectionListParams = {}, options?: ListSyncOptions) {
  return useQuery({
    queryKey: [...API_CONNECTION_LIST_KEY, params],
    queryFn: () => apiConnectionsApi.getAll(params).then(r => r.data),
    // WD-1607: 옵션을 준 화면(목록)만 주기 재조회해 다른 세션의 생성·삭제를 반영한다. 안 주면 폴링하지 않는다(숨은 탭은 조회 안 함).
    refetchInterval: options?.refetchInterval,
    placeholderData: keepPreviousWhenOnlyPageChanged(params),
  });
}

/**
 * 삭제 확인 창용 참조 조회(WD-1334) — 이 연결을 쓰는 파이프라인.
 * 키를 ['apiConnections'] 아래에 두지 않는다 — 삭제 성공의 목록 무효화가 닫히는 중인 창의 재조회를 부르지 않게.
 * gcTime 0: 창이 닫히면 결과를 버려 다시 열 때 새로 조회한다. retry false: 실패하면 바로 안내로 넘어가 확정이 오래 막히지 않게 한다.
 */
export function useApiConnectionReferences(id: number) {
  return useQuery({
    queryKey: ['api-connection-references', id],
    queryFn: ({ signal }) => apiConnectionsApi.getReferences(id, signal).then((r) => r.data),
    gcTime: 0,
    retry: false,
    // 오프라인이면 기본값(online)에서는 조회가 일시정지(paused)되어 창이 「확인하는 중」에 영원히 머문다 — 삭제 확정도 막힌다.
    // 'always' 로 오프라인에서도 요청을 시도해 바로 실패시키고, 실패 분기(안내 + 확정 허용)로 넘어가게 한다.
    networkMode: 'always',
    // 창을 열 때 받은 답이면 충분하고, 다시 열면 gcTime 0 으로 새로 조회되므로 창 포커스 복귀 때 재조회하지 않는다.
    refetchOnWindowFocus: false,
    // staleTime 0: 앱 기본(30초)을 쓰면 닫힘 애니메이션 중 다시 열 때 옛 관찰자가 캐시를 쥐고 있어 gcTime 0 제거가 취소되고,
    // 새로 마운트한 관찰자가 「아직 신선」한 옛 결과로 곧바로 ready/blocked 를 내 요청 없이 삭제가 켜질 수 있다.
    // 0 이면 마운트 때 항상 재조회해 첫 렌더부터 fetching(=loading)이 된다.
    staleTime: 0,
  });
}

/**
 * API 연결 단건 조회. id 가 없으면(null·undefined — 잘못된 주소 id 등) 조회하지 않는다(WD-652·WD-661).
 * 0 같은 대체값 + enabled 조건에 기대지 않고 skipToken 으로 끈다 — 없는 id 로는 조회 함수가 아예 만들어지지 않는다.
 */
export function useApiConnection(id: number | null | undefined) {
  return useQuery({
    // 양의 정수가 아니면(0·NaN 포함) 조회하지 않고 키도 null 로 맞춘다(WD-667)
    queryKey: [API_CONNECTIONS_QUERY_KEY, isValidId(id) ? id : null],
    queryFn: isValidId(id) ? () => apiConnectionsApi.getById(id).then(r => r.data) : skipToken,
  });
}

export function useCreateApiConnection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateApiConnectionRequest) =>
      apiConnectionsApi.create(data).then(r => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [API_CONNECTIONS_QUERY_KEY] });
    },
  });
}

export function useUpdateApiConnection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, data }: { id: number; data: UpdateApiConnectionRequest }) =>
      apiConnectionsApi.update(id, data).then(r => r.data),
    onSuccess: (data, variables) => {
      // WD-1446 리뷰 후속: 저장 응답을 상세 캐시에 먼저 쓴다 — 아래 재조회가 오기 전이나 실패한 뒤에도 화면이 저장한 값·기준 시각을 본다.
      // 무효화만 하면 그동안 캐시는 저장 전 값이라, 인증 편집을 다시 열 때 옛 칸·옛 기준으로 채워 거짓 충돌이 나거나 내 변경을 되돌린다.
      // 서버가 시각을 올렸을 때만 쓴다 — 시각이 같으면 캐시와 바뀐 것이 없다(시각을 올리지 않는 응답은 캐시를 건드리지 않는다).
      queryClient.setQueryData<ApiConnectionResponse>([API_CONNECTIONS_QUERY_KEY, variables.id], (old) =>
        old && data?.updatedAt && old.updatedAt !== data.updatedAt ? data : old,
      );
      // WD-1173: cancelRefetch 로 저장 전에 떠난 상세 재조회(접두 [API_CONNECTIONS_QUERY_KEY] 가 상세 키도 덮는다)의 결과를 버리고 새로 조회한다 —
      // 옛 응답이 저장 뒤 도착하면 상세 화면 칸별 병합(WD-777)이 저장한 이름을 되돌린다. e2e 「WD-1173 저장 전에 떠난 재조회」가 지킨다.
      queryClient.invalidateQueries({ queryKey: [API_CONNECTIONS_QUERY_KEY] }, { cancelRefetch: true });
      queryClient.invalidateQueries({ queryKey: [API_CONNECTIONS_QUERY_KEY, variables.id] });
    },
  });
}

export function useDeleteApiConnection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => apiConnectionsApi.delete(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [API_CONNECTIONS_QUERY_KEY] });
    },
  });
}

/**
 * 단일 API 연결 즉시 테스트 (apiconnection:write)
 * - 성공/실패 후 목록 캐시를 갱신해 lastStatus를 최신화한다.
 */
export function useTestApiConnection() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => apiConnectionsApi.test(id).then((r) => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [API_CONNECTIONS_QUERY_KEY] });
    },
  });
}

/**
 * 전체 API 연결 일괄 갱신 (apiconnection:write)
 * - 백엔드 스케줄러를 즉시 트리거하고 jobId를 반환한다.
 * - 트리거 시점의 invalidate는 Job이 막 시작된 상태라 실제 헬스체크 결과를 반영하지 못하므로
 *   (#548) 남겨두되, 진짜 갱신 반영은 반환된 jobId를 useApiConnectionsRefreshJob으로 추적해야 한다.
 */
export function useRefreshAllApiConnections() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiConnectionsApi.refreshAll().then((r) => r.data),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [API_CONNECTIONS_QUERY_KEY] });
    },
  });
}

/**
 * 전체 갱신 Job(refreshAllAsync) 진행 상태 추적 (#548)
 * - useJobProgress(SSE + REST 폴백)로 jobId를 구독하다가 COMPLETED/FAILED 시점에
 *   목록 쿼리를 무효화해 상태/확인 시각 배지를 최신화한다.
 * - jobId가 null이면 아무 것도 하지 않는다(진행 중인 갱신 없음).
 */
export function useApiConnectionsRefreshJob(jobId: string | null): JobProgress | null {
  const queryClient = useQueryClient();
  const progress = useJobProgress(jobId);

  useEffect(() => {
    if (progress?.stage && TERMINAL_STAGES.has(progress.stage)) {
      queryClient.invalidateQueries({ queryKey: [API_CONNECTIONS_QUERY_KEY] });
    }
  }, [progress?.stage, queryClient]);

  return progress;
}

/**
 * 파이프라인 스텝용 슬림 연결 목록 조회
 * - 일반 로그인 사용자도 접근 가능 (selectable 엔드포인트)
 * - staleTime 60s: 파이프라인 에디터에서 자주 재렌더링되므로 캐시 유지
 */
export function useApiConnectionsSelectable() {
  return useQuery({
    queryKey: [API_CONNECTIONS_QUERY_KEY, 'selectable'],
    queryFn: () => apiConnectionsApi.getSelectable().then((r) => r.data),
    staleTime: 60_000,
  });
}
