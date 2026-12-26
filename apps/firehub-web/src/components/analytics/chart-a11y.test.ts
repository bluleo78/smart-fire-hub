import { describe, expect, it } from 'vitest';

import {
  buildChartAccessibleName,
  buildChartDataTable,
} from './chart-a11y';
import { formatChartCellValue } from './chart-derived-data';
import { getChartUsedColumns } from './chart-missing-columns';

describe('buildChartAccessibleName (WD-826)', () => {
  it('제목이 없으면 타입 라벨과 축 정보로 만든다', () => {
    expect(buildChartAccessibleName('BAR', { xAxis: 'period', yAxis: ['amount'] })).toBe(
      '막대 차트: period별 amount',
    );
    expect(buildChartAccessibleName('LINE', { xAxis: 'd', yAxis: ['a', 'b'] })).toBe(
      '꺾은선 차트: d별 a, b',
    );
  });

  it('제목이 있으면 「제목」 타입 라벨 형태다', () => {
    expect(
      buildChartAccessibleName('BAR', { xAxis: 'period', yAxis: ['amount'] }, '매출 추이'),
    ).toBe('「매출 추이」 막대 차트');
  });

  it('공백뿐인 제목은 없는 것으로 본다', () => {
    expect(buildChartAccessibleName('BAR', { xAxis: 'period', yAxis: ['amount'] }, '   ')).toBe(
      '막대 차트: period별 amount',
    );
  });

  it('축 정보가 없으면 타입 라벨만 쓴다', () => {
    expect(buildChartAccessibleName('GAUGE', { xAxis: '', yAxis: [] })).toBe('게이지');
  });
});

describe('buildChartDataTable — 큰 수 원문 (WD-1972)', () => {
  // 서버 원문과, 브라우저 double 이 그것을 깎아 읽은 숫자
  const EXACT = '9007199254740993';
  const N = 9007199254740992;
  const build = (
    type: Parameters<typeof buildChartDataTable>[0],
    config: Parameters<typeof buildChartDataTable>[1],
    data: Record<string, unknown>[],
    exactValues?: Record<string, Record<string, string>>,
  ) => buildChartDataTable(type, config, Object.keys(data[0]), data, 'N', exactValues);

  it('BAR: X·Y 칸은 원문을 보이고 원문이 없는 행은 그대로이며 받은 행은 바꾸지 않는다', () => {
    const data = [{ k: N, v: N }, { k: 1, v: 0.1 + 0.2 }];
    const t = build('BAR', { xAxis: 'k', yAxis: ['v'] }, data, { '0': { k: EXACT, v: EXACT } });
    expect(t.rows).toEqual([[EXACT, EXACT], ['1', '0.3']]);
    expect(data[0]).toEqual({ k: N, v: N });
  });

  it('BAR: 컬럼 이름이 constructor 이고 원문 맵에 그 칸이 없으면 원래 값이다', () => {
    const t = build('BAR', { xAxis: 'constructor', yAxis: ['v'] }, [{ constructor: '가', v: N }], { '0': { v: EXACT } });
    expect(t.rows).toEqual([['가', EXACT]]);
  });

  it('PIE: 앞 행이 빠져도 원문이 제 행에 붙고 비율은 숫자로 계산한다', () => {
    const data = [{ k: 'a', v: -1 }, { k: 'b', v: null }, { k: 'c', v: N }, { k: 'd', v: N }];
    const t = build('PIE', { xAxis: 'k', yAxis: ['v'] }, data, { '2': { v: EXACT } });
    expect(t.rows).toEqual([['c', EXACT, '50.0%'], ['d', String(N), '50.0%']]);
  });

  it('PIE: 이름 칸의 원문도 보인다', () => {
    const t = build('PIE', { xAxis: 'k', yAxis: ['v'] }, [{ k: N, v: 1 }], { '0': { k: EXACT } });
    expect(t.rows).toEqual([[EXACT, '1', '100.0%']]);
  });

  it('SCATTER: 그리지 않는 행이 앞에 있어도 원문이 제 행에 붙는다', () => {
    const data = [{ x: 'a', y: 1 }, { x: 1, y: N }];
    const t = build('SCATTER', { xAxis: 'x', yAxis: ['y'] }, data, { '1': { y: EXACT } });
    expect(t.rows).toEqual([['1', EXACT]]);
  });

  it('WATERFALL: 이름·증감은 원문, 누적은 계산값', () => {
    const t = build('WATERFALL', { xAxis: 'k', yAxis: ['v'] }, [{ k: N, v: N }], { '0': { k: EXACT, v: EXACT } });
    expect(t.rows).toEqual([[EXACT, EXACT, String(N)]]);
  });

  it('GAUGE: 값은 원문, 범위는 계산값', () => {
    const t = build('GAUGE', { xAxis: '', yAxis: ['v'] }, [{ v: N }], { '0': { v: EXACT } });
    expect(t.rows).toEqual([[EXACT, '0', String(Math.ceil(N * 1.2))]]);
  });

  it('BOXPLOT: 통계 칸은 별칭(q0)으로 읽은 칸까지 원문', () => {
    const data = [{ k: 'a', q0: N, q1: 2, median: N, q3: 4, max: 5 }];
    const t = build('BOXPLOT', { xAxis: 'k', yAxis: [] }, data, { '0': { q0: EXACT, median: EXACT } });
    expect(t.rows).toEqual([['a', EXACT, '2', EXACT, '4', '5']]);
  });

  // 운영 executor 의 NUMERIC 과 AI 챗 rows 는 원문 맵 없이 글자로 온다 — 숫자로 바꿔 그리는 차트의 값 표도 원문을 보여야 한다
  it.each([EXACT, '123456789012.123456', '1234567890.123456'])('원문 맵 없이 글자로 온 값도 원문을 보인다: %s', (text) => {
    const xy = { xAxis: 'k', yAxis: ['v'] };
    const data = [{ k: 'a', v: text }];
    expect(build('PIE', xy, data).rows[0]).toEqual(['a', text, '100.0%']);
    expect(build('WATERFALL', xy, data).rows[0][1]).toBe(text);
    expect(build('GAUGE', xy, data).rows[0][0]).toBe(text);
    const stats = [{ k: 'a', min: text, q1: text, median: text, q3: text, q4: text }];
    expect(build('BOXPLOT', { xAxis: 'k', yAxis: [] }, stats).rows).toEqual([['a', text, text, text, text, text]]);
  });

  it('PIE: X 와 Y 가 같은 컬럼이면 이름과 값 모두 원문을 보인다', () => {
    expect(build('PIE', { xAxis: 'v', yAxis: ['v'] }, [{ v: EXACT }]).rows[0].slice(0, 2)).toEqual([EXACT, EXACT]);
  });

  it('배열 칸의 긴 원문은 원문이 없을 때처럼 80자에서 자른다', () => {
    const text = `[${Array(20).fill(EXACT).join(',')}]`;
    const config = { xAxis: 'k', yAxis: ['v'] };
    const data = [{ k: Array(20).fill(N), v: 1 }];
    const t = buildChartDataTable('BAR', config, ['k', 'v'], data, 'x', { '0': { k: text } });
    expect(t.rows[0][0]).toBe(`${text.slice(0, 80)}…`);
  });

  it('값이 같은 글자("1.50")는 지금처럼 숫자로 보인다', () => {
    expect(build('PIE', { xAxis: 'k', yAxis: ['v'] }, [{ k: 'a', v: '1.50' }]).rows).toEqual([['a', '1.5', '100.0%']]);
  });

  it('HISTOGRAM: 원문을 넘겨도 결과가 같다', () => {
    const data = [{ v: 1 }, { v: N }];
    const config = { xAxis: 'v', yAxis: [] };
    expect(build('HISTOGRAM', config, data, { '1': { v: EXACT } })).toEqual(build('HISTOGRAM', config, data));
  });

  it('101행 BAR: 인덱스 99 의 원문이 표의 마지막 행에 보인다', () => {
    const data = Array.from({ length: 101 }, (_, i) => ({ k: `k${i}`, v: i === 99 ? N : i }));
    const t = build('BAR', { xAxis: 'k', yAxis: ['v'] }, data, { '99': { v: EXACT } });
    expect(t.rows).toHaveLength(100);
    expect(t.rows[99]).toEqual(['k99', EXACT]);
  });
});

