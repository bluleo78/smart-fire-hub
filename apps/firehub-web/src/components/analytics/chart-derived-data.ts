/**
 * 차트 뷰가 원본 행을 「화면에 그리는 값」으로 바꾸는 변환 함수 모음(WD-826).
 *
 * 히스토그램(구간별 빈도)·폭포(누적 합계)·게이지(값 하나 + 범위)는 원본 행이 아니라 변환한 값을 그린다.
 * 스크린리더용 값 대체 표(chart-a11y)도 차트가 실제로 보여 주는 값을 전해야 하므로(WCAG 1.1.1 동등한 목적),
 * 뷰와 대체 표가 같은 함수를 쓰도록 뷰 안에 있던 변환을 여기로 옮겼다 — 한쪽만 바뀌어 표와 그림이 어긋나지 않게.
 * recharts 를 가져오지 않는 순수 함수만 둔다.
 */
import { CELL_DATETIME_SHAPE_RE, isFormattableDateString } from '../../lib/formatters';
import { canonicalDecimal, PLAIN_DECIMAL_RE } from '../../lib/plain-decimal';
import type { AnalyticsQueryResult, ChartConfig, ChartType, HeatmapAggregation } from '../../types/analytics';
import { BAR_CHART_MAX_BARS } from './chart-styles';
import { isEmptyValue, isNonNumericValue, toPlotNumber } from './numeric-columns';

/** 히스토그램 구간 하나 — 라벨은 구간 시작값(소수 1자리), count 는 그 구간에 든 값 수 */
export interface HistogramBin {
  label: string;
  count: number;
}

/**
 * 히스토그램이 집계할 수치 값을 읽는다 — X 컬럼을 toPlotNumber 로 읽고 읽을 수 없는 값(null·''·문자)은 버린다.
 * Number() 는 null·'' 를 0 으로 바꿔 가짜 값이 되므로 다른 차트와 같은 읽기(toPlotNumber)로 맞췄다(WD-831).
 * 결과가 비었는데 행이 있으면 뷰는 「X축은 숫자 컬럼이어야 합니다」 안내를 보여 준다.
 */
export function readHistogramValues(data: Record<string, unknown>[], xKey: string): number[] {
  return data.map((d) => toPlotNumber(d[xKey])).filter((v): v is number => v !== null);
}

/** 수치 배열을 N개 구간으로 집계한다(모든 값이 같으면 구간 하나) */
export function binHistogramValues(values: number[], bins: number): HistogramBin[] {
  if (values.length === 0) return [];
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === max) return [{ label: String(min), count: values.length }];
  const size = (max - min) / bins;
  const result = Array.from({ length: bins }, (_, i) => ({
    label: (min + i * size).toFixed(1),
    count: 0,
  }));
  values.forEach((v) => {
    const idx = Math.min(Math.floor((v - min) / size), bins - 1);
    result[idx].count++;
  });
  return result;
}

/** 히스토그램 구간 수 — 설정이 없으면 20 */
export function getHistogramBinCount(config: ChartConfig): number {
  return config.bins ?? 20;
}

/** 폭포 차트 한 단계 — base(투명 막대)·positive/negative(색 막대)와 증감(value)·누적(cumulative) */
export interface WaterfallRow {
  name: string;
  base: number;
  positive: number;
  negative: number;
  value: number;
  cumulative: number;
}

/** 폭포 차트 변환 결과 — overflow 면 누적이 유한하지 않아 rows 는 비어 있다 */
export interface WaterfallResult {
  rows: WaterfallRow[];
  overflow: boolean;
}

/**
 * 단계별 증감을 누적해 폭포 막대 위치를 계산한다.
 * WD-844: 증감은 모두 유한해도 누적이 Infinity(또는 ±Infinity 가 섞여 NaN)가 될 수 있다.
 * 어느 단계의 누적이라도 유한하지 않으면 그릴 수 없으므로 행 없이 overflow 로 알려
 * 화면 안내와 대체 표가 같은 판정을 쓰게 한다(파이의 WD-843 과 같은 방식).
 */
export function transformWaterfallData(
  data: Record<string, unknown>[],
  xKey: string,
  yKey: string,
): WaterfallResult {
  let cumulative = 0;
  // Y축이 걸치는 범위 계산용 — 0 과 모든 누적 중 최대·최소(WD-844)
  let maxBound = 0;
  let minBound = 0;
  const rows: WaterfallRow[] = [];
  for (const d of data) {
    const name = chartItemName(d, xKey);
    // 읽을 수 없는 증감은 0 — NaN 이 누적에 번져 뒤 단계가 모두 NaN 이 되지 않게 한다(WD-831)
    const value = toPlotNumber(d[yKey]) ?? 0;
    const prev = cumulative;
    cumulative += value;
    maxBound = Math.max(maxBound, cumulative);
    minBound = Math.min(minBound, cumulative);
    if (value >= 0) {
      rows.push({ name, base: prev, positive: value, negative: 0, value, cumulative });
    } else {
      rows.push({ name, base: cumulative, positive: 0, negative: Math.abs(value), value, cumulative });
    }
  }
  // 판정 하나로 두 경우를 다 잡는다 — 누적이 Infinity·NaN 이 되면 maxBound/minBound 도 그 값이 되어 아래 식이 유한하지 않다.
  // 누적이 모두 유한해도 recharts Y축은 min(0, 누적)..max(0, 누적) 을 걸치고 위쪽을 보기 좋은 눈금으로 올림한다.
  // 범위(최대-최소)가 Infinity 가 되거나 올림한 눈금이 넘치면 축·막대에 Infinity/NaN 이 새므로,
  // 눈금 올림 여유로 ×2 를 곱해도 유한한지 확인해 넘치면 그릴 수 없음으로 판정한다(WD-844)
  if (!Number.isFinite((maxBound - minBound) * 2)) return { rows: [], overflow: true };
  return { rows, overflow: false };
}

/** 게이지 범위가 그릴 수 없는 이유 — 'non-finite': 최솟값·최댓값이 NaN·±Infinity, 'not-increasing': 최댓값 ≤ 최솟값 */
export type GaugeInvalidRange = false | 'non-finite' | 'not-increasing';

/** 게이지가 보여 주는 값 — 첫 행의 값과 눈금 범위(min ~ max) */
export interface GaugeReading {
  value: number;
  min: number;
  max: number;
  /** 범위가 그릴 수 없는 값이면 그 이유, 아니면 false — 참·거짓 검사로도 쓸 수 있다(WD-848) */
  invalidRange: GaugeInvalidRange;
}

/** x 보다 위로 120% 만큼 나간 눈금 — 양수는 ×1.2 올림, 음수는 ×0.8 올림(0 쪽으로), 0 이면 100 */
function extendUp(x: number): number {
  return x > 0 ? Math.ceil(x * 1.2) : x < 0 ? Math.ceil(x * 0.8) : 100;
}

