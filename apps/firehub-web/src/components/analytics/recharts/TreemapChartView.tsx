// apps/firehub-web/src/components/analytics/recharts/TreemapChartView.tsx
// 계층형 데이터를 크기 비율로 표현. config.xAxis = 라벨 컬럼, config.yAxis[0] = 크기 컬럼.
import { ResponsiveContainer, Tooltip,Treemap } from 'recharts';

import { chartItemName } from '../chart-derived-data';
import {
  CHART_SERIES_COLORS,
  CHART_SERIES_LABEL_COLORS,
  TOOLTIP_CONTENT_STYLE,
  TOOLTIP_ITEM_STYLE,
} from '../chart-styles';
import type { ChartViewProps } from '../chart-view-props';
import { ChartDrawingArea } from '../ChartDrawingArea';
import { isNonNumericValue } from '../numeric-columns';
import { NonNumericValueNotice } from './NonNumericValueNotice';

// 커스텀 콘텐츠: 셀에 라벨 표시
interface ContentProps {
  x?: number; y?: number; width?: number; height?: number;
  name?: string; depth?: number; index?: number;
}

const CustomContent = (props: ContentProps) => {
  const { x = 0, y = 0, width = 0, height = 0, name, depth, index = 0 } = props;
  if (depth === 0 || width < 40 || height < 20) return null;
  return (
    <g>
      <rect x={x} y={y} width={width} height={height}
        fill={CHART_SERIES_COLORS[index % CHART_SERIES_COLORS.length]}
        stroke="var(--background)" strokeWidth={2} rx={3} />
      {width > 60 && height > 30 && (
        <text x={x + width / 2} y={y + height / 2}
          textAnchor="middle" dominantBaseline="middle"
          fontSize={Math.min(14, width / 6)}
          fill={CHART_SERIES_LABEL_COLORS[index % CHART_SERIES_LABEL_COLORS.length]} fontWeight={500}>
          {name}
        </text>
      )}
    </g>
  );
};

// height 가 없으면 부모를 채운다 — ChartViewProps 참고(WD-845)
export function TreemapChartView({ data, config, height }: ChartViewProps) {
  // WD-1944: 문자 컬럼을 값으로 고르면 크기가 NaN 이라 빈 칸·틀린 비율이 그려졌다 — 퍼널·게이지처럼 숫자가 아닌 값이 하나라도 있으면 안내한다.
  if (data.some((d) => isNonNumericValue(d[config.yAxis[0]]))) return <NonNumericValueNotice height={height} />;

  const treeData = data.map(d => ({
    // 빈 이름 칸은 「(비어 있음)」 — 파이·도넛과 같은 글자(WD-1981)
    name: chartItemName(d, config.xAxis),
    size: Number(d[config.yAxis[0]] ?? 0),
  }));

  return (
    <ChartDrawingArea>
      {/* WD-826: 그림만 보조기술에서 숨긴다(값은 figure 의 대체 표). Treemap 은 다른 recharts 차트와 달리 RootSurface 를
          쓰지 않아 svg 에 tabindex 를 붙이지 않는다 — tabIndex prop 도 받지 않으므로 넘기지 않는다 */}
      <ResponsiveContainer width="100%" height={height ?? '100%'}>
        <Treemap
          data={treeData}
          dataKey="size"
          content={<CustomContent />}
          isAnimationActive={false}
        >
          <Tooltip
            contentStyle={TOOLTIP_CONTENT_STYLE}
            itemStyle={TOOLTIP_ITEM_STYLE}
            formatter={(v, _, props: { payload?: { name?: string } }) => [v != null ? Number(v).toLocaleString() : '', props.payload?.name ?? ''] as [string, string]}
          />
        </Treemap>
      </ResponsiveContainer>
    </ChartDrawingArea>
  );
}