describe('buildChartDataTable (WD-826)', () => {
  const config = { xAxis: 'period', yAxis: ['amount'] };

  it('설정이 쓰는 컬럼만 열로 삼고 값을 문자열로 바꾼다', () => {
    const data = [
      { period: '상반기', amount: 10, extra: 1 },
      { period: '하반기', amount: 20, extra: 2 },
    ];
    expect(buildChartDataTable('BAR', config, ['period', 'amount', 'extra'], data, 'N')).toEqual({
      caption: 'N 데이터',
      headers: ['period', 'amount'],
      rows: [
        ['상반기', '10'],
        ['하반기', '20'],
      ],
    });
  });

  it('x 와 y[0] 가 같아도 열을 중복하지 않는다', () => {
    const table = buildChartDataTable(
      'BAR',
      { xAxis: 'a', yAxis: ['a', 'b'] },
      ['a', 'b'],
      [{ a: 1, b: 2 }],
      'N',
    );
    expect(table.headers).toEqual(['a', 'b']);
  });

  it('설정이 비어 있으면 결과 컬럼 전체를 쓴다', () => {
    const table = buildChartDataTable('BAR', { xAxis: '', yAxis: [] }, ['c1', 'c2'], [], 'N');
    expect(table.headers).toEqual(['c1', 'c2']);
  });

  /**
   * 시리즈 차트(막대·꺾은선·영역·레이더)에서 숫자가 아닌 Y 는 스크린리더 표에서도 빼야 한다 —
   * 뷰(범례·안내 줄)와 같은 판정(splitSeriesY)으로 표와 화면이 같은 계열을 여겨야 어긋나지 않게(WD-1531).
   */
  describe('그리지 않는 Y 계열 빼기 (WD-1531)', () => {
    it('BAR: 숫자 아닌 Y 컬럼은 머리글에서 빼고 캡션에 이유를 적는다 (WD-1531)', () => {
      const data = [{ sales: 1, month: '1월' }, { sales: 2, month: '2월' }];
      const table = buildChartDataTable('BAR', { xAxis: 'sales', yAxis: ['month'] }, ['sales', 'month'], data, '막대 차트');
      expect(table.headers).toEqual(['sales']);
      expect(table.caption).toContain('Y축 month 표시 안 함 — 숫자 아님');
    });

    it('BAR: Y 컬럼이 X 와 같으면 머리글에서 빼지 않는다 (WD-1531)', () => {
      // X=fruit, Y=fruit 처럼 같은 이름일 때 머리글에서 통째로 빼면 범주 축이 표에서 사라진다 —
      // 범주 축은 실제로 화면에 남으므로 표에서도 남겨야 한다(WD-1531 리뷰 초점)
      const data = [{ fruit: '사과' }, { fruit: '바나나' }];
      const table = buildChartDataTable('BAR', { xAxis: 'fruit', yAxis: ['fruit'] }, ['fruit'], data, '막대 차트');
      expect(table.headers).toEqual(['fruit']);
      // X 와 같은 빈 Y 는 머리글에 남으므로 캡션이 "표시 안 함" 이라고 말하면 자기 표와 어긋난다(심리 승인 결정)
      expect(table.caption).not.toContain('표시 안 함');
    });
  });

  it.each(['BAR', 'LINE', 'AREA', 'RADAR', 'TREEMAP', 'FUNNEL'] as const)('%s: 빈 이름 칸은 (비어 있음), 값 칸은 그대로 (WD-1981)', (type) => {
    const data = [
      { k: null, v: 4 },
      { k: '', v: null },
      { k: '  ', v: 3 },
      { k: 0, v: 2 },
      { k: false, v: 1 },
    ];
    const t = buildChartDataTable(type, { xAxis: 'k', yAxis: ['v'] }, ['k', 'v'], data, 'N');
    expect(t.rows).toEqual([
      ['(비어 있음)', '4'],
      ['(비어 있음)', ''],
      ['(비어 있음)', '3'],
      ['0', '2'],
      ['false', '1'],
    ]);
  });

  it('히트맵은 행·열 이름 칸을 모두 채우고 값 칸은 그대로 둔다 (WD-1981)', () => {
    const data = [{ r: null, c: '월', v: null }, { r: '09시', c: '', v: 3 }];
    const t = buildChartDataTable('HEATMAP', { xAxis: 'r', yAxis: ['c'], valueColumn: 'v' }, ['r', 'c', 'v'], data, 'N');
    expect(t.rows).toEqual([['(비어 있음)', '월', ''], ['09시', '(비어 있음)', '3']]);
  });

  describe('히트맵 겹친 칸 계산 (WD-2022)', () => {
    const heat = { xAxis: 'r', yAxis: ['c'], valueColumn: 'v' };
    const data = [{ r: '서울', c: '월', v: 7 }, { r: '서울', c: '월', v: 13 }, { r: '부산', c: '월', v: 5 }];
    const build = (
      config: Parameters<typeof buildChartDataTable>[1],
      rows: Record<string, unknown>[],
      exactValues?: Record<string, Record<string, string>>,
    ) => buildChartDataTable('HEATMAP', config, ['r', 'c', 'v'], rows, 'N', exactValues);

    it('겹친 칸은 합쳐 한 행으로 싣고 캡션에 알린다', () => {
      expect(build(heat, data)).toEqual({
        caption: 'N 데이터 (겹친 칸 1개는 합계)',
        headers: ['r', 'c', 'v'],
        rows: [['서울', '월', '20'], ['부산', '월', '5']],
      });
      const avg = build({ ...heat, valueAggregation: 'avg' }, data);
      expect(avg.rows[0]).toEqual(['서울', '월', '10']);
      expect(avg.caption).toBe('N 데이터 (겹친 칸 1개는 평균)');
    });

    it('큰 소수의 합도 그림과 같은 값으로 싣는다', () => {
      const t = build(heat, [{ r: '서울', c: '월', v: 12345678901234.56 }, { r: '서울', c: '월', v: 0.01 }]);
      expect(t.rows).toEqual([['서울', '월', '12345678901234.57']]);
    });

    it('개수는 머리글·캡션에 밝힌다', () => {
      expect(build({ ...heat, valueAggregation: 'count' }, data)).toEqual({
        caption: 'N 데이터 (칸마다 데이터 개수)',
        headers: ['r', 'c', 'v (개수)'],
        rows: [['서울', '월', '2'], ['부산', '월', '1']],
      });
    });

    it('겹친 칸이 없으면 꼬리가 없고 값은 원문 그대로다', () => {
      const t = build(heat, [{ r: '서울', c: '월', v: 123456789012.12346 }], { '0': { v: '123456789012.123456' } });
      expect(t.caption).toBe('N 데이터');
      expect(t.rows).toEqual([['서울', '월', '123456789012.123456']]);
    });

    it('이름 칸의 원문도 보인다', () => {
      const t = build(heat, [{ r: 9007199254740992, c: '월', v: 1 }], { '0': { r: '9007199254740993' } });
      expect(t.rows).toEqual([['9007199254740993', '월', '1']]);
    });

    it('겹친 칸에 원문이 있어도 값은 그림과 같은 계산 값이다', () => {
      const rows = [{ r: '서울', c: '월', v: 9007199254740992 }, { r: '서울', c: '월', v: 0 }];
      const t = build(heat, rows, { '0': { v: '9007199254740993' } });
      expect(t.rows).toEqual([['서울', '월', '9007199254740992']]);
    });

    it('빈 값은 빼고 계산하며 모두 비면 빈 칸이다', () => {
      const t = build(heat, [
        { r: '서울', c: '월', v: null },
        { r: '서울', c: '월', v: 7 },
        { r: '부산', c: '월', v: null },
        { r: '부산', c: '월', v: '' },
      ]);
      expect(t.rows).toEqual([['서울', '월', '7'], ['부산', '월', '']]);
      expect(t.caption).toBe('N 데이터');
    });

    it('칸이 100개를 넘으면 잘림과 겹친 칸을 쉼표로 잇는다', () => {
      const many = Array.from({ length: 101 }, (_, i) => ({ r: `r${i}`, c: '월', v: 1 }));
      const t = build(heat, [...many, many[0]]);
      expect(t.rows).toHaveLength(100);
      expect(t.caption).toBe('N 데이터 (전체 101행 중 처음 100행, 겹친 칸 1개는 합계)');
    });

    it('합이 넘치면 행 없이 이유를 적는다', () => {
      const t = build(heat, [{ r: '서울', c: '월', v: 1e308 }, { r: '서울', c: '월', v: 1e308 }]);
      expect(t.rows).toEqual([]);
      expect(t.caption).toBe('N 데이터 (값 합계가 너무 큼)');
    });
  });

  it('캔들·폭포·박스 플롯의 빈 이름 칸도 (비어 있음) (WD-1981)', () => {
    const ohlc = buildChartDataTable(
      'CANDLESTICK',
      { xAxis: 'k', yAxis: [], open: 'o', high: 'h', low: 'l', close: 'c' },
      ['k', 'o', 'h', 'l', 'c'],
      [{ k: null, o: 1, h: 4, l: 1, c: 3 }],
      'N',
    );
    expect(ohlc.rows).toEqual([['(비어 있음)', '1', '4', '1', '3']]);
    const steps = buildChartDataTable('WATERFALL', { xAxis: 'k', yAxis: ['v'] }, ['k', 'v'], [{ k: '', v: 5 }], 'N');
    expect(steps.rows).toEqual([['(비어 있음)', '5', '5']]);
    const box = { min: 1, q1: 2, median: 3, q3: 4, max: 5 };
    const stats = buildChartDataTable('BOXPLOT', { xAxis: 'k', yAxis: [] }, ['k', ...Object.keys(box)], [{ k: null, ...box }], 'N');
    expect(stats.rows).toEqual([['(비어 있음)', '1', '2', '3', '4', '5']]);
  });

  it('100행을 넘으면 잘라 내고 캡션에 알린다', () => {
    const data = Array.from({ length: 150 }, (_, i) => ({ period: `p${i}`, amount: i }));
    const table = buildChartDataTable('BAR', config, ['period', 'amount'], data, 'N');
    expect(table.rows).toHaveLength(100);
    expect(table.rows[99]).toEqual(['p99', '99']);
    expect(table.caption).toBe('N 데이터 (전체 150행 중 처음 100행)');
  });
});

