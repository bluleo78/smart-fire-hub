/**
 * ScatterChartView Y축 숫자 아닌 컬럼 안내 단위 테스트 (WD-1518)
 *
 * 점이 하나도 안 나오는 Y 컬럼(예: month)은 계열·범례에서 빼고, 이유를 적은 안내 줄을
 * 그림 영역(ChartDrawingArea, aria-hidden) 바깥에 둬야 보조기술이 읽을 수 있다.
 * X 축 안내·Y 축 전체 안내·빈 데이터의 기존 동작은 바뀌지 않아야 한다(안내 줄과 겹치면 안 된다).
 */
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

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
