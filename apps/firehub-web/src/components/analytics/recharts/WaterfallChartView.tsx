// apps/firehub-web/src/components/analytics/recharts/WaterfallChartView.tsx
// 누적 증감을 폭포 형태로 표현. config.xAxis = 카테고리, config.yAxis[0] = 변화량(양수/음수 모두 허용).
// 투명한 base bar + 색상 bar 스택으로 floating bar를 구현한다.
import { useContext, useMemo } from 'react';
import {
Bar, CartesianGrid, Cell,   ComposedChart, ReferenceLine,
  ResponsiveContainer, Tooltip,
XAxis, YAxis, } from 'recharts';

import { axisNameFormatter, limitBarRows, transformWaterfallData, type WaterfallRow } from '../chart-derived-data';
import { ChartFigureContext, HIDDEN_CHART_ROOT_PROPS } from '../chart-figure-context';
import {
  chartAnimationActive,
  formatPreciseYAxisTick,
  TOOLTIP_CONTENT_STYLE,
  TOOLTIP_ITEM_STYLE,
  WATERFALL_CHART_MAX_BARS,
} from '../chart-styles';
import type { ChartViewProps } from '../chart-view-props';
import { ChartDrawingArea } from '../ChartDrawingArea';
import { isNonNumericValue } from '../numeric-columns';
import { NonNumericValueNotice } from './NonNumericValueNotice';

