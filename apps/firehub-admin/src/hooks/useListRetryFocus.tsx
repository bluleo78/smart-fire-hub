// 출처: apps/firehub-web/src/hooks/useListRetryFocus.tsx 에서 포팅(WD-1351).
// WD-1351 수정: AccountListPage·AuditLogPage 가 keepPreviousData 를 쓰므로 isPlaceholderData 는 pending 판단에만 쓴다(흐림·inert 는 두지 않는다).
// 또 0건을 받아 둔 채 실패해도 오류 행을 보이도록 hasRows 를 받는다.
import { AlertTriangle } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';

import { Button } from '@/components/ui/button';
import { InlineBanner } from '@/components/ui/inline-banner';
import { ARIA_DISABLED_CLASS } from '@/lib/ariaDisabled';
import { isFocusLost } from '@/lib/focus-lost';
import { isForbidden } from '@/lib/http-errors';
import { cn } from '@/lib/utils';

/** 「결과 대기」 표시를 세운 뒤 조회 시작을 기다리는 시간(ms) — React Query 는 다음 틱 안에 isFetching 을 알리므로 넉넉히 잡는다 (WD-1393) */
const REFOCUS_FETCH_GRACE_MS = 250;

/** 초점 복귀 대상 표의 키보드 초점 윤곽 클래스 — 안쪽(-offset)으로 그려 스크롤 컨테이너에 잘리지 않게 한다 */
export const TABLE_FOCUS_RETURN_CLASS =
  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring';

/**
 * 목록 「다시 시도」 버튼의 키보드 초점 관리 훅 (웹 WD-957·WD-987 포팅).
 *
 * 보일 행이 없는 채 실패한 목록에서 「다시 시도」를 누르면 쿼리가 pending 으로 돌아가 실패 행(과 버튼)이 사라져
 * 초점이 body 로 떨어진다(WCAG 2.4.3). 누르는 즉시 표로 초점을 옮겨 두고, 재조회가 끝나 다시 실패하면 버튼으로 되돌린다.
 * 누르지 않아도 저절로 다시 불러올 때 초점을 가진 버튼이 사라지면 같은 방식으로 표로 옮긴다.
 *
 * 사용: `<Table {...tableProps}>` 와 `<TableErrorRow action={retryAction} />` 만 달면 된다.
 */
