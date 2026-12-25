/**
 * 차트 그림 영역 숨김 범위 단위 테스트 (WD-826)
 *
 * aria-hidden 은 각 뷰의 그림 영역(ChartDrawingArea)에만 걸려야 한다 — 뷰가 띄우는 안내문(파이 음수 제외 안내,
 * 숫자 아닌 값 안내)은 화면에 보이는 정보라 figure 안에서 스크린리더에 그대로 노출돼야 하고,
 * 숨긴 그림 안에는 Tab 으로 닿는 요소가 없어야 한다(WCAG 4.1.2, axe aria-hidden-focus).
 */
import { render, screen, within } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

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
    render(<ChartRenderer chartType="CANDLESTICK" config={CANDLE} data={[{ ...OHLC, h: '20.5', l: null }]} columns={CANDLE_COLUMNS} />);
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
