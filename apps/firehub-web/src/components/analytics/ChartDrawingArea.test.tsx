/**
 * 차트 그림 영역 숨김 범위 단위 테스트 (WD-826)
 *
 * aria-hidden 은 각 뷰의 그림 영역(ChartDrawingArea)에만 걸려야 한다 — 뷰가 띄우는 안내문(파이 음수 제외 안내,
 * 숫자 아닌 값 안내)은 화면에 보이는 정보라 figure 안에서 스크린리더에 그대로 노출돼야 하고,
 * 숨긴 그림 안에는 Tab 으로 닿는 요소가 없어야 한다(WCAG 4.1.2, axe aria-hidden-focus).
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { HeatmapAggregation } from '../../types/analytics';
import { ChartAccessibleFigure } from './ChartAccessibleFigure';
import { ChartDrawingArea } from './ChartDrawingArea';
import { ChartRenderer } from './ChartRenderer';
import { createResizeObserverStub, mockElementSize } from './test-element-size';

/** 숨긴 영역 안에서 Tab 정지점이 될 수 있는 요소 */
const TABBABLE = '[tabindex]:not([tabindex="-1"]), button, a[href], input, select, textarea';

/** 이름 있는 figure·값 표가 없고, 안내문은 그대로 읽힌다 */
function expectNoticeOnly(noticeText: string) {
  expect(screen.queryByRole('figure')).toBeNull();
  expect(screen.queryByRole('table')).toBeNull();
  const figure = screen.getByTestId('chart-figure');
  expect(figure).not.toHaveAttribute('aria-label');
  expect(figure).toHaveAttribute('role', 'presentation');
  expect(figure).toHaveTextContent(noticeText);
}

/** 히트맵(열 「월」)의 nivo 칸 — data-testid 는 cell.<행 키>.<열 키>, 키는 원본 값의 JSON 글자다 */
const cellOf = (city: string) => screen.getByTestId(`cell.${JSON.stringify(city)}."월"`);
const fillOf = (city: string) => cellOf(city).querySelector('rect')!.getAttribute('fill');
const tooltipOf = (city: string) => {
  fireEvent.mouseEnter(cellOf(city));
  return screen.getByTestId('heatmap-tooltip').textContent;
};

beforeAll(() => {
  // recharts ResponsiveContainer·커스텀 뷰가 마운트되도록 빈 구현이 필요하다 — jsdom 에는 없어 대역을 두고, 이미 있는 환경(happy-dom 은 빈 구현을 갖는다)은 그대로 쓴다
  if (!('ResizeObserver' in globalThis)) {
    Object.defineProperty(globalThis, 'ResizeObserver', { value: createResizeObserverStub(), configurable: true });
  }
});

describe('ChartDrawingArea — 그림만 숨기고 안내문은 남긴다 (WD-826)', () => {
  it('파이 음수 제외 안내는 figure 안에 있고 aria-hidden 조상이 없다', () => {
    render(
      <ChartRenderer
        chartType="PIE"
        config={{ xAxis: 'area', yAxis: ['sum'] }}
        data={[
          { area: '서울', sum: 10 },
          { area: '인천', sum: -5 },
        ]}
        columns={['area', 'sum']}
      />,
    );
    const figure = screen.getByTestId('chart-figure');
    const notice = screen.getByTestId('pie-negative-notice');
    expect(figure).toContainElement(notice);
    expect(notice.closest('[aria-hidden="true"]')).toBeNull();
    // 그림 영역은 figure 안에서 숨겨지고, 그 안에는 Tab 정지점이 없다
    const drawing = figure.querySelector('[data-chart-drawing]');
    expect(drawing).toHaveAttribute('aria-hidden', 'true');
    expect(drawing!.querySelectorAll(TABBABLE)).toHaveLength(0);
    // figure 의 자식 래퍼 자체는 더 이상 통째로 숨기지 않는다
    expect(figure.querySelectorAll(':scope > [aria-hidden="true"]')).toHaveLength(0);
  });

  it('게이지의 숫자 아닌 값 안내는 figure 안에서 읽히고 그림 영역은 없다', () => {
    render(
      <ChartRenderer
        chartType="GAUGE"
        config={{ xAxis: 'area', yAxis: ['area'] }}
        data={[{ area: '서울' }]}
        columns={['area']}
      />,
    );
    const figure = screen.getByTestId('chart-figure');
    const notice = screen.getByTestId('chart-non-numeric-value');
    expect(figure).toContainElement(notice);
    expect(notice.closest('[aria-hidden="true"]')).toBeNull();
    expect(figure.querySelector('[data-chart-drawing]')).toBeNull();
  });

  it('숫자 게이지는 그림 영역만 숨기고 그 안에 Tab 정지점이 없다', () => {
    render(
      <ChartRenderer chartType="GAUGE" config={{ xAxis: 'area', yAxis: ['sum'] }} data={[{ area: '서울', sum: 42 }]} columns={['area', 'sum']} />,
    );
    const drawing = screen.getByTestId('chart-figure').querySelector('[data-chart-drawing]');
    expect(drawing).toHaveAttribute('aria-hidden', 'true');
    expect(drawing!.querySelectorAll(TABBABLE)).toHaveLength(0);
  });
});

