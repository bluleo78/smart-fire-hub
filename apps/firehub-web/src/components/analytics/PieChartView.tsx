import { AlertTriangle } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import {
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
} from 'recharts';

import { FOCUS_RING_INSET } from '../../lib/focus-ring';
import { createTextMeasurer } from '../../lib/text-fit';
import type { ChartConfig, ChartType } from '../../types/analytics';
import {
  chartItemName,
  groupSmallPieSlices,
  type PieLegendItem,
  type PieSlice,
  splitPieData,
} from './chart-derived-data';
import { HIDDEN_CHART_ROOT_PROPS } from './chart-figure-context';
import {
  CHART_OTHER_COLOR,
  CHART_SERIES_COLORS,
  TOOLTIP_CONTENT_STYLE,
  TOOLTIP_ITEM_STYLE,
} from './chart-styles';
import { ChartDrawingArea } from './ChartDrawingArea';
import { fitPieLabel, pieLabelRoom } from './pie-label-fit';
import { NonNumericValueNotice } from './recharts/NonNumericValueNotice';

interface PieChartViewProps {
  chartType: ChartType;
  config: ChartConfig;
  data: Record<string, unknown>[];
  height?: number;
}

// 슬라이스 직접 라벨을 생략하고 범례+툴팁만 사용하기 시작하는 카테고리 수 임계값 (#642).
// 이 이상이면 라벨 텍스트가 파이 둘레를 가득 채워 범례와 겹칠 수밖에 없다.
const LABEL_SUPPRESS_THRESHOLD = 8;
// 범례 한 항목이 차지한다고 가정하는 평균 폭(px) — 스와치+텍스트 여유 포함.
const LEGEND_ITEM_WIDTH = 100;
// 범례 한 줄의 높이(px).
const LEGEND_ROW_HEIGHT = 20;
// 범례가 차지할 수 있는 최대 비율(컨테이너 높이 대비) — 넘는 범례는 이 높이 안에서 스크롤된다(WD-307).
// 제한이 없으면 카테고리가 수백 개일 때 범례가 카드 위로 넘쳐 제목을 덮고 파이를 가린다.
const LEGEND_MAX_HEIGHT_RATIO = 0.4;
// 그림 위·아래 여백(px) — recharts 에 넘기는 margin 과 반지름 상한 계산이 같은 값을 쓴다.
const PLOT_MARGIN_Y = 8;
// 파이가 이보다 작아지지 않게 하려는 반지름(px) — 남은 높이가 모자라면 남은 높이가 우선한다(WD-2042).
const MIN_OUTER_RADIUS = 24;
// 범례를 둔 채 그릴 수 있는 가장 작은 반지름(px) — 이보다 작아지면 범례를 숨기고 파이에 높이를 준다(WD-2042).
const MIN_RADIUS_WITH_LEGEND = 16;
// 이 수를 넘는 카테고리는 막대를 권장하는 안내를 띄우고 작은 조각을 묶는다(WD-307, WD-852 — 규칙은 groupSmallPieSlices).
const MANY_CATEGORY_THRESHOLD = 50;
// 조각 사이 여백(2°)을 둘 수 있는 최대 항목 수 — 넘으면 여백 합이 90° 를 넘어 파이가 크게 비거나 음수 각도가 된다(WD-307).
const PADDING_MAX_CATEGORIES = 45;
/** WD-852: 묶은 파이의 범례 — recharts 기본 범례와 같은 크기·간격. 항목 종류별 표시 규칙은 groupSmallPieSlices 참고. */
function PieLegendList({ items, palette }: { items: PieLegendItem[]; palette: readonly string[] }) {
  return (
    <ul className="recharts-default-legend" style={{ padding: 0, margin: 0, textAlign: 'center' }}>
      {items.map((item, index) => (
        <li
          // 이름과 색 칸이 같은 항목이 여럿일 수 있어(빈 이름·색 돌려쓰기) 순번으로 가른다(WD-1945)
          key={index}
          className="recharts-legend-item"
          style={{ display: 'inline-block', marginRight: 10 }}
        >
          {item.kind !== 'rest' && (
            <svg
              width={14}
              height={14}
              viewBox="0 0 32 32"
              aria-hidden="true"
              style={{ display: 'inline-block', verticalAlign: 'middle', marginRight: 4 }}
            >
              <path
                fill={item.kind === 'other' ? CHART_OTHER_COLOR : palette[item.colorIndex % palette.length]}
                d="M0,4h32v24h-32z"
              />
            </svg>
          )}
          <span className="recharts-legend-item-text">{item.name}</span>
        </li>
      ))}
    </ul>
  );
}

