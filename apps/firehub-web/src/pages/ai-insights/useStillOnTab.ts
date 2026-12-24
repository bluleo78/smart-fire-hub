import { useCallback, useLayoutEffect, useRef } from 'react';

import { useStillHere } from '@/hooks/useStillHere';

/**
 * 탭 안 목록에서 늦게 온 응답이 그 목록을 떠난 뒤인지 판정하는 훅 (WD-1904, WD-1918).
 * 「내 작업」·「워크스페이스 전체」 탭으로 옮기면 주소의 경로도 그대로이고 목록도 마운트된 채라, 보이는 탭인지도 함께 본다.
 * 핸들러의 첫 await 전에 부르고, 돌려준 함수가 응답 뒤에 답한다. 참조가 안정적이라 memo 행의 콜백 deps 에 넣을 수 있다.
 *
 * @param active 이 목록이 보이는 탭인가
 */
export function useStillOnTab(active: boolean): () => () => boolean {
  const markMounted = useStillHere();
  const activeRef = useRef(active);
  useLayoutEffect(() => {
    activeRef.current = active;
  }, [active]);
  return useCallback(() => {
    const stillMounted = markMounted();
    return () => stillMounted() && activeRef.current;
  }, [markMounted]);
}
