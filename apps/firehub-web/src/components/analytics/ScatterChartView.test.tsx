/**
 * ScatterChartView Y축 숫자 아닌 컬럼 안내 단위 테스트 (WD-1518)
 *
 * 점이 하나도 안 나오는 Y 컬럼(예: month)은 계열·범례에서 빼고, 이유를 적은 안내 줄을
 * 그림 영역(ChartDrawingArea, aria-hidden) 바깥에 둬야 보조기술이 읽을 수 있다.
 * X 축 안내·Y 축 전체 안내·빈 데이터의 기존 동작은 바뀌지 않아야 한다(안내 줄과 겹치면 안 된다).
 */
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ScatterChartView } from './ScatterChartView';
import { mockElementSize, mockTickTextSize, yAxisTickTexts } from './test-element-size';

let restoreSize: (() => void) | undefined;

afterEach(() => {
  restoreSize?.();
  restoreSize = undefined;
});

/** X(sales)·Y(visits) 는 숫자, month 는 전부 문자 — 점은 visits 만 나온다 */
const ROWS = [
  { sales: 1, visits: 10, month: '1월' },
  { sales: 2, visits: 20, month: '2월' },
  { sales: 3, visits: 30, month: '3월' },
];

/** 이슈 WD-1518 이 요구하는 안내 문구 */
const MONTH_NOTICE = 'Y축의 month 은 숫자가 아니어 표시되지 않습니다 — 숫자 컬럼을 고르세요';

describe('ScatterChartView — 세로축 눈금 만·억 표기 (WD-2071)', () => {
  it('억 단위 값의 세로축 눈금은 만·억으로 줄여 쓴다', async () => {
    restoreSize = mockElementSize(800, 400);
    mockTickTextSize();
    const data = [
      { o: 1, h: 260000000 },
      { o: 2, h: 275000000 },
    ];
    // 범례도 800×400 대역을 받아 그림 높이가 0 이 되므로 끈다
    const { container } = render(
      <ScatterChartView config={{ xAxis: 'o', yAxis: ['h'], showLegend: false }} data={data} height={400} />,
    );
    const yTicks = () => yAxisTickTexts(container);
    // 산점도의 축 눈금은 점이 등록된 다음 렌더에 그려지므로 나타날 때까지 기다린다
    await waitFor(() => expect(yTicks().length).toBeGreaterThan(0));
    for (const tick of yTicks()) expect(tick).toMatch(/^-?\d+(\.\d{1,2})?(만|억)?$/);
    expect(yTicks().some((t) => t.endsWith('억'))).toBe(true);
  });
});

