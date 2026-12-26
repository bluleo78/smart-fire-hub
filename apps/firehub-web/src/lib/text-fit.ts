/**
 * 글자를 정해진 폭에 맞추는 도우미(WD-2057) — 그래프 이름 층과 히트맵 축 이름이 함께 쓴다.
 */

/** 이 코드 포인트부터는 전각(한글·한자 등)으로 어림한다 */
const WIDE_CODE_POINT = 0x1100;
/** canvas 가 없을 때 반각 글자 폭의 글꼴 크기 대비 비율 */
const NARROW_RATIO = 0.6;

/** maxWidth 를 넘으면 들어가는 만큼만 남기고 '…' 를 붙인다(이분 탐색) */
export function ellipsize(text: string, maxWidth: number, measure: (s: string) => number): string {
  if (measure(text) <= maxWidth) return text;
  const chars = Array.from(text);
  let fits = 0;
  let over = chars.length;
  while (over - fits > 1) {
    const mid = (fits + over) >> 1;
    if (measure(chars.slice(0, mid).join('') + '…') <= maxWidth) fits = mid;
    else over = mid;
  }
  return chars.slice(0, fits).join('').trimEnd() + '…';
}

/**
 * fontSize px 로 글자 폭을 재는 함수를 만든다(WD-2057). 글꼴(fontFamily)은 그려질 글자와 같게 넘긴다(WD-2075) —
 * 생략하면 sans-serif. canvas 를 쓸 수 없는 환경(시험 DOM 등)에서는
 * 글자 코드와 fontSize 로 어림한다 — 겹침을 피하려는 계산이 0 폭으로 무너지지 않게.
 */
export function createTextMeasurer(fontSize: number, fontFamily = 'sans-serif'): (text: string) => number {
  const ctx = document.createElement('canvas').getContext('2d');
  if (ctx) {
    return (text) => {
      ctx.font = `${fontSize}px ${fontFamily}`;
      return ctx.measureText(text).width;
    };
  }
  return (text) => {
    let width = 0;
    for (const char of text) width += char.codePointAt(0)! >= WIDE_CODE_POINT ? fontSize : NARROW_RATIO * fontSize;
    return width;
  };
}
