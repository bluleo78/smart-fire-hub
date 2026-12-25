/**
 * 결과 표 칸의 표시 문자열과 열 폭(글자 칸 수) 어림 — 쿼리 편집기 결과 표(WD-1283)와 표 차트 TableView(WD-1287)가 함께 쓴다.
 * 가상화로 일부 행만 그려도 열 폭이 흔들리지 않도록 전체 행 기준 폭을 같은 규칙으로 잡기 위해 한 곳에 둔다.
 */

/** 칸 하나가 차지하는 글자 칸 수 — 한글·전각 같은 넓은 글자는 2칸으로 센다(WD-1283 열 폭 추정용). */
export function displayWidth(text: string, limit: number): number {
  let w = 0;
  // 코드포인트 단위로 센다. 넓게 잡는 쪽이 열 폭이 흔들리지 않는 안전한 방향이다.
  // - U+1100 이상(한글·CJK·전각 등): 2칸
  // - 숫자: 1칸(1ch 가 곧 숫자 0 의 폭)
  // - 그 밖의 라틴·키릴 글자·기호: 1.6칸 — W·M·m 은 0 보다 약 1.5배 넓어 1칸으로 세면 아래쪽 행이 보일 때 열이 넓어진다
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    w += cp >= 0x1100 ? 2 : cp >= 0x30 && cp <= 0x39 ? 1 : 1.6;
    if (w >= limit) break; // limit 에 닿으면 폭이 상한이라 더 셀 필요 없다
  }
  return w;
}

/**
 * 칸에 보일 문자열. 서버 원문(exact, WD-105)이 있으면 그것을, null 이면 undefined(「-」 표시)를 돌려준다.
 * 열 폭 계산과 td 렌더가 같은 문자열을 쓰도록 한 곳에 둔다(WD-1283).
 */
export function cellText(val: unknown, exact: string | undefined): string | undefined {
  // 문자열일 때만 원문으로 본다 — 컬럼 이름이 constructor 같으면 원문 맵 조회가 상속 속성(함수)을 돌려준다(WD-1943)
  if (typeof exact === 'string') return exact;
  if (val == null) return undefined;
  return typeof val === 'object' ? JSON.stringify(val) : String(val);
}

/**
 * 열 폭 계산용 칸 폭(글자 칸 수, limit 상한). 렌더와 같은 문자열(cellText)을 세되,
 * 원문 없는 객체·배열(JSON 칸)은 JSON.stringify 로 끝까지 만들지 않고 jsonWidth 로 상한까지만 센다 —
 * 큰 jsonb 1000행이면 결과 도착 때 직렬화만으로 주 스레드를 오래 쓴다(WD-1283 리뷰 후속).
 */
export function cellWidth(val: unknown, exact: string | undefined, limit: number): number {
  if (typeof exact !== 'string' && val != null && typeof val === 'object') return jsonWidth(val, limit);
  const text = cellText(val, exact);
  // null 의 「-」 는 1칸
  return text === undefined ? 1 : displayWidth(text, limit);
}

/**
 * JSON.stringify(val) 의 표시 폭을 limit 에 닿을 때까지만 어림한다 — 조각(괄호·키·값)을 차례로 더하다 상한에 닿으면 멈추므로
 * 큰 객체도 앞부분만 본다. 짧은 값([1,2]·{"a":1})은 직렬화한 모양대로 세어 열이 쓸데없이 넓어지지 않는다.
 * 응답 JSON 을 파싱한 값만 오므로 toJSON·undefined·함수 같은 직렬화 특례는 다루지 않는다(폭 어림이라 어긋나도 열 폭만 조금 달라진다).
 * 문자열 값은 앞 limit 글자만 따옴표로 감싸 센다(상한을 넘는 부분은 폭에 영향이 없다).
 */
function jsonWidth(val: unknown, limit: number): number {
  let w = 0;
  /** 조각 하나를 더하고, 상한에 닿았으면 true */
  const add = (piece: string) => {
    w += displayWidth(piece, limit - w);
    return w >= limit;
  };
  const walk = (v: unknown): boolean => {
    if (v === null || typeof v !== 'object') return add(JSON.stringify(typeof v === 'string' ? v.slice(0, limit) : v) ?? 'null');
    if (Array.isArray(v)) {
      if (add('[')) return true;
      for (let i = 0; i < v.length; i++) {
        if ((i > 0 && add(',')) || walk(v[i])) return true;
      }
      return add(']');
    }
    if (add('{')) return true;
    const keys = Object.keys(v);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (add(`${i > 0 ? ',' : ''}${JSON.stringify(key)}:`) || walk((v as Record<string, unknown>)[key])) return true;
    }
    return add('}');
  };
  walk(val);
  return Math.min(w, limit);
}

/** 칸 가로 여백(px-3 = 12px * 2) 과 칸 최대 폭(max-w-[200px]) — 열 min-width 계산에 쓴다. */
export const CELL_PAD_PX = 24;
export const CELL_MAX_PX = 200;
/**
 * 이 칸 수 이상이면 min-width 가 200px 상한에 걸리므로 더 셀 필요 없다 — 긴 텍스트·JSON 스캔 비용을 줄인다.
 * 1ch(숫자 0 폭)는 14px 글자에서 약 7~8px 라 (200-24)px 는 약 23칸이다. 좁은 글꼴(1ch≈4.4px)에서도 상한에 닿도록 넉넉히 40 으로 둔다.
 */
export const WIDTH_SCAN_LIMIT = 40;

/** 행 높이 추정값(px) — text-sm 한 줄 + py-1.5 + border 기준. 렌더 뒤 measureElement 로 실제 높이로 보정된다(쿼리 편집기·표 차트 공용). */
export const ROW_ESTIMATE_PX = 33;