/**
 * 게이지가 그리는 값과 범위를 계산한다. 값은 첫 행(data[0])의 yAxis[0] 이며 빈 값(null·''·공백만)은 0 으로 본다.
 * 둘 다 미설정이면 min = 0, max = 값이 0 보다 크면 ceil(값×1.2), 아니면 100 (바늘이 최대값에 고착되지 않게).
 * 둘 다 설정하면 그대로 쓴다. 둘 다 설정한 역범위는 서버·normalizeChartConfig(WD-413)가 막으므로 여기서 고치지 않고 invalidRange 로 알린다.
 * 한쪽만 설정하면 빠진 끝을 설정된 끝과 값을 기준으로 120% 만큼 바깥으로 정한다(WD-848) — 이미 바르게 그리던 눈금은 그대로 둔다. 항상 max > min 이다:
 *  - 최솟값만 설정: max = extendUp(max(값, min))  예) min 99·값 83 → 119, min 200·값 100 → 240, min -1000·값 10 → 12, min -50·값 -60 → -40, min 0·값 0 → 100
 *  - 최댓값만 설정: max > 0 이면 min = 0(흔한 0~max 게이지, 값이 음수여도 0). max ≤ 0 이면 bottom = min(값, max) 로
 *    bottom < 0 → min = -extendUp(-bottom)(= floor(bottom×1.2)), bottom = 0 → min = -extendUp(값)(값이 0 이면 -100)
 *    예) max -10·값 5 → -12, max -10·값 -50 → -60, max 0·값 5 → -6, max 0·값 0 → -100, max 0·값 -1000 → -1200
 * 숫자 아닌 값 검사는 뷰가 먼저 한다(그때는 게이지 대신 안내를 보여 준다).
 * 비유한 설정값(NaN·±Infinity)은 위 규칙을 타지 않고 그대로 두어 invalidRange 'non-finite' 로 잡는다.
 * invalidRange 는 그래도 남는 경우(둘 다 설정한 역범위, 비유한 값, 뷰를 직접 부르는 경로)의 마지막 방어선이다.
 */
export function computeGaugeReading(data: Record<string, unknown>[], config: ChartConfig): GaugeReading {
  const valueKey = config.yAxis[0];
  const value = toPlotNumber(data[0]?.[valueKey]) ?? 0;
  // 한쪽만 설정했는지 한 번만 가린다 — null 도 미설정으로 본다
  const hasMin = config.min != null;
  const hasMax = config.max != null;
  let min = config.min ?? 0;
  let max = config.max ?? (value > 0 ? Math.ceil(value * 1.2) : 100);
  // 비유한 설정값은 아래 규칙을 건너뛴다 — 판정이 그대로 잡게 한다
  const setEndFinite = hasMin ? Number.isFinite(min) : Number.isFinite(max);
  if (hasMin !== hasMax && setEndFinite) {
    if (hasMin) {
      // 최솟값만 설정: 최솟값과 값 중 위쪽 기준으로 올린다
      max = extendUp(Math.max(value, min));
    } else if (max > 0) {
      // 최댓값만 설정(양수): 흔한 0~max 게이지 — 값이 음수여도 최솟값은 0
      min = 0;
    } else {
      // 최댓값만 설정(0 이하): 값과 최댓값 중 아래쪽 기준으로 내린다 — 아래로 내리기는 부호를 뒤집은 extendUp 이다.
      // 아래쪽이 0(최댓값 0·값 ≥ 0)이면 값 크기로 폭을 잡는다(값도 0 이면 extendUp(0) = 100 → -100)
      const bottom = Math.min(value, max);
      min = -extendUp(bottom < 0 ? -bottom : value);
    }
  }
  // 마지막 방어선 — 둘 다 설정한 역범위·NaN·Infinity 는 (value-min)/(max-min) 이 NaN·Infinity 라 그릴 수 없다.
  // 뷰·표가 같은 판정을 쓰게 여기서 낸다(WD-848). 이유는 비유한이 먼저다
  let invalidRange: GaugeInvalidRange = false;
  if (!Number.isFinite(min) || !Number.isFinite(max)) invalidRange = 'non-finite';
  else if (max <= min) invalidRange = 'not-increasing';
  return { value, min, max, invalidRange };
}

/**
 * 파이·도넛이 그릴 행과 뺀 음수·결측 행 수를 나눈다(WD-303 → WD-831 에서 뷰 밖으로 옮김, WD-835 에서 결측도 뺌).
 * 파이는 전체 대비 비율을 그려 음수를 표현할 수 없으므로 음수 행은 뺀다. 값이 NULL·숫자 아님인 행(결측)도 뺀다 —
 * 예전에는 0 으로 바꿔 남겼는데, 값이 없는 항목이 0 을 잰 것처럼 읽히고 범례·표에 0.0% 로 실렸다(WD-835).
 * 실제 0 은 결측이 아니므로 남긴다. 뷰(그림·안내)와 값 대체 표가 같은 행을 쓰게 한 곳에 둔다.
 * 값은 toPlotNumber 로 읽는다(다른 차트와 같은 숫자 규칙). 남은 행의 값은 숫자로 바꾼 새 행으로 준다(항상 유한 숫자 ≥ 0) —
 * recharts Pie 는 숫자 타입만 값으로 세고 문자열('30', DB NUMERIC)은 0 으로 그려, 표의 비율과 그림이 어긋났다(WD-831).
 * nonNumericCount 는 빠진 결측 중 값이 비어 있지 않은데 숫자가 아닌 행('서울' 등, WD-838) — missingCount 의 부분집합이다.
 * 뷰가 「값 컬럼 전체가 숫자 아님」(그릴 행·음수 없이 nonNumericCount > 0)을 가려 컬럼 선택 안내를 내는 데 쓴다.
 * sourceRows 는 pieData 와 같은 순서의 받은 행이다(WD-1972) — 값 대체 표가 빠진 행과 상관없이 제 행의 원문을 찾는 데 쓴다.
 * total 은 그릴 행(pieData) 값의 합이다(WD-841) — 뷰의 「그릴 것 없음」 판정과 대체 표의 비율·빈 표 판정이 같은 합을 쓰게 여기서 한 번 낸다.
 * emptyReason(WD-841)은 그릴 것이 없는 이유다 — 뷰(안내)와 스크린리더 표(캡션)가 둘 다 이 값을 읽으므로 판정이 서로 어긋나지 않는다.
 * 'overflow'(WD-843)는 각 값은 유한한데 합이 Infinity 로 넘친 경우다 — 비율을 낼 수 없어 'nothing' 과 따로 알린다.
 * 행마다 값을 한 번만 읽는다. 늘 새 배열을 돌려주므로 뷰는 useMemo 로 감싼다.
 */