/**
 * 그림 대신 안내만 그릴 때 (WD-826 코드 리뷰 지적 2)
 * 화면에 차트가 없는데 스크린리더만 「차트 이름 + 값 표」를 읽으면 시각 사용자와 정보가 어긋난다 —
 * 뷰가 그림 영역(ChartDrawingArea)을 마운트했을 때만 figure 가 이름·표를 내야 한다.
 */
describe('ChartAccessibleFigure — 그림이 있을 때만 차트 이름·값 표 (WD-826)', () => {
  it('게이지 값이 숫자가 아니면(안내만) figure 이름·값 표가 없다', () => {
    render(
      <ChartRenderer chartType="GAUGE" config={{ xAxis: 'area', yAxis: ['area'] }} data={[{ area: '서울' }]} columns={['area']} />,
    );
    expectNoticeOnly('숫자 값 컬럼을 선택하세요.');
  });

  it('히스토그램 X 가 숫자가 아니면(안내만) figure 이름·값 표가 없다', () => {
    render(
      <ChartRenderer chartType="HISTOGRAM" config={{ xAxis: 'area', yAxis: ['area'] }} data={[{ area: '서울' }]} columns={['area']} />,
    );
    expectNoticeOnly('X축은 숫자 컬럼이어야 합니다');
  });

  it('박스 플롯 통계 컬럼이 없으면(안내만) figure 이름·값 표가 없다', () => {
    render(
      <ChartRenderer chartType="BOXPLOT" config={{ xAxis: 'area', yAxis: ['sum'] }} data={[{ area: '서울', sum: 1 }]} columns={['area', 'sum']} />,
    );
    expectNoticeOnly('박스 플롯은 쿼리 결과에');
  });

  it('그림을 그리면 이름 있는 figure 와 차트가 보여 주는 값의 표가 있다', () => {
    render(
      <ChartRenderer chartType="GAUGE" config={{ xAxis: 'area', yAxis: ['sum'] }} data={[{ area: '서울', sum: 42 }]} columns={['area', 'sum']} />,
    );
    const figure = screen.getByRole('figure', { name: '게이지: area별 sum' });
    const table = within(figure).getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((th) => th.textContent)).toEqual(['sum', '최솟값', '최댓값']);
    expect(within(table).getAllByRole('cell').map((td) => td.textContent)).toEqual(['42', '0', '51']);
  });

  it('그림·안내가 바뀌어도 figure 와 뷰 자식이 다시 마운트되지 않는다', () => {
    const mounts = { count: 0 };
    /** 마운트될 때만 세는 자식 — 다시 마운트되면 count 가 늘어난다 */
    function MountCounter() {
      useEffect(() => {
        mounts.count += 1;
      }, []);
      return null;
    }
    /** 실제 뷰처럼 상태에 따라 그림 영역 또는 안내를 그린다 */
    function View({ drawing }: { drawing: boolean }) {
      return (
        <>
          <MountCounter />
          {drawing ? (
            <ChartDrawingArea>
              <svg />
            </ChartDrawingArea>
          ) : (
            <p>안내</p>
          )}
        </>
      );
    }
    const table = { caption: 'N 데이터', headers: ['a'], rows: [['1']] };
    const { rerender } = render(
      <ChartAccessibleFigure name="N" table={table}>
        <View drawing={false} />
      </ChartAccessibleFigure>,
    );
    const figure = screen.getByTestId('chart-figure');
    expect(screen.queryByRole('figure')).toBeNull();

    rerender(
      <ChartAccessibleFigure name="N" table={table}>
        <View drawing />
      </ChartAccessibleFigure>,
    );
    expect(screen.getByRole('figure', { name: 'N' })).toBe(figure);
    expect(within(figure).getByRole('table')).toBeInTheDocument();

    rerender(
      <ChartAccessibleFigure name="N" table={table}>
        <View drawing={false} />
      </ChartAccessibleFigure>,
    );
    expect(screen.getByTestId('chart-figure')).toBe(figure);
    expect(screen.queryByRole('figure')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(mounts.count).toBe(1);
  });
});

/**
 * 숨긴 recharts svg 에 조작 요소가 남지 않는다 (WD-826 코드 리뷰 지적 4·8)
 * accessibilityLayer(기본 true)는 svg 에 role="application"·tabindex=0 을 붙인다 — HIDDEN_CHART_ROOT_PROPS 로 끈다.
 * jsdom 은 크기가 0 이라 recharts 가 svg 를 그리지 않으므로, 이 묶음에서만 관찰 즉시 크기를 알려 주는 ResizeObserver 를 둔다.
 */
