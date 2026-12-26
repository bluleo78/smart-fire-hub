import { useCallback, useEffect, useState } from 'react';

import { readListPosition, saveListPosition } from '@/lib/list-position';

interface UseLoadMoreLimitOptions {
  /** 처음 보여 줄 건수 (기본 20) */
  initial?: number;
  /** 「더 보기」 한 번에 늘릴 건수 (기본 20) */
  step?: number;
  /** 주면 화면에 보인 건수를 이 키로 기억하고, 같은 키로 다시 뜨면 그 건수로 시작한다(useListPositionKey) (WD-2060) */
  restoreKey?: string;
}

/** settle 에 넘기는 조회 상태 — react-query 결과의 같은 이름 필드(refetchPending 만 따로 — 재조회가 끝나지 않음(isFetching·오프라인 멈춤)) (WD-1019) */
export interface SettleStatus {
  isError: boolean;
  isSuccess: boolean;
  isPlaceholderData?: boolean;
  refetchPending: boolean;
  /** 조회 오류 — 실패 안내가 문구를 고를 수 있게 기억한다(되돌리면 조회의 오류는 사라진다) (WD-1878) */
  error: unknown;
}

/** 저장해 둔 건수 — 보인 건수와 성공한 건수. 저장한 것이 없으면 undefined (WD-2060) */
function readLimits(key: string | undefined): { shown: number; success: number } | undefined {
  const saved = key ? readListPosition(key) : undefined;
  if (saved?.limit === undefined) return undefined;
  return { shown: saved.limit, success: saved.successLimit ?? saved.limit };
}

/**
 * 「더 보기」로 limit 을 늘려 같은 목록을 다시 조회하는 화면의 공용 훅 (WD-956).
 *
 * limit 이 키에 들어가는 조회는 「더 보기」가 실패하면 새 키에 데이터가 없어 보던 목록이 통째로 사라지고
 * 오류 안내만 남는다. 그래서 실패하면 limit 을 마지막으로 성공한 값으로 되돌려(캐시된 보던 목록을 다시 보이게) 하고,
 * failure 로 실패(오류·이어진 횟수)를 알려 화면이 안내와 「다시 시도」를 그리게 한다.
 * - settle: 화면이 조회 상태를 렌더 중에 넘긴다. 성공이면 지금 limit 을 마지막 성공 값으로 기록한다.
 * - failed: 새 limit 의 조회가 성공할 때 settle 이 지운다. 되돌린 limit 의 성공·폴링은 지우지 않는다.
 */