export function splitPieData(
  data: Record<string, unknown>[],
  valueKey: string,
): {
  pieData: Record<string, unknown>[];
  sourceRows: Record<string, unknown>[];
  negativeCount: number;
  missingCount: number;
  nonNumericCount: number;
  total: number;
  emptyReason: 'nonNumeric' | 'nothing' | 'overflow' | null;
} {
  const pieData: Record<string, unknown>[] = [];
  const sourceRows: Record<string, unknown>[] = [];
  let negativeCount = 0;
  let missingCount = 0;
  let nonNumericCount = 0;
  let total = 0;
  for (const row of data) {
    const n = toPlotNumber(row[valueKey]);
    // 결측은 0 으로 바꾸지 않고 뺀다(WD-835) — 음수도 뺀다, 나머지만 그린다
    if (n === null) {
      missingCount++;
      // WD-838: 비어 있진 않은데 숫자가 아닌 값(문자 등)은 따로 센다
      if (isNonNumericValue(row[valueKey])) nonNumericCount++;
    } else if (n < 0) negativeCount++;
    else {
      pieData.push({ ...row, [valueKey]: n });
      sourceRows.push(row);
      total += n;
    }
  }
  // 그릴 것이 없는 이유 — 값 컬럼 전체가 숫자 아님이면 'nonNumeric', 합이 유한하지 않으면 'overflow'(WD-843), 합이 0 이하면 'nothing'
  // 순서가 중요하다: 합이 Infinity 면 `total <= 0` 이 거짓이라 그릴 수 있는 것처럼 지나가 비율이 NaN 이 되므로 유한성을 먼저 본다
  const emptyReason =
    pieData.length === 0 && negativeCount === 0 && nonNumericCount > 0
      ? 'nonNumeric'
      : !Number.isFinite(total)
        ? 'overflow'
        : total <= 0
          ? 'nothing'
          : null;
  return { pieData, sourceRows, negativeCount, missingCount, nonNumericCount, total, emptyReason };
}

/** 이 각도(°)보다 작은 파이 조각은 눈에 보이지 않아 「기타」 한 조각으로 묶는다(WD-852) */
export const PIE_SMALL_SLICE_DEGREES = 0.5;
/** 파이 범례에 싣는 최대 항목 수(큰 순) — 천 개 범례가 DOM 을 부풀리지 않게 한다(WD-852) */
export const PIE_LEGEND_LIMIT = 50;

/** 차트에서 이름이 빈 항목(조각·칸·단계·축 눈금)에 보이는 글자(WD-1945·WD-1981) */
export const EMPTY_CHART_NAME = '(비어 있음)';

/** 표 셀 한 칸에 담는 객체 값 글자의 최대 길이(초과분은 …로 줄인다) */
const CELL_MAX_LENGTH = 80;

/**
 * 표 셀에 넣을 값을 문자열로 바꾼다(WD-826).
 *
 * null/undefined 는 빈 칸, 0·false 와 문자열은 값을 그대로 보존한다. 객체(GEOMETRY 등)만 JSON 으로 쓰되
 * 80자를 넘으면 잘라 …를 붙인다.
 */
export function formatChartCellValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  // 문자열·숫자 등 원시 값은 자르지 않는다 — 긴 카테고리 라벨이 잘리면 값을 구분할 수 없다
  // 단, 소수는 유효숫자 15자리로 다듬어 부동소수 잡음(0.30000000000000004 → 0.3)을 없앤다(WD-831).
  // 정수는 다듬지 않는다 — 16~17자리 정수(타임스탬프·ID, 1731999999123456)를 toPrecision(15) 하면 끝자리가 바뀐다.
  // 천 단위 구분(toLocaleString)은 쓰지 않는다 — 연도·ID 같은 라벨 숫자가 축(2024)과 달리 2,024 로 읽히고 보는 사람 로캘에 따라 바뀐다.
  // 작은 소수(0.0004)도 그대로 남는다. NaN·Infinity 는 그대로 문자열화한다.
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || Number.isInteger(value)) return String(value);
    return String(roundFloatNoise(value));
  }
  if (typeof value !== 'object') return String(value);
  // 객체(GEOMETRY 등)만 JSON 으로 쓰고, 표가 비대해지지 않도록 80자를 넘으면 …로 줄인다
  let text: string;
  try {
    text = JSON.stringify(value) ?? '';
  } catch {
    text = String(value);
  }
  return truncateCell(text);
}

/** 객체·배열 칸의 글자를 CELL_MAX_LENGTH 에서 자른다 — 값 표가 원문을 덮은 배열 칸(WD-1972)도 같은 길이로 맞춘다 */
export function truncateCell(text: string): string {
  return text.length > CELL_MAX_LENGTH ? `${text.slice(0, CELL_MAX_LENGTH)}…` : text;
}

/**
 * 화면에 보이는 항목 이름(글자) — 차트의 이름과 대체 표의 이름 칸이 같은 글자를 쓰게 한 곳에 둔다(WD-1945·WD-1981). 산점도 그룹만 따로다(getScatterGroupLabel).
 * 이름이 비었으면(null·undefined·빈 문자열·공백뿐) EMPTY_CHART_NAME 이다. 그대로 넘기면 파이는 범례·라벨·툴팁에 값 컬럼 이름(「cnt」)이
 * 뜨고, 트리맵 칸·축 눈금·대체 표는 빈 칸이 된다. 숫자 0·false 는 값이 있는 이름이라 바꾸지 않는다.
 * 표 셀과 같은 규칙(formatChartCellValue)을 써 이름이 객체(위치·JSON 컬럼)여도 「[object Object]」 가 되지 않는다.
 */
export function chartItemName(row: Record<string, unknown>, nameKey: string): string {
  const value = row[nameKey];
  return isEmptyValue(value) ? EMPTY_CHART_NAME : formatChartCellValue(value);
}

/**
 * 막대·꺾은선·영역·폭포의 X축과 레이더 각도 축의 행 순번을 보이는 이름으로 바꾸는 포매터(WD-1981) — 눈금(tickFormatter)과 툴팁 제목(labelFormatter)이 함께 쓴다.
 * 이 차트들은 축에 dataKey 를 주지 않는다. 그러면 recharts 가 이름 대신 행 순번을 범주로 쓴다. 이름을 범주로 쓰면
 * null·불리언 행이 자리에서 빠져 뒤 행의 막대가 앞으로 밀리고, 툴팁은 이름으로 행을 찾아 같은 이름(「(비어 있음)」 둘 등)의
 * 두 번째 항목에도 첫 행의 값을 보인다.
 * @param rows - 차트에 넘긴 것과 같은 배열(잘라 그리면 자른 뒤의 행)
 */
