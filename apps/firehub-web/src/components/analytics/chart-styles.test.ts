import { describe, expect, it } from 'vitest';

import { CHART_SR_TABLE_ROW_LIMIT } from './chart-a11y';
import {
  BAR_CHART_MAX_BARS,
  CHART_ANIMATION_MAX_ROWS,
  chartAnimationActive,
  formatPreciseYAxisTick,
  formatRangeTicks,
  FUNNEL_CHART_MAX_STAGES,
  WATERFALL_CHART_MAX_BARS,
} from './chart-styles';

// WD-1072: 행이 많은 차트는 시리즈 애니메이션을 끈다.
describe('chartAnimationActive', () => {
  it('기준은 100행이다', () => {
    expect(CHART_ANIMATION_MAX_ROWS).toBe(100);
  });
  it('0행·100행은 애니메이션을 켠다', () => {
    expect(chartAnimationActive(0)).toBe(true);
    expect(chartAnimationActive(100)).toBe(true);
  });
  it('101행부터는 끈다', () => {
    expect(chartAnimationActive(101)).toBe(false);
    expect(chartAnimationActive(500)).toBe(false);
  });
});

// WD-1385 리뷰 후속: 막대·워터폴 뷰는 「표로 보기」에서 잘림 안내를 숨기고 표 캡션(「전체 N행 중 처음 100행」)에 맡긴다.
// 캡션은 표 상한을 넘을 때만 붙으므로, 막대 상한이 표 상한보다 작으면 그 사이 행 수에서 그림은 잘렸는데 표 보기에는
// 잘림 표시가 없고, 크면 그림은 다 그렸는데 표만 잘린다 — 하나만 바뀌어도 말없이 어긋나지 않게 같은 값으로 묶어 둔다.
describe('표 보기 잘림 안내 숨김의 전제 — 표 상한과 막대 상한', () => {
  it.each([
    ['막대', BAR_CHART_MAX_BARS],
    ['워터폴', WATERFALL_CHART_MAX_BARS],
  ])('%s 차트 상한은 대체 표 상한과 같다', (_name, max) => {
    expect(max).toBe(CHART_SR_TABLE_ROW_LIMIT);
  });
  it('퍼널 상한은 표 상한 이하다 — 표 보기는 그림보다 많은 단계를 보여 잘림 안내가 필요 없다', () => {
    expect(FUNNEL_CHART_MAX_STAGES).toBeLessThanOrEqual(CHART_SR_TABLE_ROW_LIMIT);
  });
});

// WD-2071: recharts 가 고른 눈금(2.25억·1.05만)을 소수 1자리로 줄이면 눈금선의 실제 값과 다르게 읽힌다.
describe('세로축 눈금 만·억 표기', () => {
  it.each([
    [225_000_000, '2.25억'],
    [150_000_000, '1.5억'],
    [75_000_000, '7500만'],
    [10_500, '1.05만'],
    [-150_000_000, '-1.5억'],
    [100_000_000, '1억'],
    [9_999, '9999'],
    [0, '0'],
    // 리뷰 후속: 반올림이 단위 경계(1만만 = 1억)에 닿으면 위 단위로 올려 쓴다
    [99_999_960, '1억'],
    [-99_999_960, '-1억'],
    [99_990_000, '9999만'],
  ])('%d 를 %s 로 쓴다', (value, label) => {
    expect(formatPreciseYAxisTick(value)).toBe(label);
  });

  it('숫자가 아니면 그대로 돌려준다', () => {
    expect(formatPreciseYAxisTick('가')).toBe('가');
  });
});

