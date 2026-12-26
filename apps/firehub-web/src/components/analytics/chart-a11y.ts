import type { AnalyticsQueryResult, ChartConfig, ChartType } from '../../types/analytics';
import { CHART_TYPE_LABELS, HEATMAP_AGGREGATION_LABELS } from '../../types/analytics';
import { findPresentBoxplotStats, findStatSourceKey, toBoxStats } from './boxplot-stats';
import {
  aggregateHeatmap,
  binHistogramValues,
  chartItemName,
  computeGaugeReading,
  formatChartCellValue,
  getHeatmapAggregation,
  getHistogramBinCount,
  getScatterGroupLabel,
  getScatterUsedY,
  groupScatterPoints,
  isHeatmapMappingInvalid,
  isScatterPoint,
  limitScatterGroups,
  losesDigitsInTable,
  readHistogramValues,
  splitPieData,
  splitScatterY,
  splitSeriesY,
  transformWaterfallData,
  truncateCell,
} from './chart-derived-data';
import { getChartUsedColumns, normalizeYAxis } from './chart-missing-columns';
import { toPlotNumber } from './numeric-columns';

/**
 * 스크린리더용 값 대체 표에 넣는 최대 행 수(WD-826).
 * 수천 행을 DOM 에 그대로 넣으면 렌더링이 무거워지고 읽기도 어려워 앞부분만 싣고 캡션으로 알린다.
 * 막대·워터폴 뷰가 「표로 보기」에서 잘림 안내를 이 캡션에 맡기므로(WD-1385) 두 막대 상한과 같아야 한다 —
 * chart-styles.test.ts 가 같은 값인지 고정한다.
 */
export const CHART_SR_TABLE_ROW_LIMIT = 100;

/** 게이지 범위가 잘못된 이유별 캡션 꼬리(WD-848) — 뷰의 안내와 같은 갈래로 나눈다 */
const GAUGE_INVALID_TAILS: Record<'non-finite' | 'not-increasing', string> = {
  'non-finite': '범위 계산 불가(숫자가 아님)',
  'not-increasing': '범위 잘못됨(최댓값 ≤ 최솟값)',
};

/**
 * 차트의 접근 가능한 이름을 만든다(WD-826).
 *
 * 제목이 있으면 `「제목」 타입`, 없으면 `타입: x별 y1, y2`, 축 정보도 없으면 타입 라벨만 돌려준다.
 * 스크린리더가 차트를 만났을 때 무엇을 보여 주는 차트인지 알 수 있게 figure 의 aria-label 로 쓴다.
 * 공백뿐인 제목은 없는 것으로 본다.
 */
export function buildChartAccessibleName(
  chartType: ChartType,
  config: ChartConfig,
  title?: string,
): string {
  const label = CHART_TYPE_LABELS[chartType];
  const trimmed = title?.trim();
  if (trimmed) return `「${trimmed}」 ${label}`;
  const yAxis = Array.isArray(config.yAxis) ? config.yAxis : [];
  if (config.xAxis && yAxis.length > 0) return `${label}: ${config.xAxis}별 ${yAxis.join(', ')}`;
  return label;
}

/** 값 대체 표의 데이터 — 캡션·머리글·행(모두 문자열) */
export interface ChartDataTable {
  caption: string;
  headers: string[];
  rows: string[][];
}

/**
 * 표 캡션 — 행이 제한을 넘어 잘렸으면 전체 행 수를 밝혀 정보가 빠졌음을 알린다.
 * tail(WD-838)은 파이가 뺀 행 수 같은 꼬리 문구 — 상한 문구와 한 괄호 안에 쉼표로 잇고, 없으면 캡션은 그대로다.
 */
function buildCaption(totalRows: number, accessibleName: string, tail = ''): string {
  const parts: string[] = [];
  if (totalRows > CHART_SR_TABLE_ROW_LIMIT) {
    parts.push(`전체 ${totalRows.toLocaleString('ko-KR')}행 중 처음 ${CHART_SR_TABLE_ROW_LIMIT}행`);
  }
  if (tail) parts.push(tail);
  return parts.length > 0 ? `${accessibleName} 데이터 (${parts.join(', ')})` : `${accessibleName} 데이터`;
}

