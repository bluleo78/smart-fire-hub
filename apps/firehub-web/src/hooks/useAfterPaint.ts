import { useEffect, useState } from 'react';

import { afterNextPaint } from '@/lib/after-next-paint';

/**
 * active 가 참이 되고 다음 페인트가 끝난 뒤(rAF → setTimeout 0)에 true 가 되는 값(WD-1741).
 * active 가 참이 된 커밋에서는 false 라, 무거운 화면은 그 커밋에 자리 표시만 그리고 페인트 뒤에 붙일 수 있다.
 * active 가 거짓이 되면 같은 렌더에서 false 이고, 걸어 둔 예약은 취소한다(언마운트 포함).
 *
 * useDeferredValue 로 대신하지 않는 까닭: 라우터 이동은 startTransition 안에서 렌더되고, transition 렌더에서는
 * useDeferredValue 가 값을 미루지 않아 무거운 화면이 탭 전환을 그대로 막는다.
 */
export function useAfterPaint(active: boolean): boolean {
  const [painted, setPainted] = useState(false);
  // 렌더 중 이전 상태 정리 — 꺼진 뒤 다시 켜질 때 첫 커밋이 false 에서 시작하게 한다(effect 안 동기 setState 대신).
  if (!active && painted) setPainted(false);

  useEffect(() => {
    if (!active) return;
    return afterNextPaint(() => setPainted(true));
  }, [active]);

  return active && painted;
}