describe('ScatterChartView — Y축 숫자 아닌 컬럼 안내 (WD-1518)', () => {
  it('점이 안 나오는 Y 컬럼은 안내 줄로 알리고 범례에서 뺀다', () => {
    restoreSize = mockElementSize(800, 400);
    render(<ScatterChartView config={{ xAxis: 'sales', yAxis: ['visits', 'month'] }} data={ROWS} height={400} />);
    const notice = screen.getByTestId('scatter-blank-y-notice');
    expect(notice).toHaveTextContent(MONTH_NOTICE);
    // 안내 줄은 그림 영역(aria-hidden) 바깥 — 안에 두면 보조기술이 읽지 못한다
    expect(notice.closest('[aria-hidden="true"]')).toBeNull();
    // 범례: 점이 나오는 visits 는 남고, 점이 없는 month 는 빠진다
    expect(screen.getByText('visits')).toBeInTheDocument();
    expect(screen.queryByText('month')).toBeNull();
  });

  it('숫자와 문자가 섞인 Y 컬럼은 계열로 남고, 안내에는 그 컬럼이 빠지지 않는다', () => {
    restoreSize = mockElementSize(800, 400);
    // visits 는 일부 행만 숫자 — 점이 하나라도 있으면 표시하지 않던 컬럼이 아니므로 계열로 남는다(WD-831)
    const mixed = [
      { sales: 1, visits: 10, month: '1월' },
      { sales: 2, visits: 'n/a', month: '2월' },
    ];
    render(<ScatterChartView config={{ xAxis: 'sales', yAxis: ['visits', 'month'] }} data={mixed} height={400} />);
    expect(screen.getByText('visits')).toBeInTheDocument();
    expect(screen.getByTestId('scatter-blank-y-notice')).toHaveTextContent(MONTH_NOTICE);
  });

  it('빠진 컬럼이 여럿이면 이름을 쉼표로 이어 안내한다', () => {
    restoreSize = mockElementSize(800, 400);
    const data = [{ sales: 1, visits: 10, month: '1월', label: '가' }];
    render(
      <ScatterChartView config={{ xAxis: 'sales', yAxis: ['visits', 'month', 'label'] }} data={data} height={400} />,
    );
    expect(screen.getByTestId('scatter-blank-y-notice')).toHaveTextContent(
      'Y축의 month, label 은 숫자가 아니어 표시되지 않습니다 — 숫자 컬럼을 고르세요',
    );
    expect(screen.queryByText('month')).toBeNull();
    expect(screen.queryByText('label')).toBeNull();
    expect(screen.getByText('visits')).toBeInTheDocument();
  });

  it('X 축이 전 행 문자면 기존 축 안내를 보여 주고 안내 줄은 없다', () => {
    restoreSize = mockElementSize(800, 400);
    const data = [
      { city: '서울', visits: 10 },
      { city: '부산', visits: 20 },
    ];
    render(<ScatterChartView config={{ xAxis: 'city', yAxis: ['visits'] }} data={data} height={400} />);
    expect(screen.getByText('산점도의 X축은 숫자 컬럼이어야 합니다')).toBeInTheDocument();
    expect(screen.queryByTestId('scatter-blank-y-notice')).toBeNull();
  });

  it('Y 축이 전부 문자면 기존 Y 축 안내를 보여 주고 안내 줄은 없다(둘은 겹치면 안 된다)', () => {
    restoreSize = mockElementSize(800, 400);
    render(<ScatterChartView config={{ xAxis: 'sales', yAxis: ['month'] }} data={ROWS} height={400} />);
    expect(screen.getByText('산점도의 Y축에 숫자 컬럼을 하나 이상 고르세요')).toBeInTheDocument();
    expect(screen.queryByTestId('scatter-blank-y-notice')).toBeNull();
  });

  it('빈 데이터에서는 안내 줄을 만들지 않는다', () => {
    restoreSize = mockElementSize(800, 400);
    render(<ScatterChartView config={{ xAxis: 'sales', yAxis: ['visits', 'month'] }} data={[]} height={400} />);
    expect(screen.queryByTestId('scatter-blank-y-notice')).toBeNull();
  });

  it('groupBy 산점도는 Y 축이 전부 문자여도 기존 emptyReason 경로를 쓴다 — 안내 줄이 나설 자리가 없다', () => {
    restoreSize = mockElementSize(800, 400);
    const data = [{ sales: 1, month: '1월', region: '서울' }];
    render(
      <ScatterChartView
        config={{ xAxis: 'sales', yAxis: ['month'], groupBy: 'region' }}
        data={data}
        height={400}
      />,
    );
    expect(screen.getByText('산점도의 Y축에 숫자 컬럼을 하나 이상 고르세요')).toBeInTheDocument();
    expect(screen.queryByTestId('scatter-blank-y-notice')).toBeNull();
  });

  it('groupBy 는 그룹이 계열이라 Y 축에 못 쓰는 컬럼이 섞여도 안내 줄이 없다', () => {
    restoreSize = mockElementSize(800, 400);
    const data = [
      { sales: 1, visits: 10, month: '1월', region: '서울' },
      { sales: 2, visits: 20, month: '2월', region: '부산' },
    ];
    render(
      <ScatterChartView
        config={{ xAxis: 'sales', yAxis: ['visits', 'month'], groupBy: 'region' }}
        data={data}
        height={400}
      />,
    );
    expect(screen.queryByTestId('scatter-blank-y-notice')).toBeNull();
    expect(screen.queryByText('month')).toBeNull();
  });
});

/** 범례 항목 글자를 화면 순서대로 */
const legendTexts = (root: HTMLElement) =>
  Array.from(root.querySelectorAll('.recharts-legend-item-text'), (el) => el.textContent);

/** 점의 채움색을 그린(DOM) 순서대로 */
const symbolFills = (root: HTMLElement) =>
  Array.from(root.querySelectorAll('.recharts-scatter-symbol path'), (el) => el.getAttribute('fill'));

const OTHER_FILL = 'var(--muted-foreground)';

/** 그룹 이름마다 점 count 개짜리 행 */
const groupRows = (groups: [name: string, count: number][]) =>
  groups.flatMap(([region, count], g) =>
    Array.from({ length: count }, (_, i) => ({ sales: g, visits: i, region })),
  );

const names = (n: number) => Array.from({ length: n }, (_, i) => `g${String(i).padStart(2, '0')}`);

