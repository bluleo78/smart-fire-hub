import { type FetchStatus, type QueryClient, skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import { useCallback, useSyncExternalStore } from 'react';

import { mappingApi } from '@/api/mapping';
import { isEditConflict } from '@/lib/api-error';
import type { BindOntologyRequest, DatasetOntologyResponse, MappingResponse, MappingSpec } from '@/types/mapping';

import { MAPPING_USAGE_QUERY_PREFIX } from './useOntology';
import { REVIEW_ITEMS_QUERY_KEY } from './useReviewItems';

// 온톨로지 관심사는 useOntology.ts가 소유한다. 기존 import 경로를 깨지 않도록 여기서 다시 내보낸다.
export { useOntologyById, useOntologyList } from './useOntology';

/** 매핑 쿼리 키 — 훅과 화면의 조회·무효화·캐시 쓰기가 같은 키를 쓰게 한 곳에 둔다. */
export const mappingKey = (datasetId: number) => ['datasets', datasetId, 'mapping'];

/** 「캐시의 매핑이 최신인지 모름」 표시의 키 — 매핑 키 아래에 두면 매핑 무효화가 함께 건드리므로 따로 둔다. */
const mappingDoubtKey = (datasetId: number) => ['datasets', datasetId, 'mapping-doubt'];

/** 데이터셋↔온톨로지 연결 쿼리 키 — 매핑 키와 함께 무효화하는 곳이 여럿이라 같이 둔다. */
export const bindingKey = (datasetId: number) => ['datasets', datasetId, 'ontology-binding'];

/**
 * 데이터셋 매핑 조회.
 * 매핑이 없으면 백엔드가 404를 주는데, 이는 에러가 아니라 "아직 만들지 않음"이라는 정상 초기 상태다.
 * 그대로 두면 신규 데이터셋마다 에러 토스트가 뜨므로 null로 정규화한다.
 * retry: false — 404를 재시도해봐야 소용없고, E2E 타이밍도 불안정해진다.
 */
export function useMapping(datasetId: number) {
  return useQuery<MappingResponse | null>({
    queryKey: mappingKey(datasetId),
    queryFn: () =>
      mappingApi
        .getMapping(datasetId)
        .then((r) => r.data)
        .catch((err: unknown) => {
          if (axios.isAxiosError(err) && err.response?.status === 404) return null;
          throw err;
        }),
    enabled: !!datasetId,
    retry: false,
  });
}

/**
 * 저장·활성화가 밖의 변경과 겹쳤거나 편집 충돌로 거절돼(WD-1887) 캐시의 매핑이 최신인지 모르는 상태인가(WD-1845 리뷰 후속).
 * 참인 동안 저장하면 밖에서 바뀐 매핑을 모르고 덮을 수 있다. 매핑을 새로 받으면(다시 읽기·다음 저장 응답) 저절로 풀린다.
 * 컴포넌트 상태가 아니라 캐시에 둬, 탭을 떠났다 돌아와도 남는다. 표시와 견줄 받은 횟수는 조회 결과에 없어 캐시에서 직접 구독한다.
 */
export function useMappingInDoubt(datasetId: number): boolean {
  const queryClient = useQueryClient();
  const { data: doubtedCount } = useQuery<number>({ queryKey: mappingDoubtKey(datasetId), queryFn: skipToken });
  const subscribe = useCallback((onChange: () => void) => queryClient.getQueryCache().subscribe(onChange), [queryClient]);
  const receivedCount = useSyncExternalStore(
    subscribe,
    () => queryClient.getQueryState(mappingKey(datasetId))?.dataUpdateCount,
  );
  return doubtedCount !== undefined && doubtedCount === receivedCount;
}

/** 화면의 매핑이 최신인지 — 확인됨 · 확인 중 · 오프라인 등으로 멈춤 · 읽지 못함(WD-1899) */
export type MappingFreshness = 'verified' | 'checking' | 'paused' | 'failed';

/**
 * 매핑 조회 상태를 한 값으로 가른다(WD-1899). 매핑 탭의 「활성화」와 온톨로지 「변경」 창이 같은 판정을 쓰게 한 곳에 둔다.
 * 위에서부터 처음 맞는 것이 이긴다 — 실패 뒤 다시 읽는 중이면 오류가 남아 있어도 「확인 중」이다.
 * inDoubt 는 useMappingInDoubt 의 값이다. 값이 아직 없으면(첫 조회) 「없음」으로 보지 않고 확인 중으로 본다.
 */
export function mappingFreshness(
  query: { data: MappingResponse | null | undefined; isError: boolean; fetchStatus: FetchStatus },
  inDoubt: boolean,
): MappingFreshness {
  if (query.fetchStatus === 'paused') return 'paused';
  if (query.fetchStatus === 'fetching') return 'checking';
  if (query.isError || inDoubt) return 'failed';
  if (query.data === undefined) return 'checking';
  return 'verified';
}

/**
 * 지금 캐시의 매핑을 최신인지 모르는 것으로 표시하고 다시 읽는다.
 * 표시는 매핑을 받은 횟수로 남긴다 — 실패하거나 오프라인으로 멈추면 횟수가 그대로라 표시가 남고, 받으면 어긋나 풀린다.
 */
function rereadInDoubt(queryClient: QueryClient, datasetId: number): Promise<void> {
  const queryKey = mappingKey(datasetId);
  queryClient.setQueryData(mappingDoubtKey(datasetId), queryClient.getQueryState(queryKey)?.dataUpdateCount);
  return queryClient.invalidateQueries({ queryKey });
}

/** 옛 연결 기준이 된 캐시의 매핑(「없음」 포함)을 다시 읽는다 — 아직 값이 없는 첫 조회는 무효화만으로는 다시 떠나지 않아 먼저 끊는다. */
async function rereadMapping(queryClient: QueryClient, datasetId: number): Promise<void> {
  const queryKey = mappingKey(datasetId);
  await queryClient.cancelQueries({ queryKey });
  void queryClient.invalidateQueries({ queryKey });
}

/**
 * 데이터셋↔온톨로지 바인딩 조회. ontologyId가 null이면 미바인딩.
 * WD-1845: 온톨로지가 바로 전 캐시 값과 달라졌으면(다른 곳에서 다시 연결) 캐시된 매핑(「없음」 포함)은 옛 연결 기준이라 무효화한다.
 * 조회 함수 안에서 하면 새 연결이 화면에 보일 때 매핑은 이미 다시 읽는 중이고, 탭이 닫혀 있어도 낡음 표시가 남는다.
 * 읽는 사이 캐시의 연결이 바뀌었으면(이 화면에서 연결) 이 답은 버려진 옛 답이므로 견주지 않는다(WD-1892).
 */
export function useBinding(datasetId: number) {
  const queryClient = useQueryClient();
  const queryKey = bindingKey(datasetId);
  return useQuery({
    queryKey,
    queryFn: async () => {
      const previous = queryClient.getQueryData<DatasetOntologyResponse>(queryKey);
      const { data } = await mappingApi.getBinding(datasetId);
      const superseded = queryClient.getQueryData(queryKey) !== previous;
      if (previous && !superseded && previous.ontologyId !== data.ontologyId) await rereadMapping(queryClient, datasetId);
      return data;
    },
    enabled: !!datasetId,
  });
}

/** 연결 변경의 인자 — base 는 사용자에게 알린 것(WD-1919). 빠뜨리면 남의 연결·매핑을 덮을 수 있어 꼭 받는다. */
interface BindOntologyVariables {
  ontologyId: number;
  base: {
    /** 화면이 「현재」로 보인 온톨로지. null = 「연결 없음」(첫 연결 카드) */
    ontologyId: number | null;
    /** 창이 개수를 알린 매핑. null = 「없음」, undefined = 확인하지 못해 알리지 못함(매핑은 견주지 않는다) */
    mapping?: MappingResponse | null;
  };
}

/** 알린 것을 PUT 본문의 기준 칸으로 옮긴다(WD-1919) — updatedAt 은 글자 그대로 돌려보낸다. */
function bindRequest({ ontologyId, base }: BindOntologyVariables): BindOntologyRequest {
  const request: BindOntologyRequest =
    base.ontologyId === null ? { ontologyId, expectedOntologyAbsent: true } : { ontologyId, expectedOntologyId: base.ontologyId };
  if (base.mapping === null) return { ...request, expectedMappingAbsent: true };
  if (base.mapping) return { ...request, expectedMappingUpdatedAt: base.mapping.updatedAt };
  return request;
}

/**
 * 온톨로지 연결. 성공하면 새 연결을 바인딩 캐시에 먼저 써넣고 무효화해 탭이 매핑 편집 상태로 전이한다 —
 * 다시 읽기가 실패해도 옛 온톨로지가 남지 않게 한다. 요청 전에 떠난 연결 조회는 늦게 와서 덮지 않게 끊는다(WD-1892).
 * 온톨로지가 바뀌었으면 캐시된 매핑(「없음」 포함)은 옛 연결 기준이라 무효화한다. 연결을 써넣은 뒤의 다시 읽기는 useBinding 이
 * 바뀐 것을 알아채지 못하므로 여기서 직접, 새 연결이 화면에 보이기 전에 건다(WD-1892).
 * WD-184: 다른 모델로 다시 연결하면 백엔드가 이전 모델 기준 매핑을 지운다(mappingRemoved). 그때는 캐시된 옛 매핑이
 * 새 모델 아래에 남아 보이지 않게 매핑 쿼리와, 지식 모델 화면의 사용처 쿼리도 함께 무효화한다.
 * WD-1770: AI 검수 목록도 무효화한다 — 미연결 데이터셋의 항목은 「지식 모델을 연결하세요」 사유로 승인이 잠겨 있어, 안내대로 연결하고
 * 바로 돌아왔을 때 캐시된 옛 사유가 승인을 계속 막지 않게 한다.
 * 결과(BindOntologyResponse)를 돌려주어 호출부가 삭제 안내를 띄울 수 있게 한다. 테스트 목처럼 본문이 없으면 null.
 */
export function useBindOntology(datasetId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (variables: BindOntologyVariables) =>
      mappingApi.bindOntology(datasetId, bindRequest(variables)).then((r) => r.data ?? null),
    onSuccess: async (data, { ontologyId }) => {
      const queryKey = bindingKey(datasetId);
      // 끊은 조회의 되돌리기가 써넣은 값을 지우지 않게 끊기를 마친 뒤 쓴다(WD-1892).
      await queryClient.cancelQueries({ queryKey });
      const previous = queryClient.getQueryData<DatasetOntologyResponse>(queryKey);
      if (previous?.ontologyId !== ontologyId || data?.mappingRemoved) await rereadMapping(queryClient, datasetId);
      queryClient.setQueryData<DatasetOntologyResponse>(queryKey, { datasetId, ontologyId });
      // 다시 읽기는 기다리지 않는다 — 변경 창이 다시 읽기를 기다리지 않게 한다(WD-1892).
      void queryClient.invalidateQueries({ queryKey });
      queryClient.invalidateQueries({ queryKey: [REVIEW_ITEMS_QUERY_KEY] });
      if (data?.mappingRemoved) {
        queryClient.invalidateQueries({ queryKey: [MAPPING_USAGE_QUERY_PREFIX] });
      }
    },
    // 알린 것과 달라 거절됐으면 다시 읽어, 창이 최신 연결·매핑으로 다시 알리게 한다(WD-1919).
    onError: (error) => rereadOnEditConflict(queryClient, datasetId, error),
  });
}