describe('chart-a11y 보정 (WD-826)', () => {
  it('캡션의 전체 행 수는 천 단위 구분 기호를 쓴다', () => {
    const data = Array.from({ length: 1500 }, (_, i) => ({ period: `p${i}`, amount: i }));
    const table = buildChartDataTable(
      'BAR',
      { xAxis: 'period', yAxis: ['amount'] },
      ['period', 'amount'],
      data,
      'N',
    );
    expect(table.caption.endsWith(' (전체 1,500행 중 처음 100행)')).toBe(true);
  });

  it('긴 문자열은 자르지 않고 그대로 돌려준다', () => {
    const long = '가'.repeat(200);
    expect(formatChartCellValue(long)).toBe(long);
  });
});

describe('formatChartCellValue (WD-826)', () => {
  it('null·undefined 는 빈 문자열', () => {
    expect(formatChartCellValue(null)).toBe('');
    expect(formatChartCellValue(undefined)).toBe('');
  });

  it('0·false 는 값을 보존한다', () => {
    expect(formatChartCellValue(0)).toBe('0');
    expect(formatChartCellValue(false)).toBe('false');
  });

  it('16~17자리 정수(타임스탬프·ID)는 끝자리를 바꾸지 않는다 (WD-831)', () => {
    expect(formatChartCellValue(1731999999123456)).toBe('1731999999123456');
    expect(formatChartCellValue(Number.MAX_SAFE_INTEGER)).toBe('9007199254740991');
    expect(formatChartCellValue(-1731999999123456)).toBe('-1731999999123456');
  });

  it('소수는 부동소수 잡음만 다듬고 작은 소수는 남긴다 (WD-831)', () => {
    expect(formatChartCellValue(0.1 + 0.2)).toBe('0.3');
    expect(formatChartCellValue(0.0004)).toBe('0.0004');
    expect(formatChartCellValue(NaN)).toBe('NaN');
  });

  it('객체는 JSON 으로 쓰고 길면 80자 + …로 자른다', () => {
    expect(formatChartCellValue({ type: 'Point', coordinates: [1, 2] })).toBe(
      '{"type":"Point","coordinates":[1,2]}',
    );
    const long = formatChartCellValue({ k: 'x'.repeat(200) });
    expect(long).toHaveLength(81);
    expect(long.endsWith('…')).toBe(true);
  });
});

