import { describe, expect, it } from 'vitest';

import { HEATMAP_AGGREGATION_LABELS, HEATMAP_AGGREGATIONS, type HeatmapAggregation } from '../../types/analytics';
import { toBoxStats } from './boxplot-stats';
import {
  aggregateHeatmap,
  axisNameFormatter,
  chartItemName,
  computeGaugeReading,
  getHeatmapAggregation,
  getScatterUsedY,
  groupSmallPieSlices,
  hasNoValueToDraw,
  isScatterPoint,
  limitBarRows,
  limitScatterGroups,
  otherLabel,
  readHistogramValues,
  SCATTER_GROUP_LIMIT,
  scatterGroupNotice,
  sortRowsByDate,
  splitPieData,
  splitScatterY,
  splitSeriesY,
  transformWaterfallData,
} from './chart-derived-data';
import { CHART_SERIES_COLORS } from './chart-styles';
import { toPlotNumber } from './numeric-columns';

// WD-831: 차트 숫자 읽기를 toPlotNumber 로 통일하고, 파이 음수 거르기를 공용 함수로 옮긴 것을 검증한다.
describe('readHistogramValues', () => {
  it('빈 값·숫자 아닌 값은 버리고 숫자 문자열은 읽는다', () => {
    expect(readHistogramValues([{ v: null }, { v: '' }, { v: '3' }, { v: 4 }, { v: 'x' }], 'v')).toEqual([3, 4]);
  });
});

describe('transformWaterfallData', () => {
  it('읽을 수 없는 증감은 0 으로 보고 누적이 항상 유한하다', () => {
    const { rows } = transformWaterfallData(
      [
        { s: 'a', v: '10' },
        { s: 'b', v: '1,234' },
        { s: 'c', v: -3 },
      ],
      's',
      'v',
    );
    expect(rows.map((r) => r.cumulative)).toEqual([10, 10, 7]);
    expect(rows.every((r) => Number.isFinite(r.cumulative))).toBe(true);
  });

  it('증감은 유한해도 누적이 넘치면 행 없이 overflow 로 판정한다(WD-844)', () => {
    const data = [{ s: 'a', v: '1e308' }, { s: 'b', v: '1e308' }, { s: 'c', v: '-5' }];
    expect(transformWaterfallData(data, 's', 'v')).toEqual({ rows: [], overflow: true });
  });

  it('양·음 무한이 섞여 NaN 이 되기 전 중간에 Infinity 면 overflow 다(WD-844)', () => {
    const data = [1e308, 1e308, -1e308, -1e308, -1e308].map((v, i) => ({ s: `s${i}`, v }));
    expect(transformWaterfallData(data, 's', 'v').overflow).toBe(true);
  });

  it('누적이 아슬아슬하게 유한하면 overflow 가 아니다(WD-844)', () => {
    const data = [1e307, 1e307, 1e307].map((v, i) => ({ s: `s${i}`, v }));
    const result = transformWaterfallData(data, 's', 'v');
    expect(result.overflow).toBe(false);
    expect(result.rows).toHaveLength(3);
    expect(result.rows[2].cumulative).toBe(3e307);
  });

  it('누적은 모두 유한해도 Y축 범위(최대-최소)가 넘치면 overflow 다(WD-844)', () => {
    const data = [-1e308, 1e308, 1e308].map((v, i) => ({ s: `s${i}`, v }));
    expect(transformWaterfallData(data, 's', 'v')).toEqual({ rows: [], overflow: true });
  });

  it('단일 합계가 최댓값에 가까워 눈금 올림이 넘치면 overflow 다(WD-844)', () => {
    const result = transformWaterfallData([{ s: 'a', v: 1.7e308 }], 's', 'v');
    expect(result.overflow).toBe(true);
    expect(result.rows).toEqual([]);
  });

  it('빈 데이터는 overflow 가 아니다(WD-844)', () => {
    expect(transformWaterfallData([], 's', 'v')).toEqual({ rows: [], overflow: false });
  });
});

describe('splitPieData', () => {
  it('NULL·숫자 아닌 값은 결측으로 빼고 개수를 센다 — 0 으로 바꾸지 않는다(WD-835)', () => {
    const { pieData, negativeCount, missingCount, nonNumericCount } = splitPieData(
      [{ v: 50 }, { v: -20 }, { v: '30' }, { v: null }, { v: '측정 안 함' }, { v: '' }, { v: ' ' }, { v: true }, { v: undefined }],
      'v',
    );
    expect(negativeCount).toBe(1);
    expect(missingCount).toBe(6);
    // WD-838: 비어 있지 않은 숫자 아님은 '측정 안 함'·true 2개 (null·''·' '·undefined 는 빈 값이라 제외)
    expect(nonNumericCount).toBe(2);
    expect(pieData.map((r) => r.v)).toEqual([50, 30]);
  });

  it('sourceRows 는 pieData 와 같은 순서의 받은 행이다 (WD-1972)', () => {
    const rows = [{ v: -1 }, { v: null }, { v: '3' }, { v: 2 }];
    const { sourceRows } = splitPieData(rows, 'v');
    expect(sourceRows).toHaveLength(2);
    expect(sourceRows[0]).toBe(rows[2]);
    expect(sourceRows[1]).toBe(rows[3]);
  });

  it('실제 0 은 결측이 아니라 남긴다', () => {
    const { pieData, missingCount } = splitPieData([{ v: 0 }, { v: '0' }, { v: 5 }], 'v');
    expect(missingCount).toBe(0);
    expect(pieData.map((r) => r.v)).toEqual([0, 0, 5]);
  });

  it('total 은 그릴 행(pieData)의 값 합이다 — 음수·결측은 더하지 않는다(WD-841)', () => {
    expect(splitPieData([{ v: 3 }, { v: -1 }, { v: null }, { v: 2 }], 'v').total).toBe(5);
    expect(splitPieData([{ v: 0 }, { v: '0' }], 'v').total).toBe(0);
    expect(splitPieData([], 'v').total).toBe(0);
  });

  it('emptyReason: 합계가 유한하지 않으면 overflow, 아슬아슬하게 유한하면 null(WD-843)', () => {
    expect(splitPieData([{ v: 1e308 }, { v: 1e308 }], 'v').emptyReason).toBe('overflow');
    expect(splitPieData([{ v: 1e307 }, { v: 1e307 }], 'v').emptyReason).toBeNull();
  });

  it('emptyReason: 전부 숫자 아님 → nonNumeric, 합 0 → nothing, 그릴 값 있음 → null(WD-841)', () => {
    expect(splitPieData([{ v: '서울' }, { v: null }], 'v').emptyReason).toBe('nonNumeric');
    expect(splitPieData([{ v: 0 }, { v: -1 }], 'v').emptyReason).toBe('nothing');
    expect(splitPieData([{ v: 3 }, { v: '서울' }], 'v').emptyReason).toBeNull();
  });

  it('모두 결측·음수면 빈 배열', () => {
    expect(splitPieData([{ v: null }, { v: -1 }], 'v')).toEqual({ pieData: [], sourceRows: [], negativeCount: 1, missingCount: 1, nonNumericCount: 0, total: 0, emptyReason: 'nothing' });
  });

  it('nonNumericCount: 값이 전부 문자열이면 그릴 행·음수 없이 문자 개수만 센다(WD-838)', () => {
    const r = splitPieData([{ v: '서울' }, { v: '부산' }, { v: null }], 'v');
    expect(r.pieData).toEqual([]);
    expect(r.negativeCount).toBe(0);
    expect(r.missingCount).toBe(3);
    expect(r.nonNumericCount).toBe(2);
  });

  it('공백뿐인 값은 빈 값이라 결측으로만 센다(WD-838)', () => {
    const r = splitPieData([{ v: ' ' }, { v: '서울' }], 'v');
    expect(r.missingCount).toBe(2);
    expect(r.nonNumericCount).toBe(1);
  });

  it('숫자 문자열이 있으면 복사해 숫자로 바꾸고 원본은 건드리지 않는다', () => {
    const data = [{ k: 'A', v: '2' }];
    const { pieData } = splitPieData(data, 'v');
    expect(pieData).toEqual([{ k: 'A', v: 2 }]);
    expect(data[0].v).toBe('2');
  });
});