/**
 * 저장·활성화 응답을 매핑 캐시에 넣는다.
 * 요청 전에 떠난 매핑 조회가 늦게 도착하면 옛 값이 응답을 덮어 거짓 충돌 배너가 뜨므로, 진행 중인 조회를 먼저 끊는다(WD-1792 리뷰 후속).
 * WD-1845: 요청하는 사이 끝난 조회가 요청 직전(before)과도 응답과도 다른 값을 가져왔다면 어느 쪽이 최신인지 알 수 없으므로,
 * 응답을 넣지 않고 다시 읽는다. 캐시는 구조 공유로 내용이 같으면 같은 객체라 before 는 참조로 견준다.
 * 다시 읽기가 실패하거나 오프라인으로 멈추면 useMappingInDoubt 가 참으로 남아 화면이 저장을 막고 알린다.
 * 다시 읽기는 기다린다 — 기다리지 않으면 화면이 저장을 마친 것으로 보고 아직 확인 안 된 값을 초안으로 받아 깜빡인다.
 */
async function applyMappingResponse(
  queryClient: QueryClient,
  datasetId: number,
  data: MappingResponse,
  before: MappingResponse | null | undefined,
) {
  const queryKey = mappingKey(datasetId);
  // 응답 전에 떠난 다시 읽기가 아직 끝나지 않았거나(오프라인으로 멈춘 것 포함) 실패했으면 밖의 변경을 놓친 것일 수 있다.
  // 끊거나 응답을 넣으면 이 흔적이 지워지므로 먼저 본다(WD-1845 리뷰 후속).
  const state = queryClient.getQueryState(queryKey);
  const missedReread = !!state && (state.fetchStatus !== 'idle' || state.isInvalidated || state.status === 'error');
  await queryClient.cancelQueries({ queryKey });
  const current = queryClient.getQueryData<MappingResponse | null>(queryKey);
  if (current !== before && JSON.stringify(current) !== JSON.stringify(data)) {
    await rereadInDoubt(queryClient, datasetId);
    return;
  }
  queryClient.setQueryData(queryKey, data);
  // 놓친 조회가 이 요청보다 새 값(그사이 밖에서 바뀐 매핑)을 가져오던 것일 수도 있다 — 버리기만 하지 않고 다시 읽는다.
  if (missedReread) void rereadInDoubt(queryClient, datasetId);
}

