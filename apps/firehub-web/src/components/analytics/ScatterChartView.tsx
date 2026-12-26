import { useState } from 'react';
import {
  CartesianGrid,
  DefaultLegendContent,
  type DefaultLegendContentProps,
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
import {
  getScatterGroupLabel,
  getScatterUsedY,
  limitScatterGroups,
  otherLabel,
  scatterGroupNotice,
  splitScatterY,
} from './chart-derived-data';
import { HIDDEN_CHART_ROOT_PROPS } from './chart-figure-context';
import {
  CHART_OTHER_COLOR,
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

/**
 * 범례 상한(px): 그림 높이의 40% 이되, 작은 위젯에서도 플롯 자리(축·여백 포함 약 120px)를 남긴다(WD-2058).
 * 10px 단위로 내려 위젯 크기를 끄는 동안 다시 그리는 횟수를 줄인다.
 */
function scatterLegendMaxHeight(drawingHeight: number): number {
  const cap = Math.min(drawingHeight * 0.4, drawingHeight - 120);
  return Math.max(20, Math.floor(cap / 10) * 10);
}

/**
 * 상한까지만 차지하고 넘치면 안에서 스크롤하는 범례(WD-2058). 그림은 aria-hidden 이라 스크롤 칸이 Tab 정지점이 되지 않게
 * tabIndex=-1 을 준다. 모듈 수준에 두는 것은 렌더마다 새 컴포넌트가 되어 스크롤이 맨 위로 돌아가지 않게 하려는 것이다.
 */
function ScatterLegendContent({ maxHeight, ...props }: DefaultLegendContentProps & { maxHeight?: number }) {
  return (
    <div tabIndex={-1} data-testid="scatter-legend-scroll" style={{ maxHeight, overflowY: 'auto' }}>
      <DefaultLegendContent {...props} />
    </div>
  );
}

export function ScatterChartView({ config, data, height }: ScatterChartViewProps) {
  const { xAxis, yAxis, showLegend = true, showGrid = true, colors } = config;
  const palette = colors?.length ? colors : CHART_SERIES_COLORS;

  // If groupBy is present, split data into groups; otherwise render all in one scatter
  const { groupBy } = config;
  // 범례 상한(px) — 그림 영역의 실제 높이로 정한다. 조기 반환보다 앞에 둔다(훅 규칙)
  const [legendMaxHeight, setLegendMaxHeight] = useState<number>();
  // 폭이 바뀌면 범례 줄 수가 달라진다 — 몇 px 차이로도 줄이 넘어가므로 폭 그대로 기록해 범례를 다시 재게 한다(WD-2058)
  const [legendWidth, setLegendWidth] = useState<number>();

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

  // key 는 이름과 별개 — 실제 그룹 이름이 기타 라벨과 같아도 계열이 겹치지 않게 접두어를 둔다(WD-2058)
  let scatterGroups: { key: string; name: string; data: ScatterData; color: string }[];
  // 상한 밖 그룹을 묶은 「기타」 계열의 점 — 묶지 않으면 undefined(WD-2058)
  let otherData: ScatterData | undefined;
  // 묶었을 때 그림 위에 보일 안내 문구(WD-2058)
  let groupNotice: string | undefined;

  if (groupBy) {
    // 그룹이 계열이 되므로 Y축은 첫 번째 컬럼만 쓴다
    const groups = new Map<string, number[]>();
    data.forEach((row, i) => {
      const groupVal = getScatterGroupLabel(row[groupBy]);
      if (!groups.has(groupVal)) groups.set(groupVal, []);
      groups.get(groupVal)!.push(i);
    });
    const all = Array.from(groups.entries()).map(([name, rows]) => ({ name, data: points(rows, yAxis[0]) }));
    // 그룹이 많으면 점 많은 것만 색으로 나누고 나머지는 「기타」 하나로 모은다 — 점은 하나도 빼지 않는다(WD-2058)
    const { kept, rest } = limitScatterGroups(all);
    scatterGroups = kept.map((g, i) => ({ ...g, key: `group:${g.name}`, color: palette[i % palette.length] }));
    if (rest.length > 0) {
      otherData = rest.flatMap((g) => g.data);
      groupNotice = scatterGroupNotice(kept.length + rest.length, kept.length);
      // 범례에서는 아래 itemSorter 가 맨 끝에 둔다
      scatterGroups.push({
        key: '__other__',
        name: otherLabel(rest.length),
        data: otherData,
        color: CHART_OTHER_COLOR,
      });
    }
  } else if (yAxis.length > 0) {
    // Y축을 여러 개 고르면 각각 계열로 그린다 — 전에는 첫 번째만 쓰고 나머지는 말없이 빠졌다(WD-308)
    // 점이 하나도 안 나오는 컬럼은 계열·범례에서 빼고 안내 줄로만 알린다 — drawnY 기준(WD-1518)
    scatterGroups = drawnY.map((yKey, i) => ({
      key: `y:${yKey}`,
      name: yKey,
      data: points(allRows, yKey),
      color: palette[i % palette.length],
    }));
  } else {
    scatterGroups = [{ key: 'empty', name: 'value', data: [], color: palette[0] }];
  }

  // 안내 줄이 필요한가 — 점이 안 나오는 Y 가 있거나 그룹을 묶었을 때만 그림을 감싸 높이를 나눈다(WD-1518, WD-2058)
  const showNotice = blankY.length > 0 || groupNotice !== undefined;

  // 점 수(모든 그룹 합) 기준 — 막대·선의 행 수와 같은 뜻. 그룹별이 아니라 전체로 한 번 정한다(WD-1072)
  const animate = chartAnimationActive(scatterGroups.reduce((sum, g) => sum + g.data.length, 0));

  // 그림 영역 — 안내 줄이 있을 때만 세로 flex 루트로 감싸고, 없으면 기존처럼 바로 돌려준다(WD-1518)
  const drawing = (
    <ChartDrawingArea>
      {/* WD-826: 그림은 숨기고 대체 표가 값을 전한다 */}
      {/* 안내 줄로 감쌀 때는 flex-1 칸이 남은 높이를 채우므로 100% 를 쓰고, 기존 구조에서는 높이 prop 을 그대로
          넘겨 화면 픽셀이 바뀌지 않게 한다(WD-1518) */}
      <ResponsiveContainer
        width="100%"
        height={showNotice ? '100%' : (height ?? '100%')}
        // 범례를 끈 상태에서도 기록한다 — 나중에 켤 때 상한이 처음부터 걸리게(WD-2058)
        onResize={(width, h) => {
          setLegendMaxHeight(scatterLegendMaxHeight(h));
          // 폭은 범례를 다시 재는 데만 쓴다 — 범례가 없으면 기록하지 않아 다시 그리지 않는다
          if (showLegend) setLegendWidth(Math.round(width));
        }}
      >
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
          {showLegend && (
            <Legend
              // recharts 는 범례 크기를 다시 재지 않아, 상한이나 폭이 바뀌면 새로 마운트해 플롯이 새 범례 높이를 비우게 한다(WD-2058)
              key={`${legendMaxHeight}:${legendWidth}`}
              wrapperStyle={{ fontSize: 12 }}
              content={<ScatterLegendContent maxHeight={legendMaxHeight} />}
              // 묶었을 때만 정렬을 바꾼다 — 기본(이름순)은 두고 「기타」만 맨 끝. 이름은 실제 그룹과 같을 수 있어 점 배열로 가린다(WD-2058)
              {...(otherData && {
                itemSorter: (item) =>
                  (item.payload as { data?: unknown } | undefined)?.data === otherData ? '1' : `0${item.value}`,
              })}
            />
          )}
          {scatterGroups.map((g) => (
            <Scatter
              key={g.key}
              name={g.name}
              data={g.data}
              fill={g.color}
              opacity={0.7}
              // 회색 「기타」는 색 점보다 아래 층(Scatter 기본 600)에 그려 색 점을 덮지 않는다(WD-2058)
              zIndex={g.data === otherData ? 500 : undefined}
              isAnimationActive={animate}
            />
          ))}
        </ScatterChart>
      </ResponsiveContainer>
    </ChartDrawingArea>
  );

  // 점이 안 나오는 Y 컬럼이 있거나 그룹을 묶었으면 이유를 적은 안내 줄을 그림 바깥에 둔다 — 안에 두면 보조기술이 읽지 못하고,
  // 안내 줄은 흐름 안 행이며 그림 영역(min-h-0 flex-1)이 남은 높이를 차지한다(PieChartView 안내 줄 자리와 같은 배치, WD-1518)
  if (showNotice) {
    return (
      <div className="flex w-full flex-col" style={{ height: height ?? '100%' }}>
        <div className="pointer-events-none shrink-0 text-xs text-muted-foreground">
          {/* 두 안내는 겹치지 않는다 — blankY 는 groupBy 없을 때만, 묶음은 groupBy 있을 때만 생긴다 */}
          {blankY.length > 0 && (
            <p className="mb-2 truncate" role="status" data-testid="scatter-blank-y-notice">
              {`Y축의 ${blankY.join(', ')} 은 숫자가 아니어 표시되지 않습니다 — 숫자 컬럼을 고르세요`}
            </p>
          )}
          {groupNotice && (
            // 좁은 위젯에서 잘리면 title 로 전체를 읽는다 — 부모의 pointer-events-none 을 여기만 되살린다(WD-2058)
            <p
              className="pointer-events-auto mb-2 truncate"
              role="status"
              title={groupNotice}
              data-testid="scatter-group-notice"
            >
              {groupNotice}
            </p>
          )}
        </div>
        <div className="min-h-0 flex-1">{drawing}</div>
      </div>
    );
  }
  return drawing;
}
