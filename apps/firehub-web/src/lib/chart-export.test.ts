import { describe, expect, it } from 'vitest';

import { findChartSvg } from './chart-export';

/**
 * findChartSvg 판정 단위 테스트 (WD-1378).
 *
 * 차트 다운로드는 「본 차트 그리기 면」만 내보내야 한다. 표·지도·누락 컬럼 안내·범례의 아이콘 svg 가
 * 내보내지면 20px 안팎 그림이 성공 토스트와 함께 내려가므로, 그런 svg 만 있으면 null 이어야 한다.
 * 그리기 면은 모든 차트 뷰가 두르는 ChartDrawingArea([data-chart-drawing]) 안에서 범례 밖에 있는 svg 다.
 */
function mount(html: string): HTMLElement {
  const el = document.createElement('div');
  el.innerHTML = html;
  return el;
}

describe('findChartSvg', () => {
  it('빈 컨테이너·null 은 null', () => {
    expect(findChartSvg(null)).toBeNull();
    expect(findChartSvg(mount(''))).toBeNull();
  });

  it('범례 wrapper 안 svg 만 있으면 null', () => {
    const c = mount('<div data-chart-drawing=""><div class="recharts-legend-wrapper"><svg id="legend"></svg></div></div>');
    expect(findChartSvg(c)).toBeNull();
  });

  it('lucide 아이콘 svg 만 있으면 null (그리기 영역 밖)', () => {
    const c = mount('<div><svg class="lucide lucide-triangle-alert"></svg></div>');
    expect(findChartSvg(c)).toBeNull();
  });

  it('표 안 svg 만 있으면 null', () => {
    const c = mount('<table><thead><tr><th><svg class="lucide lucide-arrow-up"></svg></th></tr></thead></table>');
    expect(findChartSvg(c)).toBeNull();
  });

  it('범례 svg 가 앞에 있어도 recharts 면을 반환한다', () => {
    const c = mount(
      '<div data-chart-drawing=""><div class="recharts-legend-wrapper"><svg id="legend"></svg></div><svg id="surface" class="recharts-surface"></svg></div>',
    );
    expect(findChartSvg(c)?.id).toBe('surface');
  });

  it('nivo 면(그리기 영역 안 svg)을 반환한다', () => {
    const c = mount('<div data-chart-drawing=""><div><svg id="nivo"></svg></div></div>');
    expect(findChartSvg(c)?.id).toBe('nivo');
  });

  it('recharts 면이 오버레이 svg 보다 뒤에 있어도 recharts 면을 우선한다 (게이지)', () => {
    const c = mount(
      '<div data-chart-drawing=""><svg id="overlay"></svg><svg id="surface" class="recharts-surface"></svg></div>',
    );
    expect(findChartSvg(c)?.id).toBe('surface');
  });
});