export function useListRetryFocus({
  isPending: isPendingProp,
  isPlaceholderData = false,
  isError,
  isFetching,
  isPaused = false,
  error,
  errorUpdatedAt,
  refetch,
  tableClassName,
  hasRows,
}: {
  /** 쿼리가 pending(데이터 없이 조회 중) 인지 */
  isPending: boolean;
  /**
   * 쪽 이동 중 이전 쪽 행을 placeholder(keepPreviousData)로 유지하는 목록용. 기본 false.
   * 켜면 placeholder 를 진짜 data 가 아니므로 pending 으로 보고(아니면 다시 시도 뒤 재실패 때 초점이 버튼으로 못 돌아온다),
   * pending 판단에만 쓴다 — 표를 흐리게 하거나 inert 로 막지 않는다.
   */
  isPlaceholderData?: boolean;
  /** 쿼리가 실패 상태인지 */
  isError: boolean;
  /** 재조회 중인지 — 버튼 중복 클릭 방지에 쓴다 */
  isFetching: boolean;
  /** 네트워크 오프라인 등으로 조회가 멈춰 있는지 (WD-1393) — 멈춘 동안은 재시도를 받지 않고 낡은 목록 배너도 띄우지 않는다 */
  isPaused?: boolean;
  /** 현재 쿼리 오류 — 403 판단과, 재조회가 다시 실패했을 때 effect 를 다시 돌리는 의존값 */
  error: unknown;
  /** 쿼리의 errorUpdatedAt (선택) — 같은 오류가 연달아 나도 재조회가 다시 실패했음을 결과 판단 effect 가 알아채게 하는 의존값 (WD-1393) */
  errorUpdatedAt?: number;
  /** 재조회 함수 */
  refetch: () => unknown;
  /** 표에 더할 className — 포커스 링 className 과 cn() 으로 합친다 */
  tableClassName?: string;
  /**
   * 받아 둔 행이 있는지 — 있으면 재조회만 실패해도 목록을 유지하므로 버튼을 두지 않는다.
   * data 유무로 정하지 않는 이유: 0건(빈 content)을 받아 둔 채 재조회가 실패하면 data 는 있어도 보일 행이 없어 오류 행(다시 시도)을 보여야 한다.
   */
  hasRows: boolean;
}) {
  // placeholder(이전 쪽 행)는 진짜 data 가 아니므로 pending 으로 본다
  const isPending = isPendingProp || isPlaceholderData;
  // 보일 행이 없는 실패일 때만 버튼을 둔다(행이 있으면 재조회만 실패해도 목록을 유지). 403 은 다시 해도 같으므로 두지 않는다
  const showRetry = isError && !hasRows && !isForbidden(error);
  // 행이 보이는 채 재조회가 실패한 「낡은 목록」 — 오류 행 대신 표 위 배너로 알린다 (WD-1393).
  // 403 도 배너는 남긴다(staleForbidden) — 지우면 낡은 행이 최신처럼 보인다. 다시 해도 같으므로 「다시 시도」 버튼만 뺀다.
  // 오프라인으로 멈춘(isPaused) 동안에도 배너는 남긴다 — 행이 보이는 화면엔 다른 오프라인 안내가 없어
  // 배너가 사라지면 낡은 행이 최신처럼 보이기 때문이다(멈춘 동안 버튼은 retryBlocked 로 aria-disabled).
  // !isPlaceholderData 는 방어용 가드다 — React Query v5 는 오류가 나면 placeholder 를 버려 data 가 undefined 가 되므로 실제로는 거의 닿지 않는다.
  const staleError = isError && hasRows && !isPlaceholderData;
  // 낡은 목록인데 재조회가 403 — 권한 안내 배너로 남기고 「다시 시도」는 두지 않는다
  const staleForbidden = staleError && isForbidden(error);
  const tableRef = useRef<HTMLTableElement>(null);
  const retryButtonRef = useRef<HTMLButtonElement | null>(null);
  // 재조회 결과를 기다리는 중인지 표시 — 끝나서 다시 실패하면 버튼으로 초점을 되돌린다
  const refocusRetryRef = useRef(false);
  // 표시를 세운 뒤 실제로 조회가 시작됐는지 — 시작되지 않으면(신선한 캐시로 바로 그려짐·비활성 쿼리) 표시가 풀리지 않고 남아,
  // 한참 뒤 무관한 실패가 초점을 재시도 버튼으로 끌어가므로 잠깐 안에 조회가 보이지 않으면 표시를 거둔다 (WD-1393)
  const refocusFetchSeenRef = useRef(false);
  const refocusTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // 커밋된 「조회가 시작됨」(조회 중 또는 오프라인으로 멈춤)의 최신값 — 표시를 세우는 순간 이미 시작돼 있었는지 알기 위해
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

  // 표로 초점을 옮긴다 (누를 때·초점 가진 버튼이 사라질 때 공통)
  const focusTable = useCallback(() => {
    const table = tableRef.current;
    if (!table) return;
    table.tabIndex = -1;
    // 스크롤 위치가 튀지 않게 포커스만 옮긴다
    table.focus({ preventScroll: true });
  }, []);

  // 같은 틱에 들어오는 연속 클릭 차단용 — React Query 가 isFetching 을 알리기 전에는 isFetching 가드가 못 막는다.
  // 마이크로태스크에서 풀어, 쿼리가 비활성이어도 다음 클릭을 영구히 막지 않는다.
  const pressedRef = useRef(false);
  // 재시도를 받지 않는 상태 — 진행 중인 재조회·멈춘(오프라인) 조회. 버튼 잠금 표시와 클릭 가드가 같은 조건을 쓴다
  const retryBlocked = isFetching || isPaused;

  const retryList = () => {
    // 진행 중인 재조회·멈춘 조회·같은 틱의 연속 입력만 막는다 (disabled 대신 클릭 가드 — 초점이 body 로 떨어지지 않게)
    if (retryBlocked || pressedRef.current) return;
    pressedRef.current = true;
    queueMicrotask(() => {
      pressedRef.current = false;
    });
    // 재조회 결과를 기다린다는 표시 — 다시 실패하면 버튼으로 되돌린다
    armRefocus();
    // 오류 행(showRetry)은 재조회 중 버튼이 사라질 수 있어 표로 초점을 옮겨 둔다.
    // 배너 버튼(낡은 목록)은 재조회 중에도 남으므로 초점을 그대로 둔다 — 다시 실패해도 배너·버튼·초점이 그대로여야 한다.
    if (showRetry) focusTable();
    refetch();
  };

  // 제거되는 버튼이 초점을 가졌는지 확인해 표로 옮긴다 (재시도 버튼·배너 버튼 공통).
  // effect 는 버튼이 DOM 에서 빠진 뒤(초점이 이미 body)에 돌아 누가 초점을 가졌는지 모르므로, 노드를 떼기 직전의 ref 정리 함수에서 확인한다.
  // StrictMode 는 ref 를 한 번 떼었다 다시 붙이므로(노드는 그대로) 커밋 뒤(마이크로태스크) 노드가 실제로 빠졌고 초점이 잃어졌을 때만 옮긴다.
  const focusAfterActionRemoval = useCallback((node: HTMLButtonElement, restoreFocus: () => void) => {
    if (document.activeElement !== node) return;
    queueMicrotask(() => {
      if (!node.isConnected && isFocusLost() && tableRef.current?.isConnected) restoreFocus();
    });
  }, []);

  // 버튼 콜백 ref — 저절로 다시 불러와 실패 행이 사라질 때 버튼이 초점을 가졌으면 표로 옮긴다.
  // effect 는 버튼이 DOM 에서 빠진 뒤(초점이 이미 body)에 돌아 누가 초점을 가졌는지 모르므로, 노드를 떼기 직전의 ref 정리 함수에서 확인한다.
  // StrictMode 는 ref 를 한 번 떼었다 다시 붙이므로(노드는 그대로) 커밋 뒤(마이크로태스크) 노드가 실제로 빠졌고 초점이 잃어졌을 때만 옮긴다.
  // - 새 버튼으로 바뀌었으면(다시 마운트) 새 버튼에 초점을 준다.
  // - 재조회가 시작돼 사라졌으면 표로 옮기고 결과를 기다린다는 표시를 세운다(다시 실패하면 버튼으로).
  // - 재조회 없이 사라졌으면(데이터를 직접 채움·403) 표로만 옮긴다 — 표시를 세우면 이후 무관한 실패가 초점을 끌어간다.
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
  // 다시 실패하면 배너·버튼이 그대로 남고, 눌러도 표로 초점을 옮기지 않으므로(retryList) 초점도 그대로다 (WD-1393)
  const staleRetryRef = useCallback(
    (node: HTMLButtonElement | null) => {
      if (!node) return;
      return () => focusAfterActionRemoval(node, focusTable);
    },
    [focusAfterActionRemoval, focusTable],
  );

  // tabindex 는 blur 가 아니라, 초점이 떠난 표를 마우스로 누를 때 뗀다 — blur 에 떼면 다른 창에서 돌아올 자리가 없어지고,
  // 늘 두면 표 빈 곳 클릭이 초점을 가져간다. 포털(삭제 대화상자 등) 안 클릭은 합성 이벤트로 버블링되므로 실제 DOM 상 표 안만 처리한다.
  const releaseTableFocusTarget = (e: React.MouseEvent<HTMLTableElement>) => {
    if (!e.currentTarget.contains(e.target as Node)) return;
    if (document.activeElement !== e.currentTarget) e.currentTarget.removeAttribute('tabindex');
  };

  useEffect(() => {
    // 재조회 중·멈춘(오프라인) 동안에는 기다린다
    if (isPending || isFetching || isPaused) return;
    // 끝난 첫 시점에 한 번만 판단한다(이후의 무관한 실패가 초점을 옮기지 않게 표시를 먼저 끈다).
    // 표시는 버튼이 없어도(성공·행 있는 실패) 늘 거둔다 — 남아 있으면 나중의 무관한 실패가 초점을 끌어간다 (WD-1393)
    if (!refocusRetryRef.current) return;
    refocusRetryRef.current = false;
    // 사용자가 그 사이 옮긴 초점은 빼앗지 않는다 — 표에 그대로 있을 때만 버튼으로 돌린다
    if (showRetry && document.activeElement === tableRef.current) retryButtonRef.current?.focus();
  }, [isPending, isFetching, isPaused, showRetry, error, errorUpdatedAt]);

  // 표에 펼쳐 달 props — 초점 대상 ref, tabindex 해제 핸들러, 키보드 초점 링
  const tableProps = {
    ref: tableRef,
    onMouseDown: releaseTableFocusTarget,
    className: cn(TABLE_FOCUS_RETURN_CLASS, tableClassName),
  };

  // TableErrorRow 의 action 에 넘길 「다시 시도」 버튼 (버튼이 없어야 할 때는 undefined)
  const retryAction = showRetry ? (
    <Button
      ref={retryButtonCallbackRef}
      size="sm"
      variant="outline"
      className={cn('mt-3', ARIA_DISABLED_CLASS)}
      // disabled 는 초점을 body 로 떨어뜨리므로 aria-disabled + ARIA_DISABLED_CLASS 로 클릭만 막는다 (WD-1393)
      aria-disabled={retryBlocked || undefined}
      onClick={retryList}
    >
      다시 시도
    </Button>
  ) : undefined;

  // 표 위에 둘 「낡은 목록」 배너 (조건이 아니면 null). 버튼은 오류 행의 「다시 시도」와 같은 가드로 클릭만 막는다 (WD-1393)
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

  return { showRetry, tableProps, retryAction, staleBanner };
}
