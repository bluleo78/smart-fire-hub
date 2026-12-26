import { useCallback, useState } from 'react';

/**
 * 직교 좌표 차트(막대·꺾은선·영역)를 그림 칸 폭에 맞추는 규칙(WD-2048).
 *
 * 예전에는 ResponsiveContainer 에 minWidth={200} 을 줘 좁은 대시보드 위젯에서 그림이 칸 밖으로 잘렸다.
 * 최소 폭을 없애는 대신, 칸이 좁을 때는 여백을 줄이고 Y축 폭을 눈금 글자에 맞춰 그림 자리를 남긴다.
 */

/** 이 폭(px) 미만이면 좁은 모양으로 그린다. 이상이면 기존 모양 그대로다. */
export const NARROW_CHART_WIDTH = 200;

// 여백은 모듈 상수로 둔다 — 매 렌더 새 객체를 만들면 recharts 가 다시 계산한다.
const WIDE_MARGIN = { top: 8, right: 16, left: 8, bottom: 8 };
const NARROW_MARGIN = { top: 8, right: 4, left: 0, bottom: 8 };

/**
 * ResponsiveContainer 의 onResize 로 폭을 받아 좁은지 판정하고, 그에 맞는 margin 과 YAxis width 를 준다.
 * 폭을 알기 전에는 넓은 모양이다.
 */
export function useCartesianFit() {
  const [narrow, setNarrow] = useState(false);
  const onResize = useCallback((width: number) => {
    // 표로 보기로 그림이 숨겨지면 폭 0 이 온다 — 직전 판정을 유지해 돌아올 때 모양이 깜빡이지 않게 한다.
    if (width <= 0) return;
    // recharts 는 반올림한 폭으로 그리므로 판정도 반올림한 폭으로 한다 — 199.6px 이면 200px 로 그려지니 기존 모양이다.
    setNarrow(Math.round(width) < NARROW_CHART_WIDTH);
  }, []);

  return {
    onResize,
    margin: narrow ? NARROW_MARGIN : WIDE_MARGIN,
    // 좁을 때 'auto' — 고정 80px 은 좁은 칸의 절반을 차지하고, 더 줄이면 「1400만」 같은 눈금이 잘린다.
    yAxisWidth: narrow ? ('auto' as const) : 80,
  };
}