// WD-2071: 좁은 범위의 축(캔들스틱)은 눈금 간격에 맞춰 자릿수를 정해, 이웃 눈금이 같은 글자가 되지 않게 한다.
describe('formatRangeTicks', () => {
  /** min~max 를 캔들스틱처럼 5개 고른 간격으로 나눈 눈금 */
  const ticks = (min: number, max: number) => Array.from({ length: 5 }, (_, i) => min + ((max - min) * i) / 4);

  it('억 단위 값은 억으로 줄여 쓰고 눈금마다 글자가 다르다', () => {
    const labels = formatRangeTicks(ticks(240000000, 275000000));
    expect(labels[0]).toBe('2.4억');
    expect(labels[4]).toBe('2.75억');
    expect(new Set(labels).size).toBe(5);
  });

  it('범위가 좁으면 소수 자릿수를 늘려 구분한다', () => {
    const labels = formatRangeTicks(ticks(250000000, 250500000));
    expect(new Set(labels).size).toBe(5);
    for (const label of labels) expect(label).toMatch(/억$/);
  });

  it('줄여 쓰면 더 길어질 만큼 좁은 범위는 전체 숫자로 쓴다', () => {
    expect(formatRangeTicks(ticks(250000000, 250000100))).toEqual([
      '250,000,000',
      '250,000,025',
      '250,000,050',
      '250,000,075',
      '250,000,100',
    ]);
  });

  it('고가와 저가가 같은 봉 하나(범위 1)도 눈금마다 글자가 다르다', () => {
    expect(new Set(formatRangeTicks(ticks(250000000, 250000001))).size).toBe(5);
  });

  it('음수에서 양수로 걸친 범위는 부호와 단위를 지키고 0 은 「0」이다', () => {
    expect(formatRangeTicks(ticks(-200000000, 200000000))).toEqual(['-2억', '-1억', '0', '1억', '2억']);
  });

  it('0 근처의 부동소수 오차는 「-0」이 아니라 「0」으로 쓴다', () => {
    expect(formatRangeTicks([-200000000, -100000000, -1e-8, 100000000, 200000000])[2]).toBe('0');
  });

  it('눈금마다 제 크기의 단위를 쓴다', () => {
    expect(formatRangeTicks(ticks(0, 200000000))).toEqual(['0', '5000만', '1억', '1.5억', '2억']);
  });

  it('1만 미만 값만 있으면 소수 2자리를 유지한다', () => {
    expect(formatRangeTicks(ticks(10, 20))).toEqual(['10.00', '12.50', '15.00', '17.50', '20.00']);
  });

  // 리뷰 후속(PR #2710): 2자리로 고정하면 환율처럼 좁은 범위의 눈금이 거의 모두 「1.08」이 된다
  it('1만 미만이어도 범위가 좁으면 소수 자릿수를 늘려 구분한다', () => {
    expect(formatRangeTicks(ticks(1.081, 1.085))).toEqual(['1.0810', '1.0820', '1.0830', '1.0840', '1.0850']);
  });

  it('전체 숫자로 쓸 때도 간격이 0.01 보다 좁으면 소수 자릿수를 늘려 구분한다', () => {
    expect(formatRangeTicks(ticks(12_345, 12_345.02))).toEqual([
      '12,345',
      '12,345.005',
      '12,345.01',
      '12,345.015',
      '12,345.02',
    ]);
  });

  it('간격이 계산 오차만큼 잘거나 값이 아주 작으면 자릿수를 늘리지 않고 2자리로 쓴다', () => {
    expect(new Set(formatRangeTicks(ticks(1234.5, 1234.5000000000002)))).toEqual(new Set(['1234.50']));
    expect(new Set(formatRangeTicks(ticks(1e-200, 2e-200)))).toEqual(new Set(['0.00']));
  });

  it('간격의 부동소수 오차로 소수 자릿수가 늘지 않는다', () => {
    expect(formatRangeTicks(ticks(4.1, 4.3))).toEqual(['4.10', '4.15', '4.20', '4.25', '4.30']);
  });

  it('1만 미만 표기도 0 근처의 오차를 「-0.00」으로 쓰지 않는다', () => {
    expect(formatRangeTicks(ticks(-0.9, 0.3))).toEqual(['-0.90', '-0.60', '-0.30', '0.00', '0.30']);
  });

  it('반올림이 단위 경계에 닿은 눈금은 위 단위로 올려 쓴다', () => {
    // 간격 50만 — 만 단위 소수 0자리라 99,996,000 이 「10000만」이 되던 값
    expect(formatRangeTicks([99_496_000, 99_996_000, 100_496_000])[1]).toBe('1억');
    // 간격 5 — 단위 없는 소수 0자리라 9999.6 이 「10000」이 되던 값
    expect(formatRangeTicks([9_994.6, 9_999.6, 10_004.6])[1]).toBe('1만');
  });
});