describe('HIDDEN_CHART_ROOT_PROPS — 숨긴 recharts svg 는 role=application·포커스가 없다 (WD-826)', () => {
  let restoreSize: () => void;
  // 게이지는 ResponsiveWrapper(react-virtualized-auto-sizer)가 부모 getBoundingClientRect 로 재서 0 크기면 그리지 않는다(WD-846).
  // jsdom 은 크기가 0 이라 이 묶음에서만 400×300 으로 알려 준다.
  beforeEach(() => {
    restoreSize = mockElementSize(400, 300);
  });
  afterEach(() => {
    restoreSize();
  });

  const XY = { xAxis: 'area', yAxis: ['sum'] };
  const ROWS = [
    { area: '서울', sum: 10 },
    { area: '부산', sum: 20 },
  ];
  const cases = [
    { type: 'BAR', config: XY },
    { type: 'LINE', config: XY },
    { type: 'AREA', config: XY },
    { type: 'PIE', config: XY },
    { type: 'DONUT', config: XY },
    { type: 'SCATTER', config: { xAxis: 'sum', yAxis: ['sum'] } },
    { type: 'RADAR', config: XY },
    { type: 'HISTOGRAM', config: { xAxis: 'sum', yAxis: [] } },
    { type: 'WATERFALL', config: XY },
    { type: 'FUNNEL', config: XY },
    { type: 'GAUGE', config: XY },
  ] as const;

  it.each(cases)('$type — 숨긴 그림의 recharts svg 에 role=application·tabindex 가 없다', ({ type, config }) => {
    render(<ChartRenderer chartType={type} config={{ ...config, yAxis: [...config.yAxis] }} data={ROWS} columns={['area', 'sum']} />);
    const drawing = screen.getByTestId('chart-figure').querySelector('[data-chart-drawing]');
    expect(drawing).toHaveAttribute('aria-hidden', 'true');
    const surfaces = drawing!.querySelectorAll('svg.recharts-surface');
    expect(surfaces.length).toBeGreaterThan(0);
    surfaces.forEach((svg) => {
      expect(svg).not.toHaveAttribute('role', 'application');
      // tabindex 는 아예 없거나 -1 이어야 한다(Tab 정지점 아님)
      const tabindex = svg.getAttribute('tabindex');
      expect(tabindex === null || tabindex === '-1').toBe(true);
    });
    expect(drawing!.querySelectorAll(TABBABLE)).toHaveLength(0);
  });
});

/**
 * 히트맵·캔들스틱의 값 컬럼이 문자면 안내만 보인다 (WD-2004)
 * Number(문자) 가 NaN 인 채 그려지면 칸 값·축 좌표가 틀린 그림이 된다 — 다른 차트처럼 안내로 바꾼다.
 */
describe('히트맵·캔들스틱 — 문자 컬럼을 값으로 고르면 안내 (WD-2004)', () => {
  let restoreSize: () => void;
  beforeEach(() => {
    restoreSize = mockElementSize(400, 300);
  });
  afterEach(() => {
    restoreSize();
  });

  const HEATMAP = { xAxis: 'city', yAxis: ['day'], valueColumn: 'v' };
  const CANDLE = { xAxis: 'day', yAxis: [], open: 'o', high: 'h', low: 'l', close: 'c' };
  const HEAT_COLUMNS = ['city', 'day', 'v'];
  const CANDLE_COLUMNS = ['day', 'o', 'h', 'l', 'c'];
  const heatRows = (...values: unknown[]) => values.map((v, i) => ({ city: '도시' + i, day: '월', v }));
  const OHLC = { day: '1일', o: 10, h: 20, l: 5, c: 15 };

  /** 안내만 있고 그림·차트 이름·값 표가 없다 */
  function expectNonNumericNotice() {
    expect(screen.getByTestId('chart-non-numeric-value')).toBeInTheDocument();
    expectNoticeOnly('숫자 값 컬럼을 선택하세요.');
    const figure = screen.getByTestId('chart-figure');
    expect(figure).not.toHaveTextContent('NaN');
    expect(figure.querySelector('svg')).toBeNull();
  }

  /** 안내 없이 그림이 그려지고 NaN 이 글자·SVG 속성 어디에도 없다 */
  function expectDrawing() {
    expect(screen.queryByTestId('chart-non-numeric-value')).toBeNull();
    const figure = screen.getByTestId('chart-figure');
    expect(figure.querySelector('svg')).not.toBeNull();
    expect(figure.innerHTML).not.toContain('NaN');
  }

  it.each([
    { name: '모든 행이 문자', values: ['가', '나'] },
    { name: '첫 행은 NULL 이고 뒤 행만 문자', values: [null, '나'] },
    // 전에는 1·0 칸으로 그렸다 — 불리언은 숫자로 세지 않는 다른 차트의 규칙(WD-841)과 맞춘다
    { name: '불리언', values: [true, false] },
  ])('히트맵 값 컬럼 $name — 안내', ({ values }) => {
    render(<ChartRenderer chartType="HEATMAP" config={HEATMAP} data={heatRows(...values)} columns={HEAT_COLUMNS} />);
    expectNonNumericNotice();
  });

  it.each(['o', 'h', 'l', 'c'])('캔들스틱 %s 컬럼만 문자 — 안내', (key) => {
    render(<ChartRenderer chartType="CANDLESTICK" config={CANDLE} data={[{ ...OHLC, [key]: '가' }]} columns={CANDLE_COLUMNS} />);
    expectNonNumericNotice();
  });

  it('히트맵에 문자열 숫자와 NULL 이 섞이면 그림을 그린다', () => {
    render(<ChartRenderer chartType="HEATMAP" config={HEATMAP} data={heatRows('10.5', null)} columns={HEAT_COLUMNS} />);
    expectDrawing();
  });

  it('캔들스틱에 문자열 숫자와 NULL 이 섞이면 그림을 그린다', () => {
    // 값이 빠진 봉만 있으면 「그릴 값 없음」 안내라 온전한 행을 함께 둔다(WD-2021)
    render(<ChartRenderer chartType="CANDLESTICK" config={CANDLE} data={[{ ...OHLC, h: '20.5' }, { ...OHLC, l: null }]} columns={CANDLE_COLUMNS} />);
    expectDrawing();
  });

  it('캔들스틱 안내 뒤 숫자 데이터로 바뀌면 그림이 나온다', () => {
    const { rerender } = render(
      <ChartRenderer chartType="CANDLESTICK" config={CANDLE} data={[{ ...OHLC, h: '가' }]} columns={CANDLE_COLUMNS} />,
    );
    expectNonNumericNotice();
    rerender(<ChartRenderer chartType="CANDLESTICK" config={CANDLE} data={[OHLC]} columns={CANDLE_COLUMNS} />);
    expectDrawing();
  });

  it('히트맵에서 같은 컬럼을 두 자리에 고르면 매핑 안내가 먼저다', () => {
    render(
      <ChartRenderer chartType="HEATMAP" config={{ ...HEATMAP, valueColumn: 'city' }} data={heatRows(1)} columns={HEAT_COLUMNS} />,
    );
    expect(screen.getByText('행/열/값(색상 기준) 컬럼을 서로 다르게 선택하세요.')).toBeInTheDocument();
    expect(screen.queryByTestId('chart-non-numeric-value')).toBeNull();
  });
});

