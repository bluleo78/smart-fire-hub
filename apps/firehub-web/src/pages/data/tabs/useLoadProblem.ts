import type { UseQueryResult } from '@tanstack/react-query';
import { useState } from 'react';

import { useOnlineStatus } from '../../../hooks/useOnlineStatus';
import { isRetryableLoadError } from '../../../lib/api-error';

/** 조회 실패 배너에 보일 문제 */
export interface LoadProblem {
  /** 실제 오프라인으로 조회가 멈춤 */
  offline: boolean;
  /** 이 화면에서 끝난 조회의 마지막 오류(오프라인으로 처음부터 멈췄으면 null) */
  error: Error | null;
  /** 「다시 시도」를 둘지 — 오프라인이면 거짓(연결되면 저절로 다시 읽는다) */
  canRetry: boolean;
  /** 다시 읽는 중 — 버튼을 진행 중으로 잠근다 */
  retrying: boolean;
  /** 이 조회를 다시 읽는다 */
  retry: () => void;
}

/**
 * 문서 탭의 조회(온톨로지 연결·문서 목록)가 실패하거나 오프라인으로 멈췄는지 판정한다 (WD-1886·WD-1897).
 * unverified 는 「받아 둔 값을 믿을 수 없는가」를 호출부가 정해 넘긴다. 보일 문제가 없으면 null.
 */
export function useLoadProblem(
  query: Pick<UseQueryResult<unknown, Error>, 'error' | 'fetchStatus' | 'isPaused' | 'isFetching' | 'refetch'>,
  unverified: boolean,
): LoadProblem | null {
  const { error, fetchStatus, isPaused, isFetching, refetch } = query;
  // 다시 읽는 동안에는 쿼리의 error 가 비므로, 이 화면에서 끝난 조회의 마지막 오류를 들고 안내와 까닭에 쓴다.
  // 탭을 다시 열면 캐시에 지난 실패가 남아 있어도 새 조회가 끝난 뒤에(오프라인으로 멈춘 것도 끝난 것이 아니다) 담는다 — 누르지 않았는데 「다시 시도 중…」이 보이지 않게 (WD-1886)
  const [lastError, setLastError] = useState<Error | null>(null);
  if (error && fetchStatus === 'idle' && error !== lastError) setLastError(error);
  // 오프라인으로 멈춘 조회는 실패도 「다시 시도 중」도 아니다 — 연결되면 저절로 다시 읽으므로 버튼 대신 연결 대기 안내를 보인다 (WD-1886)
  const isOnline = useOnlineStatus();
  const offline = isPaused && !isOnline;
  if (!unverified || (!offline && lastError === null)) return null;
  // 403·404 처럼 다시 해도 같은 실패에는 「다시 시도」를 두지 않고 까닭만 보인다 (WD-1886)
  return { offline, error: lastError, canRetry: !offline && isRetryableLoadError(lastError), retrying: isFetching, retry: () => void refetch() };
}
