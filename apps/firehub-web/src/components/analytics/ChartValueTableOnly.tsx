import { useContext, useLayoutEffect } from 'react';

import { ChartFigureContext } from './chart-figure-context';

/**
 * 그림 없이 안내만 보이지만 값 표는 내야 하는 뷰가 두는 표지(WD-2021).
 *
 * figure 는 등록된 그림 영역이 있을 때만 차트 이름과 값 표(「표로 보기」·화면 낭독용)를 낸다. 그릴 수는 없어도 결과에 값이
 * 있으면(예: 저가 컬럼만 모두 NULL 인 캔들스틱) 표로는 볼 수 있어야 하므로, 화면에는 아무것도 그리지 않고 등록만 한다.
 */
export function ChartValueTableOnly() {
  const { registerDrawing } = useContext(ChartFigureContext);
  // ChartDrawingArea 와 같이 페인트 전에 등록하고, 언마운트하면 등록을 푼다
  useLayoutEffect(() => registerDrawing(), [registerDrawing]);
  return null;
}
