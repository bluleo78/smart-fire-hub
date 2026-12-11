/** 서버·실행기가 아는 로드 전략 표준 이름. */
const KNOWN_LOAD_STRATEGIES = new Set(['REPLACE', 'APPEND', 'MERGE']);

/**
 * 로드 전략 값을 표준 이름(REPLACE·APPEND·MERGE)으로 맞춘다.
 * DB 에는 레거시 저장값(소문자 append, 해석할 수 없는 upsert 등)이 남아 있어 표시·검증·저장이 모두 같은 규칙을 써야 한다.
 * 대소문자는 무시하고, 값이 없으면 서버 기본값과 같은 REPLACE 로 본다. 세 값 어느 것도 아닌 값은 그 스텝을 실제로 돌리는 실행기와
 * 같게 해석한다(WD-1316 리뷰 후속) — SQL 러너는 REPLACE 로 폴백하고, PYTHON(운영 — 실행기 켬)·API_CALL·AI_CLASSIFY 는 「원문이
 * REPLACE 가 아니면 추가」라 APPEND 다(실행기를 끈 로컬 PYTHON 경로만 REPLACE — WD-1447, 운영 경로에 맞춘다).
 * 실행기와 다르게 보여 주면 설명만 바꾼 저장 한 번에 적재 방식이 바뀌어(예: 추가 → 교체) 쌓인 출력이 지워진다. 서버는 표준 이름으로 저장한다.
 */
export function normalizeLoadStrategy(value: string | null | undefined, scriptType?: string | null): string {
  const upper = (value ?? 'REPLACE').toUpperCase();
  if (KNOWN_LOAD_STRATEGIES.has(upper)) return upper;
  return scriptType === 'PYTHON' || scriptType === 'API_CALL' || scriptType === 'AI_CLASSIFY'
    ? 'APPEND'
    : 'REPLACE';
}
