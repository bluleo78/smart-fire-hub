/**
 * 로드 전략 값을 표준 이름(REPLACE·APPEND·MERGE)으로 맞춘다.
 * DB 에는 레거시 소문자 저장값(append 등)이 남아 있어 표시·검증·저장이 모두 같은 규칙으로 대문자를 써야 한다 —
 * 서버는 일반 스텝을 enum 이름으로만 받고, 가린 스텝은 저장값과 대소문자 없이 비교해 저장값을 유지한다(WD-1316 리뷰).
 * 값이 없으면 서버 기본값과 같은 REPLACE 로 본다.
 */
export function normalizeLoadStrategy(value: string | null | undefined): string {
  return (value ?? 'REPLACE').toUpperCase();
}
