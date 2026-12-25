// apps/firehub-web/src/components/analytics/recharts/RadarChartView.tsx
// 카테고리별 여러 지표를 방사형으로 비교. config.xAxis = 카테고리(라벨), config.yAxis = 수치 컬럼들.
import { useMemo } from 'react';
import {
  Legend, PolarAngleAxis, PolarGrid, PolarRadiusAxis,
Radar,   RadarChart, ResponsiveContainer,
Tooltip, } from 'recharts';

import { CHART_TYPE_LABELS } from '../../../types/analytics';
import { axisNameFormatter, splitSeriesY } from '../chart-derived-data';
import { HIDDEN_CHART_ROOT_PROPS } from '../chart-figure-context';
import {
  CHART_SERIES_COLORS,
  chartAnimationActive,
  TOOLTIP_CONTENT_STYLE,
  TOOLTIP_ITEM_STYLE,
} from '../chart-styles';
import type { ChartViewProps } from '../chart-view-props';
import { ChartDrawingArea } from '../ChartDrawingArea';

// height 가 없으면 부모를 채운다 — ChartViewProps 참고(WD-845)
export function RadarChartView({ data, config, height }: ChartViewProps) {
  const animate = chartAnimationActive(data.length);
  // WD-1981: 각도 축은 dataKey 없이 행 순번을 범주로 쓰고 이름은 포매터로 보인다 — 까닭(빈 이름·같은 이름의 자리와 툴팁)은
  // axisNameFormatter 참고. 훅은 아래 조기 반환보다 앞에 둔다.
  const formatName = useMemo(() => axisNameFormatter(data, config.xAxis), [data, config.xAxis]);
  // Y 축 컬럼을 「그려지는 계열 / 안 그려지는 계열」로 갈라 둔다 — 산점도(WD-1518)와 같은 규칙(WD-1531):
  // 한 행이라도 숫자로 읽히는 Y 만 그리고, 전부 문자인 Y 는 범례에서 빠진다. data 가 비면 분리하지 않아
  // 설정 계열이 범례에서 사라지지 않는다. 빈 계열을 그대로 그리면 빈 방사형에 이유 없이 남고 범례에도 그대로 뜬다.
  const { drawnY, blankY } = splitSeriesY(data, config.yAxis);

  // 그려질 계열이 하나도 없으면(데이터가 있는데) 빈 방사형 대신 가운데 이유를 알린다 — 산점도 emptyReason 자리와 같은 역할(WD-1518·WD-1531)
  if (data.length > 0 && drawnY.length === 0) {
    return (
      <div style={{ height }} className="flex h-full items-center justify-center text-sm text-muted-foreground">
        {`${CHART_TYPE_LABELS.RADAR}의 Y축에 숫자 컬럼을 하나 이상 고르세요`}
      </div>
    );
  }
  // 안내 줄 — 레이더는 표 모드(tableMode)와 상관없이 표시한다(막대 WD-1385 처럼 표 캡션이 이유를 대신하지 않으므로 숨기지 않는다)
  const showNotice = blankY.length > 0;

  const drawing = (
    <ChartDrawingArea>
      {/* WD-826: 그림은 숨기고 대체 표가 값을 전한다 */}
      {/* 안내 줄로 감쌀 때는 flex-1 칸이 남은 높이를 채우므로 100% 를 쓰고, 기존 구조에서는 높이 prop 을 그대로
          넘겨 화면 픽셀이 바뀌지 않게 한다(WD-1518) */}
      <ResponsiveContainer width="100%" height={showNotice ? '100%' : (height ?? '100%')}>
        <RadarChart {...HIDDEN_CHART_ROOT_PROPS} data={data}>
          <PolarGrid stroke="var(--border)" />
          <PolarAngleAxis
            tickFormatter={formatName}
            tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }}
          />
          <PolarRadiusAxis
            tick={{ fontSize: 10, fill: 'var(--muted-foreground)' }}
            axisLine={false}
          />
          <Tooltip labelFormatter={formatName} contentStyle={TOOLTIP_CONTENT_STYLE} itemStyle={TOOLTIP_ITEM_STYLE} />
          {/* 그려지는 계열만 렌더 — recharts 범례가 자동으로 빈 계열을 뺀다(WD-1531) */}
          {drawnY.map((key, i) => (
            <Radar
              key={key}
              name={key}
              dataKey={key}
              stroke={CHART_SERIES_COLORS[i % CHART_SERIES_COLORS.length]}
              fill={CHART_SERIES_COLORS[i % CHART_SERIES_COLORS.length]}
              fillOpacity={0.2}
              isAnimationActive={animate}
            />
          ))}
          {config.yAxis.length > 1 && config.showLegend !== false && (
            <Legend wrapperStyle={{ fontSize: 11 }} />
          )}
        </RadarChart>
      </ResponsiveContainer>
    </ChartDrawingArea>
  );

  // 안내 줄이 있으면 안내 줄 + 그림을 세로 flex 루트로 감싼다 — 안내는 그림 영역(aria-hidden) 바깥 흐름 안 행이라
  // 보조기술이 읽고, 그림 영역(min-h-0 flex-1)이 남은 높이를 차지한다(산점도 WD-1518 안내 줄 자리와 같은 배치, WD-1531)
  if (showNotice) {
    return (
      <div className="flex w-full flex-col" style={{ height: height ?? '100%' }}>
        <div className="pointer-events-none shrink-0 text-xs text-muted-foreground">
          <p className="mb-2 truncate" role="status" data-testid="radar-blank-y-notice">
            {`Y축의 ${blankY.join(', ')} 은 숫자가 아니어 표시되지 않습니다 — 숫자 컬럼을 고르세요`}
          </p>
        </div>
        <div className="min-h-0 flex-1">{drawing}</div>
      </div>
    );
  }
  return drawing;
}
