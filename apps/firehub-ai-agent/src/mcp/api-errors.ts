/** 서버 편집 충돌 코드(WD-576) — firehub-api EditConflictException.CODE 와 같은 값. */
const EDIT_CONFLICT_CODE = 'EDIT_CONFLICT';

/** 검수 승인 중 속성 정의 변경 코드(WD-1935) — firehub-api ReviewPropertyChangedException.CODE 와 같은 값. */
const REVIEW_PROPERTY_CHANGED_CODE = 'REVIEW_PROPERTY_CHANGED';

/** api-client 인터셉터가 던진 오류가 주어진 코드의 409 인가. */
function isConflictWithCode(error: unknown, code: string): boolean {
  const e = error as { status?: unknown; response?: { data?: { code?: unknown } } } | undefined;
  return e?.status === 409 && e?.response?.data?.code === code;
}

/** api-client 인터셉터가 던진 오류가 편집 충돌(409 + EDIT_CONFLICT)인가. 편집 충돌을 풀어 알리는 도구들이 함께 쓴다(WD-1887). */
export function isEditConflictError(error: unknown): boolean {
  return isConflictWithCode(error, EDIT_CONFLICT_CODE);
}

/** 검수 승인 중 속성 정의가 바뀌어 난 409 인가. 승인 도구가 이 오류만 정의를 뺀 안내로 바꾼다(WD-1935). */
export function isReviewPropertyChangedError(error: unknown): boolean {
  return isConflictWithCode(error, REVIEW_PROPERTY_CHANGED_CODE);
}