describe('toBoxStats', () => {
  it('읽을 수 없는 통계는 0 으로 본다', () => {
    expect(toBoxStats([{ c: 'A', min: '1,0', q1: '2', median: 3, q3: null, max: '5' }], 'c')).toEqual([
      { category: 'A', min: 0, q1: 2, median: 3, q3: 0, max: 5 },
    ]);
  });

  it('앞 이름이 읽히지 않으면 읽히는 별칭을 쓴다(WD-835)', () => {
    expect(toBoxStats([{ c: 'A', min: '', q0: 5, q1: 6, median: 'N/A', q2: '7', q3: 8, max: null, q4: 9 }], 'c')).toEqual([
      { category: 'A', min: 5, q1: 6, median: 7, q3: 8, max: 9 },
    ]);
  });

  it('앞 이름이 읽히면 별칭이 있어도 앞을 쓴다', () => {
    expect(toBoxStats([{ c: 'A', min: 1, q0: 5, q1: 2, median: 3, q3: 4, max: 6, q4: 99 }], 'c')[0]).toMatchObject({ min: 1, max: 6 });
  });
});

describe('getScatterUsedY / isScatterPoint (WD-831)', () => {
  it('groupBy 가 있으면 첫 Y 하나만, 없으면 전체 Y 를 쓴다', () => {
    expect(getScatterUsedY({ xAxis: 'x', yAxis: ['a', 'b'], groupBy: 'g' })).toEqual(['a']);
    expect(getScatterUsedY({ xAxis: 'x', yAxis: ['a', 'b'] })).toEqual(['a', 'b']);
  });
  it('x·y 가 모두 숫자로 읽힐 때만 점이다', () => {
    expect(isScatterPoint(1, 2)).toBe(true);
    expect(isScatterPoint('1.5', '2')).toBe(true);
    expect(isScatterPoint(null, 2)).toBe(false);
    expect(isScatterPoint(1, 'a')).toBe(false);
  });
});

// WD-1518: 산점도 Y 컬럼을 점이 나오는 계열과 안 나오는 계열로 가른다 — 뷰 안내 줄과 스크린리더 표가 같은 판정을 쓰게.
describe('splitScatterY (WD-1518)', () => {
  /** 뷰와 같은 방식으로 X 축 숫자를 미리 읽는다: data.map((row) => toPlotNumber(row.x)) */
  const xsOf = (data: Record<string, unknown>[]) => data.map((row) => toPlotNumber(row.x));

  it('점이 다 나오면 모두 drawnY 에 남고 blankY 는 비다', () => {
    // y2 는 둘째 행이 문자열('40') — 일부 행만 숫자여도 점이 있으므로 그대로 남는다
    const data = [
      { x: 1, y1: 10, y2: 20 },
      { x: 2, y1: 30, y2: '40' },
    ];
    expect(splitScatterY(data, ['y1', 'y2'], xsOf(data))).toEqual({
      drawnY: ['y1', 'y2'],
      blankY: [],
    });
  });

  it('y2 가 전 행 문자열이면 blankY 에만 들어간다(원래 순서 유지)', () => {
    const data = [
      { x: 1, y1: 10, y2: '월' },
      { x: 2, y1: 30, y2: '화' },
    ];
    expect(splitScatterY(data, ['y1', 'y2'], xsOf(data))).toEqual({
      drawnY: ['y1'],
      blankY: ['y2'],
    });
  });

  it('x 가 문자인 행에서만 y 가 숫자여도 점이 없어 blankY 다 — xs 포함 식이라 맞는 판정', () => {
    // X 는 마지막 행에서만 숫자(X 축 안내엔 걸리지 않게), 나머지는 문자 — y 는 값이 다 숫자인데 xs[i] null 인 행만 있어 점 0개.
    // xs 를 빼고 y 만 보면 drawn 으로 잘못 잡힌다.
    const data = [
      { x: '1월', y: 10 },
      { x: '2월', y: 20 },
      { x: 3, y: null },
    ];
    expect(splitScatterY(data, ['y'], xsOf(data))).toEqual({ drawnY: [], blankY: ['y'] });
  });

  it('data 가 비면 분리하지 않고 usedY 를 그대로 drawnY 로 준다', () => {
    // 분리하면 빈 데이터에서 설정된 계열이 범례에서 전부 사라진다
    expect(splitScatterY([], ['y1', 'y2'], [])).toEqual({ drawnY: ['y1', 'y2'], blankY: [] });
  });
});

