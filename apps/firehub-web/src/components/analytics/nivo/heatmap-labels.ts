/**
 * 히트맵의 축 이름·칸 값 솎기 계산(WD-2057) — 행·열이 많으면 이름과 값이 서로 겹쳐 읽을 수 없으므로,
 * 무엇을 보일지와 그 사실을 알릴 안내 문구를 정하는 순수 함수다.
 */

/** 안내 문구가 차지하는 줄 높이 */
export const HEATMAP_NOTICE_HEIGHT = 20;
/** 그림 폭이 이보다 좁으면 안내를 짧은 문구로 바꾼다 — 가장 긴 문구가 약 186px 다 */
const MIN_FULL_NOTICE_WIDTH = 200;
/** 안내를 뺀 격자가 이보다 낮아지면 안내를 두지 않는다 */
const MIN_PLOT_HEIGHT_WITH_NOTICE = 40;
/** 행 이름·칸 값이 겹치지 않는 최소 줄 높이 */
const MIN_LINE_HEIGHT = 12;
/** 열 간격을 정할 때 긴 이름 하나가 차지하는 폭의 상한 */
const MAX_COL_NAME_WIDTH = 120;
/** 이웃한 열 이름 사이 여백 */
const COL_NAME_GAP = 8;
/** 칸 값 좌우 여유의 합 */
const VALUE_PADDING = 4;
/** 행 이름 자리(왼쪽 여백)의 최소·최대 폭과, 좁은 그림에서 격자가 너무 줄지 않게 하는 그림 폭 대비 상한 */
export const MIN_ROW_MARGIN = 80;
const MAX_ROW_MARGIN = 160;
const MAX_ROW_MARGIN_RATIO = 0.4;
/** 나눗셈 오차로 간격이 하나 커지지 않게 ceil 앞에서 빼는 값 */
const EPSILON = 1e-9;

export interface HeatmapLabelLayout {
  rowTicks: string[];
  colTicks: string[];
  colNameMaxWidth: number;
  showValues: boolean;
  /** null 이 아니면 격자는 안내 줄만큼 낮게 그려지고, 위 값들은 그 높이로 계산한 것이다 */
  notice: string | null;
}

/**
 * 행 이름이 다 들어갈 만큼 왼쪽 여백을 넓힌다(WD-2057) — 「2026-01-01 08:00」처럼 끝만 다른 이름은 줄이면 똑같이 보인다.
 * axisGap 은 이름과 격자 사이(눈금 선·간격)다. 상한을 넘는 이름은 부르는 쪽이 말줄임표로 줄인다.
 */
export function heatmapRowMargin(width: number, widestRowName: number, axisGap: number): number {
  const max = Math.max(MIN_ROW_MARGIN, Math.min(MAX_ROW_MARGIN, width * MAX_ROW_MARGIN_RATIO));
  return Math.min(max, Math.max(MIN_ROW_MARGIN, Math.ceil(widestRowName) + axisGap));
}

/** 행·열 키 — 열 순서는 nivo 와 같게, 행을 차례로 훑어 처음 나온 x 순서다(WD-2057) */
export function heatmapAxes(series: { id: string; data: { x: string }[] }[]): { rowKeys: string[]; colKeys: string[] } {
  const cols = new Set<string>();
  for (const row of series) for (const cell of row.data) cols.add(cell.x);
  return { rowKeys: series.map((row) => row.id), colKeys: [...cols] };
}

/** 숨긴 것을 알리는 문구 — 한 줄이라 폭 2칸 위젯(약 150px)처럼 좁으면 까닭을 빼고 짧게 쓴다(WD-2057) */
function noticeText(thinned: boolean, valuesHidden: boolean, width: number): string {
  if (width < MIN_FULL_NOTICE_WIDTH) {
    if (!thinned) return '값 숨김';
    return valuesHidden ? '이름 일부·값 숨김' : '이름 일부 숨김';
  }
  let hidden = '값을';
  if (thinned) hidden = valuesHidden ? '이름 일부와 값을' : '이름 일부를';
  return `칸이 작아 ${hidden} 숨겼습니다.`;
}

/**
 * 격자 크기에 맞춰 보일 눈금과 값 표시 여부를 정한다(WD-2057).
 * noticeWidth 는 안내 줄이 쓸 수 있는 폭(여백을 포함한 그림 폭), plotHeight 는 안내를 빼지 않은 격자 높이, widestValue 0 은 보일 값이 없다는 뜻이다.
 */
export function layoutHeatmapLabels(input: {
  rowKeys: string[];
  colKeys: string[];
  noticeWidth: number;
  plotWidth: number;
  plotHeight: number;
  widestColName: number;
  widestValue: number;
}): HeatmapLabelLayout {
  const { rowKeys, colKeys, noticeWidth, plotWidth, plotHeight, widestColName, widestValue } = input;
  const cellWidth = plotWidth / colKeys.length;

  /** 주어진 격자 높이로 한 번 계산한다 — 안내를 두게 되면 낮아진 높이로 다시 부른다 */
  const compute = (height: number) => {
    const cellHeight = height / rowKeys.length;
    const rowStep = Math.max(1, Math.ceil(MIN_LINE_HEIGHT / cellHeight - EPSILON));
    const colStep = Math.max(
      1,
      Math.ceil((Math.min(widestColName, MAX_COL_NAME_WIDTH) + COL_NAME_GAP) / cellWidth - EPSILON),
    );
    const showValues = cellHeight >= MIN_LINE_HEIGHT && cellWidth >= widestValue + VALUE_PADDING;
    const rowTicks = rowKeys.filter((_, i) => i % rowStep === 0);
    const colTicks = colKeys.filter((_, i) => i % colStep === 0);
    return {
      // 간격이 아니라 실제로 빠진 이름으로 본다 — 열이 하나면 이름이 칸보다 넓어 간격이 2 여도 빠지는 이름이 없다
      thinned: rowTicks.length < rowKeys.length || colTicks.length < colKeys.length,
      valuesHidden: widestValue > 0 && !showValues,
      layout: {
        rowTicks,
        colTicks,
        colNameMaxWidth: colStep * cellWidth - COL_NAME_GAP,
        showValues,
        notice: null,
      },
    };
  };

  const full = compute(plotHeight);
  const reducedHeight = plotHeight - HEATMAP_NOTICE_HEIGHT;
  if (!(full.thinned || full.valuesHidden) || reducedHeight < MIN_PLOT_HEIGHT_WITH_NOTICE) return full.layout;

  // 안내를 두면 격자가 낮아지므로 눈금·값·문구를 모두 그 높이로 다시 정한다
  const reduced = compute(reducedHeight);
  return { ...reduced.layout, notice: noticeText(reduced.thinned, reduced.valuesHidden, noticeWidth) };
}