/**
 * 히트맵의 빈 값(null·''·공백)은 0 이 아니다 (WD-2021)
 * 색·글자 없는 빈 칸으로 두고 툴팁만 「(비어 있음)」으로 알린다. 실제 0 은 0 그대로다.
 */
describe('히트맵 — 빈 값은 0 이 아니라 빈 칸 (WD-2021)', () => {
  let restoreSize: () => void;
  beforeEach(() => {
    restoreSize = mockElementSize(400, 300);
  });
  afterEach(() => {
    restoreSize();
  });

  const rows = (empty: unknown) => [
    { city: '서울', day: '월', v: 0 },
    { city: '부산', day: '월', v: empty },
    { city: '대구', day: '월', v: 5 },
  ];
  const renderHeatmap = (data: Record<string, unknown>[]) =>
    render(
      <ChartRenderer
        chartType="HEATMAP"
        config={{ xAxis: 'city', yAxis: ['day'], valueColumn: 'v' }}
        data={data}
        columns={['city', 'day', 'v']}
      />,
    );
  const expectNoNaN = () => expect(screen.getByTestId('chart-figure').innerHTML).not.toContain('NaN');

  it.each([
    { name: 'NULL', empty: null },
    { name: '빈 문자열', empty: '' },
    { name: '공백', empty: '  ' },
  ])('$name 칸은 색·글자 없이 비고 실제 0 은 0 이다', ({ empty }) => {
    renderHeatmap(rows(empty));
    expect(cellOf('부산').textContent).toBe('');
    expect(fillOf('부산')).toBe('transparent');
    expect(cellOf('서울').textContent).toBe('0');
    expect(cellOf('대구').textContent).toBe('5');
    expect(fillOf('서울')).not.toBe('transparent');
    expect(fillOf('대구')).not.toBe('transparent');
    expectNoNaN();
  });

  it('툴팁은 빈 칸을 「(비어 있음)」, 실제 0 을 0 으로 알린다', () => {
    renderHeatmap(rows(null));
    expect(tooltipOf('부산')).toBe('부산 - 월: (비어 있음)');
    expect(tooltipOf('서울')).toBe('서울 - 월: 0');
    // 색 견본은 값이 있는 칸에만 있다
    expect(screen.getByTestId('heatmap-tooltip').querySelector('span.size-3')).not.toBeNull();
    tooltipOf('부산');
    expect(screen.getByTestId('heatmap-tooltip').querySelector('span.size-3')).toBeNull();
  });

  it('값이 하나뿐이고 나머지가 NULL 이어도 그 칸만 보인다', () => {
    renderHeatmap([
      { city: '서울', day: '월', v: 5 },
      { city: '부산', day: '월', v: null },
    ]);
    expect(cellOf('서울').textContent).toBe('5');
    expect(fillOf('서울')).not.toBe('transparent');
    expect(fillOf('부산')).toBe('transparent');
    expectNoNaN();
  });

  it.each([
    { name: '뒤의 행이 NULL', values: [5, null], shown: '5' },
    { name: '앞의 행이 NULL', values: [null, 5], shown: '5' },
    { name: '실제 0 뒤의 행이 공백', values: [0, ' '], shown: '0' },
    { name: '값끼리 겹치고 끝이 NULL', values: [5, 7, null], shown: '12' },
  ])('같은 칸에 행이 여럿이면 빈 값은 앞의 값을 가리지 않고, 값끼리는 합친다 — $name', ({ values, shown }) => {
    renderHeatmap(values.map((v) => ({ city: '서울', day: '월', v })));
    expect(cellOf('서울').textContent).toBe(shown);
    expect(fillOf('서울')).not.toBe('transparent');
    expectNoNaN();
  });

  it('값이 모두 NULL 이면 그림 대신 안내한다', () => {
    renderHeatmap([
      { city: '서울', day: '월', v: null },
      { city: '부산', day: '월', v: null },
    ]);
    expect(screen.getByTestId('chart-empty-value')).toHaveTextContent('히트맵 차트로 그릴 값이 없습니다.');
    // 렌더러가 figure 없이 안내만 낸다
    expect(screen.queryByTestId('chart-figure')).toBeNull();
    expect(document.querySelector('svg')).toBeNull();
  });
});

