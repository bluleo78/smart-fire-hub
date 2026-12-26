/**
 * CandlestickChartView 세로축 눈금 표기와 왼쪽 여백 단위 테스트 (WD-2071)
 *
 * 직접 그린 SVG 라 눈금 글자와 그림 묶음의 transform 을 그대로 읽는다.
 */
import { render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { mockElementSize } from '../test-element-size';
import { CandlestickChartView } from './CandlestickChartView';

let restoreSize: (() => void) | undefined;

afterEach(() => {
  restoreSize?.();
  restoreSize = undefined;
});

const CONFIG = { xAxis: 'day', yAxis: [], open: 'o', high: 'h', low: 'l', close: 'c' };

/** 800×400 으로 그려 세로축 눈금 글자와 그림 묶음의 transform 을 돌려준다 */
function renderAxis(data: Record<string, unknown>[]) {
  restoreSize = mockElementSize(800, 400);
  const { container } = render(<CandlestickChartView config={CONFIG} data={data} height={400} />);
  return {
    ticks: Array.from(container.querySelectorAll('svg text[text-anchor="end"]'), (el) => el.textContent ?? ''),
    transform: container.querySelector('svg > g')?.getAttribute('transform') ?? '',
  };
}

describe('CandlestickChartView — 세로축 눈금 (WD-2071)', () => {
  it('억 단위 값의 눈금을 줄여 쓴다', () => {
    const { ticks } = renderAxis([
      { day: '1일', o: 250000000, h: 260000000, l: 240000000, c: 255000000 },
      { day: '2일', o: 255000000, h: 275000000, l: 250000000, c: 270000000 },
    ]);
    expect(ticks).toContain('2.4억');
    expect(ticks).toContain('2.75억');
    expect(ticks.filter((t) => t.endsWith('.00'))).toEqual([]);
  });

  it('전체 숫자로 쓸 때는 왼쪽 여백을 라벨에 맞춰 넓힌다', () => {
    const { ticks, transform } = renderAxis([
      { day: '1일', o: 250000000, h: 250000100, l: 250000000, c: 250000050 },
    ]);
    expect(ticks).toContain('250,000,100');
    expect(Number(/translate\((\d+(?:\.\d+)?),/.exec(transform)?.[1])).toBeGreaterThan(60);
  });

  it('작은 값은 소수 2자리와 여백 60 을 유지한다', () => {
    const { ticks, transform } = renderAxis([{ day: '1일', o: 12, h: 20, l: 10, c: 18 }]);
    expect(ticks).toContain('10.00');
    expect(transform).toBe('translate(60,20)');
  });
});