describe('getChartUsedColumns (WD-826)', () => {
  it('타입별로 쓰는 컬럼을 설정 순서대로 돌려준다', () => {
    expect(
      getChartUsedColumns('CANDLESTICK', {
        xAxis: 'd',
        yAxis: [],
        open: 'o',
        high: 'h',
        low: 'l',
        close: 'c',
      }),
    ).toEqual(['d', 'o', 'h', 'l', 'c']);
  });
});

/**
 * 변환 값을 그리는 차트의 대체 표 (WD-826 코드 리뷰 지적 1·3·5·7)
 * 원본 행 대신 차트가 실제로 보여 주는 값(구간 빈도·누적·게이지 값과 범위·박스플롯 통계)을 담아야 한다.
 */
describe('buildChartDataTable — 차트가 그리는 값 (WD-826)', () => {
  it('히스토그램은 구간(뷰의 X축 라벨)별 빈도를 준다 — 숫자 아닌 값은 빼고 센다', () => {
    const data = [{ x: 1 }, { x: 2 }, { x: 3 }, { x: 4 }, { x: 10 }, { x: '가' }];
    expect(buildChartDataTable('HISTOGRAM', { xAxis: 'x', yAxis: [], bins: 3 }, ['x'], data, 'N')).toEqual({
      caption: 'N 데이터',
      headers: ['구간', '빈도'],
      rows: [
        ['1.0', '3'],
        ['4.0', '1'],
        ['7.0', '1'],
      ],
    });
  });

  it('히스토그램 값이 모두 같으면 구간 하나에 전부 센다', () => {
    const table = buildChartDataTable('HISTOGRAM', { xAxis: 'x', yAxis: [] }, ['x'], [{ x: 5 }, { x: 5 }], 'N');
    expect(table.rows).toEqual([['5', '2']]);
  });

  it('폭포 차트는 단계·증감·누적을 준다', () => {
    const data = [
      { step: '시작', v: 100 },
      { step: '비용', v: -30 },
      { step: '수익', v: 50 },
    ];
    expect(buildChartDataTable('WATERFALL', { xAxis: 'step', yAxis: ['v'] }, ['step', 'v'], data, 'N')).toEqual({
      caption: 'N 데이터',
      headers: ['step', 'v', '누적'],
      rows: [
        ['시작', '100', '100'],
        ['비용', '-30', '70'],
        ['수익', '50', '120'],
      ],
    });
  });

  it('게이지는 첫 행 값과 설정한 최솟값·최댓값 한 행만 준다', () => {
    const data = [{ v: 42 }, { v: 99 }];
    expect(
      buildChartDataTable('GAUGE', { xAxis: '', yAxis: ['v'], min: 10, max: 200 }, ['v'], data, 'N'),
    ).toEqual({
      caption: 'N 데이터',
      headers: ['v', '최솟값', '최댓값'],
      rows: [['42', '10', '200']],
    });
  });

  it('게이지 범위가 잘못되면(최댓값 ≤ 최솟값) 행은 그대로 두고 캡션에 이유를 싣는다 (WD-848)', () => {
    const table = buildChartDataTable('GAUGE', { xAxis: '', yAxis: ['v'], min: 100, max: 100 }, ['v'], [{ v: 50 }], 'N');
    expect(table.rows).toEqual([['50', '100', '100']]);
    expect(table.caption).toContain('범위 잘못됨(최댓값 ≤ 최솟값)');
  });

  it('게이지 범위가 비유한이면 캡션에 계산 불가를 싣고 최솟값·최댓값 칸은 - 로 둔다 (WD-848)', () => {
    const table = buildChartDataTable('GAUGE', { xAxis: '', yAxis: ['v'], min: 0, max: Number.NaN }, ['v'], [{ v: 50 }], 'N');
    expect(table.rows).toEqual([['50', '-', '-']]);
    expect(table.caption).toContain('범위 계산 불가(숫자가 아님)');
    expect(table.caption).not.toContain('범위 잘못됨');
    const inf = buildChartDataTable('GAUGE', { xAxis: '', yAxis: ['v'], min: 0, max: Infinity }, ['v'], [{ v: 50 }], 'N');
    expect(inf.rows).toEqual([['50', '-', '-']]);
  });

  it('게이지 최댓값이 없으면 뷰처럼 값의 120%(올림)를 쓴다', () => {
    const table = buildChartDataTable('GAUGE', { xAxis: '', yAxis: ['v'] }, ['v'], [{ v: 42 }], 'N');
    expect(table.rows).toEqual([['42', '0', '51']]);
  });

  it('박스 플롯은 카테고리와 통계 열(별칭 q0·q2·q4 포함)을 뷰가 읽는 값으로 준다', () => {
    const data = [
      { cat: 'A', min: 1, q1: 2, median: 3, q3: 4, max: 5, extra: 9 },
      { cat: 'B', q0: 0, q1: 1, q2: 2, q3: 3, q4: 4 },
    ];
    expect(buildChartDataTable('BOXPLOT', { xAxis: 'cat', yAxis: [] }, ['cat'], data, 'N')).toEqual({
      caption: 'N 데이터',
      headers: ['cat', 'min', 'q1', 'median', 'q3', 'max'],
      rows: [
        ['A', '1', '2', '3', '4', '5'],
        ['B', '0', '1', '2', '3', '4'],
      ],
    });
  });

  it('박스 플롯은 결과에 있는 통계 열만 싣는다', () => {
    const table = buildChartDataTable('BOXPLOT', { xAxis: 'cat', yAxis: [] }, ['cat'], [{ cat: 'A', q1: 2, q3: 4 }], 'N');
    expect(table.headers).toEqual(['cat', 'q1', 'q3']);
    expect(table.rows).toEqual([['A', '2', '4']]);
  });

  it('박스 플롯은 앞 이름이 읽히지 않으면 별칭 값을 싣는다(WD-835)', () => {
    const t = buildChartDataTable('BOXPLOT', { xAxis: 'cat', yAxis: [] }, ['cat'], [{ cat: 'A', min: '', q0: 5, q1: 6, median: 7, q3: 8, max: 9 }], 'N');
    expect(t.rows[0][t.headers.indexOf('min')]).toBe('5');
  });

  it('폭포 차트: 누적이 넘치면 행 없이 「누적 합계가 너무 큼」, 유한하면 그대로 싣는다(WD-844)', () => {
    const cfg = { xAxis: 'step', yAxis: ['v'] };
    const big = buildChartDataTable('WATERFALL', cfg, ['step', 'v'], ['1e308', '1e308', '-5'].map((v, i) => ({ step: `s${i}`, v })), 'N');
    expect(big.rows).toHaveLength(0);
    expect(big.caption.endsWith('(누적 합계가 너무 큼)')).toBe(true);
    const ok = buildChartDataTable('WATERFALL', cfg, ['step', 'v'], [10, -3, 5].map((v, i) => ({ step: `s${i}`, v })), 'N');
    expect(ok.rows.map((r) => r[2])).toEqual(['10', '7', '12']);
  });

  it('변환 표도 100행 제한·캡션 규칙을 따른다', () => {
    const data = Array.from({ length: 150 }, (_, i) => ({ step: `s${i}`, v: 1 }));
    const table = buildChartDataTable('WATERFALL', { xAxis: 'step', yAxis: ['v'] }, ['step', 'v'], data, 'N');
    expect(table.rows).toHaveLength(100);
    expect(table.rows[99]).toEqual(['s99', '1', '100']);
    expect(table.caption).toBe('N 데이터 (전체 150행 중 처음 100행)');
  });
});