/**
 * 저장·활성화·연결 변경이 화면이 모르는 변경 때문에 거절됐으면(409 EDIT_CONFLICT) 매핑과 연결을 다시 읽어 화면이 바뀐 것을 보이게 한다(WD-1887·WD-1919).
 * 둘 다 기다린다 — 요청 중으로 남아야 옛 값으로 잠깐 풀리지 않는다. 재연결로 매핑이 지워진 경우 매핑의 「없음」이 연결보다 먼저 오면
 * 옛 온톨로지 기준 편집의 저장이 풀린다. 다시 읽기가 실패해도 invalidateQueries 는 거부되지 않아 원래 409 가 그대로 전달된다.
 * 다른 오류는 서버 상태가 그대로라 읽지 않는다.
 */
async function rereadOnEditConflict(queryClient: QueryClient, datasetId: number, error: unknown): Promise<void> {
  if (!isEditConflict(error)) return;
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: bindingKey(datasetId) }),
    rereadInDoubt(queryClient, datasetId),
  ]);
}

/**
 * 초안 저장. 응답을 캐시에 직접 반영해 재조회 없이 상태 배지를 갱신하고, 다음 저장이 새 updatedAt 을 기준으로 삼게 한다.
 * base 는 저장을 누를 때 화면이 보고 있던 매핑(null = 「없음」) — 서버의 매핑이 그와 다르면 409 로 거절된다(WD-1887).
 */