describe('splitSeriesY (WD-1531)', () => {
  const data = [
    { x: 'a', num: 1, text: '가' },
    { x: 'b', num: 2, text: '나' },
  ];
  it('숫자로 읽히는 Y 만 drawnY, 전부 문자인 Y 는 blankY', () => {
    expect(splitSeriesY(data, ['num', 'text'])).toEqual({ drawnY: ['num'], blankY: ['text'] });
  });
  it('숫자와 문자가 섞인 Y 는 drawnY 로 남는다', () => {
    expect(splitSeriesY([{ x: 'a', num: 1 }, { x: 'b', num: 'n/a' }], ['num'])).toEqual({
      drawnY: ['num'],
      blankY: [],
    });
  });
  it('데이터가 비면 분리하지 않는다', () => {
    expect(splitSeriesY([], ['num', 'text'])).toEqual({ drawnY: ['num', 'text'], blankY: [] });
  });
  it('순서는 usedY 원래 순서를 유지한다', () => {
    expect(splitSeriesY(data, ['text', 'num'])).toEqual({ drawnY: ['num'], blankY: ['text'] });
  });
});

// WD-838: 공백뿐인 값은 빈 값이다 — 게이지·퍼널 뷰는 isNonNumericValue 가 false 일 때 안내 없이 0 으로 그린다.
describe('공백뿐인 값 (게이지·퍼널, WD-838)', () => {
  it('computeGaugeReading: 첫 값이 공백이면 던지지 않고 0 으로 읽는다', () => {
    expect(computeGaugeReading([{ v: ' ' }], { yAxis: ['v'] } as never)).toEqual({
      value: 0,
      min: 0,
      max: 100,
      invalidRange: false,
    });
  });
});

// WD-848: 최댓값 ≤ 최솟값이거나 범위가 유한하지 않으면 호·바늘 각도가 NaN 이 되므로 invalidRange 로 판정한다.
describe('computeGaugeReading 범위 판정 (WD-848)', () => {
  const read = (config: Record<string, unknown>, v = 50) =>
    computeGaugeReading([{ v }], { yAxis: ['v'], ...config } as never);

  it.each([
    ['최댓값 = 최솟값', { min: 100, max: 100 }],
    ['최댓값 < 최솟값', { min: 100, max: 60 }],
  ])('%s 이면 잘못된 범위', (_name, config) => {
    expect(read(config).invalidRange).toBe('not-increasing');
  });
  // 한쪽만 설정하면 빠진 끝은 120% 규칙으로 정하고, 이미 바르게 그리던 눈금은 그대로 둔다(WD-848)
  it.each([
    [{ min: 99 }, 83, 99, 119],
    [{ min: 100 }, 83, 100, 120],
    [{ min: 200 }, 100, 200, 240],
    [{ min: 1 }, 0.5, 1, 2],
    [{ min: -1000 }, 10, -1000, 12],
    [{ min: -50 }, -60, -50, -40],
    [{ min: 0 }, 0, 0, 100],
    [{ min: 0 }, 50, 0, 60],
    [{ max: 100 }, 50, 0, 100],
    [{ max: 100 }, -20, 0, 100],
    [{ max: -10 }, 5, -12, -10],
    [{ max: 0 }, 5, -6, 0],
    [{ max: 0 }, 0, -100, 0],
    [{ max: 0 }, -1000, -1200, 0],
    [{ max: -10 }, -50, -60, -10],
  ])('한쪽만 설정 %j 값 %s → %s ~ %s', (config, v, min, max) => {
    const r = read(config, v);
    expect(r).toMatchObject({ min, max, invalidRange: false });
    expect(r.max).toBeGreaterThan(r.min);
  });
  it('NaN·Infinity 는 비유한 범위', () => {
    expect(read({ min: 0, max: Number.NaN }).invalidRange).toBe('non-finite');
    expect(read({ min: 0, max: Infinity }).invalidRange).toBe('non-finite');
    expect(read({ min: -Infinity, max: 10 }).invalidRange).toBe('non-finite');
  });
  it('정상 범위는 잘못된 범위가 아니다', () => {
    expect(read({ min: 0, max: 100 }, 70).invalidRange).toBe(false);
  });
});

// WD-1945: recharts 는 falsy 이름을 값 컬럼 이름으로 대신하므로, 빈 이름만 「(비어 있음)」으로 바꾸는지 검증한다.
describe('chartItemName (WD-1945·WD-1981)', () => {
  it.each([null, undefined, '', '   '])('빈 이름 %j 은 (비어 있음)', (v) => {
    expect(chartItemName({ k: v }, 'k')).toBe('(비어 있음)');
  });

  it.each([0, false, '서울', ' 서울 '])('값이 있는 이름 %j 은 그 값의 글자', (v) => {
    expect(chartItemName({ k: v }, 'k')).toBe(String(v));
  });

  it('이름이 객체(위치·JSON 컬럼)면 표 셀과 같이 JSON 글자로 보인다', () => {
    const point = { type: 'Point', coordinates: [127, 37] };
    expect(chartItemName({ k: point }, 'k')).toBe('{"type":"Point","coordinates":[127,37]}');
    expect(chartItemName({ k: { v: 'x'.repeat(200) } }, 'k')).toMatch(/…$/);
  });
});

describe('axisNameFormatter (WD-1981)', () => {
  it('행 순번을 그 행의 이름으로 바꾼다 — 빈 이름은 (비어 있음), 0·불리언은 그 값의 글자', () => {
    const names = [null, '', '  ', 0, false, true, '서울'];
    const format = axisNameFormatter(names.map((k) => ({ k })), 'k');
    expect(names.map((_, i) => format(i))).toEqual([
      '(비어 있음)', '(비어 있음)', '(비어 있음)', '0', 'false', 'true', '서울',
    ]);
  });

  it('없는 순번은 빈 글자다 — 데이터가 바뀌는 사이 옛 순번으로 불려도 깨지지 않는다', () => {
    expect(axisNameFormatter([{ k: '서울' }], 'k')(3)).toBe('');
    expect(axisNameFormatter([], 'k')(undefined)).toBe('');
  });
});

