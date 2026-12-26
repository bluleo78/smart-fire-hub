// apps/firehub-web/src/components/analytics/nivo/HeatmapChartView.tsx
// 2차원 교차 데이터를 색상 농도로 표현. 시간대×요일 패턴 분석에 적합.
// @nivo/heatmap을 사용하며 CSS 변수로 다크모드를 동기화한다.
import { ResponsiveWrapper } from '@nivo/core';
import { HeatMap } from '@nivo/heatmap';
import { useContext, useMemo } from 'react';

import { createTextMeasurer, ellipsize } from '../../../lib/text-fit';
import { type AnalyticsQueryResult, HEATMAP_AGGREGATION_LABELS, type HeatmapAggregation } from '../../../types/analytics';
import {
  aggregateHeatmap,
  EMPTY_CHART_NAME,
  getHeatmapAggregation,
  type HeatmapCell,
  isHeatmapMappingInvalid,
} from '../chart-derived-data';
import { ChartFigureContext } from '../chart-figure-context';
import type { ChartViewProps } from '../chart-view-props';
import { ChartDrawingArea } from '../ChartDrawingArea';
import { isNonNumericValue } from '../numeric-columns';
import { NonNumericValueNotice } from '../recharts/NonNumericValueNotice';
import { HEATMAP_NOTICE_HEIGHT, heatmapAxes, heatmapRowMargin, layoutHeatmapLabels, MIN_ROW_MARGIN } from './heatmap-labels';

// 축 이름·칸 값의 글자 크기(px) — 테마와 폭 재기가 같은 값을 써야 솎는 계산이 그림과 맞는다(WD-2057)
const TICK_FONT_SIZE = 10;
const VALUE_FONT_SIZE = 11;