/** 그림 크기 대역 — 범례 상자까지 800×400 으로 재면 recharts 가 플롯 높이를 0 으로 잡아 점이 안 그려지므로 범례만 0 으로 알린다 */
const mockPlotSize = () => {
  restoreSize = mockElementSize(800, 400);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const [width, height] = this.classList.contains('recharts-legend-wrapper') ? [0, 0] : [800, 400];
    return { width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
  });
};

const renderGrouped = (rows: Record<string, unknown>[]) => {
  mockPlotSize();
  return render(
    <ScatterChartView config={{ xAxis: 'sales', yAxis: ['visits'], groupBy: 'region' }} data={rows} height={400} />,
  ).container;
};

describe('ScatterChartView — 그룹 상한과 「기타」 (WD-2058)', () => {
  it('60개 그룹 → 범례 51개, 마지막이 기타이고 점은 하나도 빠지지 않으며 기타를 먼저 그린다', async () => {
    // 뒤쪽 50개가 점 2개라 남고 앞 10개(점 1개)가 기타가 된다
    const rows = groupRows(names(60).map((n, i) => [n, i < 10 ? 1 : 2]));
    const root = renderGrouped(rows);
    const texts = legendTexts(root);
    expect(texts).toHaveLength(51);
    expect(texts.slice(0, 50)).toEqual(names(60).slice(10));
    expect(texts[50]).toBe('기타 (10개)');
    // 점은 진입 애니메이션 뒤에 그려진다
    await waitFor(() => expect(symbolFills(root)).toHaveLength(rows.length));
    const fills = symbolFills(root);
    expect(fills.slice(0, 10)).toEqual(Array(10).fill(OTHER_FILL));
    expect(fills.slice(10)).not.toContain(OTHER_FILL);
  });

  it('실제 그룹 이름이 기타 라벨과 같아도 따로 남고, 묶음 계열만 맨 끝이다', () => {
    const errors = vi.spyOn(console, 'error');
    const all: [string, number][] = [['기타 (10개)', 3], ...names(59).map((n, i): [string, number] => [n, i < 49 ? 2 : 1])];
    const root = renderGrouped(groupRows(all));
    const texts = legendTexts(root);
    expect(texts).toHaveLength(51);
    expect(texts.filter((t) => t === '기타 (10개)')).toHaveLength(2);
    const icons = Array.from(root.querySelectorAll('.recharts-legend-item path'), (el) => el.getAttribute('fill'));
    expect(icons[50]).toBe(OTHER_FILL);
    expect(icons.slice(0, 50)).not.toContain(OTHER_FILL);
    expect(errors.mock.calls.flat().join(' ')).not.toContain('same key');
    errors.mockRestore();
  });

  it.each([50, 51])('%i개 그룹은 묶지 않고 범례는 이름순 그대로다', async (n) => {
    const root = renderGrouped(groupRows(names(n).reverse().map((name) => [name, 1])));
    expect(legendTexts(root)).toEqual(names(n));
    await waitFor(() => expect(symbolFills(root)).toHaveLength(n));
  });

  it('groupBy 가 없는 여러 Y 산점도는 묶지 않는다', () => {
    const keys = names(60);
    const row = Object.fromEntries([['sales', 1], ...keys.map((k) => [k, 1])]);
    restoreSize = mockElementSize(800, 400);
    const { container } = render(
      <ScatterChartView config={{ xAxis: 'sales', yAxis: keys }} data={[row]} height={400} />,
    );
    expect(legendTexts(container)).toEqual(keys);
  });
});

/** 60개 그룹일 때의 묶음 안내 문구 */
const GROUP_NOTICE_60 = '그룹이 60개라 점이 많은 50개만 따로 표시하고 나머지 10개는 「기타」로 묶었습니다';

