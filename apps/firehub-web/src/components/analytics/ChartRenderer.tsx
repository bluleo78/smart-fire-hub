import { AlertTriangle } from 'lucide-react';
import { memo, useMemo } from 'react';

import { useE2ERenderCount } from '../../lib/e2e-render-count';
import type { AnalyticsQueryResult, ChartConfig, ChartType } from '../../types/analytics';
import { AreaChartView } from './AreaChartView';
import { BarChartView } from './BarChartView';
import { buildChartAccessibleName, buildChartDataTable, chartSupportsValueTable } from './chart-a11y';
import { hasNoValueToDraw, sortRowsByDate } from './chart-derived-data';
import { findMissingChartColumns, isKnownChartType, normalizeYAxis, resolveChartAxes } from './chart-missing-columns';
import { findMissingChartAxesMessage } from './chart-required-axes';
import { ChartAccessibleFigure } from './ChartAccessibleFigure';
import { LineChartView } from './LineChartView';
import { MapChartView } from './MapChartView';
import { HeatmapChartView } from './nivo/HeatmapChartView';
import { isScatterXNotNumeric } from './numeric-columns';
import { PieChartView } from './PieChartView';
import { BoxPlotChartView } from './recharts/BoxPlotChartView';
import { CandlestickChartView } from './recharts/CandlestickChartView';
import { EmptyValueNotice } from './recharts/EmptyValueNotice';
import { FunnelChartView } from './recharts/FunnelChartView';
import { GaugeChartView } from './recharts/GaugeChartView';
import { HistogramChartView } from './recharts/HistogramChartView';
import { RadarChartView } from './recharts/RadarChartView';
import { TreemapChartView } from './recharts/TreemapChartView';
import { WaterfallChartView } from './recharts/WaterfallChartView';
import { ScatterChartView } from './ScatterChartView';
import { TableView } from './TableView';

export interface ChartRendererProps {
  chartType: ChartType;
  config: ChartConfig;
  data: Record<string, unknown>[];
  columns: string[];
  /** 브라우저 double 로 깎이는 칸의 서버 원문(WD-1943·WD-1972) — 표 차트(TABLE)와 그림 차트의 값 표가 쓴다. 그림의 값은 data 의 숫자를 그대로 쓰고, 히트맵만 행·열 이름을 원문으로 가른다(WD-2022). */
  exactValues?: AnalyticsQueryResult['exactValues'];
  width?: number;
  height?: number;
  /** When true, stretches to fill parent container height instead of using fixed pixels */
  fillParent?: boolean;
  /** 'table' 이면 그림 대신 값 표를 화면에 보인다(WD-832) — 기본 'chart'. 문자열 원시값이라 MemoChartRenderer 비교에 안전하다. */
  view?: 'chart' | 'table';
  /**
   * 컬럼 누락 안내의 해결 문구(WD-88). 제목과 없는 컬럼 목록은 어디서나 같고, 해결 방법만 문맥에 따라 다르다.
   * 대시보드 위젯·차트 편집은 기본값(사람이 승인한 문구)을 쓰고, 저장된 쿼리·차트 편집이 없는 AI 챗은 자기 문구를 넘긴다.
   */
  missingColumnsHint?: string;
  /**
   * 비어 있는 xAxis/yAxis 를 결과 컬럼으로 자동 추론할지(기본 true, WD-505).
   * AI 챗 인라인 차트는 LLM 이 yAxis 를 빠뜨리므로 추론이 필요하다(WD-88/WD-104). 차트 빌더 미리보기는 사용자가
   * 일부러 Y 를 비운 것이라 추론하면 문자 컬럼을 값으로 읽어 NaN 이 그려진다 — false 를 넘겨 「축을 선택하세요」 안내를 보인다.
   */
  inferAxes?: boolean;
  /**
   * 차트 제목(WD-826) — 있으면 접근 이름이 「제목」 타입 이 되고, 없으면 축 정보로 자동 생성한다.
   */
  title?: string;
}

/** 위젯·차트 편집 미리보기의 기본 해결 문구(WD-88 A안, 사람 승인 문구 — 바꾸지 않는다) */
const DEFAULT_MISSING_COLUMNS_HINT = '원본 쿼리의 컬럼 이름이 바뀌었을 수 있습니다. 차트 편집에서 축을 다시 고르세요.';