// WD-852: 천 개 가까운 범주의 파이에서 눈에 안 보이는 작은 조각을 「기타」 한 조각으로 묶고 범례를 상위 항목으로 줄인다.
describe('groupSmallPieSlices (WD-852)', () => {
  /** 기본 팔레트 크기 — 조각 colorIndex 는 이 크기로 나눈 칸 번호다 */
  const SIZE = CHART_SERIES_COLORS.length;
  /** 이름·값 행 만들기 */
  const rows = (values: number[], prefix = 'c'): Record<string, unknown>[] =>
    values.map((v, i) => ({ name: `${prefix}${i}`, v }));
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

  it('0.5° 미만 조각 2개 이상을 기타 한 조각으로 끝에 묶는다', () => {
    const values = [1000, 800, ...Array.from({ length: 100 }, () => 1)];
    const r = groupSmallPieSlices(rows(values), 'name', 'v', sum(values), SIZE);
    expect(r.slices).toHaveLength(3);
    const last = r.slices[2];
    expect(last.isOther).toBe(true);
    expect(last.row.name).toBe('기타 (100개)');
    expect(last.row.v).toBe(100);
    expect(last.colorIndex).toBe(-1);
    expect(r.otherCount).toBe(100);
    expect(r.slices[0].colorIndex).toBe(0);
    expect(r.slices[1].colorIndex).toBe(1);
  });

  it('묶으면 큰 조각 색 index 를 그린 순서로 다시 매겨 이웃 조각 색이 겹치지 않는다 (리뷰 후속)', () => {
    // 큰 조각 사이에 작은 조각 7개 — 원래 index 0·8·16 이라 팔레트 8색이면 셋 다 같은 색이 되던 경우
    const smalls = Array.from({ length: 7 }, () => 0.01);
    const values = [1000, ...smalls, 900, ...smalls, 800];
    const r = groupSmallPieSlices(rows(values), 'name', 'v', sum(values), SIZE);
    expect(r.otherCount).toBe(14);
    const drawn = r.slices.filter((s) => !s.isOther);
    expect(drawn.map((s) => s.row.name)).toEqual(['c0', 'c8', 'c16']);
    expect(drawn.map((s) => s.colorIndex)).toEqual([0, 1, 2]);
    // 그린 순서로 이웃한 큰 조각은 팔레트 칸이 서로 다르다
    drawn.slice(1).forEach((sl, i) => expect(sl.colorIndex).not.toBe(drawn[i].colorIndex));
    // 범례 스와치도 같은 조각의 색 index 를 쓴다
    const legendByName = new Map(r.legend.map((l) => [l.name, l.colorIndex]));
    drawn.forEach((s) => expect(legendByName.get(String(s.row.name))).toBe(s.colorIndex));
  });

  it('원을 돌아 맞닿는 마지막·첫 큰 조각이 같은 칸이면 마지막을 다른 칸으로 옮긴다 (리뷰 후속)', () => {
    // 큰 조각 SIZE+1 개 + 작은 조각 — 마지막 큰 조각(그린 순서 SIZE)이 첫 조각과 같은 0번 칸에 걸리던 경우
    const big = Array.from({ length: SIZE + 1 }, () => 100);
    const values = [...big, 0.01, 0.01];
    const r = groupSmallPieSlices(rows(values), 'name', 'v', sum(values), SIZE);
    const slots = r.slices.filter((sl) => !sl.isOther).map((sl) => sl.colorIndex);
    expect(slots).toHaveLength(SIZE + 1);
    // 한 바퀴 이웃(마지막 → 첫 조각 포함)이 모두 다르다
    slots.forEach((slot, i) => expect(slot).not.toBe(slots[(i + 1) % slots.length]));
    // 묶지 않는 경로(작은 조각 1개 이하)도 같다
    const plain = groupSmallPieSlices(rows(big), 'name', 'v', sum(big), SIZE).slices.map((sl) => sl.colorIndex);
    plain.forEach((slot, i) => expect(slot).not.toBe(plain[(i + 1) % plain.length]));
  });

  it('경계: 정확히 0.5° 이상이면 묶지 않는다', () => {
    // total 720 에서 값 1 = 0.5° → 큰 조각, 값 0.4 는 작은 조각(2개 이상이라 묶임)
    const values = [1, 717.8, 0.4, 0.4, 0.4];
    const r = groupSmallPieSlices(rows(values), 'name', 'v', 720, SIZE);
    expect(r.otherCount).toBe(3);
    expect(r.slices).toHaveLength(3);
    expect(r.slices[0].isOther).toBe(false);
    expect(r.slices[0].row.v).toBe(1);
  });

  it('경계: 0.5° 바로 아래(0.999, total 720)는 작은 조각 묶음에 든다', () => {
    // 0.999 * 360 = 359.64 < 0.5 * 720 = 360 → 작은 조각. 0.4 와 함께 2개라 기타로 묶인다.
    const values = [719.001, 0.999, 0.4];
    const r = groupSmallPieSlices(rows(values), 'name', 'v', 720, SIZE);
    expect(r.otherCount).toBe(2);
    expect(r.slices).toHaveLength(2);
    expect(r.slices[0].row.v).toBe(719.001);
    expect(r.slices[1].isOther).toBe(true);
  });

  it('기타 합은 부동소수 오차 없이 반올림된다 (0.1 × 3 = 0.3)', () => {
    // 0.1+0.1+0.1 은 0.30000000000000004 — total 1000 에서 0.1 은 0.036° 라 모두 작은 조각이다.
    const values = [999.7, 0.1, 0.1, 0.1];
    const r = groupSmallPieSlices(rows(values), 'name', 'v', 1000, SIZE);
    expect(r.otherCount).toBe(3);
    expect(r.slices[1].row.v).toBe(0.3);
  });

  it('기타 합이 큰 정수면 반올림하지 않고 그대로 둔다 (1234567890123)', () => {
    // 정수 합에 toPrecision(12) 를 쓰면 1234567890120 으로 끝자리가 바뀐다 — 정수는 그대로 둔다.
    // total 1e15 에서 4.1e11 은 0.15° 라 모두 작은 조각이다.
    const values = [1e15, 411522630041, 411522630041, 411522630041];
    const r = groupSmallPieSlices(rows(values), 'name', 'v', sum(values), SIZE);
    expect(r.otherCount).toBe(3);
    expect(r.slices[1].row.v).toBe(1234567890123);
  });

  it('작은 조각이 1개면 묶지 않는다', () => {
    const values = [1000, 800, 1];
    const r = groupSmallPieSlices(rows(values), 'name', 'v', sum(values), SIZE);
    expect(r.otherCount).toBe(0);
    expect(r.slices).toHaveLength(3);
    expect(r.slices.some((s) => s.isOther)).toBe(false);
  });

  it('모두 작으면 기타 하나', () => {
    const values = Array.from({ length: 1000 }, () => 1);
    const r = groupSmallPieSlices(rows(values), 'name', 'v', 1000, SIZE);
    expect(r.slices).toHaveLength(1);
    expect(r.slices[0].row.name).toBe('기타 (1,000개)');
    expect(r.legend).toEqual([{ name: '기타 (1,000개)', colorIndex: -1, kind: 'other' }]);
  });

  it('범례는 큰 순 50개 + 기타(묶인 수) + 외 k개', () => {
    // 100..159 를 섞인 순서로(7 과 60 은 서로소)
    const big = Array.from({ length: 60 }, (_, i) => 100 + ((i * 7) % 60));
    const small = Array.from({ length: 900 }, () => 0.01);
    const values = [...big, ...small];
    const r = groupSmallPieSlices(rows(values), 'name', 'v', sum(values), SIZE);
    expect(r.legend).toHaveLength(52);
    expect(r.legend.slice(0, 50).every((l) => l.kind === 'slice')).toBe(true);
    const maxIdx = big.indexOf(159);
    expect(r.legend[0].name).toBe(`c${maxIdx}`);
    expect(r.legend[0].colorIndex).toBe(maxIdx % SIZE);
    expect(r.legend[50]).toEqual({ name: '기타 (900개)', colorIndex: -1, kind: 'other' });
    expect(r.legend[51]).toEqual({ name: '외 10개', colorIndex: -1, kind: 'rest' });
  });

  it('큰 조각이 50개 이하면 외 항목 없음, 안 묶었으면 기타 항목 없음', () => {
    const values = [500, 300, 200];
    const r = groupSmallPieSlices(rows(values), 'name', 'v', 1000, SIZE);
    expect(r.legend).toHaveLength(3);
    expect(r.legend.every((l) => l.kind === 'slice')).toBe(true);
  });

  it('큰 조각 60개 + 작은 조각 0개면 기타 없이 50개 + 외 10개', () => {
    const values = Array.from({ length: 60 }, (_, i) => 100 + i);
    const r = groupSmallPieSlices(rows(values), 'name', 'v', sum(values), SIZE);
    expect(r.otherCount).toBe(0);
    expect(r.legend).toHaveLength(51);
    expect(r.legend.some((l) => l.kind === 'other')).toBe(false);
    expect(r.legend[50]).toEqual({ name: '외 10개', colorIndex: -1, kind: 'rest' });
  });

  it('큰 조각 60개 + 작은 조각 1개(안 묶임)면 그 작은 조각도 후보라 외 11개', () => {
    const values = [...Array.from({ length: 60 }, (_, i) => 100 + i), 0.01];
    const r = groupSmallPieSlices(rows(values), 'name', 'v', sum(values), SIZE);
    expect(r.otherCount).toBe(0);
    expect(r.legend).toHaveLength(51);
    expect(r.legend.some((l) => l.kind === 'other')).toBe(false);
    expect(r.legend[50]).toEqual({ name: '외 11개', colorIndex: -1, kind: 'rest' });
  });

  it('이름이 「기타」인 실제 행은 일반 조각으로 남는다', () => {
    const data = [
      { name: '기타', v: 900 },
      { name: 'a', v: 1 },
      { name: 'b', v: 1 },
    ];
    const r = groupSmallPieSlices(data, 'name', 'v', 902, SIZE);
    expect(r.slices[0].row.name).toBe('기타');
    expect(r.slices[0].isOther).toBe(false);
    expect(r.slices[1].isOther).toBe(true);
  });

  it('빈 이름은 범례에 (비어 있음) 으로 싣는다 (WD-1945)', () => {
    const data = [{ name: null, v: 30 }, { name: '', v: 20 }, { name: 0, v: 10 }];
    const r = groupSmallPieSlices(data, 'name', 'v', 60, SIZE);
    expect(r.legend.map((l) => l.name)).toEqual(['(비어 있음)', '(비어 있음)', '0']);
  });

  it('total 0 이면 그대로', () => {
    const r = groupSmallPieSlices(rows([0, 0, 0]), 'name', 'v', 0, SIZE);
    expect(r.otherCount).toBe(0);
    expect(r.slices).toHaveLength(3);
  });
});