export function useSaveMapping(datasetId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ spec, base }: { spec: MappingSpec; base: MappingResponse | null }) =>
      mappingApi
        .saveMapping(datasetId, { ...spec, ...(base ? { expectedUpdatedAt: base.updatedAt } : { expectedAbsent: true }) })
        .then((r) => r.data),
    // 요청 직전의 매핑 캐시 값 — 응답이 왔을 때 그사이 캐시가 바뀌었는지 견준다(WD-1845).
    onMutate: () => queryClient.getQueryData<MappingResponse | null>(mappingKey(datasetId)),
    onSuccess: async (data, _variables, before) => {
      // WD-129: 지식 모델 삭제 확인 창의 매핑 사용처가 이 저장으로 바뀐다(요소를 넣거나 뺌). "매핑에서 먼저 빼 주세요" 안내를
      // 따라 뺀 뒤 편집기로 돌아왔을 때 낡은 "사용 중" 이 확인 버튼을 계속 막지 않게 모든 온톨로지의 사용처를 무효화한다
      // (바인딩된 온톨로지 id 를 여기서는 모른다).
      queryClient.invalidateQueries({ queryKey: [MAPPING_USAGE_QUERY_PREFIX] });
      // 매핑 다시 읽기가 늦어도 위 사용처 무효화는 밀리지 않게 마지막에 기다린다(WD-1845).
      await applyMappingResponse(queryClient, datasetId, data, before);
    },
    onError: (error) => rereadOnEditConflict(queryClient, datasetId, error),
  });
}

/**
 * 활성화. 저장된 spec을 서버가 재검증하므로 실패(400)가 여기서 처음 드러날 수 있다.
 * base 는 활성화를 누를 때 화면이 보고 있던 매핑 — 서버의 매핑이 그와 다르면 보지 못한 매핑이 그래프에 반영되지 않게 409 로 거절된다(WD-1887).
 */
export function useActivateMapping(datasetId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (base: MappingResponse) => mappingApi.activateMapping(datasetId, base.updatedAt).then((r) => r.data),
    onMutate: () => queryClient.getQueryData<MappingResponse | null>(mappingKey(datasetId)),
    onSuccess: (data, _variables, before) => applyMappingResponse(queryClient, datasetId, data, before),
    onError: (error) => rereadOnEditConflict(queryClient, datasetId, error),
  });
}
