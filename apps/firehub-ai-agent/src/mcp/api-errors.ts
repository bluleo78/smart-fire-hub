/** 서버 편집 충돌 코드(WD-576) — firehub-api EditConflictException.CODE 와 같은 값. */
const EDIT_CONFLICT_CODE = 'EDIT_CONFLICT';

/** api-client 인터셉터가 던진 오류가 편집 충돌(409 + EDIT_CONFLICT)인가. 편집 충돌을 풀어 알리는 도구들이 함께 쓴다(WD-1887). */
export function isEditConflictError(error: unknown): boolean {
  const e = error as { status?: unknown; response?: { data?: { code?: unknown } } } | undefined;
  return e?.status === 409 && e?.response?.data?.code === EDIT_CONFLICT_CODE;
}