/** 머리글과 (이미 문자열로 바꾼) 전체 행으로 표를 만든다 — 변환 표도 원본 표와 같은 행 수 제한·캡션 규칙을 쓴다 */
function toTable(headers: string[], allRows: string[][], accessibleName: string): ChartDataTable {
  return toLimitedTable(headers, allRows.length, allRows.slice(0, CHART_SR_TABLE_ROW_LIMIT), accessibleName);
}

/**
 * 이미 제한(CHART_SR_TABLE_ROW_LIMIT)까지만 문자열로 바꾼 행으로 표를 만든다 — 전체 행 수(totalRows)는 캡션에 쓴다.
 * 행이 많을 수 있는 표(원본 행·파이·산점도)는 버릴 행까지 문자열로 바꾸지 않게 이것을 쓴다(WD-831).
 */
function toLimitedTable(
  headers: string[],
  totalRows: number,
  rows: string[][],
  accessibleName: string,
  captionTail = '',
): ChartDataTable {
  return { caption: buildCaption(totalRows, accessibleName, captionTail), headers, rows };
}

/**
 * 숫자로 바꾼 값을 싣는 칸의 글자(WD-1972) — 행의 그 칸이 숫자로 실으면 자릿수를 잃는 글자면 원문, 아니면 fallback(계산에 쓴 숫자·이름).
 * 글자는 서버 원문을 덮은 칸(overlayExactValues)이거나 처음부터 글자로 온 칸(executor 의 NUMERIC, AI 챗 rows)이다.
 */
function exactText(row: Record<string, unknown> | undefined, key: string | undefined, fallback: unknown): string {
  const raw = row && key !== undefined ? row[key] : undefined;
  return typeof raw === 'string' && losesDigitsInTable(raw) ? raw : formatChartCellValue(fallback);
}

/**
 * 값 표 전용 행 목록 — 원문이 있는 행만 새 객체로 덮어, 받은 행(그림이 숫자로 그리는 data)은 바꾸지 않는다(WD-1972).
 * 배열·객체 칸의 원문은 덮기 전과 같은 길이에서 자른다 — 글자가 되면 formatChartCellValue 가 자르지 않는다.
 * 원문 글자는 숫자로 읽으면 깎인 값과 같으므로 그 밖의 계산(누적·비율·범위·점 판정)은 달라지지 않는다.
 */
function overlayExactValues(
  data: Record<string, unknown>[],
  exactValues: AnalyticsQueryResult['exactValues'],
): Record<string, unknown>[] {
  if (!exactValues) return data;
  return data.map((row, i) => {
    const exact = exactValues[i];
    if (!exact) return row;
    const overlaid = { ...row };
    for (const [column, text] of Object.entries(exact)) {
      overlaid[column] = typeof row[column] === 'object' ? truncateCell(text) : text;
    }
    return overlaid;
  });
}

/**
 * 원본 행이 아니라 변환한 값을 그리는 차트의 표 — 차트가 실제로 보여 주는 값을 전한다(WCAG 1.1.1 동등한 목적).
 * 변환은 뷰와 같은 함수(chart-derived-data·boxplot-stats)를 써서 표와 그림이 어긋나지 않게 한다.
 * 해당하지 않는 타입이면 null(원본 행 표를 쓴다).
 * data 는 원문을 덮은 행, rawData 는 덮기 전 행(그림이 계산에 쓰는 값)이다.
 */
