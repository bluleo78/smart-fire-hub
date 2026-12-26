import { useMemo } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { CHART_TYPE_LABELS, type ChartConfig } from '../../types/analytics';
import { useCartesianFit } from './cartesian-fit';
import { axisNameFormatter, splitSeriesY } from './chart-derived-data';
import { HIDDEN_CHART_ROOT_PROPS } from './chart-figure-context';
import {
  CHART_SERIES_COLORS,
  chartAnimationActive,
  formatPreciseYAxisTick,
  LINE_CURSOR_STYLE,
  TOOLTIP_CONTENT_STYLE,
  TOOLTIP_ITEM_STYLE,
} from './chart-styles';
import { ChartDrawingArea } from './ChartDrawingArea';

interface AreaChartViewProps {
  config: ChartConfig;
  data: Record<string, unknown>[];
  height?: number;
}

export function AreaChartView({ config, data, height }: AreaChartViewProps) {
  const { xAxis, yAxis, showLegend = true, showGrid = true, stacked = false, colors } = config;
  const palette = colors?.length ? colors : CHART_SERIES_COLORS;
  const animate = chartAnimationActive(data.length);

  // WD-1981: X축은 dataKey 없이 행 순번을 범주로 쓰고 이름은 포매터로 보인다 — 까닭(빈 이름·같은 이름의 자리와 툴팁)은
  // axisNameFormatter 참고. 훅은 아래 조기 반환보다 앞에 둔다.
  const formatName = useMemo(() => axisNameFormatter(data, xAxis), [data, xAxis]);
  // Y 축 컬럼을 「그려지는 계열 / 안 그려지는 계열」로 갈라 둔다 — 산점도(WD-1518)와 같은 규칙(WD-1531):
  // 한 행이라도 숫자로 읽히는 Y 만 그리고, 전부 문자인 Y 는 범례에서 빠진다. data 가 비면 분리하지 않아
  // 설정 계열이 범례에서 사라지지 않는다. 빈 계열을 그대로 그리면 빈 그래프에 이유 없이 남고 범례에도 그대로 뜬다.
  const { drawnY, blankY } = splitSeriesY(data, yAxis);
  // WD-2048: 좁은 위젯에서는 여백·Y축 폭을 줄인다. 훅이므로 아래 조기 반환보다 앞에서 부른다.
  const { onResize, margin, yAxisWidth } = useCartesianFit();

  // 그려질 계열이 하나도 없으면(데이터가 있는데) 빈 격자 대신 가운데 이유를 알린다 — 산점도 emptyReason 자리와 같은 역할(WD-1518·WD-1531)
  if (data.length > 0 && drawnY.length === 0) {
    return (
      <div style={{ height }} className="flex h-full items-center justify-center text-sm text-muted-foreground">
        {`${CHART_TYPE_LABELS.AREA}의 Y축에 숫자 컬럼을 하나 이상 고르세요`}
      </div>
    );
  }
  // 안내 줄 — 안 그려지는 Y 가 있을 때만 그림을 감싸 높이를 나눈다(산점도 WD-1518 과 같은 배치)
  const showNotice = blankY.length > 0;

  const drawing = (
    <ChartDrawingArea>
      {/* WD-826: 그림은 숨기고 대체 표가 값을 전한다 */}
      {/* 안내 줄로 감쌀 때는 flex-1 칸이 남은 높이를 채우므로 100% 를 쓰고, 기존 구조에서는 높이 prop 을 그대로
          넘겨 화면 픽셀이 바뀌지 않게 한다(WD-1518) */}
      <ResponsiveContainer width="100%" height={showNotice ? '100%' : (height ?? '100%')} onResize={onResize}>
        <AreaChart {...HIDDEN_CHART_ROOT_PROPS} data={data} margin={margin}>
          {showGrid && <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />}
          <XAxis
            tickFormatter={formatName}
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
            width={yAxisWidth}
            tickFormatter={formatPreciseYAxisTick}
            label={
              config.yAxisLabel
                ? { value: config.yAxisLabel, angle: -90, position: 'insideLeft', fontSize: 12 }
                : undefined
            }
          />
          <Tooltip
            labelFormatter={formatName}
            contentStyle={TOOLTIP_CONTENT_STYLE}
            itemStyle={TOOLTIP_ITEM_STYLE}
            cursor={LINE_CURSOR_STYLE}
          />
          {showLegend && <Legend wrapperStyle={{ fontSize: 12 }} />}
          {/* 그려지는 계열만 렌더 — recharts 범례가 자동으로 빈 계열을 뺀다(WD-1531) */}
          {drawnY.map((col, i) => {
            const color = palette[i % palette.length];
            return (
              <Area
                key={col}
                type="monotone"
                dataKey={col}
                stroke={color}
                fill={color}
                fillOpacity={0.2}
                strokeWidth={2}
                stackId={stacked ? 'stack' : undefined}
                isAnimationActive={animate}
              />
            );
          })}
        </AreaChart>
      </ResponsiveContainer>
    </ChartDrawingArea>
  );

  // 안내 줄이 있으면 안내 줄 + 그림을 세로 flex 루트로 감싼다 — 안내는 그림 영역(aria-hidden) 바깥 흐름 안 행이라
  // 보조기술이 읽고, 그림 영역(min-h-0 flex-1)이 남은 높이를 차지한다(산점도 WD-1518 안내 줄 자리와 같은 배치, WD-1531)
  if (showNotice) {
    return (
      <div className="flex w-full flex-col" style={{ height: height ?? '100%' }}>
        <div className="pointer-events-none shrink-0 text-xs text-muted-foreground">
          <p className="mb-2 truncate" role="status" data-testid="area-blank-y-notice">
            {`Y축의 ${blankY.join(', ')} 은 숫자가 아니어 표시되지 않습니다 — 숫자 컬럼을 고르세요`}
          </p>
        </div>
        <div className="min-h-0 flex-1">{drawing}</div>
      </div>
    );
  }
  return drawing;
}
