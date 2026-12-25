// apps/firehub-web/src/components/analytics/nivo/HeatmapChartView.tsx
// 2차원 교차 데이터를 색상 농도로 표현. 시간대×요일 패턴 분석에 적합.
// @nivo/heatmap을 사용하며 CSS 변수로 다크모드를 동기화한다.
import { ResponsiveWrapper } from '@nivo/core';
import { HeatMap } from '@nivo/heatmap';
import { useMemo } from 'react';

import { chartItemName, EMPTY_CHART_NAME, isHeatmapMappingInvalid } from '../chart-derived-data';
import type { ChartViewProps } from '../chart-view-props';
import { ChartDrawingArea } from '../ChartDrawingArea';
import { isNonNumericValue, toPlotNumber } from '../numeric-columns';
import { NonNumericValueNotice } from '../recharts/NonNumericValueNotice';

/** CSS 변수를 읽어 Nivo theme 객체를 생성 */
function useNivoTheme() {
  // CSS 변수 직접 읽기 — next-themes의 다크/라이트 전환에 따라 재계산
  const textColor = 'var(--foreground)';
  const gridColor = 'var(--border)';
  const tooltipBg = 'var(--popover)';
  return useMemo(() => ({
    text: { fontSize: 11, fill: textColor },
    axis: {
      ticks: { text: { fill: textColor, fontSize: 10 } },
      legend: { text: { fill: textColor } },
    },
    tooltip: {
      container: {
        background: tooltipBg,
        color: textColor,
        fontSize: 12,
        border: `1px solid ${gridColor}`,
        borderRadius: 6,
      },
    },
  }), []);
}

// 히트맵 여백 — HeatMap margin 과 낮은 위젯 가드가 같은 값을 쓴다(WD-845)
const MARGIN = { top: 40, right: 60, bottom: 40, left: 80 };

/**
 * 평탄한 행 데이터 → Nivo HeatMap 형식 변환.
 * 행·열은 보이는 이름이 아니라 원본 값의 키로 묶는다(WD-1981) — NULL·''·공백은 모두 「(비어 있음)」으로 보여, 이름으로 묶으면
 * 서로 다른 칸이 한 칸으로 겹쳐 앞 값이 사라진다. 키를 보이는 이름으로 바꾸는 표(names)를 함께 돌려준다.
 */
function toNivoFormat(
  data: Record<string, unknown>[],
  rowKey: string,
  colKey: string,
  valueKey: string,
) {
  const rowMap = new Map<string, Map<string, number | null>>();
  const names = new Map<string, string>();
  // 원본 값의 키 — JSON 글자라 NULL(null)과 ''("")가 갈린다
  const keyOf = (d: Record<string, unknown>, column: string) => {
    const key = JSON.stringify(d[column] ?? null);
    names.set(key, chartItemName(d, column));
    return key;
  };
  data.forEach(d => {
    const row = keyOf(d, rowKey);
    const col = keyOf(d, colKey);
    // 빈 값(null·''·공백)은 0 이 아니라 null — nivo 가 빈 칸으로 두고 색 눈금에서도 뺀다(WD-2021)
    const val = toPlotNumber(d[valueKey]);
    if (!rowMap.has(row)) rowMap.set(row, new Map());
    const cols = rowMap.get(row)!;
    // 같은 칸에 행이 여럿이면 마지막 값이 이기되, 빈 값은 이미 있는 값을 가리지 않는다(WD-2021)
    if (val !== null || !cols.has(col)) cols.set(col, val);
  });
  const series = Array.from(rowMap.entries()).map(([id, cols]) => ({
    id,
    data: Array.from(cols.entries()).map(([x, y]) => ({ x, y })),
  }));
  return { series, names };
}

