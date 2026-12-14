/**
 * LineChartView Y축 숫자 아닌 컬럼 안내 단위 테스트 (WD-1531)
 *
 * Y 축에 숫자가 아닌 컬럼을 고르면 빈 그래프에 안내 없이 남고 범례에 빈 계열이 그대로 뜬다 —
 * 산점도(WD-1518)와 같은 수준으로 안내 줄·가운데 이유를 보여 주고 범례에서 빈 계열을 빼야 한다.
 * 안내 줄은 그림 영역(aria-hidden) 바깥에 있어야 보조기술이 읽는다.
 */
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { LineChartView } from './LineChartView';
import { mockElementSize } from './test-element-size';

let restoreSize: (() => void) | undefined;

afterEach(() => {
  restoreSize?.();
  restoreSize = undefined;
});

/** X(sales)·Y(visits) 는 숫자, month 는 전부 문자 — 꺾은선은 visits 만 그려진다 */
const ROWS = [
  { sales: 1, visits: 10, month: '1월' },
  { sales: 2, visits: 20, month: '2월' },
  { sales: 3, visits: 30, month: '3월' },
];

/** 이슈 WD-1531 이 요구하는 부분 공백 안내 문구 — 산점도(WD-1518)와 완전히 같은 문구 */
const MONTH_NOTICE = 'Y축의 month 은 숫자가 아니어 표시되지 않습니다 — 숫자 컬럼을 고르세요';

describe('LineChartView — Y축 숫자 아닌 컬럼 안내 (WD-1531)', () => {
  it('안 나오는 Y 컬럼은 안내 줄로 알리고 범례에서 뺀다', () => {
    restoreSize = mockElementSize(800, 400);
    render(<LineChartView config={{ xAxis: 'sales', yAxis: ['visits', 'month'] }} data={ROWS} height={400} />);
    const notice = screen.getByTestId('line-blank-y-notice');
    expect(notice).toHaveTextContent(MONTH_NOTICE);
    // 안내 줄은 그림 영역(aria-hidden) 바깥 — 안에 두면 보조기술이 읽지 못한다(WD-1518 규칙)
    expect(notice.closest('[aria-hidden="true"]')).toBeNull();
    // 범례: 그려지는 visits 는 남고, 안 그려지는 month 는 빠진다
    expect(screen.getByText('visits')).toBeInTheDocument();
    expect(screen.queryByText('month')).toBeNull();
  });

  it('Y 축이 전부 문자면 가운데 이유를 보여 주고 안내 줄은 없다', () => {
    restoreSize = mockElementSize(800, 400);
    render(<LineChartView config={{ xAxis: 'sales', yAxis: ['month'] }} data={ROWS} height={400} />);
    expect(screen.getByText('꺾은선 차트의 Y축에 숫자 컬럼을 하나 이상 고르세요')).toBeInTheDocument();
    // 안내 줄은 그려질 계열이 남아 있을 때만 나온다 — 둘이 겹치면 안 된다
    expect(screen.queryByTestId('line-blank-y-notice')).toBeNull();
  });
});
