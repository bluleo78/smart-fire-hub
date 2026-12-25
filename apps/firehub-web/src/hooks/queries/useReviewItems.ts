import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { type ReviewItemCursor, reviewItemsApi } from '../../api/reviewItems';
import type { PropertyDefinition, ReviewItemResponse, ReviewItemType } from '../../types/reviewItem';
import { type ListSyncOptions, shouldPauseListPolling } from './listSync';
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
 * 다만 403(권한 없음)은 다시 해도 같으므로 보이는 행이 있어도 멈춘다(형제 useAnalytics 목록과 같은 관례, WD-1604·WD-1717 리뷰 후속).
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
    // 멈춤 기준은 대시보드 목록과 같은 shouldPauseListPolling(보이는 행 없음 또는 403) — 무한 조회라 페이지를 펼쳐 넘긴다
    refetchInterval: (query) =>
      options?.pauseOnError && shouldPauseListPolling({ ...query.state, data: query.state.data?.pages.flat() })
        ? false
        : options?.refetchInterval,
  });
}

/**
 * 불러온 페이지들을 한 목록으로 펼치며 같은 id 는 처음 것만 남긴다(WD-1717 리뷰 후속).
 * 키셋 커서(WD-1721)로 이어 받아 보통은 겹치지 않는다. 그래도 응답이 겹쳐 오면 React key 가 겹치고
 * 같은 행이 두 줄 보이므로 방어용으로 남긴다.
 */
export function flattenUniquePending(pages: ReviewItemResponse[][] | undefined): ReviewItemResponse[] | undefined {
  if (!pages) return undefined;
  const seen = new Set<number>();
  const out: ReviewItemResponse[] = [];
  for (const row of pages.flat()) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    out.push(row);
  }
  return out;
}

/**
 * 주기 재조회 뒤 직전 목록에서 빠진 id 를 「처리됨(removed)」과 「아직 모름(uncertain)」으로 가른다(WD-1717 리뷰 후속).
 * 불러온 페이지 수만큼만 다시 받으므로 다음 페이지가 남아 있으면, 앞에 항목이 끼어든 만큼(더 이른 createdAt 으로 늦게 커밋된 행 등) 직전 목록의 꼬리가 아직 안 불러온
 * 다음 페이지로 밀렸을 수 있다 — 밀린 행의 정정값·근거 펼침을 지우면 처리되지 않은 항목의 입력을 잃는다.
 * - 밀릴 수 있는 것은 새 목록에 남은 마지막 직전 항목보다 뒤에 있던 id 뿐이고, 그 개수는 직전 목록 길이 안에
 *   새로 들어온 id 수(ins)를 넘지 않는다. 그중 경계에 가까운(뒤쪽) 것부터 uncertain 으로 둔다.
 * - uncertain 은 버리지 않고 다음 비교로 넘긴다. 다음 페이지를 더 불러왔거나(목록이 길어짐) 다음 페이지가 더 없는데도
 *   여전히 보이지 않으면 처리된 것으로 본다. 같은 길이의 재조회에서는 그대로 넘긴다 — 밀린 채 다음 페이지에 있을 수 있다.
 * 한계: 다음 페이지가 남은 채 새 항목이 계속 들어오면 uncertain 이 판정되지 않고 남아 그 행의 정정값이 이탈 확인 창을 띄울 수 있다 —
 * 입력을 잃는 쪽보다 한 번 더 묻는 쪽이 안전해서다.
 */
export function splitMissingPendingIds(
  prev: { ids: number[]; uncertain: number[] },
  nextIds: number[],
  hasNextPage: boolean,
): { removed: number[]; uncertain: number[] } {
  const nextSet = new Set(nextIds);
  const prevAll = [...prev.ids, ...prev.uncertain];
  const missing = prevAll.filter((id) => !nextSet.has(id));
  if (!hasNextPage || missing.length === 0) return { removed: missing, uncertain: [] };
  const prevSet = new Set(prevAll);
  const ins = nextIds.slice(0, prev.ids.length).filter((id) => !prevSet.has(id)).length;
  // 꼬리 = 직전 목록을 뒤에서부터 훑어 처음 남은 항목을 만나기 전까지 빠진 id(경계에 가까운 것이 앞)
  const tail: number[] = [];
  for (let i = prev.ids.length - 1; i >= 0 && !nextSet.has(prev.ids[i]); i--) tail.push(prev.ids[i]);
  const pushed = tail.slice(0, ins);
  // 다음 페이지를 더 불러온(목록이 길어진) 뒤에도 보이지 않는 uncertain 은 처리된 것이다
  const carried = nextIds.length > prev.ids.length ? [] : prev.uncertain.filter((id) => !nextSet.has(id));
  const uncertain = new Set([...carried, ...pushed]);
  return { removed: missing.filter((id) => !uncertain.has(id)), uncertain: [...uncertain] };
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
    mutationFn: ({ id, correctedValue, shownProperty }: { id: number; correctedValue?: string; shownProperty?: PropertyDefinition }) =>
      reviewItemsApi.approve(id, correctedValue, shownProperty).then((r) => r.data),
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