/** 문장 하나짜리 안내(축 미설정·데이터 없음·미지원 타입)의 기존 muted 가운데 정렬 형식 */
const MESSAGE_CLASS = 'flex items-center justify-center text-muted-foreground text-sm';

/**
 * 차트 대신 보여 주는 안내의 자리 — 차트와 같은 자리·높이를 차지하게 한다.
 * fillParent 면 부모 높이를 채우고(h-full), 아니면 차트와 같은 고정 높이를 쓴다. 안내 분기들이 이 규칙 하나를 쓴다.
 * 기본 모양은 문장 하나짜리 안내(MESSAGE_CLASS)이고, 누락 컬럼 안내처럼 구조가 다른 안내는 className 으로 바꾼다.
 */
function ChartMessage({
  height,
  fillParent,
  className = MESSAGE_CLASS,
  children,
  'data-testid': testId,
}: {
  height: number;
  fillParent?: boolean;
  className?: string;
  children: React.ReactNode;
  'data-testid'?: string;
}) {
  return (
    <div
      data-testid={testId}
      className={`${className} ${fillParent ? 'h-full' : ''}`}
      style={fillParent ? undefined : { height }}
    >
      {children}
    </div>
  );
}

/**
 * 차트 컬럼 누락 안내(WD-88) — 설정 컬럼이 쿼리 결과에 없을 때 차트 자리 가운데에 표시한다.
 * 「데이터가 없습니다」 빈 상태와 같은 자리(ChartMessage)를 쓰고, 구조는 디자인 시스템 06 EmptyState(아이콘 + 제목 + 설명)를
 * 따른다. 공용 EmptyState 컴포넌트는 없고 ChartConfigWithheldNotice 는 자물쇠·고정 문구 전용이라 재사용하지 않았다.
 * 경고 아이콘은 warning 토큰을 쓴다. 계속 보이는 정적 안내라 role=alert 를 붙이지 않는다(ChartConfigWithheldNotice 와 같은 판단).
 * 작은 대시보드 위젯(최소 높이 2칸)에서 내용이 넘칠 수 있어 overflow-auto 로 잘림 대신 스크롤을 허용한다.
 */
function MissingColumnsNotice({
  missingColumns,
  hint,
  height,
  fillParent,
}: {
  missingColumns: string[];
  hint: string;
  height: number;
  fillParent?: boolean;
}) {
  return (
    <ChartMessage data-testid="chart-missing-columns" height={height} fillParent={fillParent} className="flex overflow-auto px-4">
      {/* justify-center 대신 m-auto 로 가운데 정렬한다 — 내용이 칸보다 높으면 justify-center 는 위쪽(아이콘·제목)을
          스크롤로 닿을 수 없는 영역으로 밀어내지만, auto 여백은 넘칠 때 0 이 되어 위에서부터 스크롤된다. */}
      <div className="m-auto flex flex-col items-center gap-2 py-2 text-center">
        <AlertTriangle className="h-5 w-5 shrink-0 text-warning" aria-hidden="true" />
        <p className="text-sm font-medium break-keep">차트에 쓰는 컬럼이 쿼리 결과에 없습니다</p>
        <p className="flex flex-wrap items-center justify-center gap-1 text-xs text-muted-foreground">
          <span>없는 컬럼:</span>
          {missingColumns.map((col) => (
            <code key={col} className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground break-all">
              {col}
            </code>
          ))}
        </p>
        <p className="text-xs text-muted-foreground break-keep">{hint}</p>
      </div>
    </ChartMessage>
  );
}