/**
 * 행·열이 같은 데이터는 고른 계산으로 합쳐 보이고, 합쳤다는 것을 안내·툴팁으로 알린다 (WD-2022)
 */
describe('히트맵 — 겹친 칸 계산 (WD-2022)', () => {
  let restoreSize: () => void;
  beforeEach(() => {
    restoreSize = mockElementSize(400, 300);
  });
  afterEach(() => {
    restoreSize();
  });

  /** (서울,월) 두 건과 (부산,월) 한 건 — 부산 값을 바꾸면 계산에 따라 색 순서가 뒤집힌다 */
  const rows = (busan = 5) => [
    { city: '서울', day: '월', v: 7 },
    { city: '서울', day: '월', v: 13 },
    { city: '부산', day: '월', v: busan },
  ];
  const heatmap = (
    data: Record<string, unknown>[],
    valueAggregation?: HeatmapAggregation,
    view: 'chart' | 'table' = 'chart',
  ) => (
    <ChartRenderer
      view={view}
      chartType="HEATMAP"
      config={{ xAxis: 'city', yAxis: ['day'], valueColumn: 'v', valueAggregation }}
      data={data}
      columns={['city', 'day', 'v']}
    />
  );
  const noticeText = () => screen.queryByTestId('heatmap-aggregation-notice')?.textContent ?? null;

  it.each([
    { agg: undefined, shown: '20', tip: '20 (2건 합계)', other: '5', name: '합계로' },
    { agg: 'avg', shown: '10', tip: '10 (2건 평균)', other: '5', name: '평균으로' },
    { agg: 'max', shown: '13', tip: '13 (2건 최댓값)', other: '5', name: '최댓값으로' },
    { agg: 'min', shown: '7', tip: '7 (2건 최솟값)', other: '5', name: '최솟값으로' },
  ] as const)('$name — 칸·툴팁·안내', ({ agg, shown, tip, other, name }) => {
    render(heatmap(rows(), agg));
    expect(cellOf('서울').textContent).toBe(shown);
    expect(cellOf('부산').textContent).toBe(other);
    expect(tooltipOf('서울')).toBe(`서울 - 월: ${tip}`);
    // 겹치지 않은 칸의 툴팁은 지금과 같다
    expect(tooltipOf('부산')).toBe('부산 - 월: 5');
    expect(noticeText()).toBe(`행·열이 같은 데이터가 여러 건인 칸 1개는 ${name} 표시됩니다.`);
    // 안내는 숨긴 그림 영역 밖이라 보조기술도 읽는다
    const notice = screen.getByTestId('heatmap-aggregation-notice');
    expect(screen.getByTestId('chart-figure')).toContainElement(notice);
    expect(notice.closest('[aria-hidden="true"]')).toBeNull();
  });

  it('개수 — 칸·툴팁이 건수이고 안내는 겹친 칸이 없어도 있다', () => {
    const { rerender } = render(heatmap(rows(), 'count'));
    expect(cellOf('서울').textContent).toBe('2');
    expect(cellOf('부산').textContent).toBe('1');
    expect(tooltipOf('서울')).toBe('서울 - 월: 2건');
    expect(tooltipOf('부산')).toBe('부산 - 월: 1건');
    expect(noticeText()).toBe('칸마다 데이터 개수가 표시됩니다.');
    rerender(heatmap([{ city: '서울', day: '월', v: 7 }], 'count'));
    expect(noticeText()).toBe('칸마다 데이터 개수가 표시됩니다.');
  });

  it('개수에서도 값이 빈 칸은 (비어 있음)이다', () => {
    render(heatmap([{ city: '서울', day: '월', v: 7 }, { city: '부산', day: '월', v: null }], 'count'));
    expect(cellOf('부산').textContent).toBe('');
    expect(tooltipOf('부산')).toBe('부산 - 월: (비어 있음)');
  });

  it('겹친 칸이 없으면 안내가 없다', () => {
    render(heatmap([{ city: '서울', day: '월', v: 7 }]));
    expect(cellOf('서울').textContent).toBe('7');
    expect(noticeText()).toBeNull();
  });

  it('계산을 바꾸면 칸 글자·색·안내·툴팁이 함께 바뀐다', async () => {
    const { rerender } = render(heatmap(rows(15), 'sum'));
    const before = [fillOf('서울'), fillOf('부산')];
    expect(cellOf('서울').textContent).toBe('20');
    rerender(heatmap(rows(15), 'avg'));
    expect(cellOf('서울').textContent).toBe('10');
    // 색은 react-spring 이 다음 프레임에 반영한다(animate={false} 여도)
    await waitFor(() => {
      expect(fillOf('서울')).not.toBe(before[0]);
      expect(fillOf('부산')).not.toBe(before[1]);
    });
    expect(noticeText()).toBe('행·열이 같은 데이터가 여러 건인 칸 1개는 평균으로 표시됩니다.');
    expect(tooltipOf('서울')).toBe('서울 - 월: 10 (2건 평균)');
  });

  it('합이 무한대로 넘치면 그림·표 없이 안내만 보인다', () => {
    render(heatmap([{ city: '서울', day: '월', v: 1e308 }, { city: '서울', day: '월', v: 1e308 }]));
    expect(screen.getByTestId('heatmap-overflow-notice')).toHaveTextContent('값의 합계가 너무 커서 히트맵으로 그릴 수 없습니다.');
    expectNoticeOnly('값의 합계가 너무 커서 히트맵으로 그릴 수 없습니다.');
    expect(screen.getByTestId('chart-figure').querySelector('svg')).toBeNull();
    expect(noticeText()).toBeNull();
  });

  it.each([
    { view: 'chart' as const },
    { view: 'table' as const },
  ])('브라우저에서 같은 숫자가 된 다른 큰 정수 ID 는 따로 보인다 — $view', ({ view }) => {
    const ids = ['9007199254740992', '9007199254740993'];
    render(
      <ChartRenderer
        view={view}
        chartType="HEATMAP"
        config={{ xAxis: 'id', yAxis: ['day'], valueColumn: 'v' }}
        data={ids.map((id, i) => ({ id: Number(id), day: '월', v: i + 1 }))}
        columns={['id', 'day', 'v']}
        exactValues={{ 0: { id: ids[0] }, 1: { id: ids[1] } }}
      />,
    );
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row').slice(1).map((tr) => tr.textContent)).toEqual([
      `${ids[0]}월1`,
      `${ids[1]}월2`,
    ]);
    expect(table).not.toHaveAccessibleName(/겹친 칸/);
    expect(noticeText()).toBeNull();
    const figure = screen.getByTestId('chart-figure');
    const labels = Array.from(figure.querySelectorAll('svg text'), (t) => t.textContent);
    ids.forEach((id, i) => {
      expect(labels).toContain(id);
      expect(screen.getByTestId(`cell.${id}."월"`).textContent).toBe(String(i + 1));
    });
  });

  it('표로 보기에서는 안내 대신 표 캡션이 알린다', () => {
    render(heatmap(rows(), 'sum', 'table'));
    expect(noticeText()).toBeNull();
    expect(screen.getByRole('table')).toHaveAccessibleName(/겹친 칸 1개는 합계/);
  });
});