describe('대체 표 — 파이 비율·산점도 거르기·숫자 셀 형식 (WD-831)', () => {
  const table = (type: 'PIE' | 'DONUT' | 'SCATTER', config: Parameters<typeof buildChartDataTable>[1], data: Record<string, unknown>[]) =>
    buildChartDataTable(type, config, [], data, '차트');

  it.each(['PIE', 'DONUT'] as const)('%s: 음수를 빼고 비율 칸을 싣는다', (type) => {
    const t = table(type, { xAxis: 'k', yAxis: ['v'] }, [
      { k: 'A', v: 50 },
      { k: 'B', v: -20 },
      { k: 'C', v: 30 },
    ]);
    expect(t.headers).toEqual(['k', 'v', '비율']);
    expect(t.rows).toEqual([
      ['A', '50', '62.5%'],
      ['C', '30', '37.5%'],
    ]);
  });

  it.each(['PIE', 'DONUT'] as const)('%s: 빈 이름 칸은 (비어 있음), 0·객체 이름은 그대로 싣는다(WD-1945)', (type) => {
    const t = table(type, { xAxis: 'k', yAxis: ['v'] }, [
      { k: null, v: 40 },
      { k: '', v: 30 },
      { k: 0, v: 20 },
      { k: { type: 'Point' }, v: 10 },
    ]);
    expect(t.rows.map((r) => r[0])).toEqual(['(비어 있음)', '(비어 있음)', '0', '{"type":"Point"}']);
    expect(t.rows.map((r) => r[2])).toEqual(['40.0%', '30.0%', '20.0%', '10.0%']);
  });

  it('파이 합이 0 이하면 행을 싣지 않는다 — 예전엔 비율 칸만 비웠다(WD-841)', () => {
    const t = table('PIE', { xAxis: 'k', yAxis: ['v'] }, [
      { k: 'A', v: 0 },
      { k: 'B', v: -1 },
    ]);
    expect(t.rows).toEqual([]);
  });

  it('파이: 숫자 문자열은 값으로 읽는다', () => {
    const t = table('PIE', { xAxis: 'k', yAxis: ['v'] }, [
      { k: 'A', v: '30' },
      { k: 'C', v: 10 },
    ]);
    expect(t.rows).toEqual([
      ['A', '30', '75.0%'],
      ['C', '10', '25.0%'],
    ]);
  });

  it('PIE: NULL·숫자 아닌 Y 행은 표에 싣지 않고 비율은 남은 값으로 낸다(WD-835)', () => {
    const t = table('PIE', { xAxis: 'k', yAxis: ['v'] }, [
      { k: '서울', v: 30 },
      { k: '부산', v: null },
      { k: '대구', v: '측정 안 함' },
      { k: '인천', v: 10 },
    ]);
    expect(t.rows).toEqual([
      ['서울', '30', '75.0%'],
      ['인천', '10', '25.0%'],
    ]);
  });

  it('PIE: 그릴 값이 없으면(합계 0) 행을 싣지 않고 캡션 맨 앞에 「그릴 값 없음」을 적는다(WD-841)', () => {
    const t = table('PIE', { xAxis: 'k', yAxis: ['v'] }, [0, 0, -2, null].map((v, i) => ({ k: `k${i}`, v })));
    expect(t.rows).toHaveLength(0);
    expect(t.caption).toBe('차트 데이터 (그릴 값 없음, 음수 1행 제외, 값 없음·숫자 아님 1행 제외)');
    const zeros = table('PIE', { xAxis: 'k', yAxis: ['v'] }, [0, 0].map((v, i) => ({ k: `k${i}`, v })));
    expect(zeros.rows).toHaveLength(0);
    expect(zeros.caption).toBe('차트 데이터 (그릴 값 없음)');
  });

  it('PIE: 합계가 무한대면 행 없이 「값 합계가 너무 큼」, 아슬아슬하게 유한하면 비율을 싣는다(WD-843)', () => {
    const big = table('PIE', { xAxis: 'k', yAxis: ['v'] }, [1e308, 1e308, -1].map((v, i) => ({ k: `k${i}`, v })));
    expect(big.rows).toHaveLength(0);
    expect(big.caption).toBe('차트 데이터 (값 합계가 너무 큼, 음수 1행 제외)');
    const ok = table('PIE', { xAxis: 'k', yAxis: ['v'] }, [1e307, 1e307].map((v, i) => ({ k: `k${i}`, v })));
    expect(ok.rows.map((r) => r[2])).toEqual(['50.0%', '50.0%']);
  });

  it('PIE: 값 컬럼이 전부 숫자 아님이면 캡션 꼬리는 「숫자 값 컬럼 아님」, 행 없음(WD-841)', () => {
    const t = table('PIE', { xAxis: 'k', yAxis: ['v'] }, ['서울', '부산', null].map((v, i) => ({ k: `k${i}`, v })));
    expect(t.rows).toHaveLength(0);
    expect(t.caption).toBe('차트 데이터 (숫자 값 컬럼 아님)');
  });

  it('PIE: 값 없음 행 수 캡션은 천 단위 쉼표 형식이다(WD-841)', () => {
    const rows: { k: string; v: number | null }[] = [{ k: 'a', v: 1 }];
    for (let i = 0; i < 1000; i++) rows.push({ k: `m${i}`, v: null });
    expect(table('PIE', { xAxis: 'k', yAxis: ['v'] }, rows).caption).toBe('차트 데이터 (값 없음·숫자 아님 1,000행 제외)');
  });

  it('PIE: 합계가 양수면 지금처럼 꼬리 없이 비율을 싣는다(WD-841)', () => {
    const t = table('PIE', { xAxis: 'k', yAxis: ['v'] }, [3, 1].map((v, i) => ({ k: `k${i}`, v })));
    expect(t.caption).toBe('차트 데이터');
    expect(t.rows.map((r) => r[2])).toEqual(['75.0%', '25.0%']);
  });

  it('PIE: 뺀 행이 있으면 캡션 꼬리에 음수·값 없음 행 수를 적는다(WD-838)', () => {
    const rows = [10, -3, null, 'x', 5].map((v, i) => ({ k: `k${i}`, v }));
    const t = table('PIE', { xAxis: 'k', yAxis: ['v'] }, rows);
    expect(t.caption).toBe('차트 데이터 (음수 1행 제외, 값 없음·숫자 아님 2행 제외)');
  });

  it('PIE: 뺀 행이 없으면 캡션은 그대로, 한쪽만 있으면 그쪽만 적는다(WD-838)', () => {
    expect(table('PIE', { xAxis: 'k', yAxis: ['v'] }, [{ k: 'a', v: 1 }]).caption).toBe('차트 데이터');
    expect(table('DONUT', { xAxis: 'k', yAxis: ['v'] }, [{ k: 'a', v: 1 }, { k: 'b', v: -1 }]).caption).toBe('차트 데이터 (음수 1행 제외)');
    expect(table('PIE', { xAxis: 'k', yAxis: ['v'] }, [{ k: 'a', v: 1 }, { k: 'b', v: null }]).caption).toBe('차트 데이터 (값 없음·숫자 아님 1행 제외)');
  });

  it('PIE: 행 상한 문구와 같이 쓰면 한 괄호 안에 쉼표로 잇는다(WD-838)', () => {
    const rows = Array.from({ length: 150 }, (_, i) => ({ k: `k${i}`, v: i + 1 }));
    rows.push({ k: 'n1', v: -1 }, { k: 'n2', v: -2 });
    const t = table('PIE', { xAxis: 'k', yAxis: ['v'] }, rows);
    expect(t.caption).toBe('차트 데이터 (전체 150행 중 처음 100행, 음수 2행 제외)');
  });

  it('PIE: 행 상한·음수·결측이 함께면 항목을 쉼표로 나눈다(WD-838)', () => {
    const rows: { k: string; v: number | null }[] = Array.from({ length: 150 }, (_, i) => ({ k: `k${i}`, v: i + 1 }));
    rows.push({ k: 'n1', v: -1 }, { k: 'n2', v: -2 }, { k: 'm', v: null });
    const t = table('PIE', { xAxis: 'k', yAxis: ['v'] }, rows);
    expect(t.caption).toBe('차트 데이터 (전체 150행 중 처음 100행, 음수 2행 제외, 값 없음·숫자 아님 1행 제외)');
  });

  it('산점도: x 나 y 가 숫자가 아닌 행은 뺀다', () => {
    const t = table('SCATTER', { xAxis: 'x', yAxis: ['y'] }, [
      { x: 1, y: 2 },
      { x: 'a', y: 3 },
      { x: 2, y: 'b' },
      { x: 3, y: 4 },
    ]);
    expect(t.rows).toEqual([
      ['1', '2'],
      ['3', '4'],
    ]);
  });

  it('산점도: 두 Y 중 숫자 아닌 칸은 머리글에서 빼고 캡션에 이유를 적는다(WD-1518)', () => {
    const t = table('SCATTER', { xAxis: 'x', yAxis: ['y1', 'y2'] }, [{ x: 1, y1: 2, y2: 'z' }]);
    expect(t.headers).toEqual(['x', 'y1']);
    expect(t.caption).toBe('차트 데이터 (Y축 y2 표시 안 함 — 숫자 아님)');
    expect(t.rows).toEqual([['1', '2']]);
  });

  it('산점도: 한 행만 문자인 Y는 머리글에 그대로 남는다 — 한 행이라도 점이 나오면(WD-1518)', () => {
    const t = table('SCATTER', { xAxis: 'x', yAxis: ['y1', 'y2'] }, [
      { x: 1, y1: 2, y2: 'z' },
      { x: 2, y1: 3, y2: 4 },
    ]);
    expect(t.headers).toEqual(['x', 'y1', 'y2']);
    expect(t.caption).toBe('차트 데이터');
    expect(t.rows).toEqual([
      ['1', '2', ''],
      ['2', '3', '4'],
    ]);
  });

  it('산점도: groupBy 칸은 그대로 싣는다', () => {
    const t = table('SCATTER', { xAxis: 'x', yAxis: ['y'], groupBy: 'g' }, [{ x: 1, y: 2, g: 'G' }]);
    expect(t.headers).toEqual(['x', 'y', 'g']);
    expect(t.rows).toEqual([['1', '2', 'G']]);
  });

  it('산점도: 그룹 값이 없으면 범례와 같은 unknown 으로 싣는다', () => {
    const t = table('SCATTER', { xAxis: 'x', yAxis: ['y'], groupBy: 'g' }, [{ x: 1, y: 2, g: null }]);
    expect(t.rows).toEqual([['1', '2', 'unknown']]);
  });

  it('formatChartCellValue: 부동소수 잡음은 다듬고 천 단위 구분은 넣지 않는다, 유한하지 않으면 그대로', () => {
    expect(formatChartCellValue(0.1 + 0.2)).toBe('0.3');
    // 연도·ID 같은 라벨 숫자가 축과 같게 읽히도록 구분 기호를 넣지 않는다(로캘과 무관)
    expect(formatChartCellValue(2024)).toBe('2024');
    expect(formatChartCellValue(1234567)).toBe('1234567');
    expect(formatChartCellValue(-12.5)).toBe('-12.5');
    // 작은 소수는 0 으로 줄지 않는다
    expect(formatChartCellValue(0.0004)).toBe('0.0004');
    expect(formatChartCellValue(NaN)).toBe('NaN');
    expect(formatChartCellValue('1,234')).toBe('1,234');
  });
});