export function axisNameFormatter(rows: readonly object[], xAxis: string): (index: unknown) => string {
  return (index) => {
    const row = rows[Number(index)];
    return row ? chartItemName(row as Record<string, unknown>, xAxis) : '';
  };
}

/** 파이가 그릴 조각 하나 — colorIndex 는 팔레트 칸 번호(기타는 -1), isOther 는 묶음 조각 여부 */
export interface PieSlice {
  row: Record<string, unknown>;
  colorIndex: number;
  isOther: boolean;
}

/**
 * 파이 범례 항목 하나 — colorIndex 는 조각의 색 index 와 같다(기타·외는 -1).
 * kind: 'slice' 큰 조각, 'other' 회색 「기타 (n개)」 조각과 1:1 인 항목, 'rest' 범례에서 잘린 큰 조각 개수(스와치 없음).
 */
export interface PieLegendItem {
  name: string;
  colorIndex: number;
  kind: 'slice' | 'other' | 'rest';
}

/**
 * 부동소수 잡음(0.1+0.2 = 0.30000000000000004)을 유효숫자 15자리로 다듬는다(WD-852).
 * 정수는 그대로 둔다 — 16~17자리 정수(타임스탬프·ID)는 toPrecision(15) 하면 끝자리가 바뀐다.
 * NaN·Infinity 도 그대로 돌려준다. 값 대체 표(formatChartCellValue)와 파이 기타 합이 같은 규칙을 쓴다.
 */
export function roundFloatNoise(n: number): number {
  return Number.isInteger(n) ? n : Number(n.toPrecision(15));
}

/**
 * 10진 글자를 숫자로 바꿔 값 표에 실으면 자릿수를 잃는지(WD-1972) — 2^53 밖 정수와 유효숫자 15자리를 넘는 소수.
 * 값 표가 숫자에 하는 다듬기(roundFloatNoise)까지 거친 값과 견준다. "1.50"·"007" 처럼 값이 같은 글자는 잃는 것이 아니다.
 */
export function losesDigitsInTable(text: string): boolean {
  if (!PLAIN_DECIMAL_RE.test(text)) return false;
  return canonicalDecimal(text) !== canonicalDecimal(String(roundFloatNoise(Number(text))));
}

/** 「기타 (n개)」 라벨 — 파이의 기타 조각·범례와 산점도의 기타 계열이 같은 문구를 쓰도록 한 곳에서 만든다(WD-852, WD-2058) */
export function otherLabel(count: number): string {
  return `기타 (${count.toLocaleString('ko-KR')}개)`;
}

/**
 * 0.5° 미만의 작은 조각을 「기타 (n개)」 한 조각으로 묶고, 범례를 고른다(WD-852).
 * 범례는 큰 순 상위 50개 조각 + (실제로 묶었다면) 회색 「기타 (n개)」 + (큰 조각이 잘렸다면) 「외 k개」 이다.
 * 회색 범례 항목은 정확히 회색 조각만 뜻해야 하므로 기타의 개수는 묶인 조각 수와 같고, 잘린 큰 조각은 색 없는 「외 k개」 로 따로 센다.
 * 범주가 천 개에 가까우면 대부분 눈에 보이지 않는 조각이라 SVG 노드·범례 DOM 만 늘려 느려지므로 줄인다.
 * 입력은 splitPieData 의 pieData(값은 유한 숫자 ≥ 0)다. 묶을지(조각 수가 많은지) 판단은 호출자 몫이다.
 * 작은 조각이 1개뿐이면 묶어도 이득이 없으므로 묶지 않고(otherCount 0), total ≤ 0 이면 각도를 못 구하므로 그대로 돌려준다.
 * 큰 조각은 원래 순서를 유지하고 기타는 맨 끝에 둔다. colorIndex 는 팔레트 칸(그린 순서 % paletteSize, 원을 돌아 맞닿는 끝은 fixWrapSlot)이다. 정렬(O(n log n))은 범례 후보(큰 조각)에만 한다.
 * 기타 여부는 이름이 아니라 isOther 로 구분한다 — 실제 행 이름이 「기타」여도 일반 조각이다.
 */
export function groupSmallPieSlices(
  pieData: Record<string, unknown>[],
  nameKey: string,
  valueKey: string,
  total: number,
  paletteSize: number,
): { slices: PieSlice[]; legend: PieLegendItem[]; otherCount: number } {
  // 한 번 훑으며 전체 목록(all)·큰 조각(big)·작은 조각 수/합을 함께 모은다
  const all: PieSlice[] = [];
  const big: PieSlice[] = [];
  let smallCount = 0;
  let smallSum = 0;
  pieData.forEach((row, index) => {
    const value = row[valueKey] as number;
    all.push({ row, colorIndex: index % paletteSize, isOther: false });
    // value/total*360 < 0.5 를 곱셈으로 비교해 경계(정확히 0.5°)가 부동소수 오차로 흔들리지 않게 한다
    if (total > 0 && value * 360 < PIE_SMALL_SLICE_DEGREES * total) {
      smallCount++;
      smallSum += value;
    } else {
      // 리뷰 후속: 묶으면 원래 index 사이가 벌어져 이웃 큰 조각이 같은 색이 될 수 있어 그린 순서(big 안 위치)로 칸을 매긴다
      big.push({ row, colorIndex: big.length % paletteSize, isOther: false });
    }
  });

  // 작은 조각이 1개 이하면 묶지 않고 원본 그대로
  if (smallCount < 2) {
    fixWrapSlot(all, paletteSize);
    return { slices: all, legend: buildLegend(all, nameKey, valueKey, 0), otherCount: 0 };
  }

  // 소수 값을 여러 개 더하면 붙는 부동소수 오차(12.600000000000001)를 툴팁에 보이지 않게 다듬는다
  const other: PieSlice = {
    row: { [nameKey]: otherLabel(smallCount), [valueKey]: roundFloatNoise(smallSum) },
    colorIndex: -1,
    isOther: true,
  };
  fixWrapSlot(big, paletteSize);
  return {
    slices: [...big, other],
    legend: buildLegend(big, nameKey, valueKey, smallCount),
    otherCount: smallCount,
  };
}

/**
 * 원을 돌아 맞닿는 마지막·첫 조각이 같은 팔레트 칸이면 마지막 조각을 앞 이웃·첫 조각과 다른 가장 낮은 칸으로 옮긴다(WD-852 리뷰 후속).
 * 많은 항목이면 테두리·여백이 꺼지고 사이의 회색 기타는 1° 도 안 되어, 같은 색이면 두 조각이 한 조각처럼 보인다.
 * 조각 배열은 이 함수 안에서 새로 만든 것이라 마지막 항목의 colorIndex 를 그 자리에서 고친다.
 */