// WD-1285: 막대 차트는 앞 100개 행만 그린다.
describe('limitBarRows', () => {
  const make = (n: number) => Array.from({ length: n }, (_, i) => ({ i }));

  it('0행이면 빈 결과', () => {
    expect(limitBarRows([])).toEqual({ rows: [], total: 0, truncated: false });
  });

  it('100행이면 자르지 않고 같은 참조를 돌려준다', () => {
    const data = make(100);
    const r = limitBarRows(data);
    expect(r.truncated).toBe(false);
    expect(r.rows).toBe(data);
  });

  it('101행이면 100개로 자르고 total 은 101', () => {
    const r = limitBarRows(make(101));
    expect(r.rows).toHaveLength(100);
    expect(r.total).toBe(101);
    expect(r.truncated).toBe(true);
  });

  it('1,000행이면 앞 100개를 순서대로 남긴다', () => {
    const data = make(1000);
    const r = limitBarRows(data);
    expect(r.rows).toHaveLength(100);
    expect(r.rows[0]).toBe(data[0]);
    expect(r.rows[99]).toBe(data[99]);
  });
});

// WD-1944: 값 컬럼이 모두 비어 그릴 것이 없는지 판정한다.
describe('hasNoValueToDraw (WD-1944)', () => {
  const config = { xAxis: 'n', yAxis: ['v'] };
  const rows = (vs: unknown[]) => vs.map((v) => ({ n: 'a', v }));

  it.each(['GAUGE', 'TREEMAP', 'FUNNEL', 'WATERFALL'] as const)('%s: 값이 모두 비었으면 참', (type) => {
    expect(hasNoValueToDraw(type, config, rows([null, undefined, '', '  ']))).toBe(true);
  });

  it.each(['GAUGE', 'TREEMAP', 'FUNNEL', 'WATERFALL'] as const)('%s: 일부 행만 비었으면 거짓', (type) => {
    expect(hasNoValueToDraw(type, config, rows([null, 5]))).toBe(false);
  });

  it.each(['GAUGE', 'FUNNEL', 'WATERFALL'] as const)('%s: 실제 0 은 값으로 본다', (type) => {
    expect(hasNoValueToDraw(type, config, rows([0, null]))).toBe(false);
  });

  it('트리맵은 0 이하와 빈 값뿐이면 참, 양수가 하나라도 있으면 거짓', () => {
    expect(hasNoValueToDraw('TREEMAP', config, rows([0, '0', null]))).toBe(true);
    expect(hasNoValueToDraw('TREEMAP', config, rows([-5, '-3', null]))).toBe(true);
    expect(hasNoValueToDraw('TREEMAP', config, rows([-5, 0, 2]))).toBe(false);
  });

  it('숫자 아닌 값은 빈 값이 아니다', () => {
    expect(hasNoValueToDraw('TREEMAP', config, rows(['서울']))).toBe(false);
  });

  it.each(['BAR', 'PIE'] as const)('%s 는 판정 대상이 아니다', (type) => {
    expect(hasNoValueToDraw(type, config, rows([null]))).toBe(false);
  });

  it('행이 없으면 거짓', () => {
    expect(hasNoValueToDraw('GAUGE', config, [])).toBe(false);
  });

  const heat = { xAxis: 'r', yAxis: ['c'], valueColumn: 'v' };
  const heatRows = (vs: unknown[]) => vs.map((v, i) => ({ r: 'r' + i, c: 'c', v }));
  it('히트맵: 값이 모두 비면 참, 0 이나 값이 하나라도 있으면 거짓 (WD-2021)', () => {
    expect(hasNoValueToDraw('HEATMAP', heat, heatRows([null, '', ' ']))).toBe(true);
    expect(hasNoValueToDraw('HEATMAP', heat, heatRows([null, 0]))).toBe(false);
    expect(hasNoValueToDraw('HEATMAP', heat, heatRows([null, '서울']))).toBe(false);
  });
  it('히트맵: 매핑이 비었거나 겹치면 거짓 — 뷰의 매핑 안내가 먼저다 (WD-2021)', () => {
    expect(hasNoValueToDraw('HEATMAP', { xAxis: 'r', yAxis: ['c'] }, heatRows([null]))).toBe(false);
    expect(hasNoValueToDraw('HEATMAP', { ...heat, xAxis: 'v' }, heatRows([null]))).toBe(false);
  });

  const candle = { xAxis: 'd', yAxis: [], open: 'o', high: 'h', low: 'l', close: 'c' };
  const ok = { d: '1', o: 10, h: 20, l: 5, c: 15 };
  it('캔들스틱: 네 컬럼이 모든 행에서 비면 참, 값이 하나라도 있으면 거짓 — 값 표를 보여야 한다 (WD-2021)', () => {
    const blank = { d: '1', o: null, h: '', l: ' ', c: undefined };
    expect(hasNoValueToDraw('CANDLESTICK', candle, [blank, blank])).toBe(true);
    expect(hasNoValueToDraw('CANDLESTICK', candle, [blank, { ...blank, c: 0 }])).toBe(false);
    expect(hasNoValueToDraw('CANDLESTICK', candle, [{ ...ok, l: null }, { ...ok, o: ' ' }])).toBe(false);
    expect(hasNoValueToDraw('CANDLESTICK', candle, [{ ...ok, l: null }, ok])).toBe(false);
    expect(hasNoValueToDraw('CANDLESTICK', candle, [{ d: '1', o: 0, h: 0, l: 0, c: 0 }])).toBe(false);
  });
  it('캔들스틱: 매핑이 비었거나 문자 값이 있으면 거짓 — 뷰의 안내가 먼저다 (WD-2021)', () => {
    expect(hasNoValueToDraw('CANDLESTICK', { ...candle, low: undefined }, [{ ...ok, l: null }])).toBe(false);
    expect(hasNoValueToDraw('CANDLESTICK', candle, [{ ...ok, l: null, h: '가' }])).toBe(false);
  });
});

