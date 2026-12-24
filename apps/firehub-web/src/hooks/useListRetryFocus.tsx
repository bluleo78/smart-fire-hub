import { AlertTriangle } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import { Button } from '../components/ui/button';
import { InlineBanner } from '../components/ui/inline-banner';
import { isForbiddenError } from '../lib/api-error';
import { ARIA_DISABLED_CLASS } from '../lib/ariaDisabled';
import { isFocusDropped, isFocusLost } from '../lib/focus-lost';
import { cn } from '../lib/utils';

/** 「결과 대기」 표시를 세운 뒤 조회 시작을 기다리는 시간(ms) — React Query 는 다음 틱 안에 isFetching 을 알리므로 넉넉히 잡는다 */
const REFOCUS_FETCH_GRACE_MS = 250;

/**
 * 초점 복귀 대상 표의 키보드 초점 윤곽 클래스 — 안쪽(-offset)으로 그려 스크롤 컨테이너(overflow)에 잘리지 않게 한다.
 * 훅의 tableProps 와 검수 인박스 표(ReviewInboxPage)가 같은 값을 공유한다(WD-1020).
 */
export const TABLE_FOCUS_RETURN_CLASS =
  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring';

/**
 * 받아 둔 목록 데이터에 보이는 행이 있는지 — 배열이면 길이, 쪽 응답({ content })이면 content 길이로 본다.
 * 그 밖의 모양은 값이 있으면 행이 있다고 본다(기존 Boolean(data) 와 같음) (WD-1393).
 * 목록 화면의 오류 행 가리개도 이 함수로 판단해 훅 showRetry 와 같은 기준을 쓴다(WD-1422).
 */
export function hasVisibleRows(data: unknown): boolean {
  if (Array.isArray(data)) return data.length > 0;
  if (data && typeof data === 'object' && Array.isArray((data as { content?: unknown }).content)) {
    return (data as { content: unknown[] }).content.length > 0;
  }
  return Boolean(data);
}

/**
 * 목록 「다시 시도」 버튼의 키보드 초점 관리 훅 (WD-957, WD-987 에서 공용화).
 *
 * 데이터 없이 실패한 목록에서 「다시 시도」를 누르면 쿼리가 pending 으로 돌아가 실패 행(과 버튼)이 사라져
 * 초점이 body 로 떨어진다(WCAG 2.4.3). 누르는 즉시 표로 초점을 옮겨 두고, 재조회가 끝나 다시 실패하면 버튼으로 되돌린다.
 * 누르지 않아도 저절로 다시 불러올 때(다시 연결 refetch·캐시 무효화(invalidateQueries)·다시 마운트) 초점을 가진 버튼이 사라지면 같은 방식으로 표로 옮긴다.
 * 창 포커스 refetch 는 `src/lib/query-client.ts` 의 `refetchOnWindowFocus: false` 라 지금은 일어나지 않고, 그 옵션을 켰을 때만 해당한다 (WD-1005).
 *
 * 사용: `<Table {...tableProps}>`(쪽 이동 placeholder 목록은 `<tbody {...bodyProps}>` 도) 와 `<TableErrorRow action={retryAction} />` 만 달면 된다.
 * 다른 표 동작 버튼(행 삭제 등)이 사라질 때도 초점을 지키려면 그 버튼에 `tableActionRef`를 단다 — 버튼이 사라지며 초점이 body 로 떨어지면 표로 옮겨 준다.
 * 오류 행과 빈 행에 따로 그려지는 같은 동작 버튼(예: 필터 초기화 — 표마다 하나)에는 `recurringActionRef`를 단다 — 위와 같이 표로 옮긴 뒤,
 * 그 조회 안에 같은 버튼이 다른 행에 다시 그려지면 초점을 그 버튼으로 넘긴다.
 * 버튼을 거치지 않고 화면이 직접 재조회를 일으킬 때(예: 필터 초기화)는 재조회 직전에 `focusTableForRefetch()`를 호출한다 —
 * 표로 초점을 옮겨 두고, 그 조회가 다시 실패해 「다시 시도」가 나타나면 버튼으로 되돌린다.
 * 「다시 시도」 버튼은 disabled 가 아니라 aria-disabled + ARIA_DISABLED_CLASS 로 클릭만 막는다(disabled 는 초점을 body 로 떨어뜨림).
 * 버튼 노출 여부(showRetry)·표 ref/mousedown/포커스 링 className·버튼 JSX 는 모두 이 훅이 만든다.
 * 표에 className 을 더 달려면 `<Table className=…>` 대신 `tableClassName` 으로 넘긴다 — 펼친 props 와 따로 주면 뒤에 쓴 쪽이 덮는다.
 */
