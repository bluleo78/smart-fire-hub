import { describe, expect, it } from 'vitest';

import { heatmapAxes, heatmapRowMargin, layoutHeatmapLabels } from './heatmap-labels';

const keys = (n: number) => Array.from({ length: n }, (_, i) => String(i));
const base = { rowKeys: keys(3), colKeys: keys(3), noticeWidth: 740, plotWidth: 600, plotHeight: 320, widestColName: 50, widestValue: 12 };

describe('layoutHeatmapLabels', () => {
  it('다 들어가면 그대로다', () => {
    expect(layoutHeatmapLabels(base)).toEqual({ rowTicks: keys(3), colTicks: keys(3), colNameMaxWidth: 192, showValues: true, notice: null });
  });
  it('행 330개 — 안내 줄을 뺀 높이로 12px 이상 띄운다', () => {
    const r = layoutHeatmapLabels({ ...base, rowKeys: keys(330) });
    // (320-20)/330 = 0.909px → 14행마다
    expect(r.rowTicks.slice(0, 3)).toEqual(['0', '14', '28']);
    expect(r.colTicks).toEqual(keys(3));
    expect(r.showValues).toBe(false);
    expect(r.notice).toBe('칸이 작아 이름 일부와 값을 숨겼습니다.');
  });
  it('열 330개 — 이름 폭과 여유만큼 띄운다', () => {
    // 600/330 = 1.818px, (50+8)/1.818 = 31.9 → 32열마다
    const r = layoutHeatmapLabels({ ...base, colKeys: keys(330) });
    expect(r.colTicks.slice(0, 2)).toEqual(['0', '32']);
    expect(r.rowTicks).toEqual(keys(3));
    expect(r.notice).toBe('칸이 작아 이름 일부와 값을 숨겼습니다.');
  });
  it('이름만 솎고 값은 들어가면 이름만 알린다', () => {
    // 칸 폭 30 ≥ 12+4, 이름 50+8 > 30 → 2열마다
    const r = layoutHeatmapLabels({ ...base, colKeys: keys(20) });
    expect(r.colTicks).toHaveLength(10);
    expect(r.showValues).toBe(true);
    expect(r.notice).toBe('칸이 작아 이름 일부를 숨겼습니다.');
  });
  it('값만 안 들어가면 값만 알린다', () => {
    const r = layoutHeatmapLabels({ ...base, widestValue: 300 });
    expect(r).toMatchObject({ rowTicks: keys(3), colTicks: keys(3), showValues: false, notice: '칸이 작아 값을 숨겼습니다.' });
  });
  it('그림 폭이 200px 보다 좁으면 안내를 짧게 쓴다', () => {
    const narrow = { ...base, noticeWidth: 199 };
    expect(layoutHeatmapLabels({ ...narrow, colKeys: keys(330) }).notice).toBe('이름 일부·값 숨김');
    expect(layoutHeatmapLabels({ ...narrow, colKeys: keys(20) }).notice).toBe('이름 일부 숨김');
    expect(layoutHeatmapLabels({ ...narrow, widestValue: 300 }).notice).toBe('값 숨김');
    expect(layoutHeatmapLabels({ ...narrow, noticeWidth: 200, widestValue: 300 }).notice).toBe('칸이 작아 값을 숨겼습니다.');
  });
  it('긴 이름 하나는 120px 까지만 자리를 쓴다', () => {
    // 칸 폭 60, (120+8)/60 → 3열마다, 이름은 3*60-8=172px 까지
    const r = layoutHeatmapLabels({ ...base, colKeys: keys(10), widestColName: 900 });
    expect(r.colTicks).toEqual(['0', '3', '6', '9']);
    expect(r.colNameMaxWidth).toBeCloseTo(172);
  });
  it('보일 값이 없으면 값을 숨겼다고 하지 않는다', () => {
    expect(layoutHeatmapLabels({ ...base, colKeys: keys(60), widestColName: 1, widestValue: 0 }).notice).toBeNull();
    // 칸이 좁아 showValues 가 거짓이어도 보일 값이 없으면 이름만 알린다
    expect(layoutHeatmapLabels({ ...base, colKeys: keys(330), widestValue: 0 }).notice).toBe('칸이 작아 이름 일부를 숨겼습니다.');
  });
  it('격자가 낮으면 안내를 빼고 그림을 살린다', () => {
    const r = layoutHeatmapLabels({ ...base, rowKeys: keys(330), plotHeight: 59 });
    expect(r.notice).toBeNull();
    expect(r.rowTicks).toEqual(['0', '68', '136', '204', '272']);
  });
  it('열이 하나면 이름이 칸보다 넓어도 솎았다고 하지 않는다', () => {
    // 칸 폭 100, (110+8)/100 → 간격 2 지만 빠지는 열이 없다
    expect(layoutHeatmapLabels({ ...base, colKeys: keys(1), plotWidth: 100, widestColName: 110 })).toMatchObject({ colTicks: ['0'], notice: null });
  });
  it('경계 — 칸 높이가 정확히 12px 이면 솎지 않는다', () => {
    expect(layoutHeatmapLabels({ ...base, rowKeys: keys(10), plotHeight: 120 })).toMatchObject({ rowTicks: keys(10), showValues: true, notice: null });
  });
  it('경계 — 안내를 뺀 격자 높이가 정확히 40px 이면 안내를 둔다', () => {
    expect(layoutHeatmapLabels({ ...base, rowKeys: keys(330), plotHeight: 60 }).notice).not.toBeNull();
  });
  it('경계 — 칸 폭이 정확히 값 폭 + 4px 이면 값이 보인다', () => {
    // 칸 폭 200 = 196 + 4
    expect(layoutHeatmapLabels({ ...base, widestValue: 196 })).toMatchObject({ showValues: true, notice: null });
  });
  it('안내 줄을 뺀 뒤 새로 생긴 솎음·값 숨김까지 문구에 담는다', () => {
    // 행 26개: 320/26=12.3px(그대로) → 안내를 빼면 300/26=11.5px 라 행을 솎고 값도 숨긴다
    const r = layoutHeatmapLabels({ ...base, rowKeys: keys(26), colKeys: keys(20) });
    expect(r.rowTicks.slice(0, 2)).toEqual(['0', '2']);
    expect(r.showValues).toBe(false);
    expect(r.notice).toBe('칸이 작아 이름 일부와 값을 숨겼습니다.');
  });
});

describe('heatmapRowMargin', () => {
  it('이름이 들어갈 만큼 넓히되 80px 보다 좁히지 않는다', () => {
    expect(heatmapRowMargin(850, 30, 10)).toBe(80);
    expect(heatmapRowMargin(850, 88.2, 10)).toBe(99);
  });
  it('그림 폭의 40% 와 160px 를 넘지 않는다', () => {
    expect(heatmapRowMargin(850, 900, 10)).toBe(160);
    expect(heatmapRowMargin(300, 900, 10)).toBe(120);
  });
  it('좁은 그림에서도 80px 는 남긴다', () => {
    expect(heatmapRowMargin(150, 900, 10)).toBe(80);
  });
});

describe('heatmapAxes', () => {
  it('열 순서는 행을 차례로 훑어 처음 나온 순서다', () => {
    expect(heatmapAxes([{ id: 'r1', data: [{ x: 'a' }, { x: 'c' }] }, { id: 'r2', data: [{ x: 'b' }, { x: 'a' }] }]))
      .toEqual({ rowKeys: ['r1', 'r2'], colKeys: ['a', 'c', 'b'] });
  });
});
