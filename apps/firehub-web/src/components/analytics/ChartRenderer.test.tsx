/**
 * ChartRenderer 컬럼 누락 안내 단위 테스트 (WD-88 회귀 방지)
 *
 * 설정 컬럼이 쿼리 결과에 없으면 차트를 그리지 않고 안내를 보여야 한다. 0행이어도 컬럼 안내가 우선이고,
 * columns 가 비었거나(가림) 설정이 비어 자동 추론하는 경우에는 기존 동작을 유지해야 한다.
 */
import { render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 막대 차트는 recharts 대신 받은 축만 노출하는 스텁으로 대체 — "차트가 그려졌는가"만 본다
// WD-821: 같은 props 로 다시 그리는지 세려고 스텁이 렌더될 때마다 센다
// WD-826: figure 는 그림 영역(ChartDrawingArea)이 마운트돼야 이름·표를 내므로, 스텁도 실제 뷰처럼 빈 그림 영역을 둔다.
// 축 텍스트(bar-chart)는 그림 영역 밖이라 figure 가 뷰를 통째로 숨기지 않는지 계속 볼 수 있다.
const barRenders = vi.hoisted(() => ({ count: 0 }));
vi.mock('./BarChartView', async () => {
  const { ChartDrawingArea } = await vi.importActual<typeof import('./ChartDrawingArea')>('./ChartDrawingArea');
  return {
    BarChartView: ({ config }: { config: { xAxis: string; yAxis: string[] } }) => {
      barRenders.count += 1;
      return (
        <div data-testid="bar-chart">
          {`${config.xAxis}|${config.yAxis.join(',')}`}
          <ChartDrawingArea>
            <svg />
          </ChartDrawingArea>
        </div>
      );
    },
  };
});

// 꺾은선·영역은 받은 data 를 기록하고 X 값 순서를 글자로 낸다(WD-2032 날짜순) — 막대 스텁처럼 빈 그림 영역을 둔다
const plotted = vi.hoisted(() => ({ data: [] as Record<string, unknown>[][] }));
const orderStub = vi.hoisted(() => async (testId: string) => {
  const { ChartDrawingArea } = await vi.importActual<typeof import('./ChartDrawingArea')>('./ChartDrawingArea');
  return ({ config, data }: { config: { xAxis: string }; data: Record<string, unknown>[] }) => {
    plotted.data.push(data);
    return (
      <div data-testid={testId}>
        {data.map((row) => String(row[config.xAxis])).join(',')}
        <ChartDrawingArea>
          <svg />
        </ChartDrawingArea>
      </div>
    );
  };
});
vi.mock('./LineChartView', async () => ({ LineChartView: await orderStub('line-chart') }));
vi.mock('./AreaChartView', async () => ({ AreaChartView: await orderStub('area-chart') }));

// 지도는 maplibre 대신 자리만 차지하는 스텁 — figure 로 감싸는지만 본다(WD-826)
vi.mock('./MapChartView', () => ({
  MapChartView: () => <div data-testid="map-chart" />,
}));

import type { ChartConfig, ChartType } from '../../types/analytics';
import { ChartRenderer, MemoChartRenderer } from './ChartRenderer';

const ROWS = [{ area: '서울', sum: 10 }];

describe('ChartRenderer — 컬럼 누락 안내 (WD-88)', () => {
  it('설정 컬럼이 결과에 없으면 차트 대신 없는 컬럼 목록과 안내를 보여 준다', () => {
    render(
      <ChartRenderer chartType="BAR" config={{ xAxis: 'region', yAxis: ['total'] }} data={ROWS} columns={['area', 'sum']} />,
    );
    const notice = screen.getByTestId('chart-missing-columns');
    expect(notice).toHaveTextContent('차트에 쓰는 컬럼이 쿼리 결과에 없습니다');
    expect(notice).toHaveTextContent('원본 쿼리의 컬럼 이름이 바뀌었을 수 있습니다. 차트 편집에서 축을 다시 고르세요.');
    expect(Array.from(notice.querySelectorAll('code')).map((c) => c.textContent)).toEqual(['region', 'total']);
    expect(screen.queryByTestId('bar-chart')).toBeNull();
  });

  it('0행이어도 컬럼 이름이 틀렸으면 「데이터가 없습니다」보다 컬럼 안내가 우선한다', () => {
    render(<ChartRenderer chartType="BAR" config={{ xAxis: 'region', yAxis: ['sum'] }} data={[]} columns={['area', 'sum']} />);
    expect(screen.getByTestId('chart-missing-columns')).toBeInTheDocument();
    expect(screen.queryByText('데이터가 없습니다.')).toBeNull();
  });

  it('컬럼이 모두 있으면 안내 없이 차트를 그린다', () => {
    render(<ChartRenderer chartType="BAR" config={{ xAxis: 'area', yAxis: ['sum'] }} data={ROWS} columns={['area', 'sum']} />);
    expect(screen.queryByTestId('chart-missing-columns')).toBeNull();
    expect(screen.getByTestId('bar-chart')).toHaveTextContent('area|sum');
  });

  it('columns 가 비어 있으면 검사하지 않는다(기존 빈 상태 유지)', () => {
    render(<ChartRenderer chartType="BAR" config={{ xAxis: 'region', yAxis: ['total'] }} data={[]} columns={[]} />);
    expect(screen.queryByTestId('chart-missing-columns')).toBeNull();
    expect(screen.getByText('데이터가 없습니다.')).toBeInTheDocument();
  });

  it('설정이 비어 자동 추론하면 검사 없이 결과 컬럼으로 그린다', () => {
    render(<ChartRenderer chartType="BAR" config={{ xAxis: '', yAxis: [] }} data={ROWS} columns={['area', 'sum']} />);
    expect(screen.queryByTestId('chart-missing-columns')).toBeNull();
    expect(screen.getByTestId('bar-chart')).toHaveTextContent('area|sum');
  });

  it('columns 가 표시 라벨이어도 row 키에 설정 컬럼이 있으면 안내 없이 그린다(AI 챗 오탐 방지)', () => {
    render(
      <ChartRenderer
        chartType="BAR"
        config={{ xAxis: 'region', yAxis: ['total'] }}
        data={[{ region: '서울', total: 10 }]}
        columns={['지역', '합계']}
      />,
    );
    expect(screen.queryByTestId('chart-missing-columns')).toBeNull();
    expect(screen.getByTestId('bar-chart')).toHaveTextContent('region|total');
  });

  it('yAxis 가 없는 설정에서도 TypeError 없이 결과 컬럼으로 추론해 그린다', () => {
    const noYAxis = { xAxis: 'area' } as unknown as ChartConfig;
    render(<ChartRenderer chartType="BAR" config={noYAxis} data={ROWS} columns={['area', 'sum']} />);
    expect(screen.getByTestId('bar-chart')).toHaveTextContent('area|sum');
  });

  it('yAxis 가 없고 컬럼이 하나뿐이면 TypeError 없이 축 설정 안내를 보여 준다', () => {
    const noYAxis = { xAxis: 'area' } as unknown as ChartConfig;
    render(<ChartRenderer chartType="BAR" config={noYAxis} data={ROWS} columns={['area']} />);
    expect(screen.getByText('X축과 Y축을 설정하세요.')).toBeInTheDocument();
  });

  it('missingColumnsHint 로 해결 문구만 바꿀 수 있고 제목·컬럼 목록은 같다', () => {
    render(
      <ChartRenderer
        chartType="BAR"
        config={{ xAxis: 'region', yAxis: ['sum'] }}
        data={ROWS}
        columns={['area', 'sum']}
        missingColumnsHint="AI에게 다시 요청하세요."
      />,
    );
    const notice = screen.getByTestId('chart-missing-columns');
    expect(notice).toHaveTextContent('차트에 쓰는 컬럼이 쿼리 결과에 없습니다');
    expect(notice).toHaveTextContent('AI에게 다시 요청하세요.');
    expect(notice).not.toHaveTextContent('차트 편집에서 축을 다시 고르세요');
    expect(Array.from(notice.querySelectorAll('code')).map((c) => c.textContent)).toEqual(['region']);
  });
});

describe('ChartRenderer — inferAxes=false 축 미선택 안내 (WD-505)', () => {
  // 문자 컬럼(region)이 섞인 결과 — 추론하면 region 을 값으로 읽어 NaN 이 그려졌다
  const COLS = ['region', 'cnt', 'amt'];
  const DATA = [
    { region: '서울', cnt: 5, amt: 100 },
    { region: '부산', cnt: 3, amt: 50 },
  ];

  it.each([
    ['GAUGE', { xAxis: 'region', yAxis: [] }, '값 컬럼(Y축)을 선택하세요.'],
    ['FUNNEL', { xAxis: 'region', yAxis: [] }, '값 컬럼(Y축)을 선택하세요.'],
    ['BAR', { xAxis: 'region', yAxis: [] }, 'Y축 컬럼을 선택하세요.'],
  ] as const)('%s 에서 yAxis 를 비우면 추론하지 않고 안내를 보여 준다', (type, config, message) => {
    const { container } = render(
      <ChartRenderer chartType={type} config={{ ...config, yAxis: [] }} data={DATA} columns={COLS} inferAxes={false} />,
    );
    expect(screen.getByTestId('chart-axis-required')).toHaveTextContent(message);
    expect(container.textContent).not.toContain('NaN');
    expect(screen.queryByTestId('bar-chart')).toBeNull();
  });

  it.each(['GAUGE', 'FUNNEL'] as const)('%s 값 컬럼으로 문자 컬럼을 고르면 NaN 대신 숫자 컬럼 안내', (type) => {
    const { container } = render(
      <ChartRenderer chartType={type} config={{ xAxis: 'region', yAxis: ['region'] }} data={DATA} columns={COLS} inferAxes={false} />,
    );
    expect(screen.getByTestId('chart-non-numeric-value')).toHaveTextContent('숫자 값 컬럼을 선택하세요.');
    expect(container.textContent).not.toContain('NaN');
  });

  it.each(['GAUGE', 'FUNNEL'] as const)('%s 값 컬럼이 빈 값이 섞인 문자 컬럼이어도 NaN·0 대신 숫자 컬럼 안내(WD-505 리뷰)', (type) => {
    // 첫 행이 빈 값이면 Number(null ?? 0) = 0 으로 가드를 통과해 게이지 0·퍼널 「이름: NaN」 이 그려지던 경우
    const data = [{ region: '서울', label: null }, { region: '부산', label: '가' }];
    const { container } = render(
      <ChartRenderer chartType={type} config={{ xAxis: 'region', yAxis: ['label'] }} data={data} columns={['region', 'label']} inferAxes={false} />,
    );
    expect(screen.getByTestId('chart-non-numeric-value')).toBeInTheDocument();
    expect(container.textContent).not.toContain('NaN');
  });

  it('산점도 X 가 숫자가 아니면 축 안내 대신 「X축은 숫자 컬럼이어야 합니다」(WD-308)를 보여 준다', () => {
    render(
      <ChartRenderer
        chartType="SCATTER"
        config={{ xAxis: 'city', yAxis: [] }}
        data={[{ city: '서울', label: 'a' }]}
        columns={['city', 'label']}
        inferAxes={false}
      />,
    );
    expect(screen.queryByTestId('chart-axis-required')).toBeNull();
    expect(screen.getByText('산점도의 X축은 숫자 컬럼이어야 합니다')).toBeInTheDocument();
  });

  it('산점도 X 가 숫자이고 Y 가 비면 축 안내를 보여 준다', () => {
    render(
      <ChartRenderer chartType="SCATTER" config={{ xAxis: 'cnt', yAxis: [] }} data={DATA} columns={COLS} inferAxes={false} />,
    );
    expect(screen.getByTestId('chart-axis-required')).toHaveTextContent('Y축 컬럼을 선택하세요.');
  });

  it('축이 모두 있으면 inferAxes=false 여도 차트를 그린다', () => {
    render(
      <ChartRenderer chartType="BAR" config={{ xAxis: 'region', yAxis: ['cnt'] }} data={DATA} columns={COLS} inferAxes={false} />,
    );
    expect(screen.queryByTestId('chart-axis-required')).toBeNull();
    expect(screen.getByTestId('bar-chart')).toHaveTextContent('region|cnt');
  });

  it('inferAxes 기본(true)은 기존처럼 비운 yAxis 를 추론한다', () => {
    render(<ChartRenderer chartType="BAR" config={{ xAxis: 'region', yAxis: [] }} data={DATA} columns={COLS} />);
    expect(screen.queryByTestId('chart-axis-required')).toBeNull();
    expect(screen.getByTestId('bar-chart')).toHaveTextContent('region|cnt,amt');
  });
});

describe('MemoChartRenderer — 같은 props 면 다시 그리지 않는다 (WD-821)', () => {
  // 스텁 렌더 횟수는 모듈 전역이라 다른 테스트 순서에 영향받지 않도록 매번 비운다
  beforeEach(() => {
    barRenders.count = 0;
  });

  // 차트 빌더의 「저장」 대화상자처럼 부모 상태만 바뀌어도 recharts 가 다시 계산돼, 저사양에서 클릭이 장기 작업이 됐다.
  it('부모가 다시 렌더돼도 chartType·config·data·columns 가 그대로면 차트를 다시 그리지 않고, 데이터가 바뀌면 다시 그린다', () => {
    const config: ChartConfig = { xAxis: 'area', yAxis: ['sum'] };
    const columns = ['area', 'sum'];
    const { rerender } = render(<MemoChartRenderer chartType="BAR" config={config} data={ROWS} columns={columns} />);
    const before = barRenders.count;
    expect(before).toBeGreaterThan(0);

    rerender(<MemoChartRenderer chartType="BAR" config={config} data={ROWS} columns={columns} />);
    expect(barRenders.count).toBe(before);

    rerender(<MemoChartRenderer chartType="BAR" config={config} data={[{ area: '부산', sum: 3 }]} columns={columns} />);
    expect(barRenders.count).toBeGreaterThan(before);
  });
});

describe('ChartRenderer — 접근 이름·값 대체 표 (WD-826)', () => {
  const TWO_ROWS = [
    { area: '서울', sum: 10 },
    { area: '부산', sum: 20 },
  ];
  const CONFIG: ChartConfig = { xAxis: 'area', yAxis: ['sum'] };

  it('막대 차트는 접근 이름이 붙은 figure 안에 값 표를 두고, figure 는 뷰를 통째로 숨기지 않는다', () => {
    render(<ChartRenderer chartType="BAR" config={CONFIG} data={TWO_ROWS} columns={['area', 'sum']} />);
    const figure = screen.getByRole('figure', { name: '막대 차트: area별 sum' });
    const table = within(figure).getByRole('table');
    expect(within(table).getByRole('cell', { name: '서울' })).toBeInTheDocument();
    expect(within(table).getByRole('cell', { name: '10' })).toBeInTheDocument();
    // WD-826: aria-hidden 은 뷰 안 그림 영역(ChartDrawingArea)만 건다 — 뷰의 안내문이 스크린리더에서 사라지지 않게
    expect(screen.getByTestId('bar-chart').closest('[aria-hidden="true"]')).toBeNull();
  });

  it('title 이 있으면 「제목」 타입 이름을 쓴다', () => {
    render(<ChartRenderer chartType="BAR" config={CONFIG} data={TWO_ROWS} columns={['area', 'sum']} title="지역 합계" />);
    expect(screen.getByRole('figure', { name: '「지역 합계」 막대 차트' })).toBeInTheDocument();
  });

  it('TABLE 타입은 figure 로 감싸지 않는다', () => {
    render(<ChartRenderer chartType="TABLE" config={{ xAxis: '', yAxis: [] }} data={TWO_ROWS} columns={['area', 'sum']} />);
    expect(screen.queryByTestId('chart-figure')).toBeNull();
  });

  it('MAP 타입은 figure 로 감싸지 않는다 — 지도 조작 버튼·경고 안내를 숨기지 않게', () => {
    render(
      <ChartRenderer
        chartType="MAP"
        config={{ xAxis: '', yAxis: [], spatialColumn: 'geom' }}
        data={[{ geom: '{"type":"Point","coordinates":[127,37]}' }]}
        columns={['geom']}
      />,
    );
    expect(screen.getByTestId('map-chart')).toBeInTheDocument();
    expect(screen.queryByTestId('chart-figure')).toBeNull();
    expect(screen.getByTestId('map-chart').closest('[aria-hidden="true"]')).toBeNull();
  });

  it('컬럼 누락 안내에는 figure 가 없다', () => {
    render(<ChartRenderer chartType="BAR" config={{ xAxis: 'region', yAxis: ['total'] }} data={TWO_ROWS} columns={['area', 'sum']} />);
    expect(screen.queryByTestId('chart-figure')).toBeNull();
  });

  it('150행이어도 표 본문은 100행만 싣는다', () => {
    const many = Array.from({ length: 150 }, (_, i) => ({ area: `a${i}`, sum: i }));
    render(<ChartRenderer chartType="BAR" config={CONFIG} data={many} columns={['area', 'sum']} />);
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(101); // 머리글 1 + 본문 100
  });
});

describe('ChartRenderer — 모르는 차트 타입 (WD-831)', () => {
  const config: ChartConfig = { xAxis: 'a', yAxis: ['b'] };
  const data = [{ a: 1, b: 2 }];

  it.each([
    ['컬럼이 있을 때', ['a', 'b']],
    ['컬럼이 비었을 때', [] as string[]],
  ])('%s 도 TypeError 없이 지원하지 않는 타입 안내를 보인다', (_label, columns) => {
    render(<ChartRenderer chartType={'NOPE' as ChartType} config={config} data={data} columns={columns} />);
    expect(screen.getByText('지원하지 않는 차트 타입입니다.')).toBeInTheDocument();
    expect(screen.queryByRole('figure')).toBeNull();
  });

  it.each([
    ['축이 비어 있어도', { xAxis: '', yAxis: [] } as ChartConfig, data],
    ['0행이어도', config, [] as typeof data],
  ])('%s 같은 안내가 먼저 나온다', (_label, cfgArg, rows) => {
    render(<ChartRenderer chartType={'NOPE' as ChartType} config={cfgArg} data={rows} columns={['a', 'b']} />);
    expect(screen.getByText('지원하지 않는 차트 타입입니다.')).toBeInTheDocument();
  });
});

describe('ChartRenderer — 날짜순 (WD-2032)', () => {
  // 쿼리가 날짜순이 아닌 순서로 준 결과
  const DAY_ROWS = [
    { day: '2026-01-03', v: 30 },
    { day: '2026-01-05', v: 50 },
    { day: '2026-01-01', v: 10 },
    { day: '2026-01-02', v: 20 },
  ];
  const RECEIVED = ['2026-01-03', '2026-01-05', '2026-01-01', '2026-01-02'];
  const SORTED = ['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-05'];
  const COLS = ['day', 'v'];
  const CONFIG: ChartConfig = { xAxis: 'day', yAxis: ['v'] };
  // 받은 순서의 첫 행(01-03)의 원문
  const EXACT = { '0': { v: '9007199254740993' } };

  beforeEach(() => {
    plotted.data = [];
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** 값 표 본문의 행별 칸 글자 */
  const tableRows = () =>
    within(screen.getByRole('table'))
      .getAllByRole('row')
      .slice(1)
      .map((row) => within(row).getAllByRole('cell').map((cell) => cell.textContent));
  const firstCells = () => tableRows().map((cells) => cells[0]);

  it.each([
    ['LINE', 'line-chart'],
    ['AREA', 'area-chart'],
  ] as const)('%s 는 그림·값 표·스크린 리더 표가 이른 날짜부터다', (type, testId) => {
    const { rerender } = render(<ChartRenderer chartType={type} config={CONFIG} data={DAY_ROWS} columns={COLS} />);
    expect(screen.getByTestId(testId).textContent).toBe(SORTED.join(','));
    expect(firstCells()).toEqual(SORTED); // 스크린 리더 표

    rerender(<ChartRenderer chartType={type} config={CONFIG} data={DAY_ROWS} columns={COLS} view="table" />);
    expect(firstCells()).toEqual(SORTED);
    // 받은 배열은 바꾸지 않는다
    expect(DAY_ROWS.map((row) => row.day)).toEqual(RECEIVED);
  });

  it('큰 수 원문(exactValues)은 행을 따라 옮겨 간다', () => {
    render(<ChartRenderer chartType="LINE" config={CONFIG} data={DAY_ROWS} columns={COLS} exactValues={EXACT} view="table" />);
    expect(tableRows()).toEqual([
      ['2026-01-01', '10'],
      ['2026-01-02', '20'],
      ['2026-01-03', '9007199254740993'],
      ['2026-01-05', '50'],
    ]);
  });

  it('축이 비어 추론한 경우에도 추론한 X축으로 정렬한다', () => {
    render(<ChartRenderer chartType="LINE" config={{ xAxis: '', yAxis: [] }} data={DAY_ROWS} columns={COLS} />);
    expect(screen.getByTestId('line-chart').textContent).toBe(SORTED.join(','));
    expect(firstCells()).toEqual(SORTED);
  });

  it('BAR 는 받은 순서 그대로다', () => {
    render(<ChartRenderer chartType="BAR" config={CONFIG} data={DAY_ROWS} columns={COLS} />);
    expect(firstCells()).toEqual(RECEIVED);
  });

  it('TABLE 은 받은 순서와 원문 짝 그대로다', () => {
    // happy-dom 은 크기가 0 이라 가상 표가 행을 그리지 않는다 — 스크롤 상자 크기를 준다
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(400);
    render(<ChartRenderer chartType="TABLE" config={CONFIG} data={DAY_ROWS} columns={COLS} exactValues={EXACT} />);
    const text = screen.getByRole('table').textContent ?? '';
    expect(text).toContain('2026-01-0390071992547409932026-01-05502026-01-01102026-01-0220');
  });

  it('이미 날짜순이면 받은 배열을 그대로 뷰에 넘긴다', () => {
    const ordered = [...DAY_ROWS].sort((a, b) => a.day.localeCompare(b.day));
    const props = { chartType: 'LINE', config: CONFIG, data: ordered, columns: COLS } as const;
    const { rerender } = render(<ChartRenderer {...props} />);
    rerender(<ChartRenderer {...props} />);
    expect(plotted.data.length).toBeGreaterThan(1);
    for (const data of plotted.data) expect(data).toBe(ordered);
  });

  it('정렬한 data 도 같은 props 로 다시 그리면 같은 참조다(메모)', () => {
    const props = { chartType: 'LINE', config: CONFIG, data: DAY_ROWS, columns: COLS } as const;
    const { rerender } = render(<ChartRenderer {...props} />);
    rerender(<ChartRenderer {...props} />);
    expect(plotted.data.length).toBeGreaterThan(1);
    expect(plotted.data[0]).not.toBe(DAY_ROWS);
    for (const data of plotted.data) expect(data).toBe(plotted.data[0]);
  });
});
