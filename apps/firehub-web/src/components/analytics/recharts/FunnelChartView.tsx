// apps/firehub-web/src/components/analytics/recharts/FunnelChartView.tsx
// 단계별 감소 수치를 깔때기 형태로 표현. config.xAxis = 단계명, config.yAxis[0] = 수치.
import { useMemo } from 'react';
import { Cell,Funnel, FunnelChart, LabelList, ResponsiveContainer, Tooltip } from 'recharts';

import { limitBarRows } from '../chart-derived-data';
import { HIDDEN_CHART_ROOT_PROPS } from '../chart-figure-context';
import { CHART_SEQ_LABEL_COLOR, FUNNEL_CHART_MAX_STAGES, seqColor, TOOLTIP_CONTENT_STYLE, TOOLTIP_ITEM_STYLE } from '../chart-styles';
import type { ChartViewProps } from '../chart-view-props';
import { ChartDrawingArea } from '../ChartDrawingArea';
import { isNonNumericValue, toPlotNumber } from '../numeric-columns';
import { NonNumericValueNotice } from './NonNumericValueNotice';

export function FunnelChartView(props: ChartViewProps) {
  // height 가 없으면 부모를 채운다 — ChartViewProps 참고(WD-845)
  const { data, config, height } = props;
  const valueKey = config.yAxis[0];
  // WD-505: 값 컬럼이 문자 컬럼이면 단계가 「이름: NaN」 으로 그려졌다 — 숫자로 읽히지 않는 값이 하나라도 있으면 안내한다.
  // (빈 값이 섞인 문자 컬럼도 걸러지도록 「유한수가 하나도 없을 때」가 아니라 「숫자가 아닌 값이 하나라도 있을 때」로 본다)
  // 잘려 나가는 뒤쪽 행까지 포함한 전체 data 로 판정한다. 조기 return 이 있으므로 훅은 모두 이 위에 둔다(hooks 규칙).
  const hasNonNumeric = useMemo(() => data.some((d) => isNonNumericValue(d[valueKey])), [data, valueKey]);
  // WD-1328: 단계가 수백~천 개면 SVG 로 다 그리다 UI 가 멈추고 라벨이 겹치므로 앞 FUNNEL_CHART_MAX_STAGES 개만 그린다.
  // 색 seqColor(i) 는 잘린 순서 기준. data 가 같으면 결과를 재사용한다.
  const { rows: limited, total, truncated } = useMemo(() => limitBarRows(data, FUNNEL_CHART_MAX_STAGES), [data]);
  const funnelData = useMemo(
    () =>
      limited.map((d, i) => ({
        name: String(d[config.xAxis] ?? ''),
        // 빈 값(null·''·공백만)은 기존처럼 0 으로 본다
        value: toPlotNumber(d[valueKey]) ?? 0,
        fill: seqColor(i),
      })),
    [limited, config.xAxis, valueKey],
  );
  if (hasNonNumeric) return <NonNumericValueNotice height={props.height} />;

  return (
    // 세로 flex 루트 — 안내 줄은 흐름 안 행이고 그림 영역이 남은 높이를 차지한다(WaterfallChartView 와 같은 구조).
    <div className="flex w-full flex-col" style={{ height: height ?? '100%' }}>
      {truncated && (
        // 잘렸다는 안내 — 그림 밖에 두어 스크린리더가 읽는다. 정적 안내라 role=alert 없이 포인터는 통과시킨다.
        <p
          className="pointer-events-none mb-2 shrink-0 truncate text-xs text-muted-foreground"
          data-testid="funnel-truncation-notice"
        >
          {`단계 ${total.toLocaleString('ko-KR')}개 중 앞 ${FUNNEL_CHART_MAX_STAGES}개만 표시`}
        </p>
      )}
      <div className="min-h-0 flex-1">
        <ChartDrawingArea>
          {/* WD-826: 그림은 숨기고 대체 표가 값을 전한다 */}
          <ResponsiveContainer width="100%" height="100%">
            <FunnelChart {...HIDDEN_CHART_ROOT_PROPS}>
              <Tooltip contentStyle={TOOLTIP_CONTENT_STYLE} itemStyle={TOOLTIP_ITEM_STYLE} />
              <Funnel dataKey="value" data={funnelData} isAnimationActive={false}>
                {funnelData.map((entry, i) => (
                  <Cell key={i} fill={entry.fill} />
                ))}
                <LabelList
                  dataKey="value"
                  position="center"
                  content={(props) => {
                    // dataKey="value"로 props.value를 직접 전달받고, index로 name 조회
                    const entry = funnelData[props.index as number];
                    if (!entry) return null;
                    const nx = Number(props.x ?? 0), ny = Number(props.y ?? 0);
                    const nw = Number(props.width ?? 0), nh = Number(props.height ?? 0);
                    return (
                    <text x={nx + nw / 2} y={ny + nh / 2} textAnchor="middle"
                      dominantBaseline="middle" fontSize={12} fill={CHART_SEQ_LABEL_COLOR} fontWeight={500}>
                      {`${entry.name}: ${entry.value.toLocaleString()}`}
                    </text>
                    );
                  }}
                />
              </Funnel>
            </FunnelChart>
          </ResponsiveContainer>
        </ChartDrawingArea>
      </div>
    </div>
  );
}
