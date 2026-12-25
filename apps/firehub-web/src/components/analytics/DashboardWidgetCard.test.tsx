/**
 * DashboardWidgetCard 단위 테스트 (#764 회귀 방지)
 *
 * 저장 쿼리가 실패하면 API는 HTTP 200 + `queryResult.error` 로 사유를 준다.
 * 위젯은 이 사유를 "데이터가 없습니다."(정상 0행 안내)로 뭉개지 말고 오류 상태로 보여야 한다.
 *
 * #778: 위젯은 자기 단건 쿼리(useChartData) 하나로 표시 데이터·신선도 바·새로고침을 모두 처리한다.
 * 신선도 바의 실패 배지는 이 위젯 쿼리의 isError 만 따르고, 새로고침 버튼은 이 위젯 쿼리의 refetch 를 부른다.
 */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Chart, ChartDataResponse, DashboardWidget } from '../../types/analytics';

// 차트 메타·단건 데이터 훅을 모킹해 위젯 본문 분기만 검증한다
const useChartMock = vi.fn();
const useChartDataMock = vi.fn();
vi.mock('../../hooks/queries/useAnalytics', () => ({
  useChart: (...args: unknown[]) => useChartMock(...args),
  useChartData: (...args: unknown[]) => useChartDataMock(...args),
}));
vi.mock('../../hooks/useWidgetVisibility', () => ({ useWidgetVisibility: () => true }));
// 수동 새로고침 실패 토스트 호출 여부만 확인
const handleApiErrorMock = vi.fn();
// 토스트만 가로채고 나머지(429 판정·문구 추출, WD-686)는 실제 구현을 쓴다
vi.mock('../../lib/api-error', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api-error')>()),
  handleApiError: (...args: unknown[]) => handleApiErrorMock(...args),
}));
// 차트 렌더러는 rows 수만 노출하는 스텁으로 대체 — "빈 결과 → 데이터가 없습니다." 문구만 흉내
vi.mock('./ChartRenderer', () => ({
  ChartRenderer: ({ data }: { data: unknown[] }) => (
    <div data-testid="chart-renderer">{data.length === 0 ? '데이터가 없습니다.' : `rows:${data.length}`}</div>
  ),
}));

import { EmptyResponseError } from '../../lib/api-error';
import { __widgetRenderQueueTestApi } from '../../lib/widget-render-queue';
import { DashboardWidgetCard } from './DashboardWidgetCard';

// 그리기 차례 큐는 모듈 상태라 시험 사이에 비운다(WD-1072)
beforeEach(() => {
  __widgetRenderQueueTestApi!.reset();
});

const DIV_ZERO = 'ERROR: division by zero\nSQLState: 22012';

const chart: Chart = {
  id: 1,
  name: '차트',
  description: null,
  savedQueryId: 1,
  savedQueryName: '쿼리',
  chartType: 'BAR',
  config: { xAxis: 'cat', yAxis: ['v'] },
  isShared: false,
  createdByName: 'u',
  createdBy: 1,
  createdAt: '2026-10-01T00:00:00',
  updatedAt: '2026-10-01T00:00:00',
} as Chart;

const widget: DashboardWidget = {
  id: 1,
  chartId: 1,
  chartName: '위젯',
  chartType: 'BAR',
  positionX: 0,
  positionY: 0,
  width: 6,
  height: 4,
  accessible: true,
};

function queryResult(overrides: Partial<ChartDataResponse['queryResult']> = {}) {
  return {
    queryType: 'SELECT',
    columns: ['cat', 'v'],
    rows: [],
    affectedRows: 0,
    executionTimeMs: 1,
    totalRows: 0,
    truncated: false,
    error: null,
    ...overrides,
  };
}

/** useChartData 반환값 스텁 — 카드가 쓰는 필드(data·상태·dataUpdatedAt·refetch)를 모두 채운다 */
function chartDataState(overrides: Record<string, unknown> = {}) {
  return {
    data: undefined,
    isLoading: false,
    isFetching: false,
    isError: false,
    dataUpdatedAt: Date.now(),
    refetch: vi.fn().mockResolvedValue({ isError: false }),
    ...overrides,
  };
}