// height 가 없으면 부모를 채운다 — ChartViewProps 참고(WD-845)
export function WaterfallChartView({ data, config, height }: ChartViewProps) {
  // WD-826: 누적 계산은 값 대체 표(chart-a11y)와 같은 함수를 쓴다 — 표가 단계별 증감과 누적을 함께 전하게
  const valueKey = config.yAxis[0] ?? '';
  // WD-1328 리뷰 후속: 표로 보기에서는 그림이 숨고 표 캡션(「전체 N행 중 처음 100행」)이 잘림을 알리므로 안내를 숨기고,
  // 표 아래 빈칸이 남지 않게 고정 높이도 주지 않는다(막대 차트는 WD-1385 가 같은 처리를 한다). 표 상한(chart-a11y.ts
  // CHART_SR_TABLE_ROW_LIMIT)과 WATERFALL_CHART_MAX_BARS 가 같은 100이라 캡션이 안내를 대신한다(chart-styles.test.ts 가 고정).
  const { tableMode } = useContext(ChartFigureContext);
  // 누적·넘침 판정은 전체 행으로 한다 — 대체 표(chart-a11y)도 전체 행으로 판정하므로, 101번째 이후에서만 넘치는 결과도
  // 그림과 표가 같은 「넘침」 안내를 보이게 한다(WD-1328 리뷰). 전체 누적 계산은 O(n) 이라 1,000행도 가볍다.
  const { rows: allRows, overflow } = useMemo(
    () => transformWaterfallData(data, config.xAxis, valueKey),
    [data, config.xAxis, valueKey],
  );
  // WD-1328: 단계가 수백~천 개면 SVG 로 다 그리다 UI 가 멈추므로 앞 WATERFALL_CHART_MAX_BARS 개만 그린다.
  // 누적은 앞에서부터 쌓이므로 앞 N개의 누적은 자르기 전과 같다. data 가 같으면 결과를 재사용한다.
  const { rows, total, truncated } = useMemo(() => limitBarRows(allRows, WATERFALL_CHART_MAX_BARS), [allRows]);

  // WD-1981: X축은 dataKey 없이 행 순번을 범주로 쓰고 이름은 포매터로 보인다 — 까닭(빈 이름·같은 이름의 자리와 툴팁)은
  // axisNameFormatter 참고. 훅은 아래 조기 반환보다 앞에 둔다.
  const formatName = useMemo(() => axisNameFormatter(rows, 'name'), [rows]);

  // WD-1944: 문자 컬럼을 값으로 고르면 증감이 모두 0 으로 읽혀 막대 없는 축만 그려졌다 — 퍼널·게이지처럼 숫자가 아닌 값이
  // 하나라도 있으면 안내한다. 판정은 잘려 나가는 뒤쪽 행까지 포함한 전체 data 로 한다.
  const hasNonNumeric = useMemo(() => data.some((d) => isNonNumericValue(d[valueKey])), [data, valueKey]);
  if (hasNonNumeric) return <NonNumericValueNotice height={height} />;

  // WD-844: 누적이 유한하지 않으면 Infinity 막대·축 대신 안내만 보인다(파이 pie-empty-notice 와 같은 모양).
  // 그림이 없으므로 ChartDrawingArea 밖에 두어 스크린리더가 읽게 한다.
  if (overflow) {
    return (
      <p
        data-testid="waterfall-overflow-notice"
        className="flex w-full items-center justify-center text-sm text-muted-foreground"
        style={{ height: height ?? '100%' }}
      >
        값의 누적이 너무 커서 폭포 차트로 그릴 수 없습니다.
      </p>
    );
  }

  // 애니메이션 여부는 원래 행 수 기준 — 잘라 그려도 큰 결과는 애니메이션을 켜지 않는다(WD-1072).
  const animate = chartAnimationActive(data.length);

  return (
    // 세로 flex 루트 — 안내 줄은 흐름 안 행이고 그림 영역이 남은 높이를 차지한다(BarChartView 와 같은 구조).
    <div
      className="flex w-full flex-col"
      data-testid="waterfall-chart-root"
      style={tableMode ? undefined : { height: height ?? '100%' }}
    >
      {truncated && !tableMode && (
        // 잘렸다는 안내 — 그림 밖에 두어 스크린리더가 읽는다. 정적 안내라 role=alert 없이 포인터는 통과시킨다.
        <p
          className="pointer-events-none mb-2 shrink-0 truncate text-xs text-muted-foreground"
          data-testid="waterfall-truncation-notice"
        >
          {`단계 ${total.toLocaleString('ko-KR')}개 중 앞 ${WATERFALL_CHART_MAX_BARS}개만 표시`}
        </p>
      )}
      <div className="min-h-0 flex-1">
        <ChartDrawingArea>
          {/* WD-826: 그림은 숨기고 대체 표가 값을 전한다 */}
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart {...HIDDEN_CHART_ROOT_PROPS} data={rows} barCategoryGap="30%">
              <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
              <XAxis tickFormatter={formatName} tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} />
              {/* WD-2071: 큰 값은 전체 숫자로 쓰면 축 너비를 넘어 앞자리가 잘리므로 만·억으로 줄여 쓴다 */}
              <YAxis tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} tickFormatter={formatPreciseYAxisTick} />
              <ReferenceLine y={0} stroke="var(--border)" />
              <Tooltip
                labelFormatter={formatName}
                contentStyle={TOOLTIP_CONTENT_STYLE}
                itemStyle={TOOLTIP_ITEM_STYLE}
                formatter={(_: unknown, __: string | undefined, props: { payload?: WaterfallRow }) => [
                  props.payload?.value?.toLocaleString() ?? '', config.yAxis[0] ?? '',
                ] as [string, string]}
              />
              {/* 투명 spacer */}
              <Bar dataKey="base" stackId="wf" fill="transparent" isAnimationActive={animate} />
              {/* 양수 bar (녹색) */}
              <Bar dataKey="positive" stackId="wf" radius={[2, 2, 0, 0]} isAnimationActive={animate}>
                {rows.map((_, i) => <Cell key={i} fill="var(--success)" />)}
              </Bar>
              {/* 음수 bar (빨간색) */}
              <Bar dataKey="negative" stackId="wf" radius={[2, 2, 0, 0]} isAnimationActive={animate}>
                {rows.map((_, i) => <Cell key={i} fill="var(--destructive)" />)}
              </Bar>
            </ComposedChart>
          </ResponsiveContainer>
        </ChartDrawingArea>
      </div>
    </div>
  );
}
