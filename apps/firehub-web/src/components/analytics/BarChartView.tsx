import { useContext, useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import type { ChartConfig } from '../../types/analytics';
import { limitBarRows } from './chart-derived-data';
import { ChartFigureContext, HIDDEN_CHART_ROOT_PROPS } from './chart-figure-context';
import {
  BAR_CHART_MAX_BARS,
  BAR_CURSOR_STYLE,
  CHART_SERIES_COLORS,
  chartAnimationActive,
  formatYAxisTick,
  TOOLTIP_CONTENT_STYLE,
  TOOLTIP_ITEM_STYLE,
} from './chart-styles';
import { ChartDrawingArea } from './ChartDrawingArea';

interface BarChartViewProps {
  config: ChartConfig;
  data: Record<string, unknown>[];
  height?: number;
}

export function BarChartView({ config, data, height }: BarChartViewProps) {
  const { xAxis, yAxis, showLegend = true, showGrid = true, stacked = false, colors } = config;
  const palette = colors?.length ? colors : CHART_SERIES_COLORS;
  // 애니메이션 여부는 원래 행 수 기준 — 잘라 그려도 큰 결과는 애니메이션을 켜지 않는다(WD-1072).
  const animate = chartAnimationActive(data.length);
  // WD-1385: 표로 보기에서는 막대가 화면에 없고 표 캡션(「전체 N행 중 처음 100행」)이 잘림을 알리므로 안내를 숨기고,
  // 표 아래 빈칸이 남지 않게 고정 높이도 주지 않는다. 캡션이 잘림을 대신하는 것은 표 상한(chart-a11y.ts
  // CHART_SR_TABLE_ROW_LIMIT)이 BAR_CHART_MAX_BARS 와 같은 100이기 때문이다 — chart-styles.test.ts 가 같은 값인지 고정한다.
  const { tableMode } = useContext(ChartFigureContext);
  // WD-1285: 막대 수백~천 개를 SVG 로 그리면 UI 가 멈추므로 결과 순서대로 앞 BAR_CHART_MAX_BARS 개만 그린다.
  // 잘렸을 때 slice 가 매 렌더 새 배열을 만들어 recharts 가 다시 계산하지 않도록 data 가 같으면 결과를 재사용한다.
  const { rows, total, truncated } = useMemo(() => limitBarRows(data), [data]);

  return (
    // 세로 flex 루트 — 안내 줄은 흐름 안 행이고 그림 영역이 남은 높이를 차지한다(PieChartView 와 같은 구조).
    <div
      className="flex w-full flex-col"
      data-testid="bar-chart-root"
      style={tableMode ? undefined : { height: height ?? '100%' }}
    >
      {truncated && !tableMode && (
        // 잘렸다는 안내 — 그림 밖에 두어 스크린리더가 읽는다. 정적 안내라 role=alert 는 붙이지 않고 포인터는 통과시킨다.
        <p
          className="pointer-events-none mb-2 shrink-0 truncate text-xs text-muted-foreground"
          data-testid="bar-truncation-notice"
        >
          {`막대 ${total.toLocaleString('ko-KR')}개 중 앞 ${BAR_CHART_MAX_BARS}개만 표시`}
        </p>
      )}
      {/* 남은 높이를 차지하는 칸 — 표 모드에서 그림이 숨겨지면 접힌다 */}
      <div className="min-h-0 flex-1">
        <ChartDrawingArea>
          {/* WD-826: 그림은 숨기고 대체 표가 값을 전한다 */}
          <ResponsiveContainer width="100%" height="100%" minWidth={200}>
            <BarChart {...HIDDEN_CHART_ROOT_PROPS} data={rows} margin={{ top: 8, right: 16, left: 8, bottom: 8 }}>
              {showGrid && <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />}
              <XAxis
                dataKey={xAxis}
                tick={{ fontSize: 12, fill: 'var(--muted-foreground)' }}
                tickLine={false}
                axisLine={{ stroke: 'var(--border)' }}
                label={
                  config.xAxisLabel
                    ? { value: config.xAxisLabel, position: 'insideBottom', offset: -4, fontSize: 12 }
                    : undefined
                }
              />
              <YAxis
                tick={{ fontSize: 12, fill: 'var(--muted-foreground)' }}
                tickLine={false}
                axisLine={false}
                width={80}
                tickFormatter={formatYAxisTick}
                label={
                  config.yAxisLabel
                    ? { value: config.yAxisLabel, angle: -90, position: 'insideLeft', fontSize: 12 }
                    : undefined
                }
              />
              <Tooltip contentStyle={TOOLTIP_CONTENT_STYLE} itemStyle={TOOLTIP_ITEM_STYLE} cursor={BAR_CURSOR_STYLE} />
              {showLegend && <Legend wrapperStyle={{ fontSize: 12 }} />}
              {yAxis.map((col, i) => (
                <Bar
                  key={col}
                  dataKey={col}
                  fill={palette[i % palette.length]}
                  stackId={stacked ? 'stack' : undefined}
                  radius={stacked ? undefined : [2, 2, 0, 0]}
                  isAnimationActive={animate}
                />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </ChartDrawingArea>
      </div>
    </div>
  );
}