describe('buildChartDataTable — 산점도 「기타」 그룹 표시 (WD-2058)', () => {
  const config = { xAxis: 'x', yAxis: ['y'], groupBy: 'g' };
  const table = (groups: number) =>
    buildChartDataTable(
      'SCATTER',
      config,
      ['x', 'y', 'g'],
      Array.from({ length: groups }, (_, i) => ({ x: 1, y: 1, g: `g${i}` })),
      'N',
    );

  it('그림에서 묶은 그룹 수를 캡션에 밝힌다', () => {
    expect(table(60)?.caption).toContain('그림에서는 10개 그룹을 「기타」로 묶음');
  });

  it('원문(exactValues)이 달라도 그림이 한 그룹으로 읽으면 묶었다고 적지 않는다', () => {
    const rows = Array.from({ length: 60 }, () => ({ x: 1, y: 1, g: 1 }));
    const exact = Object.fromEntries(rows.map((_, i) => [String(i), { g: `9007199254740${1000 + i}` }]));
    expect(buildChartDataTable('SCATTER', config, ['x', 'y', 'g'], rows, 'N', exact)?.caption).not.toContain('기타');
  });

  it('묶지 않았으면 적지 않는다', () => {
    expect(table(50)?.caption).not.toContain('기타');
  });
});