describe('DashboardWidgetCard — queryResult.error 표시 (#764)', () => {
  beforeEach(() => {
    useChartMock.mockReturnValue({ data: chart, isLoading: false });
    useChartDataMock.mockReturnValue(chartDataState());
  });

  it('queryResult.error 가 있으면 사유를 오류 상태로 표시한다', () => {
    useChartDataMock.mockReturnValue(
      chartDataState({ data: { chart, queryResult: queryResult({ columns: [], error: DIV_ZERO }) } }),
    );
    render(<DashboardWidgetCard widget={widget} isEditing={false} />);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('쿼리 오류');
    expect(alert).toHaveTextContent('ERROR: division by zero');
    expect(alert).toHaveTextContent('SQLState: 22012');
    expect(screen.queryByText('데이터가 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByTestId('chart-renderer')).not.toBeInTheDocument();
  });

  it('정상 0행 결과는 오류 없이 빈 결과 안내를 그대로 표시한다', () => {
    useChartDataMock.mockReturnValue(chartDataState({ data: { chart, queryResult: queryResult() } }));
    render(<DashboardWidgetCard widget={widget} isEditing={false} />);

    expect(screen.getByText('데이터가 없습니다.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('쿼리 오류')).not.toBeInTheDocument();
  });
});

describe('DashboardWidgetCard — 위젯 단위 신선도·새로고침 (#778)', () => {
  beforeEach(() => {
    useChartMock.mockReturnValue({ data: chart, isLoading: false });
    handleApiErrorMock.mockReset();
  });

  it('이 위젯의 단건 쿼리를 대시보드 자동 새로고침 주기로 조회한다', () => {
    useChartDataMock.mockReturnValue(chartDataState({ data: { chart, queryResult: queryResult() } }));
    render(<DashboardWidgetCard widget={widget} isEditing={false} autoRefreshSeconds={30} />);

    expect(useChartDataMock).toHaveBeenCalledWith(1, { refetchInterval: 30_000, enabled: true });
  });

  it('새로고침 버튼은 이 위젯 쿼리의 refetch 를 부르고, 성공하면 토스트를 띄우지 않는다', async () => {
    const refetch = vi.fn().mockResolvedValue({ isError: false });
    useChartDataMock.mockReturnValue(
      chartDataState({ data: { chart, queryResult: queryResult() }, refetch }),
    );
    render(<DashboardWidgetCard widget={widget} isEditing={false} />);

    fireEvent.click(screen.getByTitle('새로고침'));
    await vi.waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
    expect(handleApiErrorMock).not.toHaveBeenCalled();
  });

  it('새로고침이 실패하면 1회 토스트로 알린다', async () => {
    const error = new Error('boom');
    const refetch = vi.fn().mockResolvedValue({ isError: true, error });
    useChartDataMock.mockReturnValue(
      chartDataState({ data: { chart, queryResult: queryResult() }, refetch }),
    );
    render(<DashboardWidgetCard widget={widget} isEditing={false} />);

    fireEvent.click(screen.getByTitle('새로고침'));
    await vi.waitFor(() => expect(handleApiErrorMock).toHaveBeenCalledTimes(1));
    expect(handleApiErrorMock).toHaveBeenCalledWith(error, '위젯 데이터를 불러오지 못했습니다.');
  });

  it('신선도 바 실패 배지는 이 위젯 쿼리의 isError 만 따른다', () => {
    useChartDataMock.mockReturnValue(
      chartDataState({ data: { chart, queryResult: queryResult() }, isError: false }),
    );
    const { unmount } = render(<DashboardWidgetCard widget={widget} isEditing={false} />);
    expect(screen.queryByText('새로고침 실패')).not.toBeInTheDocument();
    unmount();

    useChartDataMock.mockReturnValue(
      chartDataState({ data: { chart, queryResult: queryResult() }, isError: true }),
    );
    render(<DashboardWidgetCard widget={widget} isEditing={false} />);
    expect(screen.getByText('새로고침 실패')).toBeInTheDocument();
  });
});

describe('DashboardWidgetCard — 볼 수 없는 차트 위젯 (WD-195)', () => {
  // 서버는 조회자가 볼 수 없는 차트의 위젯을 이름·종류 없이 accessible=false 로 준다(자리만 남김)
  const inaccessibleWidget: DashboardWidget = {
    ...widget,
    id: 9,
    chartId: 9,
    chartName: null,
    chartType: null,
    accessible: false,
  };

  beforeEach(() => {
    useChartMock.mockReset();
    useChartDataMock.mockReset();
    useChartMock.mockReturnValue({ data: undefined, isLoading: false });
    // 조회를 꺼도 TanStack 은 isError=false·data=undefined 를 준다 — 이전 실패 상태가 남은 경우까지 보려고 isError=true 로 둔다
    useChartDataMock.mockReturnValue(chartDataState({ isError: true }));
  });

  it('안내 문구와 「볼 수 없는 차트」 제목을 보이고, 데이터 조회·신선도 바는 없다', () => {
    render(<DashboardWidgetCard widget={inaccessibleWidget} isEditing={false} autoRefreshSeconds={30} />);

    const notice = screen.getByTestId('widget-inaccessible');
    expect(notice).toHaveTextContent('볼 수 없는 차트입니다');
    expect(notice).toHaveTextContent('차트 주인이 공유하지 않았습니다.');
    expect(screen.getByText('볼 수 없는 차트')).toBeInTheDocument();
    // 데이터·메타 조회를 하지 않는다(404 → 새로고침 실패로 깨지던 원인)
    expect(useChartDataMock).toHaveBeenCalledWith(9, { refetchInterval: 30_000, enabled: false });
    expect(useChartMock).not.toHaveBeenCalled();
    // 오류·새로고침 실패·재시도 없음
    expect(screen.queryByText('새로고침 실패')).not.toBeInTheDocument();
    expect(screen.queryByTitle('새로고침')).not.toBeInTheDocument();
    expect(screen.queryByText('데이터를 불러올 수 없습니다.')).not.toBeInTheDocument();
    expect(screen.queryByTestId('widget-denied')).not.toBeInTheDocument();
  });

  it('편집 모드에서는 대시보드 주인이 이 위젯을 제거할 수 있다', () => {
    const onRemove = vi.fn();
    render(<DashboardWidgetCard widget={inaccessibleWidget} isEditing onRemove={onRemove} />);

    fireEvent.click(screen.getByRole('button', { name: '「볼 수 없는 차트」 위젯 제거' }));
    expect(onRemove).toHaveBeenCalledWith(9);
  });
});

describe('DashboardWidgetCard — 제거 버튼 이름 (WD-1994)', () => {
  beforeEach(() => {
    useChartMock.mockReturnValue({ data: chart, isLoading: false });
    useChartDataMock.mockReturnValue(chartDataState({ data: { chart, queryResult: queryResult() } }));
  });

  it('제거 버튼 이름에 위젯 이름이 들어간다', () => {
    const onRemove = vi.fn();
    render(<DashboardWidgetCard widget={{ ...widget, chartName: '월별 매출' }} isEditing onRemove={onRemove} />);

    const button = screen.getByRole('button', { name: '「월별 매출」 위젯 제거' });
    expect(button).toHaveAttribute('title', '「월별 매출」 위젯 제거');
    fireEvent.click(button);
    expect(onRemove).toHaveBeenCalledWith(widget.id);
  });

  it('이름이 빈 위젯의 제거 버튼은 「위젯 제거」다', () => {
    render(<DashboardWidgetCard widget={{ ...widget, chartName: null }} isEditing onRemove={vi.fn()} />);

    expect(screen.getByRole('button', { name: '위젯 제거' })).toHaveAttribute('title', '위젯 제거');
  });
});

describe('DashboardWidgetCard — 조회 성공·데이터 없음 (WD-693)', () => {
  beforeEach(() => {
    useChartMock.mockReset();
    useChartDataMock.mockReset();
    useChartMock.mockReturnValue({ data: chart, isLoading: false });
  });

  // 빈 성공 응답은 조회 함수(analyticsApi.getChartData)가 EmptyResponseError 로 바꾼다 — 위젯은 일반 조회 실패 갈래로 보인다.
  it('빈 성공 응답(EmptyResponseError)이면 스피너 대신 일반 안내와 「다시 시도」를 보이고, 누르면 이 위젯만 다시 조회한다', async () => {
    const refetch = vi.fn().mockResolvedValue({ isError: false });
    useChartDataMock.mockReturnValue(
      chartDataState({
        data: undefined,
        isError: true,
        error: new EmptyResponseError('차트 데이터'),
        status: 'error',
        refetch,
      }),
    );
    render(<DashboardWidgetCard widget={widget} isEditing={false} />);

    expect(screen.getByRole('alert')).toHaveTextContent('데이터를 불러올 수 없습니다.');
    fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await vi.waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
    // 위젯 안 안내가 사유를 보이므로 토스트는 띄우지 않는다(WD-686 다시 시도와 같다)
    expect(handleApiErrorMock).not.toHaveBeenCalled();
  });

  it('조회 대기(비활성 쿼리 — status pending)는 안내 없이 스피너 그대로다', () => {
    useChartDataMock.mockReturnValue(chartDataState({ data: undefined, status: 'pending' }));
    render(<DashboardWidgetCard widget={widget} isEditing={false} />);

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument();
  });
});

describe('DashboardWidgetCard — 그리기 차례 큐 (WD-1072)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useChartMock.mockReturnValue({ data: chart, isLoading: false });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const okState = () =>
    chartDataState({ data: { chart, queryResult: queryResult({ rows: [{ cat: 'a', v: 1 }], totalRows: 1 }) } });

  it('차트 데이터가 있는 카드 둘은 하나씩 차례로 그린다', () => {
    useChartDataMock.mockReturnValue(okState());
    render(
      <>
        <DashboardWidgetCard widget={widget} isEditing={false} />
        <DashboardWidgetCard widget={{ ...widget, id: 2 }} isEditing={false} />
      </>,
    );

    // 처음에는 하나만 그려지고 다른 하나는 스피너
    expect(screen.getAllByTestId('chart-renderer')).toHaveLength(1);

    // 보이는 탭의 차례 넘김은 이중 rAF(프레임 두 번)
    act(() => {
      vi.advanceTimersByTime(32);
    });
    expect(screen.getAllByTestId('chart-renderer')).toHaveLength(2);
  });

  it('오류 카드는 줄을 서지 않아 옆 정상 카드가 바로 그려진다', () => {
    useChartDataMock.mockImplementation((chartId: number) =>
      chartId === 1
        ? chartDataState({ data: { chart, queryResult: queryResult({ columns: [], error: DIV_ZERO }) } })
        : okState(),
    );
    render(
      <>
        <DashboardWidgetCard widget={widget} isEditing={false} />
        <DashboardWidgetCard widget={{ ...widget, id: 2, chartId: 2 }} isEditing={false} />
      </>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('쿼리 오류');
    expect(screen.getAllByTestId('chart-renderer')).toHaveLength(1);
  });

  it('0행 카드는 줄을 서지 않아 옆 카드가 바로 그려진다', () => {
    useChartDataMock.mockImplementation((chartId: number) =>
      chartId === 1 ? chartDataState({ data: { chart, queryResult: queryResult() } }) : okState(),
    );
    render(
      <>
        <DashboardWidgetCard widget={widget} isEditing={false} />
        <DashboardWidgetCard widget={{ ...widget, id: 2, chartId: 2 }} isEditing={false} />
      </>,
    );

    // 0행 카드(빈 안내)와 정상 카드 모두 차례 대기 없이 그려진다
    expect(screen.getAllByTestId('chart-renderer')).toHaveLength(2);
  });

  it('TABLE 위젯은 앞 차트가 차례를 쥐고 있어도 스피너 없이 표를 바로 보인다 (WD-1113)', () => {
    // 앞 차트가 차례를 쥐고 반납하지 않는 상황을 흉내
    __widgetRenderQueueTestApi!.enqueueRawGrant(() => {});
    const tableChart = { ...chart, chartType: 'TABLE' } as Chart;
    useChartMock.mockReturnValue({ data: tableChart, isLoading: false });
    useChartDataMock.mockReturnValue(
      chartDataState({
        data: { chart: tableChart, queryResult: queryResult({ rows: [{ cat: 'a', v: 1 }], totalRows: 1 }) },
      }),
    );
    render(<DashboardWidgetCard widget={{ ...widget, chartType: 'TABLE' }} isEditing={false} />);

    expect(screen.getByTestId('chart-renderer')).toBeInTheDocument();
  });
});