function fixWrapSlot(slices: PieSlice[], paletteSize: number): void {
  const n = slices.length;
  if (n < 2 || slices[n - 1].colorIndex !== slices[0].colorIndex) return;
  const prev = slices[n - 2].colorIndex;
  for (let slot = 0; slot < paletteSize; slot++) {
    if (slot !== prev && slot !== slices[0].colorIndex) {
      slices[n - 1].colorIndex = slot;
      return;
    }
  }
}

/** 범례 고르기 — 값 내림차순(같으면 원래 순서) 큰 조각 상위 50개, 묶었으면 기타(묶인 수), 큰 조각이 잘렸으면 「외 k개」 */
function buildLegend(
  candidates: PieSlice[],
  nameKey: string,
  valueKey: string,
  otherCount: number,
): PieLegendItem[] {
  // Array.prototype.sort 는 안정 정렬이라 같은 값은 원래 순서를 유지한다
  const sorted = [...candidates].sort((a, b) => (b.row[valueKey] as number) - (a.row[valueKey] as number));
  const shown = sorted.slice(0, PIE_LEGEND_LIMIT);
  const legend: PieLegendItem[] = shown.map((s) => ({
    name: chartItemName(s.row, nameKey),
    colorIndex: s.colorIndex,
    kind: 'slice',
  }));
  if (otherCount > 0) {
    legend.push({ name: otherLabel(otherCount), colorIndex: -1, kind: 'other' });
  }
  const cut = sorted.length - shown.length;
  if (cut > 0) {
    legend.push({ name: `외 ${cut.toLocaleString('ko-KR')}개`, colorIndex: -1, kind: 'rest' });
  }
  return legend;
}

/**
 * 산점도가 그리는 Y 컬럼 — groupBy 가 있으면 첫 Y 하나만, 없으면 yAxis 전체(normalize 된 yAxis 가정).
 * 뷰(ScatterChartView)와 스크린리더 표(chart-a11y)가 같은 규칙을 쓰도록 한 곳에 둔다(WD-831).
 */
export function getScatterUsedY(config: ChartConfig): string[] {
  return config.groupBy ? config.yAxis.slice(0, 1) : config.yAxis;
}

/**
 * 산점도 Y 컬럼을 「점이 한 개 이상 나오는 계열」(drawnY)과 「점이 하나도 안 나오는 계열」(blankY)로 가른다(WD-1518).
 *
 * 판정은 ScatterChartView emptyReason 의 Y 절과 완전히 같은 식을 쓴다 — 뷰(안내 줄·범례)와 스크린리더 표(chart-a11y)가
 * 다른 기준을 쓰면 같은 화면에서 규칙이 또 어긋난다. xs 는 data.map((row) => toPlotNumber(row[xAxis])) 로,
 * X 가 숫자가 아닌 행은 점이 될 수 없어(Y 값이 숫자여도) 함께 본다(isScatterPoint 와 같은 판정).
 * data 가 비면 계열을 빼면 범례가 전부 사라지므로 분리하지 않는다 — drawnY = usedY, blankY = [].
 * 순서는 usedY 원래 순서를 유지한다.
 */
export function splitScatterY(
  data: Record<string, unknown>[],
  usedY: string[],
  xs: unknown[],
): { drawnY: string[]; blankY: string[] } {
  // 빈 데이터는 분리하지 않는다 — 설정된 계열이 범례에서 사라지지 않게(WD-1518)
  if (data.length === 0) return { drawnY: usedY, blankY: [] };
  const drawnY: string[] = [];
  const blankY: string[] = [];
  for (const yKey of usedY) {
    // 점이 한 개 이상 나오는가 — emptyReason(ScatterChartView)의 Y 절과 완전히 같은 식(WD-1518)
    const hasPoint = data.some((row, i) => xs[i] !== null && toPlotNumber(row[yKey]) !== null);
    if (hasPoint) drawnY.push(yKey);
    else blankY.push(yKey);
  }
  return { drawnY, blankY };
}

/**
 * 시리즈 차트(막대·꺾은선·영역·레이더)의 Y 컬럼을 「숫자라 그려지는 계열」(drawnY)과 「숫자가 아니어 그려지지 않는 계열」(blankY)로 가른다(WD-1531).
 *
 * 판정은 toPlotNumber — 행마다 값이 숫자로 읽히는 Y 만 그린다. 한 행이라도 숫자로 읽히면 혼합 컬럼이므로 그려지는 계열로 남는다
 * (값이 있는 행은 실제로 그리기 때문). 뷰(안내 줄·범례)와 스크린리더 표(chart-a11y)가 같은 기준을 쓰게 한 곳에 둔다 —
 * splitScatterY 와 달리 X 축 숫자 여부는 보지 않는다(시리즈 차트는 범주 X 축도 그리므로 X 판정이 필요 없다).
 * data 가 비면 계열을 빼면 범례가 전부 사라지므로 분리하지 않는다 — drawnY = usedY, blankY = [] (WD-1518 과 같은 절).
 * 순서는 usedY 원래 순서를 유지한다 — 범례·안내 문구의 컬럼 순서가 설정 순서와 어긋나지 않게.
 */
export function splitSeriesY(
  data: Record<string, unknown>[],
  usedY: string[],
): { drawnY: string[]; blankY: string[] } {
  // 빈 데이터는 분리하지 않는다 — 설정된 계열이 범례에서 사라지지 않게(WD-1518)
  if (data.length === 0) return { drawnY: usedY, blankY: [] };
  const drawnY: string[] = [];
  const blankY: string[] = [];
  for (const yKey of usedY) {
    // 한 행이라도 숫자로 읽히면 그려지는 계열 — 혼합 컬럼도 값이 있는 행은 그린다
    const hasNumber = data.some((row) => toPlotNumber(row[yKey]) !== null);
    if (hasNumber) drawnY.push(yKey);
    else blankY.push(yKey);
  }
  return { drawnY, blankY };
}

/** 산점도 그룹(계열) 이름 — 그룹 값이 없으면 'unknown' 계열로 묶는다(뷰 범례와 스크린리더 표가 같은 이름을 쓰게, WD-831) */
export function getScatterGroupLabel(value: unknown): string {
  return String(value ?? 'unknown');
}

/** 산점도가 색으로 나눠 그리는 그룹 수 상한(WD-2058) — 그룹마다 계열·범례 항목이 생겨, 많으면 범례가 점을 밀어내고 화면이 멈춘다 */
export const SCATTER_GROUP_LIMIT = 50;