// height 가 없으면 부모를 채운다 — ChartViewProps 참고(WD-845)
export function HeatmapChartView({ data, config, height }: ChartViewProps) {
  const theme = useNivoTheme();
  const rowKey = config.xAxis;
  const colKey = config.yAxis[0] ?? '';
  // 비었으면 아래 매핑 안내가 걸러 낸다
  const valueKey = config.valueColumn ?? '';

  // #664: valueColumn이 비어 있거나 행/열 컬럼과 겹치면 열 카테고리와 값이 같은 컬럼을
  // 오용하게 되어 유효하지 않은 격자가 그려진다 — 조용히 렌더링하지 않고 안내를 표시한다.
  const isMappingInvalid = isHeatmapMappingInvalid(config);

  const { series: nivoData, names } = useMemo(
    () => (isMappingInvalid ? { series: [], names: new Map<string, string>() } : toNivoFormat(data, rowKey, colKey, valueKey)),
    [data, rowKey, colKey, valueKey, isMappingInvalid],
  );

  if (isMappingInvalid) {
    return (
      <div className="flex items-center justify-center text-muted-foreground text-sm" style={{ height: height ?? '100%' }}>
        행/열/값(색상 기준) 컬럼을 서로 다르게 선택하세요.
      </div>
    );
  }

  // 값 컬럼에 문자가 하나라도 있으면 칸 값이 NaN 인 격자가 된다 — 전체 행을 훑어 그림 대신 안내한다(WD-2004)
  if (data.some((d) => isNonNumericValue(d[valueKey]))) return <NonNumericValueNotice height={height} />;

  // 눈금·툴팁에는 키 대신 보이는 이름을 쓴다
  const nameOf = (key: string) => names.get(key) ?? '';

  if (nivoData.length === 0) {
    return (
      <div className="flex items-center justify-center text-muted-foreground text-sm" style={{ height: height ?? '100%' }}>
        데이터가 없습니다.
      </div>
    );
  }

  return (
    // WD-826: 히트맵 그림만 보조기술에서 숨긴다 — 값은 figure 의 대체 표가 전달하고, 매핑·빈 데이터 안내는 위에서 따로 반환해 읽힌다.
    <ChartDrawingArea style={{ height: height ?? '100%' }}>
      {/* WD-845: 측정 크기가 여백 합 이하(아주 낮은 위젯)면 격자 높이가 0 이하라 음수 rect 가 되므로 그리지 않는다.
          data-chart-measured 는 측정된 뒤에만 붙인다 — 시험이 측정 전 빈 상태를 통과로 오인하지 않게. width>0 검사는 방어용이다
          (AutoSizer 는 0 크기에서는 children 을 렌더하지 않는다) */}
      <ResponsiveWrapper>
        {({ width, height: h }) => (
          <div data-chart-measured={width > 0 ? 'true' : undefined} style={{ width, height: h }}>
            {/* WD-846: 폭도 같은 이유 — 좌우 여백 합 이하면 격자 폭이 0 이하라 그리지 않는다 */}
            {h > MARGIN.top + MARGIN.bottom && width > MARGIN.left + MARGIN.right && (
              <HeatMap
                width={width}
                height={h}
                data={nivoData}
                theme={theme}
                margin={MARGIN}
                colors={{ type: 'sequential', scheme: 'blues' }}
                // nivo 의 빈 칸 기본색은 검정(#000000)이라 투명하게 둔다(WD-2021)
                emptyColor="transparent"
                axisTop={null}
                axisLeft={{ tickSize: 5, tickPadding: 5, format: nameOf }}
                axisBottom={{ tickSize: 5, tickPadding: 5, format: nameOf }}
                // 기본 툴팁은 키를 그대로 보이므로 같은 모양(색 · 행 - 열: 값)으로 이름을 보인다
                tooltip={({ cell }) => (
                  <div
                    data-testid="heatmap-tooltip"
                    className="flex items-center whitespace-pre"
                    style={{ ...theme.tooltip.container, padding: '5px 9px' }}
                  >
                    {/* 빈 칸은 색이 없으므로 색 견본도 두지 않는다(WD-2021) */}
                    {cell.formattedValue !== null && <span className="mr-2 block size-3" style={{ background: cell.color }} />}
                    <span>
                      {`${nameOf(cell.serieId)} - ${nameOf(cell.data.x)}: `}
                      <strong>{cell.formattedValue ?? EMPTY_CHART_NAME}</strong>
                    </span>
                  </div>
                )}
                labelTextColor={{ from: 'color', modifiers: [['darker', 2]] }}
                animate={false}
              />
            )}
          </div>
        )}
      </ResponsiveWrapper>
    </ChartDrawingArea>
  );
}
