import { describe, expect, it } from 'vitest';

import { CHART_SR_TABLE_ROW_LIMIT } from './chart-a11y';
import {
  BAR_CHART_MAX_BARS,
  CHART_ANIMATION_MAX_ROWS,
  chartAnimationActive,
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
