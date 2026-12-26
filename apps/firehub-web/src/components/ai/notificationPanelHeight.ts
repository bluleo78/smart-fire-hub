import { type RefObject, useLayoutEffect, useState } from 'react';

/** 알림 패널과 종 영역 사이 간격(px) — 패널·로딩 자리의 marginTop */
export const NOTIFICATION_PANEL_GAP = 8;

/** 패널과 화면 아랫변 사이에 남길 여백(px) */
const BOTTOM_MARGIN = 8;

/**
 * 종 영역(offsetParent) 아래에 놓이는 알림 패널(과 청크를 받는 동안의 자리)의 최대 높이 — 화면에 남는 높이다.
 * 480px 고정만 두면 휴대폰 가로처럼 낮은 화면에서 아래가 잘려 마지막 알림·상세의 버튼에 닿지 못했다(WD-2107).
 * 창 크기가 바뀌면 다시 잰다.
 */
export function useNotificationPanelMaxHeight(ref: RefObject<HTMLElement | null>): number | undefined {
  const [maxHeight, setMaxHeight] = useState<number>();
  useLayoutEffect(() => {
    function fit() {
      const anchor = ref.current?.offsetParent;
      if (anchor) setMaxHeight(window.innerHeight - anchor.getBoundingClientRect().bottom - NOTIFICATION_PANEL_GAP - BOTTOM_MARGIN);
    }
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [ref]);
  return maxHeight;
}