describe('ScatterChartView — 묶음 안내와 범례 상한 (WD-2058)', () => {
  it.each([true, false])('묶었으면 showLegend=%s 와 관계없이 그림 밖에 안내 줄을 보인다', (showLegend) => {
    mockPlotSize();
    render(
      <ScatterChartView
        config={{ xAxis: 'sales', yAxis: ['visits'], groupBy: 'region', showLegend }}
        data={groupRows(names(60).map((n) => [n, 1]))}
        height={400}
      />,
    );
    const notice = screen.getByTestId('scatter-group-notice');
    expect(notice).toHaveTextContent(GROUP_NOTICE_60);
    expect(notice).toHaveAttribute('role', 'status');
    // 좁은 위젯에서 잘려도 전체를 읽을 수 있게 title — 부모가 pointer-events-none 이라 되살려야 뜬다
    expect(notice).toHaveAttribute('title', GROUP_NOTICE_60);
    expect(notice).toHaveClass('pointer-events-auto');
    expect(notice.closest('[aria-hidden="true"]')).toBeNull();
  });

  it('그릴 점이 없는 그룹은 상한에 세지 않는다 — 빈 「기타」가 생기지 않는다', () => {
    const drawable = groupRows(names(50).map((n) => [n, 1]));
    // Y 값이 없어 점이 안 찍히는 그룹 10개
    const empty = names(60)
      .slice(50)
      .map((region) => ({ sales: 1, visits: null, region }));
    renderGrouped([...drawable, ...empty]);
    expect(screen.queryByTestId('scatter-group-notice')).toBeNull();
  });

  it('묶지 않으면 안내 줄이 없다', () => {
    renderGrouped(groupRows(names(50).map((n) => [n, 1])));
    expect(screen.queryByTestId('scatter-group-notice')).toBeNull();
  });

  it('그려진 차트의 데이터가 상한을 넘게 갱신돼도 「기타」가 색 점보다 먼저 그려진다', async () => {
    mockPlotSize();
    const config = { xAxis: 'sales', yAxis: ['visits'], groupBy: 'region' };
    const before = groupRows(names(50).map((n) => [n, 2]));
    const { container, rerender } = render(<ScatterChartView config={config} data={before} height={400} />);
    await waitFor(() => expect(symbolFills(container)).toHaveLength(before.length));

    const after = groupRows(names(60).map((n, i) => [n, i < 50 ? 2 : 1]));
    rerender(<ScatterChartView config={config} data={after} height={400} />);
    await waitFor(() => {
      expect(symbolFills(container)).toHaveLength(after.length);
      expect(symbolFills(container).slice(0, 10)).toEqual(Array(10).fill(OTHER_FILL));
    });
  });
});

describe('ScatterChartView — 범례 상한이 늘 걸린다 (WD-2058)', () => {
  const config = { xAxis: 'sales', yAxis: ['visits'], groupBy: 'region' };
  const rows = groupRows(names(60).map((n) => [n, 1]));

  it('범례를 끈 채 열었다가 켜도 높이 상한이 걸린다', () => {
    mockPlotSize();
    const { rerender } = render(<ScatterChartView config={{ ...config, showLegend: false }} data={rows} height={400} />);
    rerender(<ScatterChartView config={{ ...config, showLegend: true }} data={rows} height={400} />);
    expect(screen.getByTestId('scatter-legend-scroll')).toHaveStyle({ maxHeight: '160px' });
  });

  it('범례를 끈 동안 바뀐 폭도 기록해, 켠 뒤 원래 폭으로 돌아오면 범례를 다시 잰다', () => {
    mockPlotSize();
    // 크기를 시험이 바꿀 수 있게 관찰 콜백을 모아 둔다 — mockPlotSize 의 대역은 관찰할 때 한 번만 알린다
    const callbacks: ResizeObserverCallback[] = [];
    const Base = globalThis.ResizeObserver;
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      value: class extends Base {
        constructor(callback: ResizeObserverCallback) {
          super(callback);
          callbacks.push(callback);
        }
      },
    });
    const resize = (width: number) =>
      act(() => {
        const entry = { contentRect: { width, height: 400 } } as unknown as ResizeObserverEntry;
        callbacks.forEach((callback) => callback([entry], {} as ResizeObserver));
      });
    const view = (showLegend: boolean) => (
      <ScatterChartView config={{ ...config, showLegend }} data={rows} height={400} />
    );
    const { rerender } = render(view(true));
    rerender(view(false));
    resize(500);
    rerender(view(true));
    const scroller = screen.getByTestId('scatter-legend-scroll');
    resize(800);
    expect(screen.getByTestId('scatter-legend-scroll')).not.toBe(scroller);
  });

  it('데이터가 갱신돼도 범례 스크롤 칸을 새로 만들지 않는다', () => {
    mockPlotSize();
    const { rerender } = render(<ScatterChartView config={config} data={rows} height={400} />);
    const scroller = screen.getByTestId('scatter-legend-scroll');
    rerender(<ScatterChartView config={config} data={[...rows]} height={400} />);
    expect(screen.getByTestId('scatter-legend-scroll')).toBe(scroller);
  });
});
