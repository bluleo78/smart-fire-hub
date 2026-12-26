// 서버와 같은 유니코드 공백 한 글자.
const EDGE_SPACE = /\p{White_Space}/u;

/**
 * 문자열 앞뒤의 유니코드 공백을 걷는다 — 서버 TextRules.strip((?U)\s)과 같은 White_Space 기준이다(WD-1162, WD-2070).
 * JS trim() 은 U+0085·U+FEFF 에서 서버와 어긋난다. 정규식 `\s+$` 꼴은 값 가운데의 긴 공백에서 제곱 시간이 걸려,
 * 정규식 치환 대신 양끝에서 훑는다. White_Space 글자는 모두 BMP 라 코드 유닛 단위로 봐도 된다.
 */
export function stripEdgeSpace(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && EDGE_SPACE.test(value[start])) start += 1;
  while (end > start && EDGE_SPACE.test(value[end - 1])) end -= 1;
  return value.slice(start, end);
}