/**
 * 산점도 그룹을 점 많은 limit 개(kept)와 나머지(rest, 「기타」로 묶을 것)로 가른다(WD-2058).
 * 둘 다 원래 순서를 유지한다. 점 수가 같으면 먼저 나타난 그룹이 남는다.
 * 나머지가 하나뿐이면 묶어도 계열 수가 같아 이름만 잃으므로 그대로 둔다(같은 배열 참조).
 * 점 없는 그룹은 그룹 수와 상관없이 늘 뺀다 — 잃는 점은 없고, 빈 항목이 상한 자리를 차지하거나 「기타」가 비지 않는다.
 */
export function limitScatterGroups<T extends { data: readonly unknown[] }>(
  groups: T[],
  limit: number = SCATTER_GROUP_LIMIT,
): { kept: T[]; rest: T[] } {
  const withPoints = groups.filter((g) => g.data.length > 0);
  // 빠진 것이 없으면 같은 배열 참조를 돌려준다
  const drawable = withPoints.length === groups.length ? groups : withPoints;
  if (drawable.length <= limit + 1) return { kept: drawable, rest: [] };
  // sort 는 안정 정렬이라 점 수가 같은 그룹은 원래 순서대로 남는다
  const top = new Set([...drawable].sort((a, b) => b.data.length - a.data.length).slice(0, limit));
  return { kept: drawable.filter((g) => top.has(g)), rest: drawable.filter((g) => !top.has(g)) };
}

/** 그룹을 묶었을 때 그림 위에 보이는 안내 문구(WD-2058) */
export function scatterGroupNotice(total: number, kept: number): string {
  const n = (v: number) => v.toLocaleString('ko-KR');
  return `그룹이 ${n(total)}개라 점이 많은 ${n(kept)}개만 따로 표시하고 나머지 ${n(total - kept)}개는 「기타」로 묶었습니다`;
}

/** 산점도의 한 점이 되는지 — x 와 y 가 모두 숫자로 읽힐 때만 그린다(뷰와 표 공용, WD-831) */
export function isScatterPoint(x: unknown, y: unknown): boolean {
  return toPlotNumber(x) !== null && toPlotNumber(y) !== null;
}

/**
 * 막대 차트가 그릴 행을 앞에서부터 max 개로 자른다(WD-1285).
 * 정렬·묶기는 하지 않고 결과 순서를 그대로 유지한다. 안 잘렸으면 같은 배열 참조를 돌려 불필요한 재그리기를 막는다.
 * total 은 원래 행 수 — 뷰가 「N개 중 앞 max개만 표시」 안내에 쓴다.
 */
export function limitBarRows<T>(
  data: T[],
  max: number = BAR_CHART_MAX_BARS,
): { rows: T[]; total: number; truncated: boolean } {
  const truncated = data.length > max;
  return { rows: truncated ? data.slice(0, max) : data, total: data.length, truncated };
}

/**
 * 히트맵의 행·열·값 매핑이 그릴 수 없는가(#664) — 셋 중 하나라도 비었거나 둘이 같으면 참.
 * 뷰의 매핑 안내와 hasNoValueToDraw 가 같은 판정을 써야 매핑 안내가 「그릴 값이 없습니다」보다 먼저 보인다(WD-2021).
 */
export function isHeatmapMappingInvalid(config: ChartConfig): boolean {
  const rowKey = config.xAxis;
  const colKey = config.yAxis[0];
  const valueKey = config.valueColumn;
  return !rowKey || !colKey || !valueKey || rowKey === colKey || rowKey === valueKey || colKey === valueKey;
}

/** 히트맵 칸 하나 — 행·열이 같은 데이터를 합친 결과(WD-2022) */
export interface HeatmapCell {
  /** 행 원본 값의 키 — 서버 원문(exactValues)이 있으면 원문, 아니면 JSON 글자 */
  rowId: string;
  /** 열 원본 값의 키 */
  colId: string;
  /** 계산 값. 값이 모두 비면 null */
  value: number | null;
  /** 빈 값이 아닌 값의 수 */
  count: number;
  /** 표가 원문을 찾을 행 — 첫 번째 「빈 값이 아닌」 행, 모두 비면 그 칸의 첫 행 */
  sourceIndex: number;
}

/** 히트맵 격자 — 그림(HeatmapChartView)과 값 대체 표(chart-a11y)가 함께 쓴다(WD-2022) */
export interface HeatmapGrid {
  /** 칸이 처음 나온 행 순서 */
  cells: HeatmapCell[];
  /** 키 → 보이는 이름(chartItemName, 원문이 있는 원시 값 칸은 원문) */
  names: Map<string, string>;
  /** 값이 2건 이상 겹친 칸 수 */
  overlapCount: number;
  /** 계산 값 중 유한하지 않은 것이 있다 — 그릴 수 없다 */
  overflow: boolean;
}

/** 히트맵의 겹친 값 계산 — 설정이 없으면 합계(WD-2022) */
export function getHeatmapAggregation(config: ChartConfig): HeatmapAggregation {
  return config.valueAggregation ?? 'sum';
}

/** 숫자의 소수 자리 수 — 지수 표기(1e-7)까지 센다. 숫자로 바꾼 값에서 세므로 '10.500000' 의 끝자리 0 은 세지 않는다 */
function countDecimals(n: number): number {
  const [mantissa, exp = '0'] = String(n).split('e');
  const fraction = mantissa.split('.')[1]?.length ?? 0;
  return Math.max(0, fraction - Number(exp));
}

/**
 * 소수 digits 자리로 반올림한다(0.5 는 0 에서 먼 쪽).
 * 이진 소수 오차(1.005 → 1.00499…)를 먼저 다듬고 10진 자리를 옮겨 반올림한다. 옮긴 값이 2^53 을 넘으면 더 다듬을 자리가 없어 그대로 둔다
 */
function roundDecimals(n: number, digits: number): number {
  // 정수부와 남길 소수를 합쳐 15자리를 넘으면 다듬기가 실제 자릿수까지 깎으므로(12345678901234.57 → …4.6) 받은 값을 그대로 쓴다
  const integerDigits = String(Math.trunc(Math.abs(n))).length;
  const clean = integerDigits + digits > 15 ? n : roundFloatNoise(n);
  const [mantissa, exp = '0'] = String(Math.abs(clean)).split('e');
  const shifted = Number(`${mantissa}e${Number(exp) + digits}`);
  if (!Number.isFinite(shifted) || shifted > Number.MAX_SAFE_INTEGER) return clean;
  const [m2, e2 = '0'] = String(Math.round(shifted)).split('e');
  return Math.sign(clean) * Number(`${m2}e${Number(e2) - digits}`);
}

