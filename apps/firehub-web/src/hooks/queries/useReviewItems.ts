import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { type ReviewItemCursor, reviewItemsApi } from '../../api/reviewItems';
import type { ReviewItemType } from '../../types/reviewItem';
import { hasVisibleRows } from '../useListRetryFocus';
import type { ListSyncOptions } from './listSync';
import { ontologyGraphKey } from './useOntology';

/**
 * TanStack Query 키 — 범용 AI 검수 인박스 도메인.
 * 다른 세션이 먼저 처리해 409(#398)가 나는 경우, 페이지에서 이 키로 직접
 * invalidate하여 stale 행을 제거해야 하므로 외부로 노출한다.
 */
export const REVIEW_ITEMS_QUERY_KEY = 'reviewItems';
const QUERY_KEY = REVIEW_ITEMS_QUERY_KEY;

/** 페이지 크기 — useObjectList(오브젝트 브라우저)와 동일한 무한스크롤 관례(size=50). */
const PAGE_SIZE = 50;

/**
 * pending 목록 쿼리 키 — 훅과 화면(낡음 표시 되살리기)이 같은 키를 쓰게 한 곳에서 만든다.
 */
export function reviewItemsPendingKey(itemType?: ReviewItemType) {
  return [QUERY_KEY, 'pending', itemType ?? 'all'] as const;
}

/**
 * pending 검수 항목 무한스크롤 조회(#422) — pending 큐가 수백~수천 건으로 불어나도 한 번에
 * 전량을 불러오지 않는다. 백엔드가 opt-in size(생략 시 전체 반환)라 항상 명시적으로 넘긴다.
 * 다음 페이지는 직전 페이지 마지막 행의 (createdAt, id) 커서로 이어 받는다(WD-1721) — 페이지 번호(offset)는 그사이
 * 앞 항목이 처리되면 처리 안 된 항목이 빠진다. 재조회 때도 앞 페이지의 새 마지막 행에서 커서를 다시 만든다.
 * 다음 페이지 유무는 별도 응답 필드가 아니라 "받은 개수가 size와 같다"로 추론한다(#398 stale-page invalidate와
 * 동일하게 응답 스키마를 배열로 유지 — ai-agent MCP 클라이언트가 같은 엔드포인트를 배열로 소비한다).
 * options.refetchInterval 을 주면 그 주기마다 불러온 모든 페이지를 다시 받아 다른 세션의 처리·등록을 반영한다(WD-1717).
 * 넘기지 않으면 폴링하지 않는다.
 * options.pauseOnError 가 true 면 보여 줄 행 없이 실패한 동안(오류 행·「다시 시도」) 주기 재조회를 멈춘다 —
 * 같은 실패를 주기마다 되풀이해 오류 행이 깜빡이지 않게(형제 useRoles 와 같은 관례, WD-1717 리뷰).
 * 받아 둔 행이 보이는 채 재조회가 실패한 경우(낡은 목록 배너, WD-1711)에는 멈추지 않아 다음 주기에 스스로 회복한다.
 */
export function useReviewItemsPending(itemType?: ReviewItemType, options?: ListSyncOptions & { pauseOnError?: boolean }) {
  return useInfiniteQuery({
    queryKey: reviewItemsPendingKey(itemType),
    queryFn: ({ pageParam }) => reviewItemsApi.getPending(itemType, pageParam, PAGE_SIZE).then((r) => r.data),
    initialPageParam: undefined as ReviewItemCursor | undefined,
    getNextPageParam: (lastPage): ReviewItemCursor | undefined => {
      const last = lastPage.length === PAGE_SIZE ? lastPage[lastPage.length - 1] : undefined;
      // createdAt 타입이 nullable 이다 — 없으면 커서를 만들 수 없어 다음 페이지가 없는 것으로 본다
      return last?.createdAt != null ? { afterCreatedAt: last.createdAt, afterId: last.id } : undefined;
    },
    // 「보이는 행이 있는가」는 목록 오류 행 판단과 같은 hasVisibleRows 로 본다(형제 useRoles 와 같게) — 무한 조회라 페이지를 펼쳐 넘긴다
    refetchInterval: (query) =>
      options?.pauseOnError && query.state.status === 'error' && !hasVisibleRows(query.state.data?.pages.flat())
        ? false
        : options?.refetchInterval,
  });
}

export function useReviewItemEvidence(id: number, enabled: boolean) {
  return useQuery({
    queryKey: [QUERY_KEY, 'evidence', id],
    queryFn: () => reviewItemsApi.getEvidence(id).then((r) => r.data),
    enabled,
  });
}

export function useApproveReviewItem() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, correctedValue }: { id: number; correctedValue?: string }) =>
      reviewItemsApi.approve(id, correctedValue).then((r) => r.data),
    // 승인(적재·정정 적용)은 Neo4j 노드를 만든다 — 그래프 탐색 캐시(['ontology','graph',id])도 낡으므로 함께 무효화한다(WD-1691).
    // 거부는 그래프를 바꾸지 않아 아래 useRejectReviewItem 은 검수 목록만 무효화한다.
    // 그래프 무효화는 기다리지 않는다 — 그래프 조회가 살아 있으면 수 MB 를 다시 받는 동안 승인 버튼이 바쁨으로 남는다.
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ontologyGraphKey() });
      return queryClient.invalidateQueries({ queryKey: [QUERY_KEY] });
    },
  });
}

export function useRejectReviewItem() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: number) => reviewItemsApi.reject(id).then((r) => r.data),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [QUERY_KEY] }),
  });
}
