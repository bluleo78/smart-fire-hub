/**
 * RadarChartView Y축 숫자 아닌 컬럼 안내 단위 테스트 (WD-1531)
 *
 * Y 축에 숫자가 아닌 컬럼을 고르면 빈 그래프에 안내 없이 남고 범례에 빈 계열이 그대로 뜬다 —
 * 산점도(WD-1518)와 같은 수준으로 안내 줄·가운데 이유를 보여 주고 범례에서 빈 계열을 빼야 한다.
 * 안내 줄은 그림 영역(aria-hidden) 바깥에 있어야 보조기술이 읽고,
 * 레이더는 표 모드(tableMode)와 상관없이 안내를 표시한다(막대 WD-1385 표 캡션 대체와 다른 규칙).
 * 숫자·문자가 섞인 컬럼은 한 행이라도 숫자면 그려지는 계열로 남아 안내에 빠지지 않는다(계획 Review Focus).
 */
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { ChartFigureContext } from '../chart-figure-context';
import { mockElementSize } from '../test-element-size';
import { RadarChartView } from './RadarChartView';

let restoreSize: (() => void) | undefined;

afterEach(() => {
  restoreSize?.();
  restoreSize = undefined;
});

/** X(sales)·Y(visits) 는 숫자, month 는 전부 문자 — 레이더는 visits 만 그려진다 */
const ROWS = [
  { sales: 1, visits: 10, month: '1월' },
  { sales: 2, visits: 20, month: '2월' },
  { sales: 3, visits: 30, month: '3월' },
];

/** mixed 는 한 행만 숫자(나머지는 문자) — 값이 있는 행은 그려지므로 계열로 남아야 한다 */
const MIXED_ROWS = [
  { sales: 1, visits: 10, mixed: 5, month: '1월' },
  { sales: 2, visits: 20, mixed: 'n/a', month: '2월' },
  { sales: 3, visits: 30, mixed: 7, month: '3월' },
];

/** 이슈 WD-1531 이 요구하는 부분 공백 안내 문구 — 산점도(WD-1518)와 완전히 같은 문구 */
const MONTH_NOTICE = 'Y축의 month 은 숫자가 아니어 표시되지 않습니다 — 숫자 컬럼을 고르세요';

describe('RadarChartView — Y축 숫자 아닌 컬럼 안내 (WD-1531)', () => {
  it('안 나오는 Y 컬럼은 안내 줄로 알리고 범례에서 뺀다', () => {
    restoreSize = mockElementSize(800, 400);
    render(<RadarChartView config={{ xAxis: 'sales', yAxis: ['visits', 'month'] }} data={ROWS} height={400} />);
    const notice = screen.getByTestId('radar-blank-y-notice');
    expect(notice).toHaveTextContent(MONTH_NOTICE);
    // 안내 줄은 그림 영역(aria-hidden) 바깥 — 안에 두면 보조기술이 읽지 못한다(WD-1518 규칙)
    expect(notice.closest('[aria-hidden="true"]')).toBeNull();
    // 범례: 그려지는 visits 는 남고, 안 그려지는 month 는 빠진다
    expect(screen.getByText('visits')).toBeInTheDocument();
    expect(screen.queryByText('month')).toBeNull();
  });

  it('Y 축이 전부 문자면 가운데 이유를 보여 주고 안내 줄은 없다', () => {
    restoreSize = mockElementSize(800, 400);
    render(<RadarChartView config={{ xAxis: 'sales', yAxis: ['month'] }} data={ROWS} height={400} />);
    expect(screen.getByText('레이더의 Y축에 숫자 컬럼을 하나 이상 고르세요')).toBeInTheDocument();
    // 안내 줄은 그려질 계열이 남아 있을 때만 나온다 — 둘이 겹치면 안 된다
    expect(screen.queryByTestId('radar-blank-y-notice')).toBeNull();
  });

  it('숫자·문자가 섞인 컬럼은 안내에 빠지지 않고 범례에 남는다', () => {
    restoreSize = mockElementSize(800, 400);
    render(
      <RadarChartView config={{ xAxis: 'sales', yAxis: ['visits', 'mixed', 'month'] }} data={MIXED_ROWS} height={400} />,
    );
    const notice = screen.getByTestId('radar-blank-y-notice');
    // 안내는 전부 문자인 month 만 담는다 — 섞인 mixed 는 안내에 끼지 않는다
    expect(notice).toHaveTextContent(MONTH_NOTICE);
    expect(notice.textContent).not.toContain('mixed');
    // 범례: 그려지는 visits·mixed 는 남고, 전부 문자 month 만 빠진다
    expect(screen.getByText('visits')).toBeInTheDocument();
    expect(screen.getByText('mixed')).toBeInTheDocument();
    expect(screen.queryByText('month')).toBeNull();
  });

  it('표로 보기(tableMode)에서도 안내 줄을 표시한다 — 레이더는 표 모드와 상관없이 안내를 보여 준다', () => {
    restoreSize = mockElementSize(800, 400);
    render(
      <ChartFigureContext.Provider value={{ registerDrawing: () => () => {}, tableMode: true }}>
        <RadarChartView config={{ xAxis: 'sales', yAxis: ['visits', 'month'] }} data={ROWS} height={400} />
      </ChartFigureContext.Provider>,
    );
    expect(screen.getByTestId('radar-blank-y-notice')).toHaveTextContent(MONTH_NOTICE);
  });
});