export function PieChartView({ chartType, config, data, height }: PieChartViewProps) {
  const { xAxis, yAxis, showLegend = true, colors } = config;
  const palette = colors?.length ? colors : CHART_SERIES_COLORS;

  // Use first yAxis value as the value key; xAxis as name key
  const valueKey = yAxis[0] ?? '';
  const nameKey = xAxis;

  const isDonut = chartType === 'DONUT';

  // WD-303: 파이·도넛은 전체에서 차지하는 비율을 그리는 차트라 음수를 표현할 수 없다. 음수를 그대로 넘기면 recharts 가
  // 음수를 포함한 합계로 비율을 계산해 「인천 (135%)」처럼 100% 를 넘는 라벨을 내고 음수 조각을 다른 조각 위에 겹쳐 그린다.
  // 음수 행은 그리기·비율 계산에서 빼고, 몇 개를 뺐는지 차트 위에 안내한다(빼고 말하지 않으면 합계를 잘못 읽는다).
  // 거르기는 값 대체 표와 공유하는 splitPieData 로 한다(WD-831). 새 배열을 만들므로 입력이 같으면 다시 만들지 않게 메모한다
  // (렌더마다 새 배열이면 recharts 가 조각을 다시 그린다).
  // WD-835: 값이 비었거나 숫자가 아닌 행(missingCount)도 0 이 아니라 「없음」이라 같은 방식으로 빼고 안내한다.
  const { pieData, negativeCount, missingCount, emptyReason, total } = useMemo(
    () => splitPieData(data, valueKey),
    [data, valueKey],
  );
  // WD-838: 그릴 조각의 값 합(total) — 전부 0 이면 조각이 각도 0 이라 아무것도 그려지지 않는다(빈 안내 대상).
  // WD-841: 합은 splitPieData 가 한 번만 내고 대체 표(chart-a11y)도 같은 값을 쓴다 — 조각이 없으면 합이 0 이라 length 검사는 따로 필요 없다.

  const categoryCount = pieData.length;
  // 카테고리가 많으면 조각 위 텍스트 라벨을 생략하고 범례로만 안내한다 (겹침 방지).
  const showSliceLabels = categoryCount <= LABEL_SUPPRESS_THRESHOLD;

  // ResponsiveContainer가 실제로 측정한 컨테이너 크기 — outerRadius를 여기에 맞춰 동적으로 줄인다.
  // 초기값은 height prop(고정 높이 모드) 또는 300(fillParent 기본 가정)으로 두어
  // 최초 렌더 시 recharts가 경고하는 "width(-1)/height(-1)" 상태를 피한다.
  const [measured, setMeasured] = useState({ width: 400, height: typeof height === 'number' ? height : 300 });

  const numericWidth = measured.width;
  const numericHeight = measured.height;

  // WD-2075: 라벨 글자 폭을 재는 함수 — svg 라벨은 루트의 상속 글꼴을 따르고 대시보드(16px)와 AI 채팅이 달라 상수로 두지 않는다.
  // 붙기 전 첫 렌더만 기본 글꼴로 잰다. 훅은 아래 조기 반환보다 앞에 둔다.
  const [measureLabel, setMeasureLabel] = useState(() => createTextMeasurer(16));
  // ref 콜백은 늘 같은 함수여야 렌더마다 다시 불리지 않는다 — 루트가 붙을 때 한 번 글꼴을 읽는다.
  const readLabelFont = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const style = getComputedStyle(el);
    const measure = createTextMeasurer(parseFloat(style.fontSize) || 16, style.fontFamily || undefined);
    setMeasureLabel(() => measure);
  }, []);

  // 범례가 차지할 세로 공간을 그려지는 범례 항목 수 기준으로 추정한다(묶은 경우 legend.length).
  // (실제 렌더된 범례 DOM을 측정하지 않는 이유: recharts Legend는 Pie와 달리
  //  플롯 영역을 자동으로 줄여주지 않아 outerRadius 계산 전에 미리 예약해야 한다.)
  const itemsPerRow = Math.max(1, Math.floor(numericWidth / LEGEND_ITEM_WIDTH));
  // WD-852: 많은 항목이면 범례는 큰 순 50개 + 「기타 (묶인 수)」 + 「외 k개」 로 줄어 그 항목 수로 높이를 추정한다.
  // 회색 범례 항목은 회색 조각만 뜻하고, 범례에서 잘린 큰 조각은 색 없는 「외 k개」 로 따로 센다.
  // WD-838/841: 그릴 조각이 없다 — 행이 없거나 전부 0(합계 0)이면 빈 원 대신 이유를 말한다.
  // 그릴 것이 없는지는 splitPieData 의 emptyReason 한 곳에서 정한다(대체 표와 같은 판정).
  const nothingToDraw = emptyReason !== null;
  // 항목이 많은지 — 안내 줄뿐 아니라 작은 조각 묶기(WD-852)·애니메이션·조각 테두리도 이 값 하나로 정한다(WD-307).
  // 그릴 것이 없으면 막대 권장 안내가 어긋나므로 많은 항목으로 보지 않는다(WD-838)
  const showManyNotice = !nothingToDraw && categoryCount > MANY_CATEGORY_THRESHOLD;
  // WD-852: 그릴 데이터·조각 색·범례를 한 메모로 만든다 — 렌더마다 새 배열이면 recharts 가 조각을 다시 그린다.
  // 항목이 많으면 groupSmallPieSlices(묶기 규칙은 그 함수 참고), 아니면 원래 행 그대로(legend null → recharts 기본 범례).
  const { slices, legend } = useMemo(() => {
    if (!showManyNotice) {
      return {
        slices: pieData.map((row, index): PieSlice => ({ row, colorIndex: index, isOther: false })),
        legend: null as PieLegendItem[] | null,
      };
    }
    const grouped = groupSmallPieSlices(pieData, nameKey, valueKey, total, palette.length);
    return { slices: grouped.slices, legend: grouped.legend };
  }, [showManyNotice, pieData, nameKey, valueKey, total, palette.length]);
  // 조각(Cell) 수백~천 개를 리사이즈 재렌더마다 다시 만들지 않게 메모한다. 기타는 회색 고정, 큰 조각은 colorIndex 칸의 팔레트 색.
  const cells = useMemo(
    () =>
      slices.map((slice, index) => (
        <Cell
          key={`cell-${index}`}
          fill={slice.isOther ? CHART_OTHER_COLOR : palette[slice.colorIndex % palette.length]}
          data-testid={slice.isOther ? 'pie-other-slice' : undefined}
        />
      )),
    [slices, palette],
  );
  // WD-1945: 조각 이름 — recharts 는 falsy 이름(NULL·''·0·false)을 값 컬럼 이름으로 대신하므로 문자열로 만들어 넘기고,
  // 빈 이름은 「(비어 있음)」 으로 바꾼다(기본 범례·라벨·툴팁이 이 이름을 받는다). 행 데이터는 바꾸지 않는다.
  // 렌더마다 새 배열이면 recharts 가 조각을 다시 그리므로 메모한다.
  // 원래 행을 넘기지 않는 이유: recharts 는 행의 모든 컬럼을 조각·라벨 속성 위에 펼쳐, name·percent·fill·angle 같은 이름의 컬럼이 라벨을 덮는다.
  const pieRows = useMemo(
    () =>
      slices.map(({ row }) => ({
        sliceName: chartItemName(row, nameKey),
        sliceValue: row[valueKey] as number,
      })),
    [slices, nameKey, valueKey],
  );
  // 범례 content 는 묶음·팔레트가 같으면 같은 함수로 유지한다 — 렌더마다 새 함수면 recharts 범례가 매번 다시 그려진다.
  // 훅은 아래 조기 반환보다 앞에 둔다.
  const legendContent = useMemo(
    () => (legend ? () => <PieLegendList items={legend} palette={palette} /> : undefined),
    [legend, palette],
  );
  const chartLabel = isDonut ? '도넛' : '파이';
  // 차트 위 안내 줄 목록 — 보일 줄만 담아, 그리는 줄과 아래 여백 계산이 늘 같은 목록을 쓰게 한다(WD-835).
  // warn 은 경고 아이콘을 붙일지(뺀 행이 있다는 안내), 순서는 화면에 보이는 순서다.
  const notices: { testId: string; warn: boolean; text: string }[] = [];
  if (negativeCount > 0) {
    // WD-303: 음수 행을 뺐다는 안내 — 빼고 말하지 않으면 비율·합계를 잘못 읽는다.
    notices.push({
      testId: 'pie-negative-notice',
      warn: true,
      text: `음수 값 ${negativeCount.toLocaleString('ko-KR')}개는 ${chartLabel} 차트에 표시되지 않습니다. 음수까지 보려면 막대 차트를 쓰세요.`,
    });
  }
  if (missingCount > 0) {
    // WD-835: 결측 행을 뺐다는 안내 — 0 으로 싣지 않고 뺐으니 뺀 개수를 말해야 합계를 잘못 읽지 않는다.
    notices.push({
      testId: 'pie-missing-notice',
      warn: true,
      text: `값이 없거나 숫자가 아닌 항목 ${missingCount.toLocaleString('ko-KR')}개는 ${chartLabel} 차트에 표시되지 않습니다.`,
    });
  }
  if (showManyNotice) {
    notices.push({
      testId: 'pie-many-categories-notice',
      warn: false,
      // WD-838: 도넛에서도 「파이 차트」라 말하던 문구를 차트 종류에 맞춘다.
      text: `항목이 ${categoryCount.toLocaleString('ko-KR')}개라 ${chartLabel} 차트로 읽기 어렵습니다 — 막대 차트를 권장합니다.`,
    });
  }

  const legendItemCount = legend ? legend.length : categoryCount;
  const legendRows = Math.ceil(legendItemCount / itemsPerRow);
  // 측정 높이(numericHeight)는 안내 줄을 뺀 그림 영역 높이 — 범례 상한은 그림 영역 높이(실제 컨테이너) 기준이다(WD-832).
  // 범례 높이를 상한으로 자른다 — 나머지는 범례 안에서 스크롤해 보므로, 파이 자리는 늘 남는다(WD-307).
  const legendMaxHeight = Math.floor(numericHeight * LEGEND_MAX_HEIGHT_RATIO);
  const legendHeight = Math.min(8 + legendRows * LEGEND_ROW_HEIGHT, legendMaxHeight);
  // 위아래 여백을 뺀, 파이와 범례가 나눠 쓰는 높이
  const plotHeight = Math.max(0, numericHeight - PLOT_MARGIN_Y * 2);
  // 그림 칸이 너무 낮아 범례를 두면 파이가 알아볼 수 없게 작아질 때는 범례를 숨긴다(WD-2042) — 조각 이름은 툴팁·「표로 보기」로 본다.
  const legendVisible = showLegend && (plotHeight - legendHeight) / 2 >= MIN_RADIUS_WITH_LEGEND;
  const legendReservedHeight = legendVisible ? legendHeight : 0;

  // 라벨을 그릴 때는 조각 바깥으로 텍스트가 삐져나오므로 여백을 더 크게 잡는다.
  const labelMargin = showSliceLabels ? 40 : 16;

  // 최종 outerRadius: 세로는 범례 예약 공간 + 라벨 여백을, 가로는 좌우 여백을 뺀 값 중 작은 쪽을 쓴다.
  // 작은 위젯에서도 파이가 사라지지 않게 최소 반지름을 두되, 범례와 여백을 뺀 남은 높이는 넘지 않는다 —
  // 넘으면 파이 위아래가 그림 칸에서 잘리고 범례와 겹친다(WD-2042).
  const outerRadius = Math.min(
    (plotHeight - legendReservedHeight) / 2,
    Math.max(
      MIN_OUTER_RADIUS,
      Math.min(
        (numericHeight - legendReservedHeight) / 2 - labelMargin,
        numericWidth / 2 - 24,
        120,
      ),
    ),
  );
  // 도넛 구멍은 고리가 남게 바깥 반지름을 따라 줄인다 — 60 으로 고정하면 안내가 감겨 그림이 낮아질 때 바깥이 더 작아져
  // recharts 가 조각을 하나도 그리지 않는다(WD-2042).
  const innerRadius = isDonut ? Math.min(60, outerRadius * 0.6) : 0;

  // WD-838: 그릴 행도 뺀 음수도 없이 숫자 아닌 값만 있으면 값 컬럼 전체가 문자다 — 컬럼을 다시 고르라고 안내한다.
  // 의도적으로 퍼널·게이지와 다르다: 파이는 섞인 숫자 아닌 행을 빼고 그리므로(WD-835) 컬럼 전체가 숫자 아닐 때만 컬럼 안내를 낸다.
  // null 만 있는 컬럼은 nonNumericCount 가 0 이라 빈 안내가 나온다. 훅을 모두 호출한 뒤에 반환해 훅 규칙을 지킨다.
  if (emptyReason === 'nonNumeric') {
    return <NonNumericValueNotice height={height} />;
  }
  return (
    // 세로 flex 루트(WD-832) — 안내 줄은 흐름 안 행이고 그림 영역이 남은 높이를 차지한다. 표 모드에서 그림이 숨겨지면 안내 높이만 남는다.
    <div ref={readLabelFont} className="flex w-full flex-col" style={{ height: height ?? '100%' }}>
      {notices.length > 0 && (
        // 안내 줄은 흐름 안 행(WD-832) — 줄 사이·그림 위 간격은 mb-2 로 두고, 그림 영역(flex-1)이 남은 높이를 차지한다.
        // 좁은 위젯에서는 줄바꿈해 끝까지 읽게 한다(WD-2042) — 흐름 안 행이라 감겨도 파이를 덮지 않는다.
        // 작은 위젯에서 감긴 안내가 그림 높이를 0 으로 만들지 않게 차트의 절반을 상한으로 두고 넘치면 칸 안에서 스크롤한다(WD-2042).
        // 휠·스크롤막대를 쓰려면 포인터를 받아야 해서 pointer-events-none 을 두지 않는다.
        // 계속 보이는 정적 안내라 role=alert 를 붙이지 않는다(ChartRenderer 의 컬럼 안내와 같은 판단).
        // 키보드 접근: 스크롤 칸은 Safari 등에서 자동으로 초점을 받지 않아 tabIndex=0 으로 Tab 에 닿게 하고 role="group"+이름을 둔다
        // (ChartAccessibleFigure 의 표 영역과 같은 관례). 표 모드에서는 이 칸이 초점을 받아 바깥 래퍼를 스크롤한다.
        // 링을 안쪽(ring-inset)에 그려 표 모드 래퍼의 overflow 에 잘리지 않게 한다.
        <div
          tabIndex={0}
          role="group"
          aria-label="차트 안내"
          className={`max-h-1/2 shrink-0 overflow-y-auto text-xs text-muted-foreground ${FOCUS_RING_INSET}`}
          data-testid="pie-notices"
        >
          {notices.map(({ testId, warn, text }) => (
            <p key={testId} className="mb-2 flex items-start gap-1" data-testid={testId}>
              {/* mt-px — 감긴 문단에서도 아이콘(14px)을 첫 줄(16px) 가운데에 맞춘다 */}
              {warn && <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0 text-warning" aria-hidden="true" />}
              <span className="min-w-0 wrap-break-word">{text}</span>
            </p>
          ))}
        </div>
      )}
      {nothingToDraw ? (
        // 안내 줄 아래 남은 높이 안에서 가운데에 둔다(흐름 배치라 여백 계산이 필요 없다).
        <p
          data-testid="pie-empty-notice"
          className="flex min-h-0 flex-1 items-center justify-center text-sm text-muted-foreground"
        >
          {/* WD-843: 합이 넘친 경우는 「값이 없다」가 아니라 「너무 크다」로 알린다 */}
          {emptyReason === 'overflow'
            ? `값의 합이 너무 커서 ${chartLabel} 차트로 그릴 수 없습니다.`
            : `${chartLabel} 차트로 그릴 값이 없습니다.`}
        </p>
      ) : (
        <>
          {/* WD-826: 그림만 보조기술에서 숨긴다 — 위 안내문은 화면에 보이는 정보라 밖에 두어 스크린리더가 읽는다.
              PieChart 의 HIDDEN_CHART_ROOT_PROPS 는 svg 의 tabindex·role=application 을, Pie 의 rootTabIndex=-1 은
              조각 묶음 <g> 의 tabindex=0 을 없애 숨긴 영역 안 Tab 정지점이 생기지 않게 한다(마우스 툴팁은 그대로). */}
          {/* 남은 높이를 차지하는 칸 — 표 모드에서 안쪽 그림이 hidden 이면 칸이 비어 접힌다(루트 높이는 figure 가 푼다) */}
          <div className="min-h-0 flex-1">
              <ChartDrawingArea>
              <ResponsiveContainer
                width="100%"
                height="100%"
                initialDimension={{ width: numericWidth, height: numericHeight }}
                onResize={(width, resizedHeight) => setMeasured({ width, height: resizedHeight })}
              >
                <PieChart {...HIDDEN_CHART_ROOT_PROPS} margin={{ top: PLOT_MARGIN_Y, right: 16, left: 0, bottom: PLOT_MARGIN_Y }}>
                  <Pie
                    // WD-826: recharts Pie 는 조각 묶음 <g> 에 rootTabIndex(기본 0)를 붙여 숨긴 그림 안 Tab 정지점이 된다 — -1 로 끈다
                    rootTabIndex={-1}
                    data={pieRows}
                    dataKey="sliceValue"
                    nameKey="sliceName"
                    cx="50%"
                    cy="50%"
                    innerRadius={innerRadius}
                    outerRadius={outerRadius}
                    // 조각 사이 여백은 (항목 수-1)×각도만큼 360° 에서 빠진다 — 항목이 많으면 합이 360° 를 넘어 조각이 음수 각도로 겹쳐
                    // 그려지므로 많은 항목에서는 여백을 없앤다(WD-307).
                    paddingAngle={categoryCount > PADDING_MAX_CATEGORIES ? 0 : 2}
                    // 수백 개 조각의 진입 애니메이션은 대시보드를 무겁게 만든다 — 많은 항목이면 끈다(WD-307).
                    isAnimationActive={!showManyNotice}
                    // 조각이 1° 도 안 되면 기본 흰 테두리(1px)가 조각을 덮어 파이가 속 빈 고리처럼 보인다 — 많은 항목이면 테두리를 없앤다(WD-307).
                    stroke={showManyNotice ? 'none' : undefined}
                    // WD-1945: 라벨은 recharts 가 그 조각에 준 이름·비율만 쓴다 — 데이터가 바뀐 첫 렌더에는 옛 조각으로 불려, 밖의 행·합계를 쓰면 없는 행을 읽거나 비율이 어긋난다.
                    label={
                      showSliceLabels
                        ? // WD-2075: 좁은 위젯에서 그림 밖으로 잘리지 않게 라벨 기준점(x·textAnchor)에서 남은 폭에 맞춰 이름을 말줄임한다.
                          ({ name, percent, x, textAnchor }: { name?: string; percent?: number; x?: number; textAnchor?: string }) =>
                            (percent ?? 0) > 0.05
                              ? fitPieLabel(
                                  String(name),
                                  `${((percent ?? 0) * 100).toFixed(0)}%`,
                                  pieLabelRoom({ x: Number(x), textAnchor }, numericWidth),
                                  measureLabel,
                                )
                              : ''
                        : false
                    }
                    labelLine={false}
                  >
                    {cells}
                  </Pie>
                  <Tooltip
                    contentStyle={TOOLTIP_CONTENT_STYLE}
                    itemStyle={TOOLTIP_ITEM_STYLE}
                    formatter={(value, name) => [value, name]}
                  />
                  {legendVisible && (
                    <Legend
                      // WD-852: 묶은 경우 범례를 직접 그린다 — 큰 순 50개 + 「기타 (n개)」 + 「외 k개」. 모양은 recharts 기본 범례와 같게 둔다.
                      content={legendContent}
                      // 범례는 상한 높이 안에서 스크롤된다 — 카드 밖·제목 위로 넘치지 않게(WD-307).
                      wrapperStyle={{ fontSize: 12, maxHeight: legendMaxHeight, overflowY: 'auto' }}
                    />
                  )}
                </PieChart>
              </ResponsiveContainer>
              </ChartDrawingArea>
          </div>
        </>
      )}
    </div>
  );
}
