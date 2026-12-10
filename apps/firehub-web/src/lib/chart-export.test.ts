import { afterEach, describe, expect, it, vi } from 'vitest';

import { findChartSvg, findOverlaySvgs, serializeChartSvg } from './chart-export';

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

/**
 * 오버레이 svg 판정·합쳐 직렬화 단위 테스트 (WD-1381).
 *
 * 게이지는 호를 recharts 면에, 바늘·값·범위 글자를 position:absolute 오버레이 svg 에 그린다.
 * jsdom 은 레이아웃이 없으므로 absolute 는 인라인 style 로, 화면 좌표는 getBoundingClientRect 모킹으로 준다.
 */
function rectOf(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left, top, width, height, x: left, y: top, right: left + width, bottom: top + height, toJSON: () => ({}),
  } as DOMRect;
}

// 시험마다 붙인 DOM·모킹을 치운다 — id 가 같은 요소가 body 에 쌓이면 jsdom(nwsapi)의 #id 조회가 빗나간다
afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

/** el 의 화면 좌표를 모킹한다 */
function setRect(el: Element, r: DOMRect) {
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(r);
}

/** 게이지 모양 — 본 면(surface) + 같은 그리기 영역의 absolute 오버레이(바늘·값·범위 글자) */
function mountGauge(): { c: HTMLElement; surface: SVGSVGElement; overlay: SVGSVGElement } {
  const c = mount(
    '<div data-chart-drawing="">' +
      '<svg id="surface" class="recharts-surface" width="200" height="100"><path d="M0 0L10 10"></path></svg>' +
      '<svg id="overlay" style="position:absolute;top:0;left:0;width:200px;height:100px;pointer-events:none">' +
      '<line x1="1" y1="2" x2="3" y2="4"></line><circle cx="1" cy="1" r="4"></circle>' +
      '<text x="1" y="1">42</text><text x="1" y="2">0 ~ 100</text></svg>' +
      '</div>',
  );
  document.body.appendChild(c);
  const surface = c.querySelector<SVGSVGElement>('#surface')!;
  const overlay = c.querySelector<SVGSVGElement>('#overlay')!;
  setRect(surface, rectOf(10, 20, 200, 100));
  setRect(overlay, rectOf(10, 20, 200, 100));
  return { c, surface, overlay };
}

describe('findOverlaySvgs', () => {
  it('같은 그리기 영역의 absolute 오버레이 svg 1개를 돌려준다', () => {
    const { surface, overlay } = mountGauge();
    expect(findOverlaySvgs(surface)).toEqual([overlay]);
  });

  it('position 이 static 인 인라인 아이콘 svg 는 제외한다', () => {
    const { c, surface } = mountGauge();
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.id = 'icon';
    c.querySelector('[data-chart-drawing]')!.appendChild(icon);
    setRect(icon, rectOf(0, 0, 20, 20));
    expect(findOverlaySvgs(surface).map((e) => e.id)).toEqual(['overlay']);
  });

  it('범례 wrapper 안 absolute svg 는 제외한다', () => {
    const { c, surface } = mountGauge();
    const legend = document.createElement('div');
    legend.className = 'recharts-legend-wrapper';
    legend.innerHTML = '<svg id="legend" style="position:absolute"></svg>';
    c.querySelector('[data-chart-drawing]')!.appendChild(legend);
    setRect(legend.querySelector('svg')!, rectOf(0, 0, 20, 20));
    expect(findOverlaySvgs(surface).map((e) => e.id)).toEqual(['overlay']);
  });

  it('면적 0 인 svg 는 제외한다', () => {
    const { surface, overlay } = mountGauge();
    setRect(overlay, rectOf(10, 20, 0, 100));
    expect(findOverlaySvgs(surface)).toEqual([]);
  });

  it('본 면 안에 중첩된 svg 는 제외한다', () => {
    const { surface } = mountGauge();
    const nested = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    nested.id = 'nested';
    nested.setAttribute('style', 'position:absolute');
    surface.appendChild(nested);
    setRect(nested, rectOf(0, 0, 20, 20));
    expect(findOverlaySvgs(surface).map((e) => e.id)).toEqual(['overlay']);
  });

  it('그리기 영역 밖 svg 만 있으면 빈 배열', () => {
    const c = mount('<svg id="s"></svg>');
    expect(findOverlaySvgs(c.querySelector('svg')!)).toEqual([]);
  });
});

describe('serializeChartSvg', () => {
  it('오버레이가 있으면 바깥 svg 안에 중첩 svg 2개로 담고 크기는 합집합이다', () => {
    const { surface, overlay } = mountGauge();
    // 오버레이가 본 면보다 오른쪽 아래로 20px 더 나가는 경우 — x·y 는 rect 차이, 크기는 합집합
    setRect(overlay, rectOf(30, 40, 200, 100));
    const { markup, width, height } = serializeChartSvg(surface);
    expect(width).toBe(220);
    expect(height).toBe(120);

    const doc = new DOMParser().parseFromString(markup, 'image/svg+xml');
    const outer = doc.documentElement;
    expect(outer.getAttribute('width')).toBe('220');
    expect(outer.getAttribute('height')).toBe('120');
    expect(outer.getAttribute('viewBox')).toBe('0 0 220 120');
    const nested = Array.from(outer.children).filter((n) => n.tagName === 'svg');
    expect(nested).toHaveLength(2);
    expect([nested[0].getAttribute('x'), nested[0].getAttribute('y')]).toEqual(['0', '0']);
    expect([nested[1].getAttribute('x'), nested[1].getAttribute('y')]).toEqual(['20', '20']);
    // 배치용 absolute 스타일은 오버레이 루트에서 빠진다
    expect(nested[1].getAttribute('style') ?? '').not.toContain('position');
    expect(markup).toContain('<path');
    expect(markup).toContain('<line');
    expect(markup).toContain('<text');
    expect(markup).toContain('0 ~ 100');
    expect(overlay.getAttribute('style')).toContain('position:absolute'); // 원본은 건드리지 않는다
  });

  it('오버레이가 없으면 최상위 svg 하나뿐이다 (중첩 svg 없음)', () => {
    const c = mount('<div data-chart-drawing=""><svg id="surface" class="recharts-surface"><rect></rect></svg></div>');
    const surface = c.querySelector<SVGSVGElement>('#surface')!;
    setRect(surface, rectOf(0, 0, 300, 150));
    const { markup, width, height } = serializeChartSvg(surface);
    expect((markup.match(/<svg/g) ?? []).length).toBe(1);
    expect([width, height]).toEqual([300, 150]);
    expect(markup).toContain('viewBox="0 0 300 150"');
  });
});
