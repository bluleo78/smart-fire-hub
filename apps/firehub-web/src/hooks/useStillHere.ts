import { useCallback } from 'react';

import { useIsMounted } from './useIsMounted';

/**
 * 응답을 기다린 뒤 「누른 화면을 아직 보고 있는가」를 가리는 훅 (WD-1893).
 * 핸들러의 첫 await 전에 부르면 그 순간의 주소를 잡고, 돌려준 함수가 응답 뒤에 답한다 — 떠났으면 화면을 옮기지 않게 한다.
 * 데이터셋 화면과 스마트 작업 목록(WD-1904)이 함께 쓴다.
 * - 이 컴포넌트가 살아 있는가: 데이터셋을 옮겼다 돌아오면 주소는 같아도 새 인스턴스라 여기서 걸린다.
 * - 주소가 그대로인가: 라우터가 transition 으로 옮겨 앞 화면이 잠시 마운트된 채 남을 수 있다.
 */
export function useStillHere(): () => () => boolean {
  const isMounted = useIsMounted();
  return useCallback(() => {
    const sourcePath = window.location.pathname;
    return () => isMounted() && window.location.pathname === sourcePath;
  }, [isMounted]);
}
