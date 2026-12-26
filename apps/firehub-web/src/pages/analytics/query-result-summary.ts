import type { AnalyticsQueryResult } from '@/types/analytics';

/**
 * 쿼리 실행 결과를 한 문장으로 요약한다 (WD-1264 — 스크린리더가 실행 결과를 알리도록 쓴다).
 *
 * - 오류 결과는 빈 문자열을 돌려준다. 오류 문장은 호출 측이 따로 알린다.
 * - SELECT 는 행 수(잘렸으면 상위 행 수 포함)와 실행 시간을 말하고, 0행이면 결과가 없다고 말한다.
 * - SELECT 가 아닌 문은 처리된 행 수(affectedRows)를 말한다.
 *
 * 문장 형식은 QueryEditorPage 의 화면 안내 문구와 맞춘다(WD-1190 빈 상태 문구 기준).
 */
export function describeQueryResult(
  // (WD-2038) 요약에 쓰는 필드만 받는다 — 데이터 탭의 SqlQueryResponse(잘림 표시 없음)도 그대로 넘길 수 있게.
  result: Pick<AnalyticsQueryResult, 'error' | 'queryType' | 'rows' | 'affectedRows' | 'executionTimeMs'> & {
    truncated?: boolean;
  },
): string {
  // 오류 결과는 요약하지 않는다 — 빈 문자열이면 호출 측이 안내를 건너뛴다.
  if (result.error) {
    return '';
  }

  // SELECT 가 아닌 문(UPDATE·INSERT 등)은 처리 행 수로 말한다.
  if (result.queryType !== 'SELECT') {
    return `${result.affectedRows}개 행이 처리되었습니다. (${result.executionTimeMs}ms)`;
  }

  // SELECT 0행: 컬럼명만 있어도 결과가 없는 것으로 본다(서버는 0행에도 컬럼을 내려준다).
  if (result.rows.length === 0) {
    return `쿼리 실행 완료 — 결과가 없습니다. (${result.executionTimeMs}ms)`;
  }

  // 결과가 잘렸으면 화면 표와 같이 "상위 N행"을 덧붙여 전체가 아님을 알린다.
  const rowText = result.truncated
    ? `${result.rows.length}행 (상위 ${result.rows.length}행)`
    : `${result.rows.length}행`;
  return `쿼리 실행 완료 — ${rowText}, ${result.executionTimeMs}ms`;
}