/**
 * 캔들스틱에서 네 값 중 하나라도 빈 봉은 0 으로 그리지 않는다 (WD-2021)
 * 자리와 X 이름만 남기고 세로축 범위에서도 뺀다. 실제 0 은 값이다.
 */
describe('캔들스틱 — 값이 빠진 봉은 그리지 않는다 (WD-2021)', () => {
  let restoreSize: () => void;
  beforeEach(() => {
    restoreSize = mockElementSize(400, 300);
  });
  afterEach(() => {
    restoreSize();
  });

  const day1 = { day: '1일', o: 50000, h: 51000, l: 49000, c: 50500 };
  const day2 = { day: '2일', o: 50500, h: 51500, l: 50000, c: 51000 };
  const day3 = { day: '3일', o: 50500, h: 52000, l: 50000, c: 51500 };
  const candleChart = (data: Record<string, unknown>[], view: 'chart' | 'table' = 'chart') => (
    <ChartRenderer
      view={view}
      chartType="CANDLESTICK"
      config={{ xAxis: 'day', yAxis: [], open: 'o', high: 'h', low: 'l', close: 'c' }}
      data={data}
      columns={['day', 'o', 'h', 'l', 'c']}
    />
  );
  const svg = () => screen.getByTestId('chart-figure').querySelector('svg')!;
  /** 봉 하나는 몸통 rect 하나 — 몸통들의 가로 자리 */
  const bodyXs = () => Array.from(svg().querySelectorAll('rect'), (r) => r.getAttribute('x'));
  /** 그림 속 글자만 본다 — 대체 표에도 같은 날짜 이름이 있다 */
  const textsOf = (anchor: 'middle' | 'end') =>
    Array.from(svg().querySelectorAll(`text[text-anchor="${anchor}"]`), (t) => t.textContent);
  /** 세 행이 모두 정상일 때의 몸통 자리 */
  const fullXs = () => {
    const view = render(candleChart([day1, day2, day3]));
    const xs = bodyXs();
    view.unmount();
    return xs;
  };

  it('빈 봉은 몸통 없이 이름만 남고 세로축에 0 이 끼지 않는다', () => {
    const full = fullXs();
    render(candleChart([day1, { ...day2, l: null }, day3]));
    expect(bodyXs()).toEqual([full[0], full[2]]);
    // 봉마다 위·아래 꼬리 둘 — 눈금선(y1 없음)은 세지 않는다
    expect(svg().querySelectorAll('line[y1]')).toHaveLength(4);
    expect(textsOf('middle')).toEqual(['1일', '2일', '3일']);
    // 1만 이상의 눈금은 만·억으로 줄여 쓴다(WD-2071)
    expect(textsOf('end')[0]).toBe('4.9만');
    expect(textsOf('end')).not.toContain('0');
    expect(svg().outerHTML).not.toContain('NaN');
  });

  it.each([
    { name: '첫 봉', data: [{ ...day1, l: null }, day2, day3], left: [1, 2] },
    { name: '끝 봉', data: [day1, day2, { ...day3, l: null }], left: [0, 1] },
  ])('$name이 빠져도 나머지 봉의 자리는 그대로다', ({ data, left }) => {
    const full = fullXs();
    render(candleChart(data));
    expect(bodyXs()).toEqual(left.map((i) => full[i]));
    expect(textsOf('middle')).toEqual(['1일', '2일', '3일']);
  });

  it.each([
    { name: '시가가 NULL', blank: { o: null } },
    { name: '종가가 빈 문자열', blank: { c: '' } },
    { name: '고가가 공백', blank: { h: ' ' } },
  ])('$name 인 봉만 빠진다', ({ blank }) => {
    const full = fullXs();
    render(candleChart([day1, { ...day2, ...blank }, day3]));
    expect(bodyXs()).toEqual([full[0], full[2]]);
    expect(textsOf('end')).not.toContain('0.00');
    expect(svg().outerHTML).not.toContain('NaN');
  });

  it('실제 0 이 든 봉은 그리고 세로축에도 0 이 있다', () => {
    render(candleChart([{ day: '1일', o: 0, h: 10, l: 0, c: 5 }]));
    expect(bodyXs()).toHaveLength(1);
    expect(textsOf('end')).toContain('0.00');
  });

  it('네 컬럼이 모두 비면 값 표 없이 안내만 보인다', () => {
    const blank = { o: null, h: '', l: ' ', c: null };
    render(candleChart([{ ...day1, ...blank }, { ...day2, ...blank }]));
    expect(screen.getByTestId('chart-empty-value')).toHaveTextContent('캔들스틱 차트로 그릴 값이 없습니다.');
    expect(screen.queryByTestId('chart-figure')).toBeNull();
    expect(document.querySelector('svg')).toBeNull();
  });

  it.each(['chart', 'table'] as const)('온전한 봉이 없어도 일부 값이 있으면 안내와 함께 값 표를 낸다 (view=%s)', (view) => {
    render(candleChart([{ ...day1, l: null }, { ...day2, l: null }], view));
    const notice = screen.getByTestId('chart-empty-value');
    expect(notice).toHaveTextContent('캔들스틱 차트로 그릴 값이 없습니다.');
    // 안내는 숨긴 그림 영역 밖이라 보조기술도 읽는다
    expect(notice.closest('[aria-hidden="true"]')).toBeNull();
    expect(document.querySelector('svg')).toBeNull();
    const table = within(screen.getByRole('figure')).getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(within(table).getByRole('cell', { name: '51500' })).toBeInTheDocument();
    // 「표로 보기」면 표가 화면에 보이는 스크롤 영역 안에 있고, 아니면 화면 낭독용이다
    expect(screen.queryAllByRole('region')).toHaveLength(view === 'table' ? 1 : 0);
  });

  it('온전한 봉이 생기면 안내가 사라지고 봉을 그린다', () => {
    const { rerender } = render(candleChart([{ ...day1, l: null }]));
    rerender(candleChart([day1]));
    expect(screen.queryByTestId('chart-empty-value')).toBeNull();
    expect(bodyXs()).toHaveLength(1);
  });

  it('한 컬럼이 모두 비고 다른 컬럼이 문자면 숫자 컬럼 안내다', () => {
    render(candleChart([{ ...day1, l: null, h: '가' }, { ...day2, l: null }]));
    expect(screen.getByTestId('chart-non-numeric-value')).toBeInTheDocument();
    expect(screen.queryByTestId('chart-empty-value')).toBeNull();
  });
});