/** CSS 변수를 읽어 Nivo theme 객체를 생성 */
function useNivoTheme() {
  // CSS 변수 직접 읽기 — next-themes의 다크/라이트 전환에 따라 재계산
  const textColor = 'var(--foreground)';
  const gridColor = 'var(--border)';
  const tooltipBg = 'var(--popover)';
  return useMemo(() => ({
    text: { fontSize: VALUE_FONT_SIZE, fill: textColor },
    axis: {
      ticks: { text: { fill: textColor, fontSize: TICK_FONT_SIZE } },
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

// 히트맵 여백 — HeatMap margin 과 낮은 위젯 가드가 같은 값을 쓴다(WD-845). left 는 최소값이고 행 이름에 맞춰 넓어진다(WD-2057)
const MARGIN = { top: 40, right: 60, bottom: 40, left: MIN_ROW_MARGIN };

// 축 눈금 선의 길이와 눈금·이름 사이 간격
const AXIS_TICK = { tickSize: 5, tickPadding: 5 };
const AXIS_GAP = AXIS_TICK.tickSize + AXIS_TICK.tickPadding;

// 겹친 값 안내의 「~로」 — 합계만 받침이 없어 「로」, 나머지는 받침 뒤라 「으로」(WD-2022)
const AGGREGATION_PHRASES: Record<Exclude<HeatmapAggregation, 'count'>, string> = {
  sum: '합계로', avg: '평균으로', max: '최댓값으로', min: '최솟값으로',
};

/**
 * 합친 격자 → Nivo HeatMap 형식. 행·열은 원본 값의 키라 NULL·''·공백이 섞이지 않고(WD-1981), 순서는 처음 나온 순서다.
 * 칸의 count 는 툴팁이 몇 건을 합쳤는지 알릴 때 쓴다(WD-2022).
 */
function toNivoSeries(cells: HeatmapCell[]) {
  const rows = new Map<string, { x: string; y: number | null; count: number }[]>();
  cells.forEach(({ rowId, colId, value, count }) => {
    if (!rows.has(rowId)) rows.set(rowId, []);
    rows.get(rowId)!.push({ x: colId, y: value, count });
  });
  return Array.from(rows, ([id, data]) => ({ id, data }));
}

// height 가 없으면 부모를 채운다 — ChartViewProps 참고(WD-845)
// exactValues 는 히트맵만 쓴다 — 브라우저에서 같은 숫자가 된 행·열 이름을 서버 원문으로 가른다(WD-2022)
export function HeatmapChartView({
  data,
  config,
  height,
  exactValues,
}: ChartViewProps & { exactValues?: AnalyticsQueryResult['exactValues'] }) {
  const theme = useNivoTheme();
  // 표로 보기에서는 그림이 숨고 표 캡션이 겹친 칸을 알리므로 안내를 숨기고, 표 아래 빈칸이 남지 않게 높이도 주지 않는다(WD-2022)
  const { tableMode } = useContext(ChartFigureContext);
  // 비었으면 아래 매핑 안내가 걸러 낸다
  const valueKey = config.valueColumn ?? '';

  // #664: valueColumn이 비어 있거나 행/열 컬럼과 겹치면 열 카테고리와 값이 같은 컬럼을
  // 오용하게 되어 유효하지 않은 격자가 그려진다 — 조용히 렌더링하지 않고 안내를 표시한다.
  const isMappingInvalid = isHeatmapMappingInvalid(config);

  // 행·열이 같은 데이터를 고른 계산으로 합친다 — 값 대체 표(chart-a11y)와 같은 함수(WD-2022)
  const grid = useMemo(
    () => (isMappingInvalid ? null : aggregateHeatmap(data, config, exactValues)),
    [data, config, isMappingInvalid, exactValues],
  );
  const nivoData = useMemo(() => (grid ? toNivoSeries(grid.cells) : []), [grid]);

  // 행·열이 많으면 이름·값을 솎기 위한 재료(WD-2057)
  const measureName = useMemo(() => createTextMeasurer(TICK_FONT_SIZE), []);
  const measureValue = useMemo(() => createTextMeasurer(VALUE_FONT_SIZE), []);
  const axes = useMemo(() => heatmapAxes(nivoData), [nivoData]);
  // 이름·칸이 아주 많을 수 있어 Math.max 펼치기(스택 초과) 대신 reduce 로 구한다
  const { widestRowName, widestColName } = useMemo(() => {
    const widest = (keys: string[]) => keys.reduce((max, key) => Math.max(max, measureName(grid?.names.get(key) ?? '')), 0);
    return { widestRowName: widest(axes.rowKeys), widestColName: widest(axes.colKeys) };
  }, [axes, grid, measureName]);
  const widestValue = useMemo(
    () =>
      nivoData.reduce(
        (max, row) => row.data.reduce((m, { y }) => (y === null ? m : Math.max(m, measureValue(String(y)))), max),
        0,
      ),
    [nivoData, measureValue],
  );

  if (!grid) {
    return (
      <div className="flex items-center justify-center text-muted-foreground text-sm" style={{ height: height ?? '100%' }}>
        행/열/값(색상 기준) 컬럼을 서로 다르게 선택하세요.
      </div>
    );
  }

  // 값 컬럼에 문자가 하나라도 있으면 칸 값이 NaN 인 격자가 된다 — 전체 행을 훑어 그림 대신 안내한다(WD-2004)
  if (data.some((d) => isNonNumericValue(d[valueKey]))) return <NonNumericValueNotice height={height} />;

  // 눈금·툴팁에는 키 대신 보이는 이름을 쓴다
  const nameOf = (key: string) => grid.names.get(key) ?? '';

  if (nivoData.length === 0) {
    return (
      <div className="flex items-center justify-center text-muted-foreground text-sm" style={{ height: height ?? '100%' }}>
        데이터가 없습니다.
      </div>
    );
  }

  // 합이 무한대로 넘치면 NaN·Infinity 칸 대신 안내만 보인다(폭포 차트의 넘침 안내와 같은 모양, WD-2022)
  if (grid.overflow) {
    return (
      <p
        data-testid="heatmap-overflow-notice"
        className="flex w-full items-center justify-center text-sm text-muted-foreground"
        style={{ height: height ?? '100%' }}
      >
        값의 합계가 너무 커서 히트맵으로 그릴 수 없습니다.
      </p>
    );
  }

  const aggregation = getHeatmapAggregation(config);
  const isCount = aggregation === 'count';
  // 개수는 칸의 뜻 자체가 달라 겹친 칸이 없어도 알린다(WD-2022)
  let notice: string | null = null;
  if (isCount) notice = '칸마다 데이터 개수가 표시됩니다.';
  else if (grid.overlapCount > 0) {
    notice = `행·열이 같은 데이터가 여러 건인 칸 ${grid.overlapCount.toLocaleString('ko-KR')}개는 ${AGGREGATION_PHRASES[aggregation]} 표시됩니다.`;
  }

  // 잰 크기에 맞춰 보일 이름·값을 정해 그린다 — 여백을 뺀 격자가 양수일 때만 부른다(0 이면 NaN, WD-2057)
  const renderGrid = (width: number, h: number) => {
    const margin = { ...MARGIN, left: heatmapRowMargin(width, widestRowName, AXIS_GAP) };
    const layout = layoutHeatmapLabels({
      ...axes,
      noticeWidth: width,
      plotWidth: width - margin.left - margin.right,
      plotHeight: h - margin.top - margin.bottom,
      widestColName,
      widestValue,
    });
    return (
      <>
        {/* 솎았다는 안내(WD-2057) — aria-hidden 그림 영역 안에 둔다: 그림의 이름표 얘기일 뿐이고 보조기술에는 값 대체 표가
            모두 전하며, 잰 크기로 정해지므로 밖에 두면 그림 높이가 바뀌어 다시 재며 깜빡인다 */}
        {layout.notice && (
          <p
            data-testid="heatmap-dense-notice"
            className="pointer-events-none truncate text-xs text-muted-foreground"
            style={{ height: HEATMAP_NOTICE_HEIGHT }}
          >
            {layout.notice}
          </p>
        )}
        <HeatMap
          width={width}
          // 안내 줄이 있으면 그 높이만큼 낮게 그린다(WD-2057)
          height={h - (layout.notice ? HEATMAP_NOTICE_HEIGHT : 0)}
          data={nivoData}
          theme={theme}
          margin={margin}
          colors={{ type: 'sequential', scheme: 'blues' }}
          // nivo 의 빈 칸 기본색은 검정(#000000)이라 투명하게 둔다(WD-2021)
          emptyColor="transparent"
          axisTop={null}
          // 겹치지 않을 만큼만 이름을 보이고, 긴 이름은 행은 왼쪽 여백, 열은 제 간격에 맞춰 줄인다. 칸은 모두 그린다(WD-2057)
          axisLeft={{
            ...AXIS_TICK,
            format: (key) => ellipsize(nameOf(key), margin.left - AXIS_GAP, measureName),
            tickValues: layout.rowTicks,
          }}
          axisBottom={{
            ...AXIS_TICK,
            format: (key) => ellipsize(nameOf(key), layout.colNameMaxWidth, measureName),
            tickValues: layout.colTicks,
          }}
          enableLabels={layout.showValues}
          // 기본 툴팁은 키를 그대로 보이므로 같은 모양(색 · 행 - 열: 값)으로 이름을 보인다
          tooltip={({ cell }) => {
            const { x, count } = cell.data;
            const empty = cell.formattedValue === null;
            return (
              <div
                data-testid="heatmap-tooltip"
                className="flex items-center whitespace-pre"
                style={{ ...theme.tooltip.container, padding: '5px 9px' }}
              >
                {/* 빈 칸은 색이 없으므로 색 견본도 두지 않는다(WD-2021) */}
                {!empty && <span className="mr-2 block size-3" style={{ background: cell.color }} />}
                <span>
                  {`${nameOf(cell.serieId)} - ${nameOf(x)}: `}
                  <strong>{empty ? EMPTY_CHART_NAME : `${cell.formattedValue}${isCount ? '건' : ''}`}</strong>
                  {/* 합친 칸만 몇 건을 어떤 계산으로 합쳤는지 덧붙인다(WD-2022) */}
                  {!isCount && count >= 2 && ` (${count}건 ${HEATMAP_AGGREGATION_LABELS[aggregation]})`}
                </span>
              </div>
            );
          }}
          labelTextColor={{ from: 'color', modifiers: [['darker', 2]] }}
          animate={false}
        />
      </>
    );
  };

  // 그림 — 위 안내 줄 아래 남은 높이를 채운다
  const drawing = (
    // WD-826: 히트맵 그림만 보조기술에서 숨긴다 — 값은 figure 의 대체 표가 전달하고, 매핑·빈 데이터 안내는 위에서 따로 반환해 읽힌다.
    <ChartDrawingArea>
      {/* WD-845: 측정 크기가 여백 합 이하(아주 낮은 위젯)면 격자 높이가 0 이하라 음수 rect 가 되므로 그리지 않는다.
          data-chart-measured 는 측정된 뒤에만 붙인다 — 시험이 측정 전 빈 상태를 통과로 오인하지 않게. width>0 검사는 방어용이다
          (AutoSizer 는 0 크기에서는 children 을 렌더하지 않는다) */}
      <ResponsiveWrapper>
        {({ width, height: h }) => (
          <div data-chart-measured={width > 0 ? 'true' : undefined} style={{ width, height: h }}>
            {/* WD-846: 폭도 같은 이유 — 좌우 여백 합 이하면 격자 폭이 0 이하라 그리지 않는다 */}
            {h > MARGIN.top + MARGIN.bottom && width > MARGIN.left + MARGIN.right && renderGrid(width, h)}
          </div>
        )}
      </ResponsiveWrapper>
    </ChartDrawingArea>
  );

  return (
    // 세로 flex 루트 — 안내 줄은 흐름 안 행이고 그림 영역이 남은 높이를 차지한다(BarChartView 와 같은 구조)
    <div
      className="flex w-full flex-col"
      data-testid="heatmap-chart-root"
      style={tableMode ? undefined : { height: height ?? '100%' }}
    >
      {notice && !tableMode && (
        // 합쳤다는 안내 — 그림 밖에 두어 스크린리더가 읽는다. 좁은 폭에서는 줄바꿈하고(truncate 없음),
        // 낱말 하나보다 좁은 위젯(폭 1칸)에서는 낱말 중간에서도 바꿔 옆으로 잘리지 않게 한다(wrap-anywhere),
        // 아주 낮은 위젯에서는 줄어들 수 있게(shrink-0 없음) 두어 카드 밖으로 넘치지 않게 한다(WD-2022)
        <p
          className="pointer-events-none mb-2 overflow-hidden break-keep wrap-anywhere text-xs text-muted-foreground"
          data-testid="heatmap-aggregation-notice"
        >
          {notice}
        </p>
      )}
      <div className="min-h-0 flex-1">{drawing}</div>
    </div>
  );
}