function buildDerivedTable(
  chartType: ChartType,
  config: ChartConfig,
  data: Record<string, unknown>[],
  rawData: Record<string, unknown>[],
  accessibleName: string,
  exactValues?: AnalyticsQueryResult['exactValues'],
): ChartDataTable | null {
  const cell = formatChartCellValue;
  switch (chartType) {
    case 'HISTOGRAM': {
      // 히스토그램은 구간별 빈도를 그린다 — 구간 라벨(구간 시작값, 뷰의 X축 라벨과 같음)과 빈도
      const bins = binHistogramValues(readHistogramValues(data, config.xAxis), getHistogramBinCount(config));
      return toTable(['구간', '빈도'], bins.map((b) => [b.label, cell(b.count)]), accessibleName);
    }
    case 'WATERFALL': {
      // 폭포 차트는 단계별 증감을 누적 합계 위에 띄워 그린다 — 단계·증감·누적을 함께 준다
      const yKey = config.yAxis[0] ?? '';
      const { rows: steps, overflow } = transformWaterfallData(data, config.xAxis, yKey);
      // WD-844: 누적이 넘쳐 그릴 수 없으면 뷰와 같이 행 없이 이유만 캡션에 적는다
      // 뷰는 넘침 시 ChartDrawingArea 없이 안내만 렌더하므로 이 빈 표·캡션은 지금은 figure 에 나오지 않는다(WD-843 파이 넘침과 같음).
      // buildDerivedTable 이 Infinity/NaN 셀을 돌려주지 않고, 호출처가 렌더해도 일관되도록 갈래를 남겨 둔다
      if (overflow) return toLimitedTable([config.xAxis, yKey, '누적'], 0, [], accessibleName, '누적 합계가 너무 큼');
      return toLimitedTable(
        [config.xAxis, yKey, '누적'],
        steps.length,
        // 단계는 행과 순서·수가 같다 — 증감 칸은 그 행의 원문, 누적은 계산값(WD-1972)
        steps.slice(0, CHART_SR_TABLE_ROW_LIMIT).map((r, i) => [r.name, exactText(data[i], yKey, r.value), cell(r.cumulative)]),
        accessibleName,
      );
    }
    case 'GAUGE': {
      // 게이지는 첫 행 값 하나와 눈금 범위(min ~ max)만 보여 준다 — 그 세 값을 한 행으로 준다.
      // config.target 은 뷰가 그리지 않으므로 표에도 넣지 않는다.
      const { value, min, max, invalidRange } = computeGaugeReading(data, config);
      // 비유한 범위는 NaN·Infinity 글자를 표에 싣지 않고 - 로 둔다
      const rangeCell = (n: number) => (invalidRange === 'non-finite' ? '-' : cell(n));
      // 값은 첫 행의 원문(WD-1972), 범위는 계산값
      const gaugeRows = [[exactText(data[0], config.yAxis[0], value), rangeCell(min), rangeCell(max)]];
      const gaugeHeaders = [config.yAxis[0] ?? '값', '최솟값', '최댓값'];
      // 범위가 잘못되면(WD-848) 뷰는 게이지 대신 안내를 보이므로, 값 행은 그대로 두고 캡션 꼬리에 이유를 싣는다
      return toLimitedTable(gaugeHeaders, 1, gaugeRows, accessibleName, invalidRange ? GAUGE_INVALID_TAILS[invalidRange] : '');
    }
    case 'HEATMAP': {
      // 히트맵은 행·열이 같은 데이터를 합친 칸을 그린다 — 칸 하나를 한 행으로 준다(WD-2022)
      // 매핑이 틀리면 뷰가 안내만 내므로 변환하지 않는다
      if (isHeatmapMappingInvalid(config)) return null;
      const rowKey = config.xAxis;
      const colKey = config.yAxis[0];
      const valueKey = config.valueColumn as string;
      const aggregation = getHeatmapAggregation(config);
      // 계산은 그림과 같게 덮기 전 값으로 하고, 행·열은 그림과 같게 원문으로 가른다
      const grid = aggregateHeatmap(rawData, config, exactValues);
      const headers = [rowKey, colKey, aggregation === 'count' ? `${valueKey} (개수)` : valueKey];
      if (grid.overflow) return toLimitedTable(headers, 0, [], accessibleName, '값 합계가 너무 큼');
      const rows = grid.cells.slice(0, CHART_SR_TABLE_ROW_LIMIT).map((c) => {
        // 이름은 그림의 눈금과 같은 글자, 합치지 않은 값은 그 행의 원문(WD-1972), 합친 값·개수는 그림과 같은 계산값. 값이 모두 빈 칸은 빈 글자
        // 합친 값은 이미 다듬은 값이라 다시 다듬지 않는다 — 큰 소수의 끝자리가 그림과 달라진다
        let value = c.value === null ? '' : String(c.value);
        if (aggregation !== 'count' && c.count === 1) value = cell(data[c.sourceIndex][valueKey]);
        return [grid.names.get(c.rowId) ?? '', grid.names.get(c.colId) ?? '', value];
      });
      let captionTail = '';
      if (aggregation === 'count') captionTail = '칸마다 데이터 개수';
      else if (grid.overlapCount > 0) {
        captionTail = `겹친 칸 ${grid.overlapCount.toLocaleString('ko-KR')}개는 ${HEATMAP_AGGREGATION_LABELS[aggregation]}`;
      }
      return toLimitedTable(headers, grid.cells.length, rows, accessibleName, captionTail);
    }
    case 'BOXPLOT': {
      // 박스 플롯은 X 카테고리별 통계(min·q1·median·q3·max)를 그린다 — 결과에 있는 통계 항목을 뷰가 읽는 값으로 준다
      const statLabels = data.length > 0 ? findPresentBoxplotStats(Object.keys(data[0])) : [];
      const stats = toBoxStats(data, config.xAxis);
      return toLimitedTable(
        [config.xAxis, ...statLabels],
        stats.length,
        // 통계 칸은 뷰가 읽은 컬럼(별칭 포함)의 원문을 싣는다(WD-1972)
        stats.slice(0, CHART_SR_TABLE_ROW_LIMIT).map((s, i) => [
          s.category,
          ...statLabels.map((label) => exactText(data[i], findStatSourceKey(data[i], label), s[label])),
        ]),
        accessibleName,
      );
    }
    case 'PIE':
    case 'DONUT': {
      // 파이는 음수·결측을 빼고(splitPieData, 뷰와 같은 함수) 남은 값의 비율로 조각 크기를 정한다 — 값과 비율을 함께 준다(WD-831)
      const yKey = config.yAxis[0] ?? '';
      const { pieData, sourceRows, negativeCount, missingCount, total, emptyReason } = splitPieData(data, yKey);
      const tableHeaders = [config.xAxis, yKey, '비율'];
      // WD-841: 그릴 것이 없는 이유는 뷰와 같은 emptyReason 으로 한 번만 가른다 — 값 컬럼 전체가 숫자 아님이면 뺀 행 수 없이 그 이유만 적는다
      if (emptyReason === 'nonNumeric') return toLimitedTable(tableHeaders, 0, [], accessibleName, '숫자 값 컬럼 아님');
      // 뺀 행 수를 캡션 꼬리에 적는다(WD-838) — 항목마다 「제외」를 붙여 쉼표로 이어도 어느 행이 빠졌는지 읽힌다. 0 인 항목은 생략, 둘 다 0 이면 꼬리 없음
      // 문구는 화면 안내(「값이 없거나 숫자가 아닌 항목」)와 같은 뜻이 되게 맞춘다
      const omitted: string[] = [];
      if (negativeCount > 0) omitted.push(`음수 ${negativeCount.toLocaleString('ko-KR')}행 제외`);
      if (missingCount > 0) omitted.push(`값 없음·숫자 아님 ${missingCount.toLocaleString('ko-KR')}행 제외`);
      // 그릴 것이 없으면(합계 0 이하 'nothing', 합이 무한대로 넘침 'overflow' — WD-843) 화면은 안내만 보이고 조각이 없다
      // 표도 행을 싣지 않고 그 이유를 꼬리 맨 앞에 적는다
      if (emptyReason !== null) {
        const reason = emptyReason === 'overflow' ? '값 합계가 너무 큼' : '그릴 값 없음';
        return toLimitedTable(tableHeaders, 0, [], accessibleName, [reason, ...omitted].join(', '));
      }
      const captionTail = omitted.join(', ');
      // pieData 의 값은 splitPieData 가 이미 숫자로 바꿔 두었다(그림이 그리는 값 그대로)
      const valueOf = (r: Record<string, unknown>) => r[yKey] as number;
      return toLimitedTable(
        tableHeaders,
        pieData.length,
        // 표에 실을 행(CHART_SR_TABLE_ROW_LIMIT)만 문자열로 바꾼다 — 합계는 전체로 구한다
        pieData.slice(0, CHART_SR_TABLE_ROW_LIMIT).map((r, i) => [
          // 빈 이름은 빈 칸 대신 화면 범례와 같은 글자로 싣는다(WD-1945)
          // X 와 Y 가 같은 컬럼이면 이름도 숫자로 바뀌어 있어 원본 행의 원문을 먼저 본다(WD-1972)
          exactText(sourceRows[i], config.xAxis, chartItemName(r, config.xAxis)),
          // 값은 그 조각이 나온 행의 원문(WD-1972), 비율은 숫자로 계산한다
          exactText(sourceRows[i], yKey, valueOf(r)),
          `${((valueOf(r) / total) * 100).toFixed(1)}%`,
        ]),
        accessibleName,
        captionTail,
      );
    }
    case 'SCATTER': {
      // 산점도는 x 와 그려지는 Y 가 숫자인 점만 그린다 — 그리지 않은 행은 표에서도 빼고, Y 칸의 숫자 아닌 값은 빈 칸으로 둔다(WD-831)
      const xKey = config.xAxis;
      // 점이 하나도 안 나오는 Y 컬럼을 갈라, 머리글에서 빼고 캡션 꼬리에 이유를 적는다 —
      // 뷰(범례·안내 줄)와 같은 판정(splitScatterY)을 써야 표와 화면이 어긋나지 않는다(WD-1518)
      const xs = data.map((row) => toPlotNumber(row[xKey]));
      const { drawnY, blankY } = splitScatterY(data, getScatterUsedY(config), xs);
      // 머리글에서 점이 안 나오는 Y 를 뺀다 — 화면 범례가 drawnY 만 싣는 것과 같은 규칙(WD-1518)
      const headers = getChartUsedColumns('SCATTER', config).filter((h) => !blankY.includes(h));
      // 칸·행 판정은 그려지는 Y(drawnSet)와 뷰와 같은 isScatterPoint 로 — 표와 화면이 같은 점을 같은 행으로 여긴다(WD-831·WD-1518)
      const drawnSet = new Set(drawnY);
      // 칸 하나 — 그려지는 Y 는 숫자일 때만 값(그리지 않은 값은 빈 칸), 그룹 칸은 원래 그룹 이름(값이 없으면 'unknown' — 그림에서 「기타」로 묶인 그룹도 이름을 그대로 싣는다), 그 밖은 그대로
      const scatterCell = (row: Record<string, unknown>, h: string): string => {
        if (h !== xKey && drawnSet.has(h)) return toPlotNumber(row[h]) !== null ? cell(row[h]) : '';
        if (h !== xKey && h === config.groupBy) return getScatterGroupLabel(row[h]);
        return cell(row[h]);
      };
      const drawn = data.filter((row) => [...drawnSet].some((y) => isScatterPoint(row[xKey], row[y])));
      const rows = drawn.slice(0, CHART_SR_TABLE_ROW_LIMIT).map((row) => headers.map((h) => scatterCell(row, h)));
      // 뺀 Y 의 이유를 캡션 꼬리에 적는다 — 표를 읽는 사람도 화면 안내 줄과 같은 이유를 알게(WD-1518)
      // 그림에서 「기타」로 묶은 그룹 수도 밝힌다 — 표의 그룹 이름은 범례에 없을 수 있다(WD-2058)
      const otherCount = config.groupBy
        ? limitScatterGroups(
            // 그림은 원문을 덮기 전 행으로 묶으므로 같은 행(rawData)으로 센다
            groupScatterPoints(rawData, config.groupBy, rawData.map((row) => toPlotNumber(row[xKey])), config.yAxis[0]),
          ).rest.length
        : 0;
      // blankY 는 groupBy 없을 때만, 묶음은 groupBy 있을 때만 생겨 두 문구는 겹치지 않는다
      const captionTail =
        blankY.length > 0
          ? `Y축 ${blankY.join(', ')} 표시 안 함 — 숫자 아님`
          : otherCount > 0
            ? `그림에서는 ${otherCount.toLocaleString('ko-KR')}개 그룹을 「기타」로 묶음`
            : '';
      return toLimitedTable(headers, drawn.length, rows, accessibleName, captionTail);
    }
    default:
      return null;
  }
}

