import { useCallback, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';

import { interceptGuardedNavigation } from '../lib/unsaved-changes-guard-registry';

/**
 * 미저장 가드를 존중하는 프로그램 이동 (WD-1776).
 * AI 도구 호출처럼 `<a>` 클릭·뒤로 가기를 거치지 않고 `navigate()` 하면 작성 중인 폼이 확인 없이 버려진다.
 * 막을 가드가 있으면 그 가드가 확인 창을 띄우고(「이탈」하면 가드가 이동한다), 없으면 바로 이동한다.
 * 돌려주는 함수는 참조가 안정적이다 — effect 의존성·콜백에 넣어도 경로 변경마다 다시 실행되지 않는다.
 */
export function useGuardedNavigate(): (to: string, state?: unknown) => void {
  // BrowserRouter 의 navigate 는 pathname 이 바뀌면 새 함수가 될 수 있어 최신 것을 ref 로 든다.
  const navigate = useNavigate();
  const navigateRef = useRef(navigate);
  useEffect(() => {
    navigateRef.current = navigate;
  }, [navigate]);

  return useCallback((to: string, state?: unknown) => {
    if (interceptGuardedNavigation(to, state)) return;
    navigateRef.current(to, { state });
  }, []);
}