/** 한 칸에 모인 값을 계산한다 — values 는 하나 이상이다. 겹치지 않은 값(1건)은 반올림하지 않고 받은 그대로 둔다 */
function aggregateValues(values: number[], aggregation: HeatmapAggregation): number {
  if (aggregation === 'count') return values.length;
  if (values.length === 1) return values[0];
  // 펼침(Math.max(...values))은 값이 아주 많은 칸에서 호출 스택이 넘쳐 reduce 를 쓴다
  if (aggregation === 'max') return values.reduce((a, b) => Math.max(a, b));
  if (aggregation === 'min') return values.reduce((a, b) => Math.min(a, b));
  const digits = values.reduce((longest, v) => Math.max(longest, countDecimals(v)), 0);
  const sum = values.reduce((a, b) => a + b, 0);
  if (aggregation === 'sum') return roundDecimals(sum, digits);
  // 평균은 합이 넘쳐도 낼 수 있게 「값/건수」의 합으로 다시 구한다
  const average = Number.isFinite(sum)
    ? sum / values.length
    : values.reduce((a, b) => a + b / values.length, 0);
  return roundDecimals(average, digits + 2);
}

/**
 * 히트맵의 행·열이 같은 데이터를 고른 계산으로 합친다(WD-2022).
 * 행·열은 보이는 이름이 아니라 원본 값의 키로 묶는다(WD-1981) — NULL·''·공백이 모두 「(비어 있음)」으로 보여도 다른 칸이다.
 * 빈 값(null·''·공백)은 어느 계산에도 넣지 않고 0 은 값이다. 값 컬럼의 문자는 뷰가 먼저 안내로 거르므로 여기서는 세지 않는다.
 * 2^53 밖 정수처럼 서버에서는 다른데 브라우저에서 같은 숫자가 되는 값은 서버 원문(exactValues, 행 순번 → 컬럼 → 글자)으로
 * 가른다 — 숫자로 묶으면 다른 데이터를 겹친 것으로 합친다(WD-2022). 값 계산은 받은 숫자로 한다.
 * 매핑이 맞는 설정(isHeatmapMappingInvalid 가 거짓)으로만 부른다.
 */
export function aggregateHeatmap(
  data: Record<string, unknown>[],
  config: ChartConfig,
  exactValues?: AnalyticsQueryResult['exactValues'],
): HeatmapGrid {
  const rowKey = config.xAxis;
  const colKey = config.yAxis[0];
  const valueKey = config.valueColumn as string;
  const aggregation = getHeatmapAggregation(config);
  const names = new Map<string, string>();
  // 원본 값의 키 — 원문이 있으면 자르지 않은 원문 전체, 없으면 JSON 글자라 NULL(null)과 ''("")가 갈린다
  const keyOf = (row: Record<string, unknown>, column: string, index: number) => {
    const exact = exactValues?.[index]?.[column];
    const key = exact ?? JSON.stringify(row[column] ?? null);
    // 원시 값 칸의 이름은 원문 — 깎인 숫자를 보이면 다른 두 행이 같은 이름이 된다. 배열·객체 칸은 지금처럼 잘라 보인다
    if (!names.has(key)) {
      names.set(key, exact !== undefined && typeof row[column] !== 'object' ? exact : chartItemName(row, column));
    }
    return key;
  };
  // 칸 키 → 모은 값. Map 은 넣은 순서를 지키므로 칸이 처음 나온 순서가 남는다
  const groups = new Map<string, { rowId: string; colId: string; values: number[]; sourceIndex: number }>();
  data.forEach((row, index) => {
    const rowId = keyOf(row, rowKey, index);
    const colId = keyOf(row, colKey, index);
    const cellKey = JSON.stringify([rowId, colId]);
    let group = groups.get(cellKey);
    if (!group) {
      group = { rowId, colId, values: [], sourceIndex: index };
      groups.set(cellKey, group);
    }
    const value = toPlotNumber(row[valueKey]);
    if (value === null) return;
    // 원문은 빈 값이 아닌 첫 행에서 찾는다
    if (group.values.length === 0) group.sourceIndex = index;
    group.values.push(value);
  });

  let overlapCount = 0;
  let overflow = false;
  const cells = Array.from(groups.values(), ({ rowId, colId, values, sourceIndex }): HeatmapCell => {
    const count = values.length;
    if (count >= 2) overlapCount++;
    let value: number | null = null;
    if (count > 0) {
      const result = aggregateValues(values, aggregation);
      if (!Number.isFinite(result)) overflow = true;
      // -0 은 0 으로 둔다
      value = result === 0 ? 0 : result;
    }
    return { rowId, colId, value, count, sourceIndex };
  });
  return { cells, names, overlapCount, overflow };
}

/** 캔들스틱 봉 하나의 값 */
export interface Ohlc {
  open: number;
  high: number;
  low: number;
  close: number;
}

/** 시가·고가·저가·종가 컬럼 이름(이 순서) */
export type OhlcKeys = [open: string, high: string, low: string, close: string];

/**
 * 한 행의 시가·고가·저가·종가 — 하나라도 숫자로 읽히지 않으면(빈 값 포함) null.
 * 뷰는 null 인 행의 봉을 건너뛰고, 모든 행이 null 이면 그림 자리에 안내를 보인다(WD-2021).
 */
export function readOhlc(row: Record<string, unknown>, keys: OhlcKeys): Ohlc | null {
  const [open, high, low, close] = keys.map((key) => toPlotNumber(row[key]));
  return open === null || high === null || low === null || close === null ? null : { open, high, low, close };
}

/**
 * 게이지·트리맵·퍼널·워터폴의 값 컬럼(yAxis[0]), 히트맵의 값 컬럼(valueColumn), 캔들스틱의 네 값 컬럼에 그릴 값이 하나도 없는가(WD-1944·WD-2021).
 * 게이지·트리맵·퍼널·워터폴은 빈 값(null·''·공백)을 0 으로 읽어 모두 비면 0 을 잰 것처럼 그려지고, 히트맵은 빈 칸만 남으므로
 * 그림 대신 안내를 보이려는 판정이다. 캔들스틱은 네 컬럼이 모든 행에서 비었을 때만 참이다 — 일부 값이 있으면 온전한 봉이
 * 없어도 값 표는 보여야 하므로 뷰가 안내와 표를 함께 낸다.
 * 게이지·퍼널·워터폴·히트맵의 실제 0 은 값이다. 트리맵만 0 이하도 「그릴 것 없음」으로 센다 — recharts 가 음수 크기도 0 으로 읽어,
 * 크기 합이 0 이면 한 칸이 전체처럼 보이기 때문이다(파이의 합 0 규칙과 같다). 숫자 아닌 값(문자)은 빈 값으로 보지 않는다.
 * 히트맵·캔들스틱은 매핑이 틀리면 false 다(뷰의 안내가 먼저). 여섯 타입이 아니거나 행이 없으면 false.
 */