/**
 * 차트 값 대체 표 데이터를 만든다(WD-826).
 *
 * 히스토그램·폭포·게이지·박스 플롯·파이·산점도·히트맵은 차트가 그리는 변환 값(구간 빈도·누적·값과 범위·통계·겹친 칸 계산)으로 표를 만든다.
 * 그 외 타입의 열은 차트가 실제로 읽는 컬럼(getChartUsedColumns)이고, 설정이 비어 있으면(자동 추론 차트·TABLE) 결과 컬럼 전체를 쓴다.
 * 시리즈 4종(막대·꺾은선·영역·레이더)은 숫자가 아닌 Y 를 뷰와 같은 판정(splitSeriesY)으로 머리글에서 빼고 캡션에 이유를 적는다(WD-1531).
 * exactValues(WD-1972)가 있으면 브라우저 double 로 깎이는 칸을 서버 원문으로 싣는다 — 그림의 값은 그대로이고, 히트맵만 표와 그림이 함께 원문으로 행·열 이름을 가른다(WD-2022).
 * 행은 CHART_SR_TABLE_ROW_LIMIT 까지만 싣고, 잘렸으면 캡션에 전체 행 수를 밝혀 정보가 빠졌음을 알린다.
 */
export function buildChartDataTable(
  chartType: ChartType,
  config: ChartConfig,
  columns: string[],
  data: Record<string, unknown>[],
  accessibleName: string,
  exactValues?: AnalyticsQueryResult['exactValues'],
): ChartDataTable {
  const tableData = overlayExactValues(data, exactValues);
  const derived = buildDerivedTable(chartType, config, tableData, data, accessibleName, exactValues);
  if (derived) return derived;
  const used = getChartUsedColumns(chartType, config);
  let headers = used.length > 0 ? used : columns;
  let captionTail = '';
  // 시리즈 4종: 숫자가 아닌 Y 는 화면 범례가 그리지 않는 계열이므로 표 머리글에서도 빼고 캡션 꼬리에 이유를 적는다 —
  // 뷰(안내 줄·범례)와 같은 판정(splitSeriesY)을 써야 표와 화면이 같은 계열을 같은 기준으로 여긴다(WD-1531).
  // data 가 비면 splitSeriesY 가 분리하지 않아(설정 계열이 범례에서 사라지지 않게) 기존과 같다.
  if (chartType === 'BAR' || chartType === 'LINE' || chartType === 'AREA' || chartType === 'RADAR') {
    const { blankY } = splitSeriesY(tableData, normalizeYAxis(config).yAxis);
    // X 와 같은 이름의 빈 Y 는 빼지 않는다 — 범주 축은 화면에 실제로 남으므로 머리글과 캡션 꼬리에서 다 제외한다(WD-1531 리뷰 초점).
    const omitted = blankY.filter((y) => y !== config.xAxis);
    if (omitted.length > 0) {
      headers = headers.filter((h) => !omitted.includes(h));
      // 산점도(WD-1518)와 같은 꼴의 캡션 꼬리 — 표를 읽는 사람도 화면 안내와 같은 이유를 알게 한다
      captionTail = `Y축 ${omitted.join(', ')} 표시 안 함 — 숫자 아님`;
    }
  }
  // 그림이 빈 이름을 「(비어 있음)」 으로 보이므로 표의 이름 칸도 같은 글자로 싣는다(WD-1981). 값 칸은 그대로다 —
  // X·Y 가 같은 컬럼이면 칸이 하나뿐이라 축 눈금과 같은 글자를 싣는다.
  // 원본 표는 실을 행만 문자열로 바꾼다(수천 행 결과에서 버릴 행까지 바꾸지 않게)
  const rows = tableData
    .slice(0, CHART_SR_TABLE_ROW_LIMIT)
    .map((row) => headers.map((h) => (h === config.xAxis ? chartItemName(row, h) : formatChartCellValue(row[h]))));
  return toLimitedTable(headers, tableData.length, rows, accessibleName, captionTail);
}

/**
 * 값 표를 낼 수 있는 차트 종류인가(WD-832) — 표(TABLE)는 이미 표고, 지도(MAP)는 figure·값 표를 만들지 않는다.
 * ChartRenderer 의 figure 필요 판정과 「표로 보기」 토글 표시 조건이 이 한 곳을 같이 쓴다.
 * 컬럼 누락·빈 데이터처럼 데이터 상태에 따른 안내는 렌더러가 알아서 보이므로 여기서는 종류만 본다.
 */
export function chartSupportsValueTable(chartType: ChartType): boolean {
  return chartType !== 'TABLE' && chartType !== 'MAP';
}
