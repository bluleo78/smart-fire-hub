import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import { toast } from 'sonner';

import { mappingApi } from '@/api/mapping';
import type { MappingResponse, MappingSpec } from '@/types/mapping';

import { MAPPING_USAGE_QUERY_PREFIX } from './useOntology';
import { REVIEW_ITEMS_QUERY_KEY } from './useReviewItems';

// 온톨로지 관심사는 useOntology.ts가 소유한다. 기존 import 경로를 깨지 않도록 여기서 다시 내보낸다.
export { useOntologyById, useOntologyList } from './useOntology';

/** 매핑 쿼리 키 — 훅과 화면의 조회·무효화·캐시 쓰기가 같은 키를 쓰게 한 곳에 둔다. */
export const mappingKey = (datasetId: number) => ['datasets', datasetId, 'mapping'];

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
 * 데이터셋↔온톨로지 바인딩 조회. ontologyId가 null이면 미바인딩.
 * WD-1845: 온톨로지가 바로 전 캐시 값과 달라졌으면(다른 곳에서 다시 연결) 캐시된 매핑(「없음」 포함)은 옛 연결 기준이라 무효화한다.
 * 조회 함수 안에서 하면 새 연결이 화면에 보일 때 매핑은 이미 다시 읽는 중이고, 탭이 닫혀 있어도 낡음 표시가 남는다.
 * 무효화 전에 진행 중인 매핑 조회를 끊는다 — 아직 값이 없는 첫 조회는 무효화만으로는 다시 떠나지 않아 옛 연결의 답이 새 값으로 남는다.
 */
export function useBinding(datasetId: number) {
  const queryClient = useQueryClient();
  const queryKey = bindingKey(datasetId);
  return useQuery({
    queryKey,
    queryFn: async () => {
      const { data } = await mappingApi.getBinding(datasetId);
      const previous = queryClient.getQueryData<typeof data>(queryKey);
      if (previous && previous.ontologyId !== data.ontologyId) {
        await queryClient.cancelQueries({ queryKey: mappingKey(datasetId) });
        void queryClient.invalidateQueries({ queryKey: mappingKey(datasetId) });
      }
      return data;
    },
    enabled: !!datasetId,
  });
}

/**
 * 온톨로지 연결. 성공 시 바인딩 쿼리를 무효화해 탭이 매핑 편집 상태로 전이한다.
 * WD-184: 다른 모델로 다시 연결하면 백엔드가 이전 모델 기준 매핑을 지운다(mappingRemoved). 그때는 캐시된 옛 매핑이
 * 새 모델 아래에 남아 보이지 않게 매핑 쿼리와, 지식 모델 화면의 사용처 쿼리도 함께 무효화한다.
 * WD-1770: AI 검수 목록도 무효화한다 — 미연결 데이터셋의 항목은 「온톨로지를 연결하세요」 사유로 승인이 잠겨 있어, 안내대로 연결하고
 * 바로 돌아왔을 때 캐시된 옛 사유가 승인을 계속 막지 않게 한다.
 * 결과(BindOntologyResponse)를 돌려주어 호출부가 삭제 안내를 띄울 수 있게 한다. 테스트 목처럼 본문이 없으면 null.
 */
export function useBindOntology(datasetId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (ontologyId: number) => mappingApi.bindOntology(datasetId, ontologyId).then((r) => r.data ?? null),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: bindingKey(datasetId) });
      queryClient.invalidateQueries({ queryKey: [REVIEW_ITEMS_QUERY_KEY] });
      if (data?.mappingRemoved) {
        queryClient.invalidateQueries({ queryKey: mappingKey(datasetId) });
        queryClient.invalidateQueries({ queryKey: [MAPPING_USAGE_QUERY_PREFIX] });
      }
    },
  });
}

