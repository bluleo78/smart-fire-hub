import { useEffect, useRef } from 'react';

interface UseInfiniteScrollSentinelOptions {
  /** 표 끝이 보이면 다음 쪽을 불러도 되는지 — 다음 쪽이 없거나, 조회 중·멈춤·실패 상태면 거짓으로 넘긴다 */
  enabled: boolean;
  fetchNextPage: () => void;
}

/**
 * 목록 끝의 sentinel 이 보이면 다음 쪽을 부른다.
 * enabled 가 참이 될 때마다 새로 관찰하므로, sentinel 이 계속 보이는 동안에는 한 쪽이 끝날 때마다 이어서 부른다.
 * 실패한 동안 꺼 두지 않으면 같은 요청을 끝없이 되풀이한다 (WD-1908 리뷰 후속)
 */
export function useInfiniteScrollSentinel({
  enabled,
  fetchNextPage,
}: UseInfiniteScrollSentinelOptions): { sentinelRef: React.RefObject<HTMLDivElement | null> } {
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !enabled) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting) fetchNextPage();
      },
      { threshold: 0.1 }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [enabled, fetchNextPage]);

  return { sentinelRef };
}
