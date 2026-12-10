/**
 * HTTP 에러 판정 헬퍼. 컴포넌트가 아니라 순수 함수이므로 `.ts` lib 모듈에 둔다
 * (`.tsx` 컴포넌트 파일에 두면 react-refresh/only-export-components 위반).
 */
import axios from 'axios';
import type { FieldPath, FieldValues, UseFormSetError } from 'react-hook-form';

import type { ErrorResponse } from '@/types/platform';

/** axios 에러가 403 인지 판정한다. 화면마다 같은 조건을 다시 쓰지 않게 한곳에 둔다. */
export function isForbidden(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'response' in error &&
    (error as { response?: { status?: number } }).response?.status === 403
  );
}

/**
 * axios 에러 응답의 기계용 코드(`ErrorResponse.code`)를 읽는다(없거나 axios 에러가 아니면 `undefined`).
 * 같은 상태라도 코드에 따라 뜻이 다른 응답(예: 테넌트 생성의 저장소 접속 실패 422 와 다른 422, WD-1237 리뷰 후속)을
 * 화면이 axios 를 직접 다루지 않고 가르게 한다.
 */
export function errorCode(error: unknown): string | undefined {
  if (!axios.isAxiosError(error)) return undefined;
  // 프록시·옛 서버가 문자열이 아닌 code 를 보내도 string 으로 속이지 않는다.
  const code = (error.response?.data as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : undefined;
}

/**
 * axios 에러가 404 인지 판정한다. "존재하지 않음"과 "불러오지 못함(500/네트워크)"을 구별하는
 * 화면(예: 테넌트 상세)에서 쓴다 — 둘을 뭉뚱그리면 일시적 장애를 영구적인 "없음"으로 보여준다.
 */
export function isNotFound(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'response' in error &&
    (error as { response?: { status?: number } }).response?.status === 404
  );
}

/**
 * axios 에러에서 서버 메시지를 뽑는다. 서버가 프런트가 재현할 수 없는 판정을 하는 경우(예: "존재하지 않는
 * 사용자입니다", "운영자 계정은 비활성화할 수 없습니다") 그 문구를 그대로 실어야 한다.
 * 기본은 400 만 — 기존 호출(TenantCreatePage 등)의 의미를 바꾸지 않는다. 409 같은 상태 충돌도 서버 문구를
 * 보여 줘야 하는 화면(계정 비활성화, #784)은 statuses 로 넓힌다. 대상 상태가 아니거나 메시지가 없으면 `undefined`.
 */
export function serverMessage(error: unknown, statuses: number[] = [400]): string | undefined {
  if (!axios.isAxiosError(error)) return undefined;
  const status = error.response?.status;
  if (status === undefined || !statuses.includes(status)) return undefined;
  const message = (error.response?.data as ErrorResponse | undefined)?.message;
  // 빈 문자열도 "메시지 없음"으로 본다(호출부가 fallback 으로 넘어가도록).
  return message ? message : undefined;
}

/** Bean Validation 400 의 기계용 코드(WD-640) — api GlobalExceptionHandler.VALIDATION_FAILED_CODE 와 같은 값. */
export const VALIDATION_FAILED_CODE = 'VALIDATION_FAILED';

/**
 * axios 400 에러에서 Bean Validation 필드 오류(`errors`: 필드 → 한국어 문구)를 뽑는다(WD-311).
 * `message` 는 필드명이 없는 일반 문구(「입력값이 올바르지 않습니다.」, 구버전 서버는 영어 「Validation failed」)라 무엇을 고칠지 알 수 없다 —
 * 화면은 이 맵으로 해당 칸에 문구를 단다. 필드 오류가 없으면 `undefined`.
 * code 가 없거나 검증 실패 코드일 때만 사람용 문구다 — 다른 코드의 errors 는 화면 분기용 기계 값(details)이라 칸에 달지 않는다(WD-640).
 */