/**
 * 저장·활성화 응답을 매핑 캐시에 넣는다.
 * 요청 전에 떠난 매핑 조회가 늦게 도착하면 옛 값이 응답을 덮어 거짓 충돌 배너가 뜨므로, 진행 중인 조회를 먼저 끊는다(WD-1792 리뷰 후속).
 * WD-1845: 요청하는 사이 끝난 조회가 요청 직전(before)과도 응답과도 다른 값을 가져왔다면 어느 쪽이 최신인지 알 수 없으므로,
 * 응답을 넣지 않고 다시 읽는다. 캐시는 구조 공유로 내용이 같으면 같은 객체라 before 는 참조로 견준다.
 * 다시 읽기는 기다린다 — 기다리지 않으면 화면이 저장을 마친 것으로 보고 아직 확인 안 된 값을 초안으로 받아 깜빡인다.
 */
async function applyMappingResponse(
  queryClient: QueryClient,
  datasetId: number,
  data: MappingResponse,
  before: MappingResponse | null | undefined,
) {
  const queryKey = mappingKey(datasetId);
  const wasFetching = queryClient.isFetching({ queryKey }) > 0;
  await queryClient.cancelQueries({ queryKey });
  const current = queryClient.getQueryData<MappingResponse | null>(queryKey);
  if (current !== before && JSON.stringify(current) !== JSON.stringify(data)) {
    await queryClient.invalidateQueries({ queryKey });
    // 다시 읽기까지 실패하면 화면에는 요청 결과가 아닐 수 있는 값이 남는다 — 성공 알림만 보고 안심하지 않게 알린다.
    if (queryClient.getQueryState(queryKey)?.status === 'error') {
      toast.warning('최신 매핑을 다시 불러오지 못했습니다. 화면의 매핑이 최신이 아닐 수 있으니 새로고침해 확인하세요.');
    }
    return;
  }
  queryClient.setQueryData(queryKey, data);
  // 끊은 조회가 이 요청보다 새 값(그사이 밖에서 바뀐 매핑)을 가져오던 것일 수도 있다 — 버리기만 하지 않고 다시 읽는다.
  if (wasFetching) void queryClient.invalidateQueries({ queryKey });
}

/** 초안 저장. 응답을 캐시에 직접 반영해 재조회 없이 상태 배지를 갱신한다. */
export function useSaveMapping(datasetId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (spec: MappingSpec) => mappingApi.saveMapping(datasetId, spec).then((r) => r.data),
    // 요청 직전의 매핑 캐시 값 — 응답이 왔을 때 그사이 캐시가 바뀌었는지 견준다(WD-1845).
    onMutate: () => queryClient.getQueryData<MappingResponse | null>(mappingKey(datasetId)),
    onSuccess: async (data, _spec, before) => {
      // WD-129: 지식 모델 삭제 확인 창의 매핑 사용처가 이 저장으로 바뀐다(요소를 넣거나 뺌). "매핑에서 먼저 빼 주세요" 안내를
      // 따라 뺀 뒤 편집기로 돌아왔을 때 낡은 "사용 중" 이 확인 버튼을 계속 막지 않게 모든 온톨로지의 사용처를 무효화한다
      // (바인딩된 온톨로지 id 를 여기서는 모른다).
      queryClient.invalidateQueries({ queryKey: [MAPPING_USAGE_QUERY_PREFIX] });
      // 매핑 다시 읽기가 늦어도 위 사용처 무효화는 밀리지 않게 마지막에 기다린다(WD-1845).
      await applyMappingResponse(queryClient, datasetId, data, before);
    },
  });
}

/** 활성화. 저장된 spec을 서버가 재검증하므로 실패(400)가 여기서 처음 드러날 수 있다. */
export function useActivateMapping(datasetId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => mappingApi.activateMapping(datasetId).then((r) => r.data),
    onMutate: () => queryClient.getQueryData<MappingResponse | null>(mappingKey(datasetId)),
    onSuccess: (data, _variables, before) => applyMappingResponse(queryClient, datasetId, data, before),
  });
}
