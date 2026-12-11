import { useLayoutEffect } from 'react';

/**
 * E2E 전용 커밋 카운터 — 컴포넌트가 커밋될 때마다 window[bucket][key] 를 1 올린다(WD-1396).
 * 왜 useLayoutEffect: DOM 반영과 같은 커밋 안에서 세어, 이후 프레임 대기 없이도 "그 커밋이 끝났는지" 를 읽을 수 있다
 * (useEffect 는 페인트 뒤로 밀릴 수 있다). deps 가 없어 커밋마다 정확히 한 번 돈다.
 * 렌더 본문에서 window 를 고치지 않는다(렌더 중 부수효과 금지).
 * __E2E__ 는 빌드 때 정해지는 상수라 운영 빌드에서는 빈 함수가 되어 훅 호출 순서가 달라지지 않고 effect 도 걸리지 않는다.
 */
export const useE2ERenderCount: (bucket: string, key: string) => void = __E2E__
  ? (bucket, key) => {
      useLayoutEffect(() => {
        const w = window as unknown as Record<string, Record<string, number> | undefined>;
        const counts = (w[bucket] ??= {});
        counts[key] = (counts[key] ?? 0) + 1;
      });
    }
  : () => {};
