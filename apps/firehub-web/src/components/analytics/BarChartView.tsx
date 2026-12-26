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

import { CHART_TYPE_LABELS, type ChartConfig } from '../../types/analytics';
import { useCartesianFit } from './cartesian-fit';
import { axisNameFormatter, limitBarRows, splitSeriesY } from './chart-derived-data';
import { ChartFigureContext, HIDDEN_CHART_ROOT_PROPS } from './chart-figure-context';
import {
  BAR_CHART_MAX_BARS,
  BAR_CURSOR_STYLE,
  CHART_SERIES_COLORS,
  chartAnimationActive,
  formatPreciseYAxisTick,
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
  // WD-1981: X축은 dataKey 없이 행 순번을 범주로 쓰고 이름은 포매터로 보인다 — 까닭(빈 이름·같은 이름의 자리와 툴팁)은
  // axisNameFormatter 참고. 훅은 아래 조기 반환보다 앞에 둔다.
  const formatName = useMemo(() => axisNameFormatter(rows, xAxis), [rows, xAxis]);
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
        {`${CHART_TYPE_LABELS.BAR}의 Y축에 숫자 컬럼을 하나 이상 고르세요`}
      </div>
    );
  }
  // 안내 줄 — 안 그려지는 Y 가 있고 표 모드가 아닐 때만(WD-1385: 표로 보기에서는 표 캡션 꼬리가 이유를 전하므로 안내를 숨긴다)
  const showNotice = blankY.length > 0 && !tableMode;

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
      {showNotice && (
        // 안 그려지는 Y 컬럼을 이유와 함께 알린다 — 그림 영역(aria-hidden) 바깥 흐름 안 행이라 보조기술이 읽는다(WD-1518·WD-1531).
        // 표 모드에서는 위 showNotice 판정에서 이미 빠진다(WD-1385 — 표 아래 빈칸 방지).
        <p
          className="mb-2 shrink-0 truncate text-xs text-muted-foreground"
          role="status"
          data-testid="bar-blank-y-notice"
        >
          {`Y축의 ${blankY.join(', ')} 은 숫자가 아니어 표시되지 않습니다 — 숫자 컬럼을 고르세요`}
        </p>
      )}
      {/* 남은 높이를 차지하는 칸 — 표 모드에서 그림이 숨겨지면 접힌다 */}
      <div className="min-h-0 flex-1">
        <ChartDrawingArea>
          {/* WD-826: 그림은 숨기고 대체 표가 값을 전한다 */}
          <ResponsiveContainer width="100%" height="100%" onResize={onResize}>
            <BarChart {...HIDDEN_CHART_ROOT_PROPS} data={rows} margin={margin}>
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
                cursor={BAR_CURSOR_STYLE}
              />
              {showLegend && <Legend wrapperStyle={{ fontSize: 12 }} />}
              {/* 그려지는 계열만 렌더 — recharts 범례가 자동으로 빈 계열을 뺀다(WD-1531) */}
              {drawnY.map((col, i) => (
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