export function useListRetryFocus({
  isPending: isPendingProp,
  isPlaceholderData = false,
  isError,
  isFetching,
  isPaused = false,
  data,
  hasCachedData = Boolean(data),
  error,
  errorUpdatedAt,
  refetch,
  tableClassName,
  infinite,
}: {
  /** 쿼리가 pending(데이터 없이 조회 중) 인지 */
  isPending: boolean;
  /**
   * 쪽 이동 중 이전 쪽 행을 placeholder 로 유지하는 목록용 (WD-982). 기본 false.
   * 켜면 placeholder 를 진짜 data 가 아니므로 pending 으로 보고(아니면 다시 시도 뒤 재실패 때 초점이 버튼으로 못 돌아온다),
   * 표를 흐리게·누를 수 없게 하며(tableProps) 이전 행을 키보드로도 열 수 없게 한다(bodyProps → tbody inert).
   */
  isPlaceholderData?: boolean;
  /** 쿼리가 실패 상태인지 */
  isError: boolean;
  /** 재조회 중인지 — 버튼 중복 클릭 방지에 쓴다 */
  isFetching: boolean;
  /** 네트워크 오프라인 등으로 조회가 멈춰 있는지 */
  isPaused?: boolean;
  /** 받아 둔 목록 데이터 — 보이는 행이 있으면 재조회 실패여도 목록을 유지하므로 버튼을 두지 않는다(빈 목록은 행이 없어 버튼을 준다, WD-1422) */
  data: unknown;
  /** 오류 행에서 캐시 데이터를 숨겨도 실제 조회 응답이 남아 있는지 */
  hasCachedData?: boolean;
  /** 현재 쿼리 오류 — 403 판단과, 재조회가 다시 실패했을 때 effect 를 다시 돌리는 의존값 */
  error: unknown;
  /**
   * 쿼리의 errorUpdatedAt (선택) — 같은 오류가 연달아 나도 재조회가 다시 실패했음을 결과 판단 effect 가 알아채게 하는 의존값.
   * 넘기지 않으면 기존 동작과 같다 (WD-1393).
   */
  errorUpdatedAt?: number;
  /** 재조회 함수 */
  refetch: () => unknown;
  /** 표에 더할 className — 포커스 링 className 과 cn() 으로 합친다 */
  tableClassName?: string;
  /**
   * 무한 조회 모드용 인자 (선택, WD-1712). 주면 무한 조회 모드 —
   * 앞 페이지 전체 재조회가 실패했던 사실을 훅이 기억해, 「더 보기」가 성공해도 전체 재조회가 성공할 때까지 낡은 목록 배너를 남긴다.
   * 안 주면(undefined) 일반 목록으로, 배너는 지금 쿼리 오류(isError)만으로 정한다.
   * 하나만 빠져 조용히 틀리는 일을 막으려 네 값을 모두 필수로 묶었다.
   */
  infinite?: {
    /** 불러온 페이지 수(data.pages.length) — 늘었으면 「더 보기」 성공, 아니면 전체 재조회 성공으로 가른다 */
    pageCount: number;
    /** 쿼리의 dataUpdatedAt — 성공한 조회가 끝났음을 알리는 값 */
    dataUpdatedAt: number;
    /** 쿼리를 가르는 값 — 바뀌면 다른 쿼리(예: 탭 필터)라 이전 쿼리의 실패 기억을 버린다 */
    resetKey: string;
    /** 지금 오류가 「더 보기」 조회의 것인지 — 그 오류는 앞 페이지 목록이 낡았다는 뜻이 아니므로 배너 기억에 넣지 않는다 */
    isFetchNextPageError: boolean;
  };
}) {
  // placeholder(이전 쪽 행)는 진짜 data 가 아니므로 pending 으로 본다
  const isPending = isPendingProp || isPlaceholderData;
  // 보이는 행이 없는 실패일 때만 버튼을 둔다 — 캐시된 빈 목록([]·content 가 빈 쪽 응답) 위 재조회 실패도 오류 행과 「다시 시도」를 보이게,
  // admin 과 같은 보이는 행 기준(!hasVisibleRows) 으로 판단한다 (WD-1422). 403 은 다시 해도 같으므로 두지 않는다 (WD-137 선례)
  const showRetry = isError && !hasVisibleRows(data) && !isForbiddenError(error);
  // 행이 보이는 채 재조회가 실패한 「낡은 목록」 — 오류 행 대신 표 위 배너로 알린다 (WD-1393).
  // 403 도 배너는 남긴다(staleForbidden) — 지우면 낡은 행이 최신처럼 보인다. 다시 해도 같으므로 「다시 시도」 버튼만 뺀다.
  // 오프라인으로 멈춘(isPaused) 동안에도 배너는 남긴다 — 행이 보이는 화면엔 다른 오프라인 안내가 없어
  // 배너가 사라지면 낡은 행이 최신처럼 보이기 때문이다(멈춘 동안 버튼은 retryBlocked 로 aria-disabled).
  // !isPlaceholderData 는 방어용 가드다 — React Query v5 는 오류가 나면 placeholder 를 버려 data 가 undefined 가 되므로 실제로는 거의 닿지 않는다.
  // 빈 목록([]·content 가 빈 쪽 응답)은 보이는 행이 없어 「보이는 내용이 낡았다」가 맞지 않으므로 배너를 띄우지 않는다.
  //
  // 무한 조회 모드(WD-1712): 「더 보기」가 성공하면 isError 가 false 로 돌아와 앞 페이지가 아직 낡았는데도 배너가 사라진다.
  // 그래서 「마지막 전체 조회의 오류」를 기억(latch)해 두고, 전체 재조회가 성공해야 지운다.
  // 조회의 끝과 종류는 렌더에서 본 isFetching 전이가 아니라 정확한 값으로 가른다 —
  // TanStack Query 는 알림을 묶어 보내 「조회 중」 렌더가 빠질 수 있기 때문이다.
  //  - 성공한 조회가 끝났는가: dataUpdatedAt 의 변화
  //  - 그것이 「더 보기」인가: 불러온 페이지 수(pageCount)가 늘었는가 (RQ 의 refetch 는 있던 페이지를 모두 다시 받으므로 전체 재조회는 같거나 적다)
  //  - 실패한 조회가 끝났는가: errorUpdatedAt 의 변화
  //  - 다른 쿼리(탭 전환)인가: resetKey 의 변화 — 이전 쿼리의 실패를 새 쿼리의 배너로 넘기지 않는다
  // effect 가 아니라 렌더 중 상태 조정(이전 값과 비교해 바뀔 때만 setState)으로 한다 — effect 면 성공 직후 한 렌더 동안 배너가 깜빡인다.
  // 지금 쿼리가 알리는 「전체 조회」 오류 — 「더 보기」 오류는 제외
  const currentFullError = infinite && isError && !infinite.isFetchNextPageError ? error : null;
  // 기억의 한 시점 — 쿼리·불러온 페이지 수·마지막 성공/실패 시각과, 기억된 전체 조회 오류
  const snapshot = (latchedError: unknown) => ({
    key: infinite?.resetKey, // 기억이 속한 쿼리 — 바뀌면 새 쿼리
    pageCount: infinite?.pageCount, // 마지막으로 본 불러온 페이지 수
    dataAt: infinite?.dataUpdatedAt, // 마지막으로 본 성공 시각
    errorAt: errorUpdatedAt, // 마지막으로 본 실패 시각
    error: latchedError, // 기억된 전체 조회 오류
  });
  const [latch, setLatch] = useState(() => snapshot(currentFullError));
  // 이번 렌더에서 정한 기억 — 배너는 「지금 오류」가 아니라 이 값만 본다(WD-1711 리뷰 후속 1).
  // 「더 보기」 실패 뒤 무효화 재조회가 도는 동안 RQ 는 isError 를 true 로 둔 채 isFetchNextPageError 를 false 로 바꾸므로
  // (조회 방향이 forward 가 아니게 됨) 지금 오류로 판단하면 재조회가 실패하지 않았는데도 배너가 잠깐 뜬다.
  // 기억은 조회가 끝난 순간(errorUpdatedAt 변화)의 isFetchNextPageError 로만 정해지므로 그 틈이 없다.
  let latchedError = latch.error;
  if (infinite) {
    // 새 쿼리면 기준값을 지금 값으로 바꾸고(기억은 새 쿼리의 지금 전체 오류만) 같은 경로로 흘린다
    const prev = infinite.resetKey !== latch.key ? snapshot(currentFullError) : latch;
    const dataChanged = infinite.dataUpdatedAt !== prev.dataAt;
    const errorChanged = errorUpdatedAt !== prev.errorAt;
    let error = prev.error;
    // 성공한 조회가 끝남 — 페이지가 늘었으면 「더 보기」라 기억 유지, 아니면 전체 재조회 성공이라 지운다
    if (dataChanged && !(infinite.pageCount > (prev.pageCount ?? 0))) error = null;
    // 실패한 조회가 끝남 — 같은 렌더에 성공도 겹쳤다면 실패가 더 나중일 때만 반영한다.
    // 전체 조회의 실패면 기억하고, 「더 보기」 실패면 앞 기억을 그대로 둔다
    if (errorChanged && (!dataChanged || (errorUpdatedAt ?? 0) >= infinite.dataUpdatedAt)) {
      error = currentFullError ?? error;
    }
    latchedError = error;
    const next = snapshot(error);
    if (
      next.key !== latch.key || next.pageCount !== latch.pageCount || next.dataAt !== latch.dataAt
      || next.errorAt !== latch.errorAt || next.error !== latch.error
    ) {
      setLatch(next);
    }
  }
  // 배너에 쓰는 오류 — 일반 목록은 지금 오류(오류 값이 비어도 실패는 실패라 true), 무한 조회는 이번 렌더의 기억
  const staleSource = infinite ? latchedError : isError ? (error ?? true) : null;
  const staleError = staleSource != null && hasVisibleRows(data) && !isPlaceholderData;
  // 낡은 목록인데 재조회가 403 — 권한 안내 배너로 남기고 「다시 시도」는 두지 않는다
  const staleForbidden = staleError && isForbiddenError(staleSource);
  const tableRef = useRef<HTMLTableElement>(null);
  const retryButtonRef = useRef<HTMLButtonElement | null>(null);
  // 재조회 결과를 기다리는 중인지 표시 — 끝나서 다시 실패하면 버튼으로 초점을 되돌린다
  const refocusRetryRef = useRef(false);
  // 표시를 세운 뒤 실제로 조회가 시작됐는지 — 시작되지 않으면(신선한 캐시로 바로 그려짐·비활성 쿼리) 표시가 풀리지 않고 남아,
  // 한참 뒤 무관한 실패가 초점을 재시도 버튼으로 끌어가므로 잠깐 안에 조회가 보이지 않으면 표시를 거둔다
  const refocusFetchSeenRef = useRef(false);
  const refocusTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // 커밋된 「조회가 시작됨」(조회 중 또는 오프라인으로 멈춤)의 최신값 — 표시를 세우는 순간 이미 시작돼 있었는지 알기 위해.
  // 멈춘(paused) 조회도 시작된 조회로 본다 — 다시 연결되면 이어 가므로, 기다리는 시간이 지났다고 표시를 거두면
  // 재연결 뒤 다시 실패해도 초점이 재시도 버튼으로 돌아오지 못한다(WD-1349 리뷰 후속).
  const fetchStartedRef = useRef(isFetching || isPaused);
  useLayoutEffect(() => {
    fetchStartedRef.current = isFetching || isPaused;
    // 표시가 선 동안 조회 중·멈춤 상태가 한 번이라도 커밋되면 그 결과를 기다릴 가치가 있다
    if (fetchStartedRef.current && refocusRetryRef.current) refocusFetchSeenRef.current = true;
  }, [isFetching, isPaused]);
  useEffect(() => () => clearTimeout(refocusTimerRef.current), []);

  // 「결과 대기」 표시를 세운다 — 조회가 곧(REFOCUS_FETCH_GRACE_MS 안) 시작되지 않으면 스스로 거둔다
  const armRefocus = useCallback(() => {
    refocusRetryRef.current = true;
    refocusFetchSeenRef.current = fetchStartedRef.current;
    clearTimeout(refocusTimerRef.current);
    refocusTimerRef.current = setTimeout(() => {
      if (!refocusFetchSeenRef.current) refocusRetryRef.current = false;
    }, REFOCUS_FETCH_GRACE_MS);
  }, []);

  // 커밋된 isPending 의 최신값 — 버튼 ref 정리 뒤 마이크로태스크에서 「재조회가 시작돼 사라졌는지」를 가리는 데 쓴다
  const isPendingRef = useRef(isPending);
  useLayoutEffect(() => {
    isPendingRef.current = isPending;
  }, [isPending]);

  // 표로 초점을 옮긴다 (누를 때·초점 가진 버튼이 사라질 때 공통) — 내부용, 화면에는 focusTableForRefetch 만 내보낸다
  const focusTable = useCallback(() => {
    const table = tableRef.current;
    if (!table) return;
    table.tabIndex = -1;
    // 스크롤 위치가 튀지 않게 포커스만 옮긴다
    table.focus({ preventScroll: true });
  }, []);

  // 화면이 버튼 없이 직접 재조회를 일으킬 때 부르는 도우미 — 표로 초점을 옮기고 「결과 대기」 표시를 세운다.
  // 그 조회가 다시 실패해 showRetry 가 되면 아래 effect 가 재시도 버튼으로 초점을 돌린다. retryList 도 같은 경로를 쓴다.
  const focusTableForRefetch = useCallback(() => {
    armRefocus();
    focusTable();
  }, [armRefocus, focusTable]);

  // 같은 틱에 들어오는 연속 클릭 차단용 — React Query 가 isFetching 을 알리기 전에는 isFetching 가드가 못 막는다.
  // 마이크로태스크에서 풀어, (재조회 대기 표시와 달리) 쿼리가 비활성이어도 다음 클릭을 영구히 막지 않는다.
  const pressedRef = useRef(false);
  // 재시도를 받지 않는 상태 — 진행 중인 재조회·멈춘(오프라인) 조회. 버튼 잠금 표시와 클릭 가드가 같은 조건을 쓴다
  const retryBlocked = isFetching || isPaused;

  const retryList = () => {
    // 진행 중인 재조회·멈춘 조회·같은 틱의 연속 입력만 막는다. 재조회 대기 표시(refocusRetryRef)는 가드에 쓰지 않는다 —
    // 쿼리가 비활성이 되면 결과가 없어 표시가 안 풀리는데, 그것으로 막으면 재시도가 영구히 먹통이 된다.
    if (retryBlocked || pressedRef.current) return;
    pressedRef.current = true;
    queueMicrotask(() => {
      pressedRef.current = false;
    });
    if (hasCachedData) {
      // 캐시 오류는 버튼이 남으므로 초점은 그대로 두고 결과 대기 표시만 세운다
      armRefocus();
    } else {
      // 데이터 없는 오류는 pending 화면에서 버튼이 빠지므로 초점을 표에 둔다
      focusTableForRefetch();
    }
    refetch();
  };

  // 저절로 다시 불러와 실패 행이 사라질 때 제거되는 버튼이 초점을 가졌는지 확인한다.
  // effect 는 DOM 에서 버튼이 빠진 뒤(초점이 이미 body)에 돌아 누가 초점을 가졌는지 알 수 없으므로, 노드를 떼기 직전에 불리는
  // ref 정리 함수에서 초점을 확인해 둔다. 다만 개발 모드 StrictMode 는 붙인 ref 를 한 번 떼었다 다시 붙여(노드는 그대로)
  // 정리 함수만으로는 진짜 제거와 구별되지 않는다 — 커밋이 끝난 뒤(마이크로태스크) 노드가 실제로 빠졌고 초점이 body 로
  // 떨어졌을 때만 옮긴다. 표가 같이 사라진 경우(페이지 이동)는 옮길 곳이 없으니 건드리지 않는다.
  // 재시도 버튼과 표 동작 버튼(tableActionRef)이 이 공통 도우미를 쓴다.
  const focusAfterActionRemoval = useCallback((node: HTMLButtonElement, restoreFocus: () => void) => {
    if (document.activeElement !== node) return;
    queueMicrotask(() => {
      if (!node.isConnected && isFocusLost() && tableRef.current?.isConnected) restoreFocus();
    });
  }, []);

  // 표 동작 버튼(행 삭제 등)에 다는 ref — 버튼이 제거되며 초점을 잃으면 표로 옮겨 키보드 사용자가 길을 잃지 않게 한다
  const tableActionRef = useCallback((node: HTMLButtonElement | null) => {
    if (!node) return;
    return () => focusAfterActionRemoval(node, focusTable);
  }, [focusAfterActionRemoval, focusTable]);

  // 오류 행↔빈 행으로 옮겨 그려지는 동작 버튼의 「같은 버튼 복귀 대기」(WD-1349 리뷰 후속).
  // 초점 가진 버튼이 사라질 때 세우고(그동안 초점은 tableActionRef 처럼 표로), 조회가 끝날 때 아래 settle effect 가 거둔다.
  // 데이터 없는 재조회는 스켈레톤을 거쳐 새 버튼이 다음 커밋에야 붙으므로 커밋 하나로는 잇지 못한다.
  const recurringActionRefocusRef = useRef(false);
  const recurringActionRef = useCallback(
    (node: HTMLButtonElement | null) => {
      if (!node) return;
      if (recurringActionRefocusRef.current) {
        recurringActionRefocusRef.current = false;
        // 사용자가 그 사이 옮긴 초점은 빼앗지 않는다 — body 로 떨어졌거나(같은 커밋 교체) 표 자체에 있을 때만 옮긴다
        const active = document.activeElement;
        if (isFocusDropped(active) || active === tableRef.current) node.focus();
      }
      const releaseTableAction = tableActionRef(node);
      return () => {
        if (document.activeElement === node) recurringActionRefocusRef.current = true;
        releaseTableAction?.();
      };
    },
    [tableActionRef],
  );

  // 재시도만 새 버튼으로 초점을 되돌린다. 재조회가 시작됐으면 그 결과가 나올 때까지 기다린다.
  const retryButtonCallbackRef = useCallback(
    (node: HTMLButtonElement | null) => {
      retryButtonRef.current = node;
      if (!node) return;
      return () => {
        if (retryButtonRef.current === node) retryButtonRef.current = null;
        focusAfterActionRemoval(node, () => {
          const nextButton = retryButtonRef.current;
          if (nextButton?.isConnected) {
            nextButton.focus();
            return;
          }
          if (isPendingRef.current) armRefocus();
          focusTable();
        });
      };
    },
    [armRefocus, focusAfterActionRemoval, focusTable],
  );

  // 배너 「다시 시도」 버튼 ref — 재조회가 성공해 배너가 사라질 때 버튼이 초점을 가졌다면 표로 옮긴다(body 로 떨어지지 않게).
  // 다시 실패하면 배너·버튼이 그대로 남아 초점도 그대로다.
  const staleRetryRef = useCallback(
    (node: HTMLButtonElement | null) => {
      if (!node) return;
      return () => focusAfterActionRemoval(node, focusTable);
    },
    [focusAfterActionRemoval, focusTable],
  );

  // tabindex 는 blur 가 아니라, 포커스가 떠난 표를 마우스로 누를 때 뗀다 — blur 에 떼면 다른 창·대화상자에서 돌아올 자리가
  // 없어져 body 로 떨어지고, 늘 두면 표 빈 곳 클릭이 포커스를 가져간다.
  // 표 안 행의 삭제 대화상자 같은 포털 안 클릭은 합성 이벤트로 여기까지 버블링되므로, 실제 DOM 상 표 안에서 난 누름만 처리한다.
  const releaseTableFocusTarget = (e: React.MouseEvent<HTMLTableElement>) => {
    if (!e.currentTarget.contains(e.target as Node)) return;
    if (document.activeElement !== e.currentTarget) e.currentTarget.removeAttribute('tabindex');
  };

  useEffect(() => {
    // 재조회 중·멈춘(오프라인) 동안에는 기다린다
    if (isPending || isFetching || isPaused) return;
    // 끝났는데 같은 동작 버튼이 다시 붙지 않았으면(행이 왔거나 다른 오류) 복귀 대기를 거둔다 — 나중에 생긴 버튼이 초점을 끌지 않게.
    // ref 붙이기(레이아웃 단계)가 이 effect 보다 먼저라, 같은 커밋에 붙은 버튼은 이미 초점을 받은 뒤다.
    recurringActionRefocusRef.current = false;
    // 끝난 첫 시점에 한 번만 판단한다(이후의 무관한 실패가 포커스를 옮기지 않게 표시를 먼저 끈다)
    if (!refocusRetryRef.current) return;
    refocusRetryRef.current = false;
    // 사용자가 그 사이 옮긴 포커스는 빼앗지 않는다 — 표에 그대로 있을 때만 버튼으로 돌린다
    if (showRetry && document.activeElement === tableRef.current) retryButtonRef.current?.focus();
  }, [isPending, isFetching, isPaused, showRetry, error, errorUpdatedAt]);

  // 표에 펼쳐 달 props — 초점 대상 ref, tabindex 해제 핸들러, 키보드 초점 링
  const tableProps = {
    ref: tableRef,
    onMouseDown: releaseTableFocusTarget,
    className: cn(
      TABLE_FOCUS_RETURN_CLASS,
      isPlaceholderData && 'pointer-events-none opacity-60',
      tableClassName,
    ),
    'aria-busy': isPlaceholderData || undefined,
  };

  // tbody 에 펼쳐 달 props — 이동 중 낡은 행을 키보드(Tab·Enter)로도 열 수 없게 한다. 포커스는 nav 버튼에 있어 빠지지 않는다.
  const bodyProps = { inert: isPlaceholderData };

  // TableErrorRow 의 action 에 넘길 「다시 시도」 버튼 (버튼이 없어야 할 때는 undefined)
  const retryAction = showRetry ? (
    <Button
      ref={retryButtonCallbackRef}
      size="sm"
      variant="outline"
      className={cn('mt-3', ARIA_DISABLED_CLASS)}
      // disabled 는 초점을 body 로 떨어뜨리므로 모든 호출처에서 aria-disabled + ARIA_DISABLED_CLASS 로 클릭만 막는다.
      // 캐시가 남은 오류의 자동 재조회에서도 이미 버튼에 있는 초점이 보존된다.
      aria-disabled={retryBlocked || undefined}
      onClick={retryList}
    >
      다시 시도
    </Button>
  ) : undefined;

  // 표 위에 둘 「낡은 목록」 배너 (조건이 아니면 null). 버튼은 오류 행의 「다시 시도」와 같은 가드로 클릭만 막는다.
  // 403 이면 버튼만 뺀다 — 버튼이 초점을 가진 채 사라져도 staleRetryRef 정리 함수가 초점을 표로 옮긴다(body 로 떨어지지 않게)
  const staleRetryButton = staleForbidden ? undefined : (
    <Button
      ref={staleRetryRef}
      size="sm"
      variant="outline"
      className={ARIA_DISABLED_CLASS}
      aria-disabled={retryBlocked || undefined}
      onClick={retryList}
    >
      다시 시도
    </Button>
  );
  const staleBanner = staleError ? (
    <InlineBanner
      variant="warning"
      icon={<AlertTriangle />}
      title={
        staleForbidden
          ? '목록을 새로 불러올 권한이 없습니다. 보이는 내용이 최신이 아닐 수 있습니다.'
          : '목록을 새로 불러오지 못했습니다. 보이는 내용이 최신이 아닐 수 있습니다.'
      }
      actions={staleRetryButton}
    />
  ) : null;

  return { staleError, showRetry, tableProps, bodyProps, retryAction, staleBanner, tableActionRef, recurringActionRef, focusTableForRefetch };
}