export function serverFieldErrors(error: unknown): Record<string, string> | undefined {
  if (!axios.isAxiosError(error) || error.response?.status !== 400) return undefined;
  const data = error.response?.data as ErrorResponse | undefined;
  if (data?.code != null && data.code !== VALIDATION_FAILED_CODE) return undefined;
  const errors = data?.errors;
  return errors && Object.keys(errors).length > 0 ? errors : undefined;
}

/**
 * Bean Validation 400 의 필드 오류를 폼에 단다(WD-654). 폼이 아는 칸(`knownFields`)은 그 칸 아래로 `setError`, 폼 칸이 없는 키
 * (클래스 단위 제약 `_global`, 서버에만 있는 필드)의 문구는 버리지 않고 한 문장으로 이어 돌려준다 — 호출자가 폼 상단 등 칸 밖에 보인다.
 * `options.dropFields` 에 든 키는 보낸 값과 다른 오류라 지금 폼에 붙이지 않는다(WD-1217) — 칸에도 칸 밖 줄에도 남기지 않는다.
 * **`dropFields` 에는 호출자가 보낸 값과 지금 값을 비교해 낡다고 본 키만 넣는다**(WD-1235 · 리뷰 후속 #1548 지적 3) —
 * 낡지 않은 키까지 집어 넣으면 칸 밖 문구가 통째로 사라진다. 그 비교는 호출부(TenantCreatePage `staleServerFieldKeys`)가 맡고,
 * 이 함수는 `dropFields` 에 든 키를 칸 밖 키여도 같은 규칙으로 버린다(달라진 칸 밖 키의 문구도 남지 않게).
 *
 * @returns 검증 400 이 아니면 `undefined`(호출자는 다른 처리로 넘어간다). 맞으면 폼 칸 밖 문구를 이은 문자열 — 없으면 빈 문자열.
 */
export function applyServerFieldErrors<T extends FieldValues>(
  error: unknown,
  setError: UseFormSetError<T>,
  knownFields: readonly FieldPath<T>[],
  options?: { shouldFocus?: boolean; dropFields?: readonly string[] },
): string | undefined {
  const fieldErrors = serverFieldErrors(error);
  if (!fieldErrors) return undefined;
  const rest: string[] = [];
  Object.entries(fieldErrors).forEach(([field, message]) => {
    // 보낸 값과 다른 칸의 문구는 지금 폼에 붙이지 않는다(WD-1217) — 칸에도 줄에도 남기지 않는다.
    if (options?.dropFields?.some((name) => name === field)) return;
    const known = knownFields.find((name) => name === field);
    if (known) setError(known, { message }, { shouldFocus: options?.shouldFocus ?? false });
    else rest.push(message);
  });
  return rest.join(' ');
}

/** axios 에러가 4xx 인지 판정한다. 재시도 정책(main.tsx)이 상태코드별로 결정을 내리는 데 쓴다. */
export function isClientError(error: unknown): boolean {
  const status =
    typeof error === 'object' &&
    error !== null &&
    'response' in error &&
    (error as { response?: { status?: number } }).response?.status;
  return typeof status === 'number' && status >= 400 && status < 500;
}

/**
 * 목록 첫 조회 실패 행(TableErrorRow)에 보일 문구 (WD-1351, 웹 listLoadErrorProps 의 문구 부분).
 * 서버가 사유(`response.data.message`)를 주면 상태와 무관하게 그대로 보이고(예: 500 「DB 연결 실패」), 없거나 비어 있거나
 * axios 오류가 아니면 「<noun> 목록을 불러오지 못했습니다.」 로 대체한다. 403 은 호출부가 따로 다룬다(isForbidden).
 * @param noun 목록 대상 이름(예: '테넌트')
 */
export function listLoadErrorMessage(error: unknown, noun: string): string {
  if (axios.isAxiosError(error)) {
    const message = (error.response?.data as { message?: unknown } | undefined)?.message;
    if (typeof message === 'string' && message.trim() !== '') return message;
  }
  return `${noun} 목록을 불러오지 못했습니다.`;
}