export function useLoadMoreLimit({ initial = 20, step = 20, restoreKey }: UseLoadMoreLimitOptions = {}) {
  // 「뒤로」 온 목록은 저장해 둔 건수로 시작한다 — 처음 한 번만 읽는다 (WD-2060)
  const [restored] = useState(() => readLimits(restoreKey) ?? { shown: initial, success: initial });
  const [limit, setLimit] = useState(restored.shown);
  // 마지막으로 조회에 성공한 limit — 실패 시 되돌릴 곳. 렌더에서도 읽으므로 ref 가 아닌 state.
  // 앞서 성공한 건수도 되살린다 — 재조회가 실패해도 20건으로 접히지 않고, 보이기만 했던 건수의 실패는 묻히지 않는다 (WD-2060)
  const [lastSuccessLimit, setLastSuccessLimit] = useState(restored.success);
  // 화면에 행이 보인 limit — 낡은 캐시로 먼저 보인 새 limit 은 아직 성공이 아니어도 사용자가 그 행까지 스크롤한다.
  // 저장한 스크롤과 짝이 맞게 이 값을 기억한다 (WD-2060 리뷰 후속)
  const [shownLimit, setShownLimit] = useState(restored.shown);
  // 되돌리면 조회의 오류가 사라지므로 오류와 이어진 실패 횟수(재낭독용)를 여기 남긴다 (WD-1878)
  const [failure, setFailure] = useState<{ error: unknown; count: number } | null>(null);
  const failed = failure !== null;

  // 다시 마운트되지 않고 기록 칸만 바뀌면(기록을 건너뛴 이동·메뉴 다시 누름) 그 칸에 저장한 건수가 있을 때 옮겨 간다.
  // 렌더 중에 바꿔야 아래 저장 effect 가 앞 칸의 건수로 그 칸을 덮지 않는다 (WD-2060)
  const [seenKey, setSeenKey] = useState(restoreKey);
  if (restoreKey !== seenKey) {
    setSeenKey(restoreKey);
    const saved = readLimits(restoreKey);
    if (saved) {
      setLimit(saved.shown);
      setLastSuccessLimit(saved.success);
      setShownLimit(saved.shown);
      setFailure(null);
    }
  }

  // 행이 보인 건수만 기억한다 — 실패했거나 받은 적 없는 건수로 되살리면 빈 목록이 뜬다 (WD-2060)
  useEffect(() => {
    if (restoreKey) saveListPosition(restoreKey, { limit: shownLimit, successLimit: lastSuccessLimit });
  }, [restoreKey, shownLimit, lastSuccessLimit]);

  /**
   * 「더 보기」·「다시 시도」 공용 — limit 만 한 단계 늘린다. failed 는 지우지 않는다.
   * 왜: failed 를 바로 지우면 실패 블록이 사라져 키보드 초점이 body 로 가므로(WD-637/678),
   * 새 limit 조회가 성공한 뒤(settle)에만 failed 를 지운다.
   * 함수형 갱신이 아니라 지금 렌더의 limit 을 기준으로 해, 다시 그려지기 전에 두 번 불러도 한 단계만 는다 —
   * 두 단계를 건너뛰면 사용자가 요청하지 않은 건수를 받는다 (WD-1857).
   */
  const loadMore = useCallback(() => {
    setLimit(limit + step);
  }, [limit, step]);

  /**
   * limit·마지막 성공 limit·failed 를 처음 상태로 되돌린다 (WD-1857).
   * 왜: 필터처럼 조회 조건이 바뀌면 앞 조건의 건수와 실패 안내가 새 조건에 남지 않아야 한다.
   */
  const reset = useCallback(() => {
    setLimit(initial);
    setLastSuccessLimit(initial);
    setShownLimit(initial);
    setFailure(null);
  }, [initial]);

  /** 재시도 조회 중 여부 — 실패 상태에서 limit 이 마지막 성공값보다 크면 재시도 조회가 진행 중이다. */
  const pending = failed && limit > lastSuccessLimit;
  /**
   * 조회 결과를 반영한다 — 성공이면 기록, 「더 보기」 실패면 마지막 성공 limit 으로 되돌리고 failed 로 둔다.
   * 화면이 렌더 중에 직접 부른다(React 의 「렌더 중 setState」 패턴 — 이전 렌더 정보 저장과 같은 방식).
   * useEffect 로 부르면 오류 렌더가 한 번 그려진 뒤 보던 행이 돌아와 깜빡이지만, 렌더 중에 되돌리면 React 가 그 렌더를
   * 버리고 바로 다시 그려 화면에 오류 렌더가 나오지 않는다. 값이 실제로 바뀔 때만 setState 하므로 무한 렌더가 없다.
   * 자리표시(keepPreviousData) 데이터는 status 가 success 라도 새 limit 의 성공이 아니므로 isPlaceholderData 면 성공으로 세지 않는다.
   * 돌려주는 값은 「더 보기」 잠금 여부다 — 새 limit 이 낡은 캐시로 먼저 보여도 재조회가 끝나 확정되기 전에는 참이다.
   * 확정 전에 다시 누르면 다음 실패가 보던 행보다 더 앞(마지막 성공)으로 접히므로 화면은 이 값으로 버튼을 잠근다 (WD-1037 리뷰).
   * refetchPending(필수 — isFetching || isPaused)을 넘겨야 한다. 빠뜨리면 재조회 실패가 묻히므로 타입으로 강제한다 (WD-1037). 낡은 캐시로 먼저 보인 새 limit 을 재조회가 끝난 뒤에야 성공으로 센다 — 재조회 실패가 묻히지 않게 (WD-1019).
   */
  const settle = ({ isError, isSuccess, isPlaceholderData = false, refetchPending, error }: SettleStatus): boolean => {
    // 재조회 중의 isError 는 데이터가 남은 오류 캐시라 이 limit 의 행이 보인다 — 데이터가 없으면 재조회를 시작할 때 오류가 지워진다
    if (!isPlaceholderData && (isSuccess || (isError && refetchPending)) && shownLimit !== limit) setShownLimit(limit);
    if (isSuccess && !isPlaceholderData && !refetchPending) {
      if (lastSuccessLimit !== limit) {
        setLastSuccessLimit(limit);
        // 새 limit 의 성공일 때만 실패를 지운다 — 같은 값이면 React 가 건너뛴다.
        setFailure(null);
      }
    } else if (isError && !refetchPending && limit > lastSuccessLimit) {
      // 재조회 중(refetchPending)의 isError 는 지난 실패가 남은 것이다 — 데이터가 있는 오류 캐시를 다시 열면 첫 렌더가
      // isError·isFetching 을 함께 내므로, 여기서 되돌리면 「다시 시도」 요청이 나가기도 전에 접힌다 (WD-1019 리뷰)
      setLimit(lastSuccessLimit);
      setShownLimit(lastSuccessLimit);
      setFailure({ error, count: (failure?.count ?? 0) + 1 });
    }
    return refetchPending && limit > lastSuccessLimit;
  };

  return { limit, loadMore, reset, pending, failed, failure, settle };
}