/**
 * 행·열이 많으면 축 이름과 칸 값이 겹쳐 검은 띠가 된다 — 이름·값을 솎고 그 사실을 안내한다. 칸은 잘라 내지 않는다 (WD-2057)
 */
describe('히트맵 — 행·열이 많으면 이름·값을 솎는다 (WD-2057)', () => {
  let restoreSize: () => void;
  beforeEach(() => {
    restoreSize = mockElementSize(800, 400);
  });
  afterEach(() => {
    restoreSize();
  });

  const names = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
  const grid = (rows: string[], cols: string[]) => rows.flatMap((r) => cols.map((c) => ({ r, c, v: 1 })));
  const renderGrid = (data: Record<string, unknown>[], view: 'chart' | 'table' = 'chart') =>
    render(
      <ChartRenderer
        view={view}
        chartType="HEATMAP"
        config={{ xAxis: 'r', yAxis: ['c'], valueColumn: 'v' }}
        data={data}
        columns={['r', 'c', 'v']}
      />,
    );
  // 대체 값 표에도 같은 이름이 있으므로 그림(svg) 안만 본다
  const svg = () => screen.getByTestId('chart-figure').querySelector('[data-chart-drawing] svg')!;
  const cells = () => Array.from(svg().querySelectorAll('[data-testid^="cell."]'));
  const cellTexts = () => cells().flatMap((c) => Array.from(c.querySelectorAll('text'), (t) => t.textContent));
  /** 축 이름표 — 칸 밖의 text. 행 이름은 end, 열 이름은 middle 정렬이다 */
  const axisLabels = (anchor: 'end' | 'middle') =>
    Array.from(svg().querySelectorAll(`text[text-anchor="${anchor}"]`)).filter(
      (t) => !t.closest('[data-testid^="cell."]'),
    );
  const axisTexts = (anchor: 'end' | 'middle') => axisLabels(anchor).map((t) => t.textContent);
  const denseNotice = () => screen.queryByTestId('heatmap-dense-notice');

  it('행이 330개면 행 이름을 솎고 값을 숨기며 칸은 모두 그린다', () => {
    renderGrid(grid(names('d', 330), names('k', 3)));
    expect(denseNotice()).toHaveTextContent('칸이 작아 이름 일부와 값을 숨겼습니다.');
    expect(cells()).toHaveLength(990);
    expect(cellTexts()).toEqual([]);
    expect(axisTexts('end')).toContain('d0');
    expect(axisTexts('end')).not.toContain('d1');
  });

  it('열이 330개면 열 이름만 솎고 행 이름은 모두 남는다', () => {
    renderGrid(grid(names('k', 3), names('d', 330)));
    expect(denseNotice()).toHaveTextContent('칸이 작아 이름 일부와 값을 숨겼습니다.');
    expect(cells()).toHaveLength(990);
    expect(cellTexts()).toEqual([]);
    expect(axisTexts('end')).toEqual(expect.arrayContaining(['k0', 'k1', 'k2']));
    expect(axisTexts('middle').length).toBeGreaterThan(1);
    expect(axisTexts('middle').length).toBeLessThan(330);
  });

  it('값 폭은 빈 값을 빼고 가장 긴 값으로 잰다', () => {
    // 칸 폭 660/60=11px — 「1」은 들어가고 빈 값은 재지 않으므로(「null」로 재면 넘친다) 값을 숨기지 않는다
    const sparse = grid(['가'], names('k', 60)).map((row, i) => ({ ...row, v: i === 0 ? 1 : null }));
    const { unmount } = renderGrid(sparse);
    expect(denseNotice()).toHaveTextContent('칸이 작아 이름 일부를 숨겼습니다.');
    expect(cellTexts()).toContain('1');
    unmount();
    // 칸 폭 660/20=33px — 긴 소수 하나가 칸을 넘으면 값을 모두 숨긴다
    renderGrid(grid(['가'], names('k', 20)).map((row, i) => ({ ...row, v: i === 0 ? 12.345678 : 1 })));
    expect(denseNotice()).toHaveTextContent('칸이 작아 값을 숨겼습니다.');
    expect(cellTexts()).toEqual([]);
  });

  it('다 들어가는 격자는 안내 없이 이름과 값이 모두 보인다', () => {
    renderGrid(grid(['서울', '부산'], ['월', '화']));
    expect(denseNotice()).toBeNull();
    expect(axisTexts('end')).toEqual(expect.arrayContaining(['서울', '부산']));
    expect(axisTexts('middle')).toEqual(['월', '화']);
    expect(cellTexts()).toEqual(['1', '1', '1', '1']);
  });

  it('행마다 다른 열만 있어도 nivo 의 열 순서대로 솎아 이름표 간격이 같다', () => {
    const cols = Array.from({ length: 60 }, (_, i) => `k${String(i).padStart(2, '0')}`);
    const even = cols.filter((_, i) => i % 2 === 0);
    const odd = cols.filter((_, i) => i % 2 === 1);
    renderGrid([...grid(['가'], even), ...grid(['나'], odd)]);
    const labels = axisLabels('middle')
      .map((t) => ({
        name: t.textContent,
        x: Number(/translate\(([-\d.]+)/.exec(t.parentElement!.getAttribute('transform')!)![1]),
      }))
      .sort((a, b) => a.x - b.x);
    expect(labels.length).toBeGreaterThan(1);
    expect(labels.length).toBeLessThan(60);
    // 화면 자리 순서(짝수 먼저, 다음 홀수)에서 같은 간격으로 뽑힌 이름이어야 한다
    const step = 60 / labels.length;
    expect(labels.map((l) => l.name)).toEqual([...even, ...odd].filter((_, i) => i % step === 0));
    const gaps = labels.slice(1).map((l, i) => l.x - labels[i].x);
    gaps.forEach((gap) => expect(Math.abs(gap - gaps[0])).toBeLessThanOrEqual(1));
  });

  it('표로 보기에서는 안내가 숨긴 그림 영역 안에 있다', () => {
    renderGrid(grid(names('d', 330), names('k', 3)), 'table');
    expect(denseNotice()!.closest('[data-chart-drawing]')).toHaveClass('hidden');
  });
});