// WD-2032: 선·영역 차트의 날짜 X축을 쿼리 순서와 상관없이 이른 날짜부터 그리기 위한 정렬.
describe('sortRowsByDate (WD-2032)', () => {
  // 정렬 뒤 행이 원래 몇 번째였는지의 순번 목록
  const order = (xs: unknown[]) =>
    sortRowsByDate(
      xs.map((d, i) => ({ d, i })),
      'd',
    ).rows.map((r) => r.i);

  it('이른 날짜부터 옮긴다', () => {
    expect(order(['2026-01-03', '2026-01-05', '2026-01-01', '2026-01-02'])).toEqual([2, 3, 0, 1]);
    expect(order(['2026-01-03', '2026-01-02', '2026-01-01'])).toEqual([2, 1, 0]); // 내림차순
  });

  it('시각까지 비교한다 — 날짜만 있으면 0시, 밀리초 아래 자리도 본다', () => {
    expect(order(['2026-01-01T14:00:00', '2026-01-01T09:30:00', '2026-01-01'])).toEqual([2, 1, 0]);
    expect(order(['2026-01-01 14:00', '2026-01-01 09:30'])).toEqual([1, 0]); // 공백 구분·초 없음
    expect(
      order(['2026-01-01T00:00:00.1234569', '2026-01-01T00:00:00.1234561', '2026-01-01T00:00:00.12']),
    ).toEqual([2, 1, 0]);
    expect(order(['2026-01-01T00:00:00.5', '2026-01-01T00:00:00.12'])).toEqual([1, 0]); // 자릿수가 다른 소수
  });

  it('시간대가 있으면 글자순이 아니라 실제 시점순이다', () => {
    expect(order(['2026-01-01T01:00:00Z', '2026-01-01T09:00:00+09:00'])).toEqual([1, 0]);
    expect(order(['2026-01-01T09:00:00+0900', '2025-12-31T23:00:00+00'])).toEqual([1, 0]);
    expect(order(['2026-01-01T00:00:00-05:00', '2026-01-01T04:00:00Z'])).toEqual([1, 0]); // 음수 시간대(05:00Z > 04:00Z)
    expect(order(['2026-01-01T00:15:00Z', '2026-01-01T05:30:00+05:30'])).toEqual([1, 0]); // 반시간 시간대(00:15Z > 00:00Z)
  });

  it('빈 값은 맨 뒤에 받은 순서로, 같은 날짜는 받은 순서를 지킨다', () => {
    expect(order([null, '2026-01-02', '', '2026-01-01', '  '])).toEqual([3, 1, 0, 2, 4]);
    expect(order(['2026-01-02', '2026-01-01', '2026-01-02', '2026-01-01'])).toEqual([1, 3, 0, 2]);
  });

  it('연도 0001 을 1900년대로 읽지 않는다', () => {
    expect(order(['1970-01-01', '0001-01-01'])).toEqual([1, 0]);
  });

  it.each<[string, unknown[]]>([
    ['날짜 아닌 값이 섞임', ['2026-01-02', '2026-01-01', '합계']],
    [
      '뒤쪽 행에만 날짜 아닌 값',
      [...Array.from({ length: 12 }, (_, i) => `2026-01-${String(12 - i).padStart(2, '0')}`), '합계'],
    ],
    ['연-월', ['2026-02', '2026-01']],
    ['날짜 뒤에 글자', ['2026-01-08 주간', '2026-01-01 주간']],
    ['달력에 없는 날짜', ['2026-02-30', '2026-01-01']],
    ['없는 시각', ['2026-01-01T25:00', '2026-01-01T01:00']],
    ['시간대 섞임', ['2026-01-02T00:00:00Z', '2026-01-01T00:00:00']],
    ['시간대 있는 값과 날짜만', ['2026-01-02T00:00:00Z', '2026-01-01']],
    ['빈 값뿐', [null, '']],
    ['숫자', [3, 1, 2]],
    ['글자', ['b', 'a']],
    ['행 없음', []],
    ['이미 순서가 맞음', ['2026-01-01', '2026-01-02', null]],
  ])('%s — 받은 배열을 그대로 돌려준다', (_, xs) => {
    const rows = xs.map((d) => ({ d }));
    expect(sortRowsByDate(rows, 'd').rows).toBe(rows);
  });

  it('exactValues 를 행과 함께 옮기고 받은 값은 바꾸지 않는다', () => {
    const rows = [
      { d: '2026-01-02', v: 1 },
      { d: '2026-01-01', v: 2 },
      { d: '2026-01-03', v: 3 },
    ];
    const exact = { '0': { v: '9007199254740993' }, '2': { v: '3.00000000000000000001' } };
    const sorted = sortRowsByDate(rows, 'd', exact);
    expect(sorted.rows).toEqual([rows[1], rows[0], rows[2]]);
    expect(sorted.exactValues).toEqual({ '1': exact['0'], '2': exact['2'] });
    expect(rows.map((r) => r.d)).toEqual(['2026-01-02', '2026-01-01', '2026-01-03']);
    expect(exact).toEqual({ '0': { v: '9007199254740993' }, '2': { v: '3.00000000000000000001' } });
    expect(sortRowsByDate(rows, 'd').exactValues).toBeUndefined();

    const inOrder = [rows[1], rows[0]];
    expect(sortRowsByDate(inOrder, 'd', exact)).toEqual({ rows: inOrder, exactValues: exact });
    expect(sortRowsByDate(inOrder, 'd', exact).exactValues).toBe(exact);
  });
});