export function hasNoValueToDraw(
  chartType: ChartType,
  config: ChartConfig,
  data: Record<string, unknown>[],
): boolean {
  if (data.length === 0) return false;
  // 히트맵은 값 컬럼이 yAxis 가 아니라 valueColumn 이다 — 매핑이 맞을 때만 본다
  if (chartType === 'HEATMAP') {
    if (isHeatmapMappingInvalid(config)) return false;
    const heatKey = config.valueColumn as string;
    return data.every((row) => isEmptyValue(row[heatKey]));
  }
  if (chartType === 'CANDLESTICK') {
    const { open, high, low, close } = config;
    if (!open || !high || !low || !close) return false;
    return data.every((row) => [open, high, low, close].every((key) => isEmptyValue(row[key])));
  }
  if (chartType !== 'GAUGE' && chartType !== 'TREEMAP' && chartType !== 'FUNNEL' && chartType !== 'WATERFALL') return false;
  const valueKey = config.yAxis[0];
  // every 라 값이 있는 첫 행에서 바로 멈춘다
  return data.every((row) => {
    const value = row[valueKey];
    if (isEmptyValue(value)) return true;
    if (chartType !== 'TREEMAP') return false;
    const size = toPlotNumber(value);
    return size !== null && size <= 0;
  });
}

/** 날짜 글자의 비교 키 — ms 는 초까지의 시점, fraction 은 초 아래 자릿수(끝 0 제거), zoned 는 시간대 표기 여부 */
interface DateKey {
  ms: number;
  fraction: string;
  zoned: boolean;
}

/**
 * 값을 날짜 비교 키로 읽는다(WD-2032). 날짜 글자가 아니거나 달력·시계에 없는 값(2026-02-30)이면 null — 데이터 탭 셀과 같은 판정을 쓴다.
 * Date 파서는 밀리초 아래를 버리고 Date.UTC 는 0~99년을 1900년대로 읽어, 성분을 나눠 직접 넣는다.
 */
function parseDateKey(value: unknown): DateKey | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const match = isFormattableDateString(text) ? CELL_DATETIME_SHAPE_RE.exec(text) : null;
  if (!match) return null;
  const [, year, month, day, hour = '0', minute = '0', second = '0', fraction = '', zone] = match;
  // 시간대는 분으로 바꿔 빼서 UTC 시점으로 맞춘다 — 'Z' 와 표기 없음은 0
  let offsetMinutes = 0;
  if (zone && zone !== 'Z') {
    const digits = zone.slice(1).replace(':', '');
    const total = Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2));
    offsetMinutes = zone.startsWith('-') ? -total : total;
  }
  // eslint-disable-next-line no-restricted-syntax -- epoch 숫자(0)로 만든 그릇이다. 날짜 글자는 파싱하지 않고 아래에서 UTC 로 직접 넣는다(#691 해당 없음)
  const date = new Date(0);
  date.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  date.setUTCHours(Number(hour), Number(minute) - offsetMinutes, Number(second));
  // fraction 은 끝의 0 을 떼면 글자순 비교가 곧 크기 비교다 — ms 로 바꾸면 마이크로초가 사라진다
  return { ms: date.getTime(), fraction: fraction.replace(/0+$/, ''), zoned: zone !== undefined };
}

/**
 * X 값이 날짜인 행을 이른 날짜부터 옮긴다(WD-2032) — 선·영역 차트가 쿼리 순서와 상관없이 시간순으로 그리게 한다.
 * exactValues 는 키가 행 순번이라 행과 함께 옮긴다. 빈 값 행은 받은 순서대로 맨 뒤, 같은 시점도 받은 순서를 지킨다.
 * 빈 값이 아닌데 날짜가 아닌 값이 하나라도 있거나 시간대 표기 유무가 섞였으면 순서를 정할 수 없어 그대로 둔다.
 * 받은 배열·객체는 바꾸지 않고, 순서가 바뀌지 않으면 받은 참조를 그대로 돌려 불필요한 재그리기를 막는다.
 */
export function sortRowsByDate(
  rows: Record<string, unknown>[],
  xKey: string,
  exactValues?: AnalyticsQueryResult['exactValues'],
): { rows: Record<string, unknown>[]; exactValues: AnalyticsQueryResult['exactValues'] } {
  const unchanged = { rows, exactValues };
  const dated: { index: number; key: DateKey }[] = [];
  const blank: number[] = [];
  for (let index = 0; index < rows.length; index++) {
    const value = rows[index][xKey];
    if (isEmptyValue(value)) {
      blank.push(index);
      continue;
    }
    const key = parseDateKey(value);
    if (!key || (dated.length > 0 && key.zoned !== dated[0].key.zoned)) return unchanged;
    dated.push({ index, key });
  }
  // Array.prototype.sort 는 안정 정렬이라 같은 시점은 받은 순서를 유지한다
  dated.sort(
    (a, b) => a.key.ms - b.key.ms || (a.key.fraction < b.key.fraction ? -1 : a.key.fraction > b.key.fraction ? 1 : 0),
  );
  const order = [...dated.map((d) => d.index), ...blank];
  if (order.every((from, to) => from === to)) return unchanged;

  // exactValues 의 키를 새 행 순번으로 바꾼 새 객체를 만든다
  const movedExact =
    exactValues &&
    Object.fromEntries(order.flatMap((from, to) => (exactValues[from] ? [[to, exactValues[from]]] : [])));
  return { rows: order.map((from) => rows[from]), exactValues: movedExact };
}

/** 산점도의 점들 — x·y 가 모두 숫자로 읽히는 행만 점이 된다(표의 isScatterPoint 와 같은 규칙, WD-831). yKey 가 없으면 빈 배열 */
export function scatterPoints(
  data: Record<string, unknown>[],
  rows: number[],
  xs: (number | null)[],
  yKey: string | undefined,
): { x: number; y: number }[] {
  if (yKey === undefined) return [];
  const out: { x: number; y: number }[] = [];
  for (const i of rows) {
    const x = xs[i];
    const y = toPlotNumber(data[i][yKey]);
    if (x !== null && y !== null) out.push({ x, y });
  }
  return out;
}

/** groupBy 값별 점 묶음(처음 나온 순서) — 그림과 값 대체 표가 같은 그룹을 「기타」로 판정하게 한 곳에서 만든다(WD-2058) */
export function groupScatterPoints(
  data: Record<string, unknown>[],
  groupBy: string,
  xs: (number | null)[],
  yKey: string | undefined,
): { name: string; data: { x: number; y: number }[] }[] {
  const groups = new Map<string, number[]>();
  data.forEach((row, i) => {
    const name = getScatterGroupLabel(row[groupBy]);
    const rows = groups.get(name);
    if (rows) rows.push(i);
    else groups.set(name, [i]);
  });
  return Array.from(groups.entries()).map(([name, rows]) => ({ name, data: scatterPoints(data, rows, xs, yKey) }));
}
