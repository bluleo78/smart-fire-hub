import {
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';

import type { ChartConfig } from '../../types/analytics';
import { getScatterGroupLabel, getScatterUsedY, splitScatterY } from './chart-derived-data';
import { HIDDEN_CHART_ROOT_PROPS } from './chart-figure-context';
import {
  CHART_SERIES_COLORS,
  chartAnimationActive,
  formatPreciseYAxisTick,
  TOOLTIP_CONTENT_STYLE,
  TOOLTIP_ITEM_STYLE,
} from './chart-styles';
import { ChartDrawingArea } from './ChartDrawingArea';
import { toPlotNumber } from './numeric-columns';

interface ScatterChartViewProps {
  config: ChartConfig;
  data: Record<string, unknown>[];
  height?: number;
}

export function ScatterChartView({ config, data, height }: ScatterChartViewProps) {
  const { xAxis, yAxis, showLegend = true, showGrid = true, colors } = config;
  const palette = colors?.length ? colors : CHART_SERIES_COLORS;

  // If groupBy is present, split data into groups; otherwise render all in one scatter
  const { groupBy } = config;

  type ScatterData = { x: number; y: number }[];

  // 두 축 모두 숫자 축이라 숫자로 읽히는 값만 점이 된다(WD-308). X 는 행마다 한 번만 읽어 계열마다 다시 읽지 않는다
  const xs = data.map((row) => toPlotNumber(row[xAxis]));
  const points = (rows: number[], yKey: string | undefined): ScatterData => {
    if (yKey === undefined) return [];
    const out: ScatterData = [];
    for (const i of rows) {
      const x = xs[i];
      const y = toPlotNumber(data[i][yKey]);
      // x·y 가 모두 숫자로 읽힐 때만 점이 된다 — 표(chart-a11y)의 isScatterPoint 와 같은 규칙(WD-831)
      if (x !== null && y !== null) out.push({ x, y });
    }
    return out;
  };
  const allRows = data.map((_, i) => i);

  // 그릴 수 없는 설정이면 빈 격자 대신 이유를 알린다 — 히스토그램과 같은 수준(WD-308).
  // X 가 숫자가 아니면(다른 차트 타입에서 바꿔 문자 컬럼이 남은 경우 등), Y 에 숫자 컬럼이 없으면 점이 하나도 없다.
  const usedY = getScatterUsedY(config);
  // 점이 하나도 안 나오는 Y 컬럼과 그려지는 Y 컬럼을 갈라 둔다 — 뷰(안내 줄·범례)와 스크린리더 표(chart-a11y)가
  // 같은 판정(splitScatterY)을 쓰게 하려고(WD-1518). data 가 비면 분리하지 않아 기존처럼 설정 계열이 그대로 남는다.
  const { drawnY, blankY } = splitScatterY(data, usedY, xs);
  // 안내 줄이 필요한가 — 점이 안 나오는 Y 가 있을 때만 그림을 감싸 높이를 나눈다(WD-1518)
  const showNotice = blankY.length > 0;
  // Y 절은 drawnY 기준 — splitScatterY 는 emptyReason 의 Y 절과 완전히 같은 식을 쓰므로 문구·판정은 그대로다(WD-1518)
  const emptyReason =
    data.length === 0
      ? null
      : !xs.some((x) => x !== null)
        ? '산점도의 X축은 숫자 컬럼이어야 합니다'
        : drawnY.length === 0
          ? '산점도의 Y축에 숫자 컬럼을 하나 이상 고르세요'
          : null;
  if (emptyReason) {
    return (
      <div style={{ height }} className="flex h-full items-center justify-center text-sm text-muted-foreground">
        {emptyReason}
      </div>
    );
  }

  let scatterGroups: { name: string; data: ScatterData; color: string }[];

  if (groupBy) {
    // 그룹이 계열이 되므로 Y축은 첫 번째 컬럼만 쓴다
    const groups = new Map<string, number[]>();
    data.forEach((row, i) => {
      const groupVal = getScatterGroupLabel(row[groupBy]);
      if (!groups.has(groupVal)) groups.set(groupVal, []);
      groups.get(groupVal)!.push(i);
    });
    scatterGroups = Array.from(groups.entries()).map(([name, rows], i) => ({
      name,
      data: points(rows, yAxis[0]),
      color: palette[i % palette.length],
    }));
  } else if (yAxis.length > 0) {
    // Y축을 여러 개 고르면 각각 계열로 그린다 — 전에는 첫 번째만 쓰고 나머지는 말없이 빠졌다(WD-308)
    // 점이 하나도 안 나오는 컬럼은 계열·범례에서 빼고 안내 줄로만 알린다 — drawnY 기준(WD-1518)
    scatterGroups = drawnY.map((yKey, i) => ({
      name: yKey,
      data: points(allRows, yKey),
      color: palette[i % palette.length],
    }));
  } else {
    scatterGroups = [{ name: 'value', data: [], color: palette[0] }];
  }

  // 점 수(모든 그룹 합) 기준 — 막대·선의 행 수와 같은 뜻. 그룹별이 아니라 전체로 한 번 정한다(WD-1072)
  const animate = chartAnimationActive(scatterGroups.reduce((sum, g) => sum + g.data.length, 0));

  // 그림 영역 — 안내 줄이 있을 때만 세로 flex 루트로 감싸고, 없으면 기존처럼 바로 돌려준다(WD-1518)
  const drawing = (
    <ChartDrawingArea>
      {/* WD-826: 그림은 숨기고 대체 표가 값을 전한다 */}
      {/* 안내 줄로 감쌀 때는 flex-1 칸이 남은 높이를 채우므로 100% 를 쓰고, 기존 구조에서는 높이 prop 을 그대로
          넘겨 화면 픽셀이 바뀌지 않게 한다(WD-1518) */}
      <ResponsiveContainer width="100%" height={showNotice ? '100%' : (height ?? '100%')}>
        <ScatterChart {...HIDDEN_CHART_ROOT_PROPS} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
          {showGrid && <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" />}
          <XAxis
            dataKey="x"
            name={xAxis}
            type="number"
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
            dataKey="y"
            // 계열이 여럿이면(Y축 여러 개) 툴팁의 y 이름을 한 컬럼으로 단정하지 않는다 — 어느 계열인지는 범례 색으로 본다
            name={usedY.length === 1 ? usedY[0] : '값'}
            type="number"
            tick={{ fontSize: 12, fill: 'var(--muted-foreground)' }}
            // WD-2071: 큰 값은 전체 숫자로 쓰면 축 너비를 넘어 앞자리가 잘리므로 만·억으로 줄여 쓴다
            tickFormatter={formatPreciseYAxisTick}
            tickLine={false}
            axisLine={false}
            label={
              config.yAxisLabel
                ? { value: config.yAxisLabel, angle: -90, position: 'insideLeft', fontSize: 12 }
                : undefined
            }
          />
          <ZAxis range={[40, 40]} />
          <Tooltip
            cursor={{ strokeDasharray: '3 3', stroke: 'var(--muted-foreground)' }}
            contentStyle={TOOLTIP_CONTENT_STYLE}
            itemStyle={TOOLTIP_ITEM_STYLE}
          />
          {showLegend && <Legend wrapperStyle={{ fontSize: 12 }} />}
          {scatterGroups.map((g) => (
            <Scatter
              key={g.name}
              name={g.name}
              data={g.data}
              fill={g.color}
              opacity={0.7}
              isAnimationActive={animate}
            />
          ))}
        </ScatterChart>
      </ResponsiveContainer>
    </ChartDrawingArea>
  );

  // 점이 안 나오는 Y 컬럼이 있으면 이유를 적은 안내 줄을 그림 바깥에 둔다 — 안에 두면 보조기술이 읽지 못하고,
  // 안내 줄은 흐름 안 행이며 그림 영역(min-h-0 flex-1)이 남은 높이를 차지한다(PieChartView 안내 줄 자리와 같은 배치, WD-1518)
  if (showNotice) {
    return (
      <div className="flex w-full flex-col" style={{ height: height ?? '100%' }}>
        <div className="pointer-events-none shrink-0 text-xs text-muted-foreground">
          <p className="mb-2 truncate" role="status" data-testid="scatter-blank-y-notice">
            {`Y축의 ${blankY.join(', ')} 은 숫자가 아니어 표시되지 않습니다 — 숫자 컬럼을 고르세요`}
          </p>
        </div>
        <div className="min-h-0 flex-1">{drawing}</div>
      </div>
    );
  }
  return drawing;
}