// WD-2022: 행·열이 같은 데이터를 고른 계산으로 합친다 — 그림과 대체 표가 함께 쓰는 함수다.
describe('aggregateHeatmap — 2^53 밖 큰 정수 이름 (WD-2022)', () => {
  const config = { xAxis: 'r', yAxis: ['c'], valueColumn: 'v' };
  // 서버에서 다른 두 ID 는 브라우저에 같은 숫자로 도착한다 — 원문만 서로 다르다
  const data = [
    { r: Number('9007199254740992'), c: '월', v: 1 },
    { r: Number('9007199254740993'), c: '월', v: 2 },
  ];

  it('원문이 다르면 다른 행이고 이름은 원문이다', () => {
    const g = aggregateHeatmap(data, config, { 0: { r: '9007199254740992' }, 1: { r: '9007199254740993' } });
    expect(g.cells.map((c) => c.value)).toEqual([1, 2]);
    expect(g.overlapCount).toBe(0);
    expect(g.cells.map((c) => g.names.get(c.rowId))).toEqual(['9007199254740992', '9007199254740993']);
  });

  it('원문이 같으면 합친다(열도 같은 규칙)', () => {
    const swapped = data.map(({ r, c, v }) => ({ r: c, c: r, v }));
    const g = aggregateHeatmap(swapped, config, { 0: { c: '9007199254740993' }, 1: { c: '9007199254740993' } });
    expect(g.cells.map((c) => c.value)).toEqual([3]);
    expect(g.overlapCount).toBe(1);
  });

  it('배열 칸은 잘린 이름이 같아도 원문 전체로 나누고 이름은 지금처럼 자른다', () => {
    const long = Array.from({ length: 40 }, () => 1);
    const rows = [
      { r: [...long, 2], c: '월', v: 1 },
      { r: [...long, 2], c: '월', v: 2 },
    ];
    const g = aggregateHeatmap(rows, config, {
      0: { r: JSON.stringify([...long, 2]) },
      1: { r: JSON.stringify([...long, 3]) },
    });
    expect(g.cells).toHaveLength(2);
    expect(g.names.get(g.cells[0].rowId)).toBe(chartItemName(rows[0], 'r'));
  });
});

