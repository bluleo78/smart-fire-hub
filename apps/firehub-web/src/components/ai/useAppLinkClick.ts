import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';

import { isSameLocationPath } from '../../lib/location-path';
import { useAI } from './AIProvider';

/** 수정키 클릭(새 탭·새 창 등)은 브라우저에 맡긴다 — 가드도 같은 네 키는 통과시키므로 지금 탭을 옮기면 편집이 사라진다(WD-1840). */
export function isModifiedClick(e: React.MouseEvent): boolean {
  return e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;
}

/**
 * AI 가 그리는 앱 안 링크의 클릭 처리기를 만든다(WD-1874) — 문서를 새로 불러오지 않고 옮긴 뒤, 새 화면이 보이게 AI 를 비킨다.
 * 링크는 반드시 a[href] 로 둔다: 작성 중(dirty)이면 이탈 확인 가드가 캡처 단계에서 클릭을 먼저 막아 여기는 돌지 않고,
 * 「이탈」하면 AppLayout 이 revealPage 로 AI 를 비킨다(WD-1786·WD-1874).
 * 처리기는 AIProvider 밖(알림)에 넘겨도 된다 — 알림 안에서 useAI 를 부르지 않는다.
 */
export function useAppLinkClick() {
  const navigate = useNavigate();
  const { revealPage } = useAI();

  return useCallback(
    (path: string) => (e: React.MouseEvent<HTMLAnchorElement>) => {
      if (isModifiedClick(e)) return;
      e.preventDefault();
      revealPage(path);
      // 이미 그 화면이면 이력을 겹쳐 쌓지 않는다(브라우저의 a 와 같다). 화면이 바뀐 뒤에도 눌리므로 누르는 순간의 주소로 본다.
      const { pathname, search, hash } = window.location;
      navigate(path, { replace: isSameLocationPath(path, pathname + search + hash) });
    },
    [navigate, revealPage],
  );
}
