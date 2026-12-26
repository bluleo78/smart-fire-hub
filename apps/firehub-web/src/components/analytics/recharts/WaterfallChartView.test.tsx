/**
 * WaterfallChartView 세로축 눈금 표기 단위 테스트 (WD-2071)
 *
 * 억 단위 값은 전체 숫자로 쓰면 축 너비를 넘어 앞자리가 잘리므로, 막대 차트처럼 만·억으로 줄여 쓴다.
 */
import { render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { mockElementSize, mockTickTextSize, yAxisTickTexts } from '../test-element-size';
import { WaterfallChartView } from './WaterfallChartView';

let restoreSize: (() => void) | undefined;

afterEach(() => {
  restoreSize?.();
  restoreSize = undefined;
});

/** 워터폴을 그리고 세로축 눈금 글자를 읽는다 */
function yTicks(data: Record<string, unknown>[]): string[] {
  restoreSize = mockElementSize(800, 400);
  mockTickTextSize();
  const { container } = render(<WaterfallChartView data={data} config={{ xAxis: 'd', yAxis: ['o'] }} height={400} />);
  return yAxisTickTexts(container);
}

describe('WaterfallChartView — 세로축 눈금 만·억 표기 (WD-2071)', () => {
  it('억 단위 증감의 세로축 눈금은 만·억으로 줄여 쓴다', () => {
    const ticks = yTicks([
      { d: '1일', o: 250000000 },
      { d: '2일', o: 255000000 },
    ]);
    expect(ticks.length).toBeGreaterThan(0);
    for (const tick of ticks) expect(tick).toMatch(/^-?\d+(\.\d{1,2})?(만|억)?$/);
    expect(ticks.some((t) => t.endsWith('억'))).toBe(true);
  });

  it('음수 누적도 부호를 붙여 줄여 쓴다', () => {
    const ticks = yTicks([{ d: '1일', o: -150000000 }]);
    expect(ticks.some((t) => t.startsWith('-') && t.endsWith('억'))).toBe(true);
  });
});