describe('aggregateHeatmap — 겹친 칸 계산 (WD-2022)', () => {
  const config = (agg?: HeatmapAggregation) => ({ xAxis: 'r', yAxis: ['c'], valueColumn: 'v', valueAggregation: agg });
  // 모든 값이 (서울, 월) 한 칸에 겹치는 데이터
  const grid = (values: unknown[], agg?: HeatmapAggregation) =>
    aggregateHeatmap(values.map((v) => ({ r: '서울', c: '월', v })), config(agg));
  const value = (values: unknown[], agg?: HeatmapAggregation) => grid(values, agg).cells[0].value;

  it('계산 종류와 이름, 설정이 없으면 합계', () => {
    expect(HEATMAP_AGGREGATIONS.map((a) => HEATMAP_AGGREGATION_LABELS[a])).toEqual(['합계', '평균', '최댓값', '최솟값', '개수']);
    expect(getHeatmapAggregation(config())).toBe('sum');
    expect(getHeatmapAggregation(config('max'))).toBe('max');
  });

  it.each([
    [undefined, 20],
    ['sum', 20],
    ['avg', 10],
    ['max', 13],
    ['min', 7],
    ['count', 2],
  ] as const)('7과 13 — %s → %s', (agg, expected) => {
    const g = grid([7, 13], agg);
    expect(g.cells).toEqual([{ rowId: '"서울"', colId: '"월"', value: expected, count: 2, sourceIndex: 0 }]);
    expect(g.overlapCount).toBe(1);
    expect(g.overflow).toBe(false);
  });

  it('빈 값은 계산·개수에 넣지 않는다', () => {
    const values = [7, null, '', '  '];
    expect(value(values, 'avg')).toBe(7);
    expect(value(values, 'count')).toBe(1);
    expect(value(values, 'sum')).toBe(7);
    expect(grid(values).cells[0]).toMatchObject({ count: 1, sourceIndex: 0 });
    expect(grid(values).overlapCount).toBe(0);
  });

  it('원문을 찾는 행은 빈 값이 아닌 첫 행이다', () => {
    expect(grid([null, 7]).cells[0].sourceIndex).toBe(1);
    expect(grid([null, 7, 8]).cells[0].sourceIndex).toBe(1);
  });

  it.each(HEATMAP_AGGREGATIONS)('값이 모두 빈 칸은 %s 에서도 빈 칸(null)', (agg) => {
    const g = grid([null, ''], agg);
    expect(g.cells[0]).toMatchObject({ value: null, count: 0, sourceIndex: 0 });
    expect(g.overlapCount).toBe(0);
    expect(g.overflow).toBe(false);
  });

  it('합이 0 이면 -0 이 아니라 0 이다', () => {
    // 0.3 - 0.1 - 0.2 는 이진 오차로 아주 작은 음수가 되어 반올림하면 -0 이 된다
    expect(Object.is(value([0.3, -0.1, -0.2], 'sum'), 0)).toBe(true);
  });

  it('0 은 값이다', () => {
    expect(grid([0, 10], 'avg').cells[0]).toMatchObject({ value: 5, count: 2 });
  });

  it.each([
    [[0.1, 0.2], 'sum', 0.3],
    [['0.10', '0.2'], 'sum', 0.3],
    [[1, 2, 2], 'avg', 1.67],
    [[1e-7, 2e-7], 'sum', 3e-7],
    [[0.25, -0.5], 'avg', -0.125],
    [[1, 1, 1.01, 1.01], 'avg', 1.005],
    [['10.500000', '10.000000', '10.000000'], 'avg', 10.167],
    [[9007199254740991, 0], 'sum', 9007199254740991],
    [[-1, 1], 'sum', 0],
    // 정수부가 길어도 겹친 값에 있던 소수 자리는 남는다(유효숫자 15자리로 먼저 다듬으면 …4.6 이 된다)
    [[12345678901234.56, 0.01], 'sum', 12345678901234.57],
  ] as const)('소수 자리: %j %s → %s', (values, agg, expected) => {
    expect(value([...values], agg)).toBe(expected);
  });

  it('반올림 경계는 0 에서 먼 쪽으로 반올림한다', () => {
    // 199건 1 과 1건 2 → 1.005 → 정수라 소수 두 자리
    const values = [...Array<number>(199).fill(1), 2];
    expect(value(values, 'avg')).toBe(1.01);
    expect(value(values.map((v) => -v), 'avg')).toBe(-1.01);
  });

  it('겹치지 않은 칸은 받은 값 그대로', () => {
    expect(value([0.123456789], 'sum')).toBe(0.123456789);
    expect(value([0.123456789], 'avg')).toBe(0.123456789);
  });

  it('합이 넘치면 overflow, 평균은 넘치지 않는다', () => {
    expect(grid([1e308, 1e308], 'sum').overflow).toBe(true);
    const avg = grid([1e308, 1e308], 'avg');
    expect(avg.cells[0].value).toBe(1e308);
    expect(avg.overflow).toBe(false);
  });

  it('행·열은 원본 값으로 묶는다 — null·빈 문자열·공백은 서로 다른 칸, 이름은 (비어 있음) (WD-1981)', () => {
    const g = aggregateHeatmap(
      [null, '', ' '].map((r) => ({ r, c: '월', v: 1 })),
      config(),
    );
    expect(g.cells).toHaveLength(3);
    expect(g.cells.map((c) => g.names.get(c.rowId))).toEqual(['(비어 있음)', '(비어 있음)', '(비어 있음)']);
    expect(g.names.get(g.cells[0].colId)).toBe('월');
  });

  it('칸은 처음 나온 행 순서다', () => {
    const g = aggregateHeatmap(
      ['서울', '부산', '서울'].map((r) => ({ r, c: '월', v: 1 })),
      config(),
    );
    expect(g.cells.map((c) => c.rowId)).toEqual(['"서울"', '"부산"']);
    expect(g.cells.map((c) => c.value)).toEqual([2, 1]);
  });
});

describe('limitScatterGroups — 산점도 그룹 상한 (WD-2058)', () => {
  /** 점 수만 다른 그룹 — 이름은 만든 순서 */
  const make = (sizes: number[]) => sizes.map((n, i) => ({ name: `g${i}`, data: Array<number>(n).fill(0) }));

  it('상한은 50 이고, 50개·51개(나머지가 하나뿐)는 묶지 않고 같은 배열을 돌려준다', () => {
    expect(SCATTER_GROUP_LIMIT).toBe(50);
    for (const n of [50, 51]) {
      const groups = make(Array<number>(n).fill(1));
      const { kept, rest } = limitScatterGroups(groups);
      expect(kept).toBe(groups);
      expect(rest).toEqual([]);
    }
  });

  it('52개면 50개를 남기고 2개를 묶는다 — 점 수가 같으면 앞선 것이 남는다', () => {
    const groups = make(Array<number>(52).fill(1));
    const { kept, rest } = limitScatterGroups(groups);
    expect(kept).toEqual(groups.slice(0, 50));
    expect(rest).toEqual(groups.slice(50));
  });

  it('점 많은 그룹이 뒤에 있어도 남고, 남긴 것과 나머지는 원래 순서다 — 점 없는 그룹은 세지 않는다', () => {
    const groups = make([0, 1, 5, 0, 1, 9, 2]);
    const { kept, rest } = limitScatterGroups(groups, 3);
    expect(kept.map((g) => g.name)).toEqual(['g2', 'g5', 'g6']);
    expect(rest.map((g) => g.name)).toEqual(['g1', 'g4']);
  });

  it.each([3, 60])('점 없는 그룹은 그룹이 %i개여도 똑같이 뺀다', (n) => {
    const groups = make([0, ...Array<number>(n).fill(1)]);
    const { kept, rest } = limitScatterGroups(groups);
    expect([...kept, ...rest]).toEqual(expect.arrayContaining(groups.slice(1)));
    expect([...kept, ...rest]).toHaveLength(n);
  });

  it('기타 라벨과 안내 문구', () => {
    expect(otherLabel(950)).toBe('기타 (950개)');
    expect(otherLabel(1500)).toBe('기타 (1,500개)');
    expect(scatterGroupNotice(1000, 50)).toBe(
      '그룹이 1,000개라 점이 많은 50개만 따로 표시하고 나머지 950개는 「기타」로 묶었습니다',
    );
  });
});