export function ChartRenderer({
  chartType,
  config: rawConfig,
  data,
  columns,
  exactValues,
  height = 300,
  fillParent,
  missingColumnsHint = DEFAULT_MISSING_COLUMNS_HINT,
  inferAxes = true,
  title,
  view = 'chart',
}: ChartRendererProps) {
  // E2E 전용(WD-1396): 위젯 이름별 차트 본문 커밋 횟수 — 끌기·크기 조절 뒤 불필요한 재렌더 회귀를 잡는다. 운영 빌드에서는 빈 함수.
  useE2ERenderCount('__chartRenders', title ?? '(제목 없음)');

  // WD-88: 원본 쿼리의 컬럼 이름이 바뀌면 저장된 축 설정이 없는 컬럼을 가리켜, 차트가 빈 격자·범례만 그린 채
  // 아무 안내도 하지 않았다. 설정 컬럼이 하나라도 결과에 없으면 틀린 그림 대신 원인과 해결 방법을 보여 준다.
  // 자동 추론한 값은 columns 에서 온 것이라 검사 대상이 아니므로 원본(rawConfig)으로 판단한다.
  // 뷰는 row 키로 값을 읽으므로 row 키도 "결과에 있는 컬럼"으로 인정한다(data 전달).
  // 훅은 조기 반환보다 앞에 있어야 하므로 여기서 계산하고, 입력이 같으면 다시 계산하지 않게 메모한다.
  const missingColumns = useMemo(
    () => findMissingChartColumns(chartType, rawConfig, columns, data),
    [chartType, rawConfig, columns, data],
  );

  // Auto-infer xAxis/yAxis from columns when not provided.
  // yAxis 가 아예 없는 설정(AI 챗에서 LLM 이 빠뜨린 경우 등)에서 .length 로 TypeError 가 나지 않게 빈 배열로 정규화한다(WD-88).
  // 추론 규칙은 resolveChartAxes 하나로 AI 챗 rows 정규화(WD-104)와 공유한다.
  // WD-505: inferAxes=false(차트 빌더 미리보기)면 추론하지 않고 사용자가 고른 축만 쓴다.
  // WD-826: 아래 접근 이름·값 표 메모의 키로 쓰므로 입력이 같으면 같은 객체를 돌려주게 메모한다
  // (resolveChartAxes/normalizeYAxis 는 항상 새 객체를 만들어, 메모하지 않으면 매 렌더 표를 다시 만든다).
  const config = useMemo(
    () => (inferAxes ? resolveChartAxes(rawConfig, columns) : normalizeYAxis(rawConfig)),
    [inferAxes, rawConfig, columns],
  );

  // WD-2032: 선·영역은 X축이 날짜면 이른 날짜부터 그린다 — 그림·값 표·스크린 리더 표가 같은 순서를 쓰게 여기서 한 번 옮긴다.
  // exactValues 는 행 순번이 키라 함께 옮긴다. 추론한 축(config.xAxis) 기준이며, 다른 타입은 받은 순서 그대로다.
  const plotted = useMemo(
    () =>
      chartType === 'LINE' || chartType === 'AREA'
        ? sortRowsByDate(data, config.xAxis, exactValues)
        : { rows: data, exactValues },
    [chartType, data, config.xAxis, exactValues],
  );

  // WD-826: figure 의 접근 이름·값 대체 표. 대시보드·AI 챗은 memo 하지 않은 ChartRenderer 를 쓰므로 렌더마다
  // 다시 만들지 않게 메모한다 — 훅이라 조기 반환보다 앞에 둔다. figure 로 감싸지 않는 경우(TABLE·MAP·컬럼 누락·
  // 빈 데이터)에는 계산하지 않는다(null). 축 미설정 안내 등 그 밖의 조기 반환에서는 계산해도 쓰이지 않을 뿐이다.
  // WD-831: 모르는 타입(LLM 이 만든 값 등)은 switch default 의 안내로 가므로 figure 를 만들지 않는다.
  const needsFigure =
    isKnownChartType(chartType) &&
    chartSupportsValueTable(chartType) &&
    missingColumns.length === 0 &&
    data.length > 0;
  const accessible = useMemo(() => {
    if (!needsFigure) return null;
    const name = buildChartAccessibleName(chartType, config, title);
    return { name, table: buildChartDataTable(chartType, config, columns, plotted.rows, name, plotted.exactValues) };
  }, [needsFigure, chartType, config, columns, plotted, title]);

  // 모르는 차트 타입은 축 안내·0행 안내보다 먼저 막는다 — 고칠 축이 없는 문제이므로(WD-831)
  if (!isKnownChartType(chartType)) {
    return (
      <ChartMessage height={height} fillParent={fillParent}>
        지원하지 않는 차트 타입입니다.
      </ChartMessage>
    );
  }

  // 0행 결과에서도 이름이 틀렸으면 컬럼 안내가 「데이터가 없습니다」보다 우선한다(축을 고쳐야 데이터가 보이므로).
  if (missingColumns.length > 0) {
    return (
      <MissingColumnsNotice missingColumns={missingColumns} hint={missingColumnsHint} height={height} fillParent={fillParent} />
    );
  }

  // WD-505: 추론하지 않을 때는 타입별 필수 축 규칙(저장 검증과 같은 규칙·문구)으로 빠진 축을 안내한다.
  // 컬럼 누락 안내 다음, 「데이터가 없습니다」 앞 — 축을 골라야 차트가 그려지므로.
  // 단, 산점도의 X 가 숫자로 읽히지 않으면 Y 를 골라도 그릴 수 없으므로 뷰의 「X축은 숫자 컬럼이어야 합니다」(WD-308)가
  // 진짜 원인이다 — 축 안내를 건너뛰고 뷰에 맡긴다(뷰는 Y 가 비어도 X 검사를 먼저 한다).
  // 이 검사는 추론하지 않을 때(빌더)만 필요하다 — 대시보드·AI 챗에서 행을 훑지 않게 !inferAxes 를 먼저 본다.
  const scatterXNotNumeric = !inferAxes && chartType === 'SCATTER' && isScatterXNotNumeric(config.xAxis, data);
  if (!inferAxes && !scatterXNotNumeric) {
    const axesMessage = findMissingChartAxesMessage(chartType, config);
    if (axesMessage) {
      return (
        <ChartMessage data-testid="chart-axis-required" height={height} fillParent={fillParent}>
          {axesMessage}
        </ChartMessage>
      );
    }
  }

  // 기존 공통 축 검사는 추론하는 경우에만 — 추론하지 않으면 위 타입별 규칙이 대신한다
  // (게이지는 xAxis 가, 히스토그램·박스플롯·캔들스틱은 yAxis 가 필요 없어 공통 검사로는 오탐한다).
  if (inferAxes && chartType !== 'MAP' && chartType !== 'TABLE' && (!config.xAxis || config.yAxis.length === 0)) {
    return (
      <ChartMessage height={height} fillParent={fillParent}>
        {chartType === 'PIE' || chartType === 'DONUT'
          ? '데이터 필드를 설정하세요.'
          : 'X축과 Y축을 설정하세요.'}
      </ChartMessage>
    );
  }

  if (data.length === 0) {
    return (
      <ChartMessage height={height} fillParent={fillParent}>
        데이터가 없습니다.
      </ChartMessage>
    );
  }

  // WD-1944: 값 컬럼이 모두 비면 게이지·트리맵·퍼널·워터폴은 0 을 잰 것처럼 그려지므로 그림(과 값 표) 대신 안내를 보인다.
  // 히트맵은 빈 칸만, 캔들스틱은 빈 자리만 남으므로 같은 안내를 보인다(WD-2021). 캔들스틱에 일부 값이 있으면 뷰가 값 표와 함께 안내한다.
  // 위 축 안내·0행 갈래가 먼저 걸러야 하므로(yAxis 가 빈 설정) 반드시 그 뒤에 둔다.
  if (hasNoValueToDraw(chartType, config, data)) {
    return <EmptyValueNotice chartType={chartType} height={fillParent ? undefined : height} />;
  }

  let chart: React.ReactNode;

  switch (chartType) {
    case 'BAR':
      chart = <BarChartView config={config} data={data} height={fillParent ? undefined : height} />;
      break;
    case 'LINE':
      chart = <LineChartView config={config} data={plotted.rows} height={fillParent ? undefined : height} />;
      break;
    case 'AREA':
      chart = <AreaChartView config={config} data={plotted.rows} height={fillParent ? undefined : height} />;
      break;
    case 'PIE':
    case 'DONUT':
      chart = <PieChartView chartType={chartType} config={config} data={data} height={fillParent ? undefined : height} />;
      break;
    case 'SCATTER':
      chart = <ScatterChartView config={config} data={data} height={fillParent ? undefined : height} />;
      break;
    case 'TABLE':
      chart = <TableView columns={columns} data={data} exactValues={exactValues} height={fillParent ? undefined : height} />;
      break;
    case 'MAP':
      chart = <MapChartView config={config} data={data} height={fillParent ? undefined : height} />;
      break;
    case 'HISTOGRAM':
      chart = <HistogramChartView data={data} config={config} height={fillParent ? undefined : height} />;
      break;
    case 'BOXPLOT':
      chart = <BoxPlotChartView data={data} config={config} height={fillParent ? undefined : height} />;
      break;
    case 'HEATMAP':
      chart = <HeatmapChartView data={data} config={config} exactValues={exactValues} height={fillParent ? undefined : height} />;
      break;
    case 'TREEMAP':
      chart = <TreemapChartView data={data} config={config} height={fillParent ? undefined : height} />;
      break;
    case 'FUNNEL':
      chart = <FunnelChartView data={data} config={config} height={fillParent ? undefined : height} />;
      break;
    case 'RADAR':
      chart = <RadarChartView data={data} config={config} height={fillParent ? undefined : height} />;
      break;
    case 'WATERFALL':
      chart = <WaterfallChartView data={data} config={config} height={fillParent ? undefined : height} />;
      break;
    case 'GAUGE':
      chart = <GaugeChartView data={data} config={config} height={fillParent ? undefined : height} />;
      break;
    case 'CANDLESTICK':
      chart = <CandlestickChartView data={data} config={config} height={fillParent ? undefined : height} />;
      break;
    default: {
      // 모르는 타입은 위 isKnownChartType 조기 반환이 이미 막는다 — 여기는 ChartType 에 새 타입을 더하고
      // case 를 빠뜨렸을 때 타입 검사가 잡도록 never 검사를 둔다(WD-831). 런타임에 혹시 닿아도 타입 문자열을
      // 그림 자리에 그리지 않고 같은 안내를 보인다.
      const unhandled: never = chartType;
      void unhandled;
      return (
        <ChartMessage height={height} fillParent={fillParent}>
          지원하지 않는 차트 타입입니다.
        </ChartMessage>
      );
    }
  }

  // TABLE 은 자체가 표라 대체 표가 필요 없다 — 기존 방식 그대로 둔다.
  // MAP 도 figure 로 감싸지 않는다(WD-826): 지도에는 확대·축소 버튼, 키보드로 움직이는 canvas, 팝업 닫기 버튼 같은
  // 실제 조작 요소와 경고 안내(role=status)가 있어 숨길 수 없고, GeoJSON 원문 표로는 그 내용을 대신하지 못한다.
  // fillParent 면 MapView/TableView 가 CSS 로 크기를 얻도록 전체 높이 래퍼로 감싼다.
  if (chartType === 'TABLE' || chartType === 'MAP') {
    return fillParent ? <div className="h-full w-full">{chart}</div> : chart;
  }

  // WD-826: 그 외 차트는 접근 이름이 붙은 figure 로 감싸고 값 대체 표를 함께 준다(위에서 메모한 값).
  // 그림은 각 뷰가 ChartDrawingArea 로 그림 영역에만 aria-hidden 을 건다 — 뷰의 안내문은 스크린리더에 남긴다.
  // 뷰가 그림 대신 안내만 돌려주면 figure 는 이름·표를 내지 않는다(ChartAccessibleFigure). figure 가 fillParent 래퍼 역할도 겸한다.
  // 여기까지 오면 needsFigure(TABLE·MAP·모르는 타입·컬럼 누락·빈 데이터 아님)는 항상 참이라 accessible 에 값이 있다.
  return (
    <ChartAccessibleFigure
      name={accessible!.name}
      table={accessible!.table}
      fillParent={fillParent}
      view={view}
    >
      {chart}
    </ChartAccessibleFigure>
  );
}

/**
 * 같은 입력이면 다시 그리지 않는 차트 렌더러(WD-821) — 차트 빌더 미리보기 전용.
 * 「저장」 대화상자처럼 부모 상태만 바뀌어도 recharts 가 통째로 다시 계산돼, 저사양(CPU 4x)에서 대화상자를 여는 클릭이
 * 장기 작업(50ms 넘음)으로 이어졌다.
 * 다른 사용처(대시보드 카드·AI 챗 등) 영향을 확인하지 않아 차트 빌더 한정으로 둔다(대시보드 키보드 배치 경합은 WD-823 으로 고침).
 */
export const MemoChartRenderer = memo(ChartRenderer);
