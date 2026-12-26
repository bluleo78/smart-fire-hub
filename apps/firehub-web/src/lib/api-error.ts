import axios from 'axios';
import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';
import { toast } from 'sonner';

import type { ErrorResponse } from '@/types/auth';

/** Bean Validation 400 의 기계용 코드(WD-640) — api GlobalExceptionHandler.VALIDATION_FAILED_CODE 와 같은 값. */
export const VALIDATION_FAILED_CODE = 'VALIDATION_FAILED';

/**
 * errors 가 사람이 읽는 필드 문구인가 — 코드가 없거나(구 응답·임포트 행 오류 등) 검증 실패 코드면 그렇다(WD-640).
 * 그 밖의 코드가 있으면 errors 는 화면 분기용 기계 값(details)이다(#787).
 */
function hasHumanFieldErrors(errData: ErrorResponse): boolean {
  return errData.code == null || errData.code === VALIDATION_FAILED_CODE;
}

/**
 * ErrorResponse 에서 사용자에게 보여 줄 메시지를 고른다.
 *
 * errors 는 (a) 코드 없는 검증 실패(사람이 읽는 문장)와 (b) CodedApiException 의 details(화면 분기용
 * 기계 값, 예: {userId:"5"})로 쓰인다(#787). 토스트에 "5" 가 뜨면 안 되므로 (b)의 code 가 있으면 errors 를 건너뛰고
 * message → fallback 순으로 고른다. 검증 실패 코드(VALIDATION_FAILED, WD-640)는 (a)라 errors 를 쓴다.
 * axios 를 쓰지 않는 fetch 경로(AI 채팅 SSE, WD-550)도 같은 규칙을 쓰도록 export 한다.
 */
export function pickBestMessage(errData: ErrorResponse, fallback: string): string {
  if (hasHumanFieldErrors(errData) && errData.errors) {
    const messages = Object.values(errData.errors).filter((m) => m);
    // 토스트는 첫 오류만 보이므로 나머지 개수를 붙인다 — 「필수 입력값입니다. (외 2건)」(WD-640). 토스트만 쓰는 화면은 칸 아래 문구가
    // 없어 여러 칸이 틀려도 하나만 고치고 다시 실패하기 쉬웠다. 필드 키(name·tableName)는 영어 식별자라 붙이지 않는다 — 어느 칸인지는
    // DTO 의 명시 문구가 말하고, 서버가 errors 를 필수값 우선·필드 이름 순(필드 없는 오류는 맨 뒤)으로 고정해 첫 문구도 요청마다 같다.
    if (messages.length > 0) {
      return messages.length > 1 ? `${messages[0]} (외 ${messages.length - 1}건)` : messages[0];
    }
  }
  return errData.message || fallback;
}

/** 사용자 바뀜 안내 문구 — UserSwitchedError 와 extractApiError 가 같은 문구를 보이도록 한 곳에 둔다 (WD-1142). */
export const USER_SWITCHED_MESSAGE = '다른 사용자로 로그인되어 화면을 다시 엽니다.';

/**
 * 갱신 결과가 이 탭의 사용자와 다른 사용자의 것이라 새 토큰을 쓰지 않고 끝냈음을 나타낸다 (WD-1122).
 * client.ts 가 던진다 — api-error 가 client 를 import 하면 순환이 되어 여기에 두고, 모두 여기서 import 한다.
 * 화면은 곧 `/` 로 다시 열리므로 handleApiError 는 이 오류에 토스트를 띄우지 않는다.
 */
export class UserSwitchedError extends Error {
  constructor() {
    super(USER_SWITCHED_MESSAGE);
    this.name = 'UserSwitchedError';
  }
}

/**
 * 다른 사용자 감지로 끝난 오류인지 (WD-1122) — UserSwitchedError 자신이거나, 그것을 `cause` 로 감싼 오류(TokenRefreshError)다.
 * client.ts 를 import 하면 순환이 되므로 `cause` 를 일반적으로 검사한다.
 */
export function isUserSwitchedError(e: unknown): boolean {
  if (e instanceof UserSwitchedError) return true;
  return e instanceof Error && e.cause instanceof UserSwitchedError;
}

/**
 * 이름 겹침 재시도 소진(WD-837) — 시도 상한(NAME_RETRY_MAX_ATTEMPTS) 안에서 비어 있는 이름을 찾지 못했다.
 * 서버 409 문구는 사용자가 이름을 쓴 적 없는 복제·파생 이름에서 뜻이 어긋나므로, 호출부가 정한 안내를 message 로 담고
 * extractApiError·extractApiErrorAsync 가 그대로 보여 준다(instanceof).
 */
export class NameRetryExhaustedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NameRetryExhaustedError';
  }
}

/**
 * 목록이 화면이 한 번에 읽는 상한을 넘음(WD-1321 리뷰 후속) — 쪽을 이어 읽다 상한에 닿아 목록을 모두 받지 못했다.
 * 다시 읽어도 같은 상한에 닿으므로 쿼리 자동 재시도(lib/query-client.ts)와 「다시 시도」(isRetryableLoadError)에서 빼고,
 * extractApiError 가 일반 실패 문구 대신 이 message(몇 건을 넘었는지)를 그대로 보여 준다.
 */
export class ListLimitExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ListLimitExceededError';
  }
}

/**
 * 복제 이름을 끝내 정하지 못함(WD-834) — 복제 전용 안내 문구를 담은 NameRetryExhaustedError.
 */
export class CloneNameExhaustedError extends NameRetryExhaustedError {
  constructor() {
    super('복사본 이름을 정하지 못했습니다. 쓰지 않는 복사본을 지우거나 원본 이름을 바꾼 뒤 다시 복제하세요.');
    this.name = 'CloneNameExhaustedError';
  }
}

/**
 * Axios 에러에서 백엔드 ErrorResponse.message를 추출한다.
 * responseType: 'blob' 요청에서 서버가 에러를 반환하면 error.response.data가
 * Blob 형태로 오므로, 이를 텍스트로 읽어 JSON 파싱을 시도한다.
 */
export function extractApiError(error: unknown, fallback: string): string {
  // 사용자 바뀜(WD-1142) — 호출부 실패 문구 대신 화면이 곧 다시 열린다는 안내를 보인다.
  if (isUserSwitchedError(error)) return USER_SWITCHED_MESSAGE;
  // 이름 재시도 소진(WD-834·WD-837) — 서버 문구 대신 호출부가 정한 안내를 보인다.
  if (error instanceof NameRetryExhaustedError) return error.message;
  // 목록 상한 초과(WD-1321) — 몇 건을 넘었는지 알리는 안내를 그대로 보인다.
  if (error instanceof ListLimitExceededError) return error.message;
  if (axios.isAxiosError(error) && error.response?.data) {
    const data = error.response.data;
    // responseType: 'blob' 요청의 에러 응답은 Blob 형태로 전달된다
    if (data instanceof Blob) {
      // 동기 콘텍스트에서는 fallback 반환 — 비동기 변환은 extractApiErrorAsync 사용
      return fallback;
    }
    const errData = data as ErrorResponse;
    return pickBestMessage(errData, fallback);
  }
  return fallback;
}

/**
 * Blob 응답 타입을 포함한 비동기 에러 메시지 추출.
 * responseType: 'blob' API 호출의 catch 블록에서 사용한다.
 */
export async function extractApiErrorAsync(
  error: unknown,
  fallback: string,
): Promise<string> {
  // 사용자 바뀜(WD-1142) — 동기판과 같은 안내를 보인다.
  if (isUserSwitchedError(error)) return USER_SWITCHED_MESSAGE;
  if (error instanceof NameRetryExhaustedError) return error.message;
  if (axios.isAxiosError(error) && error.response?.data) {
    const data = error.response.data;
    if (data instanceof Blob) {
      try {
        const text = await data.text();
        const parsed = JSON.parse(text) as ErrorResponse;
        return pickBestMessage(parsed, fallback);
      } catch {
        return fallback;
      }
    }
    const errData = data as ErrorResponse;
    return pickBestMessage(errData, fallback);
  }
  return fallback;
}

/** {@link mapFieldErrors} 결과 — 어느 칸에 오류를 붙였는지와 폼이 모르는 필드의 문구(공백으로 이음, 없으면 빈 문자열). */
export interface MappedFieldErrors {
  setFields: string[];
  unknownMessage: string;
}

/**
 * 400 필드 오류 중 폼이 아는 필드만 setError 하고, 붙인 칸과 모르는 필드 문구를 돌려준다(WD-865).
 *
 * root 를 그리지 않는 화면(대화상자·상세 화면)은 모르는 필드 문구를 자기 오류 영역으로 보내야 하고, 어느 칸에 붙었는지로
 * 포커스를 정한다 — 그래서 호출부가 응답을 다시 훑지 않게 이 정보를 그대로 돌려준다. 필드 오류 400 이 아니거나
 * 보일 문구가 하나도 없으면(errors 가 {} 이거나 문구가 모두 빈 값) null — 호출부가 「빈 결과」를 따로 가려내지 않게 한다.
 */
export function mapFieldErrors<T extends FieldValues>(
  error: unknown,
  setError: UseFormSetError<T>,
  fields: readonly string[],
): MappedFieldErrors | null {
  if (!axios.isAxiosError(error) || error.response?.status !== 400) return null;
  const data = error.response.data as ErrorResponse | undefined;
  if (!data?.errors || !hasHumanFieldErrors(data)) return null;

  const entries = Object.entries(data.errors).filter(([, message]) => message);
  const setFields: string[] = [];
  const unknownMessages: string[] = [];
  for (const [field, message] of entries) {
    if (fields.includes(field)) {
      setError(field as Path<T>, { message });
      setFields.push(field);
    } else {
      unknownMessages.push(message);
    }
  }
  if (setFields.length === 0 && unknownMessages.length === 0) return null;
  return { setFields, unknownMessage: unknownMessages.join(' ') };
}

/**
 * Bean Validation 400(code 없음 또는 VALIDATION_FAILED, 필드별 errors)을 폼 필드 오류로 옮긴다 (WD-270, WD-640).
 *
 * 폼 상단 오류 한 줄만으로는 어느 칸이 문제인지 알 수 없으므로, 폼이 아는 필드(fields)는 해당 입력 아래에 표시한다.
 * 폼이 모르는 필드의 문구는 버리지 않고 root(폼 상단)로 모은다 — 서버 DTO 에 필드가 늘어도 문구가 조용히 사라지지 않게.
 * code 가 있는 errors 는 화면 분기용 기계 값(#787)이라 건드리지 않는다.
 *
 * @returns 하나라도 setError 했으면 true — 호출부는 이때 자체 폴백 문구를 건너뛴다.
 */
export function applyFieldErrors<T extends FieldValues>(
  error: unknown,
  setError: UseFormSetError<T>,
  fields: readonly string[],
): boolean {
  const mapped = mapFieldErrors(error, setError, fields);
  if (!mapped) return false;
  if (mapped.unknownMessage) setError('root', { message: mapped.unknownMessage });
  return mapped.setFields.length > 0 || mapped.unknownMessage !== '';
}

export function handleApiError(error: unknown, fallback: string): void {
  // 다른 사용자 감지(WD-1122) — 페이지가 곧 다시 열리므로 오류 토스트를 띄우지 않는다.
  if (isUserSwitchedError(error)) return;
  toast.error(extractApiError(error, fallback));
}

/**
 * 늦은 실패 알림(WD-1889) — 창을 닫았거나 화면을 떠난 뒤의 실패는 어느 대상인지 알 수 없으므로 `failure`(마침표 없는
 * 문장, 예: 「지식 모델 「화재」 생성에 실패했습니다」)에 서버 사유를 붙여 알린다. 사유가 없으면 마침표만 붙인다.
 * 서버 사유가 「…: 대상 이름」으로 끝나는 화면은 `targetName` 을 넘긴다 — 이름이 두 번 나오지 않게 그 꼬리를 뗀다 (WD-1898).
 */
export function handleLateApiError(error: unknown, failure: string, targetName?: string): void {
  // handleApiError 와 같다 — 다른 사용자 감지(WD-1122)는 알리지 않는다.
  if (isUserSwitchedError(error)) return;
  let reason = extractApiError(error, '');
  const nameSuffix = `: ${targetName}`;
  if (targetName && reason.endsWith(nameSuffix)) reason = reason.slice(0, -nameSuffix.length);
  toast.error(reason ? `${failure} — 사유: ${reason}` : `${failure}.`);
}

/**
 * Blob responseType 요청의 에러를 처리하고 토스트로 표시한다.
 */
export async function handleApiErrorAsync(
  error: unknown,
  fallback: string,
): Promise<void> {
  // 다른 사용자 감지(WD-1122) — 페이지가 곧 다시 열리므로 오류 토스트를 띄우지 않는다.
  if (isUserSwitchedError(error)) return;
  const message = await extractApiErrorAsync(error, fallback);
  toast.error(message);
}

/**
 * 성공(2xx) 응답인데 기대한 본문이 없음(WD-693) — 예: 차트 데이터 응답이 null·빈 본문. 화면이 「받은 데이터 없음 = 아직 조회 중」으로 보고
 * 스피너에 멈추지 않도록 조회 함수가 이 오류로 바꿔 일반 실패 안내로 보낸다. 서버 응답 오류가 아니라 extractApiError 는 호출부의 일반 문구를 쓴다.
 */
export class EmptyResponseError extends Error {
  constructor(what: string) {
    super(`${what} 응답에 본문이 없습니다`);
    this.name = 'EmptyResponseError';
  }
}

/**
 * 빈 성공 응답 오류인가(WD-693) — 같은 요청을 곧바로 다시 보내도 같은 응답일 가능성이 커, 전역 쿼리 재시도(lib/query-client.ts)가 403·429 처럼 다시
 * 시도하지 않고 화면 안내(「다시 시도」)로 넘기는 데 쓴다.
 */
export function isEmptyResponseError(error: unknown): boolean {
  return error instanceof EmptyResponseError;
}

/** 권한 부족(403) 응답인가 — 목록 조회 실패를 「데이터 없음」과 구분해 권한 안내를 보일 때 쓴다 (WD-122). */
export function isForbiddenError(error: unknown): boolean {
  return axios.isAxiosError(error) && error.response?.status === 403;
}

/**
 * 목록 첫 조회 실패 행(TableErrorRow)에 넘길 문구·톤 (WD-978).
 * 403 은 다시 해도 같은 권한 문제라 흐린 톤의 권한 안내로, 그 밖은 서버 사유(없으면 「<대상> 목록을 불러오지 못했습니다.」)로 보인다 —
 * 목록마다 같은 삼항식을 복사하면 문구·톤이 화면마다 갈라지므로 한 곳에서 정한다.
 * @param noun 목록 대상 이름(예: '쿼리', 'API 연결') — 「<noun> 목록을 …」 문구에 들어간다
 */
export function listLoadErrorProps(error: unknown, noun: string): { tone: 'error' | 'muted'; message: string } {
  if (isForbiddenError(error)) {
    return { tone: 'muted', message: `${noun} 목록을 볼 권한이 없습니다. 관리자에게 권한을 요청하세요.` };
  }
  return { tone: 'error', message: extractApiError(error, `${noun} 목록을 불러오지 못했습니다.`) };
}

/**
 * 상세 화면 진입 조회 실패 안내(ResourceLoadError)에 넘길 제목·사유·재시도 가능 여부 (WD-1228).
 * 404(와 잘못된 id)는 호출부가 「찾을 수 없음」으로 따로 보이므로 여기 오지 않는다 — 그 밖의 실패를 「없음」으로 오해하지 않게 가른다.
 * 403 은 다시 해도 같은 권한 문제라 재시도 없이 권한 안내만(사용자 전환 오류도 재시도 없음), 그 밖은 서버 사유(없으면 「잠시 후 다시 시도해 주세요.」)를 보인다.
 * 재시도 버튼은 다시 하면 나아질 수 있는 실패(5xx·네트워크 끊김·408·429)에만 준다 — 400·409 같은 다른 4xx 는 다시 해도 같은
 * 응답이라(isClientError) 누를 때마다 같은 실패만 되풀이된다.
 * @param noun 상세 대상 이름(예: '쿼리', '차트') — 제목 문구에 들어간다
 */
export function entryLoadErrorProps(
  error: unknown,
  noun: string,
): { title: string; description: string; retryable: boolean } {
  if (isForbiddenError(error)) {
    return { title: `${noun} 열람 권한이 없습니다.`, description: '관리자에게 권한을 요청하세요.', retryable: false };
  }
  return {
    title: `${noun} 정보를 불러오지 못했습니다.`,
    description: extractApiError(error, '잠시 후 다시 시도해 주세요.'),
    // 사용자 전환으로 끝난 오류(UserSwitchedError·그것을 감싼 TokenRefreshError)는 화면을 다시 열 일이라 다시 해도 같다 (WD-1122)
    retryable: isRetryableLoadError(error),
  };
}

/**
 * 조회 실패에 「다시 시도」를 줄 만한가 (WD-1250) — 다시 하면 나아질 수 있는 실패(5xx·네트워크 끊김·408·429)만 true.
 * 400·404 같은 다른 4xx(isClientError)와 사용자 전환으로 끝난 오류는 다시 해도 같은 결과라 false 다.
 * 상세 진입(entryLoadErrorProps)·스마트 작업 목록·리포트 양식 탭이 같은 규칙을 쓰도록 한 곳에 둔다.
 */
export function isRetryableLoadError(error: unknown): boolean {
  // 목록 상한 초과(ListLimitExceededError)도 다시 읽으면 같은 상한에 닿는다(WD-1321)
  return !isClientError(error) && !isUserSwitchedError(error) && !(error instanceof ListLimitExceededError);
}

/**
 * 401(인증 거절) 응답인지 — axios 오류이고 상태가 401 일 때만 true (WD-830).
 *
 * <p>refresh 가 401 로 거절되면 세션이 만료된 것이지만, 네트워크 오류·5xx 는 서버 사정이라 만료로 보면 안 된다.
 */
export function isUnauthorizedError(error: unknown): boolean {
  return axios.isAxiosError(error) && error.response?.status === 401;
}

/**
 * 찾을 수 없음(404) 응답인가 (WD-162).
 * 스마트 작업 리포트·실행 조회는 「없음」과 「작업 작성자가 아님」을 똑같이 404 로 숨기므로, 화면이 두 경우를 함께 말하는 안내를 고를 때 쓴다.
 */
export function isNotFoundError(error: unknown): boolean {
  return axios.isAxiosError(error) && error.response?.status === 404;
}

/**
 * 대상을 더 보여 줄 수 없는 오류인지(WD-1446) — 다른 곳에서 지워졌거나(404) 권한이 사라졌으면(403) 참.
 * 목록 이동 효과와 충돌 창 「다시 불러오기」들이 같은 기준을 쓰게 한 곳에 둔다.
 */
export function isGoneError(error: unknown): boolean {
  return isNotFoundError(error) || isForbiddenError(error);
}

/**
 * 다시 해도 같은 결과인 클라이언트 오류(4xx) 응답인가 (WD-1029) — 보관한 작업을 이어 가지 않을 때 쓴다.
 * 408(시간 초과)·429(요청이 너무 많음)는 잠시 뒤 다시 하면 될 수 있어 5xx 처럼 일시 장애로 보고 빼낸다.
 */
export function isClientError(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false;
  const status = error.response?.status;
  if (status === 408 || status === 429) return false;
  return status !== undefined && status >= 400 && status < 500;
}

/**
 * 요청이 너무 많음(429) 응답인가 (WD-686) — 화면 쿼리 동시 실행 상한(QUERY_CONCURRENCY_LIMIT)처럼 「실행 중인 것이 끝난 뒤」 다시 하라는
 * 거절이라, 곧바로 자동 재시도하면 같은 상한에 또 걸린다. 전역 쿼리 재시도(lib/query-client.ts)가 403 처럼 다시 시도하지 않는 데 쓴다.
 */
export function isTooManyRequestsError(error: unknown): boolean {
  return axios.isAxiosError(error) && error.response?.status === 429;
}

/**
 * 충돌(409) 응답인가 (WD-367) — 요청 사이 다른 탭·사람이 같은 것을 먼저 바꿔 서버 상태와 화면이 어긋났다(예: 이미 대시보드에 추가된 차트).
 * 코드까지 보는 편집 충돌은 isEditConflict 를 쓴다.
 */
export function isConflictError(error: unknown): boolean {
  return axios.isAxiosError(error) && error.response?.status === 409;
}

/**
 * 잘못된 요청(400) 응답인가 (WD-819) — 서버가 입력값을 받아들이지 않았다(예: 이미 있는 역할 이름은 409 가 아니라 400).
 * 서버가 검증하는 칸이 하나뿐인 요청의 400 은 그 칸의 문제로 보고 칸 오류로 잇는 데 쓴다.
 */
export function isBadRequestError(error: unknown): boolean {
  return axios.isAxiosError(error) && error.response?.status === 400;
}

/** 워크스페이스 멤버가 아닌 사용자 404 의 코드(WD-288) — api UserNotFoundException.NOT_IN_WORKSPACE_CODE 와 같은 값. */
export const USER_NOT_IN_WORKSPACE_CODE = 'USER_NOT_IN_WORKSPACE';

/** 그 404 의 안내 문구(WD-288) — api UserNotFoundException.NOT_IN_WORKSPACE_MESSAGE 와 같다. 서버 message 가 없을 때의 대체 문구로 쓴다. */
export const MEMBER_GONE_MESSAGE = '이 워크스페이스에서 찾을 수 없는 사용자입니다. 이미 제거되었을 수 있습니다.';

/**
 * HTML 리포트가 없는 실행의 404 문구 (WD-1096).
 * 서버(WD-1088 ProactiveJobController MSG_HTML_REPORT_MISSING)가 HTML 없는 실행에 주는 404 문구와 같은 값이어야 한다.
 */
export const REPORT_HTML_MISSING_MESSAGE = '이 실행에는 HTML 리포트가 없습니다.';

/**
 * 리포트 HTML 을 불러오지 못했을 때의 고정 안내 (WD-1098).
 * 서버가 사용자용 원인을 주지 않은 오류(5xx·403·네트워크 등)에 쓴다 — 서버 원문은 내부 문구일 수 있어 보이지 않는다.
 */
export const REPORT_LOAD_ERROR_MESSAGE = '리포트를 불러올 수 없습니다.';

/**
 * 실행 리포트 HTML 조회 404 가 「HTML 리포트 없음」인가 (WD-1096).
 * 이 404 는 작성자 확인을 통과한 뒤라 문구를 그대로 보여도 된다. 같은 404 라도 작업 없음·작성자 아님은 서버가
 * 내부 문구(작업 id 포함)를 주므로 보이면 안 된다 — 서버가 구분 code 를 주지 않아 문구로 가른다.
 */
export function isReportHtmlMissing(error: unknown): boolean {
  return (
    axios.isAxiosError(error) &&
    error.response?.status === 404 &&
    (error.response.data as ErrorResponse | undefined)?.message === REPORT_HTML_MISSING_MESSAGE
  );
}

/**
 * 사용자 관리 대상이 이 워크스페이스의 멤버가 아니라는 404 인가(WD-288) — 열어 둔 사이 다른 관리자가 제거한 경우다.
 * 상태 코드만 보지 않고 code 까지 봐서, 없는 경로·역할 같은 다른 404 를 「제거된 멤버」로 오인하지 않는다.
 */
export function isMemberGoneError(error: unknown): boolean {
  return (
    axios.isAxiosError(error) &&
    error.response?.status === 404 &&
    (error.response.data as ErrorResponse | undefined)?.code === USER_NOT_IN_WORKSPACE_CODE
  );
}

/**
 * 로그인 자격 증명 오류(아이디·비밀번호 불일치)인가(WD-572) — 다시 입력할 비밀번호 칸으로 포커스를 옮길지 판단한다.
 * api 는 자격 증명 오류를 code 없는 401(InvalidCredentialsException)로, 같은 401 이라도 다른 이유(비활성 계정 ACCOUNT_DEACTIVATED, WD-278)는
 * code 를 실어 준다 — 그래서 code 가 있으면 비밀번호 문제가 아니다. 본문이 비어 있는 401 도 자격 증명 오류로 본다.
 * 잠금(429)·서버 오류(5xx)·네트워크 오류는 아니다.
 */
export function isBadCredentialsError(error: unknown): boolean {
  if (!axios.isAxiosError(error) || error.response?.status !== 401) return false;
  const data = error.response.data as ErrorResponse | '' | undefined;
  return !data || typeof data !== 'object' || !data.code;
}

/** 현재 비밀번호 불일치 코드(WD-572) — api WrongCurrentPasswordException.CODE 와 같은 값. */
const WRONG_CURRENT_PASSWORD_CODE = 'WRONG_CURRENT_PASSWORD';

/**
 * 비밀번호 변경이 「현재 비밀번호가 틀림」으로 거절됐는가(WD-572) — 현재 비밀번호 칸으로 포커스를 옮길지 판단한다.
 * 같은 400 이 「새 비밀번호가 현재와 같음」(SAME_AS_CURRENT_PASSWORD)에도 쓰이므로 상태가 아니라 code 로 구분한다.
 * 403·429·5xx·네트워크 오류는 아니다.
 */
export function isWrongCurrentPasswordError(error: unknown): boolean {
  return (
    axios.isAxiosError(error) &&
    error.response?.status === 400 &&
    (error.response.data as ErrorResponse | undefined)?.code === WRONG_CURRENT_PASSWORD_CODE
  );
}

/**
 * 비밀번호 변경 실패의 대체 문구(WD-572) — 서버 문구가 없을 때(네트워크·5xx) 쓴다.
 * 예전 대체 문구 「현재 비밀번호가 올바르지 않습니다」는 비밀번호와 무관한 오류도 비밀번호 탓으로 보이게 했다.
 * 강제 변경 화면과 프로필 화면이 함께 쓴다.
 */
export const PASSWORD_CHANGE_FAILED_MESSAGE = '비밀번호를 변경하지 못했습니다. 잠시 후 다시 시도하세요';

/** 리포트 등급 차단 코드(WD-198) — api ProactiveJobService.REPORT_LEVEL_BLOCKED_CODE 와 같은 값. */
const REPORT_LEVEL_BLOCKED_CODE = 'REPORT_SECURITY_LEVEL_BLOCKED';

/** 리포트 등급 차단 안내 문구(WD-198, 사람이 정한 문구). 서버 message 와 같지만 web 이 상수로 들고 화면마다 복제하지 않는다. */
export const REPORT_LEVEL_BLOCKED_MESSAGE = '현재 보안 등급으로 열 수 없는 리포트입니다';

/**
 * 리포트 등급 차단(403 + code) 인가(WD-198) — 리포트를 만들 때 읽은 데이터의 등급이 작성자의 현재 등급보다 높다.
 * 조회 권한 부족(403, code 없음)과 구분해야 「조회 권한이 필요합니다」로 잘못 안내하지 않는다.
 */
export function isReportLevelBlocked(error: unknown): boolean {
  return (
    axios.isAxiosError(error) &&
    error.response?.status === 403 &&
    (error.response.data as ErrorResponse | undefined)?.code === REPORT_LEVEL_BLOCKED_CODE
  );
}

/** 지식그래프 읽기 제한 코드(WD-28) — api GraphReadGate.RESTRICTED_CODE 와 같은 값. */
const GRAPH_READ_RESTRICTED_CODE = 'GRAPH_READ_RESTRICTED';

/**
 * 그래프 읽기 제한 안내 문구(스펙 원문). 서버 message 를 쓰지 않고 web 이 이 상수를 쓴다 — 코드와 문구를 한곳에 둬
 * 화면마다 문자열을 복제하다 어긋나는 일을 막는다.
 */
export const GRAPH_READ_RESTRICTED_MESSAGE =
  '이 지식그래프에는 열람 권한이 없는 데이터가 포함되어 있어 표시할 수 없습니다.';

/**
 * 그래프 읽기 제한(403 + code) 인가. 메시지 문자열이 아니라 코드로 판별한다 — 화면 문구는 web 이 스펙 원문을 직접 쓴다.
 */
export function isGraphReadRestricted(error: unknown): boolean {
  return (
    axios.isAxiosError(error) &&
    error.response?.status === 403 &&
    (error.response.data as ErrorResponse | undefined)?.code === GRAPH_READ_RESTRICTED_CODE
  );
}

/** Slack 워크스페이스 설치 문제 코드(WD-2017) — api SlackLinkErrors.workspaceUnavailable 과 같은 값. */
const SLACK_WORKSPACE_UNAVAILABLE_CODE = 'SLACK_WORKSPACE_UNAVAILABLE';

/**
 * Slack 코드 요청·확인이 워크스페이스 설치 문제(409 + code)로 거절됐는가(WD-2017).
 * 봇 토큰·권한이 깨진 것은 설정 응답으로 알 수 없어, 이 거절을 본 뒤에야 관리자에게 「재연결」을 보인다.
 */
export function isSlackWorkspaceUnavailable(error: unknown): boolean {
  return (
    axios.isAxiosError(error) &&
    error.response?.status === 409 &&
    (error.response.data as ErrorResponse | undefined)?.code === SLACK_WORKSPACE_UNAVAILABLE_CODE
  );
}

/** 편집 충돌 코드(WD-353) — api EditConflictException.CODE 와 같은 값. */
const EDIT_CONFLICT_CODE = 'EDIT_CONFLICT';

/**
 * 편집 충돌(409 + code) 인가(WD-353) — 편집을 시작한 뒤 다른 사람·다른 탭이 먼저 저장했다.
 * 같은 409 인 이름 중복과 코드로 구분한다 — 충돌이면 토스트 대신 EditConflictDialog(다시 불러오기 / 덮어쓰기)를 띄운다.
 */
export function isEditConflict(error: unknown): boolean {
  return (
    axios.isAxiosError(error) &&
    error.response?.status === 409 &&
    (error.response.data as ErrorResponse | undefined)?.code === EDIT_CONFLICT_CODE
  );
}

/** 충돌 창의 「덮어쓰기」까지 409 일 때의 토스트(WD-2011) — 창이 그대로라 알리지 않으면 아무 일도 없던 것처럼 보인다. */
export const OVERWRITE_CONFLICT_MESSAGE = '그사이 또 바뀌었습니다 — 최신 내용을 확인하거나 다시 시도하세요';

/**
 * 저장이 편집 충돌로 거부됐는데 기다리는 동안 입력도 바뀌었을 때의 토스트(WD-2011) — 거부된 것은 옛 값이라 덮어쓰기를 권하지 않는다.
 * 되돌리기를 눌러 저장할 것이 없을 수도 있어, 화면 값이 이미 낡았다는 것도 함께 알린다.
 */
export const STALE_CONFLICT_MESSAGE =
  '저장 중 입력이 바뀌어 저장하지 않았습니다. 그사이 다른 곳에서도 설정이 바뀌었습니다 — 새로고침해 확인하거나 다시 저장하세요.';

/** 삭제된 역할 참조 코드(WD-1322) — api 사용자 역할 저장 409 의 code 와 같은 값. */
const ROLE_REFERENCE_GONE_CODE = 'ROLE_REFERENCE_GONE';

/**
 * 고른 역할 중 그사이 삭제된 역할이 있어 거절됐는가(409 + code, WD-1322) — 사용자 상세 역할 저장이 쓴다.
 * 편집 충돌(EDIT_CONFLICT)과 같은 409 라 코드로 구분한다 — 이 경우는 역할 목록을 다시 읽어 체크를 맞춘다.
 */
export function isRoleReferenceGone(error: unknown): boolean {
  return (
    axios.isAxiosError(error) &&
    error.response?.status === 409 &&
    (error.response.data as ErrorResponse | undefined)?.code === ROLE_REFERENCE_GONE_CODE
  );
}

/** 이름 중복 코드(WD-824) — api DuplicateResourceNameException.CODE 와 같은 값. */
const DUPLICATE_NAME_CODE = 'DUPLICATE_NAME';

/**
 * 같은 소유자 안에서 이름이 겹쳐 거절됐는가(409 + code, WD-824) — 쿼리·차트·대시보드·스마트 작업·리포트 양식 생성·이름 변경이 같은 코드를 쓴다.
 * 같은 409 인 편집 충돌(EDIT_CONFLICT)과 코드로 구분한다 — 이름 중복이면 서버 문구(자원별)를 이름 칸 오류로 보이고, 충돌이면 충돌 안내 창을 띄운다.
 */
export function isDuplicateName(error: unknown): boolean {
  return (
    axios.isAxiosError(error) &&
    error.response?.status === 409 &&
    (error.response.data as ErrorResponse | undefined)?.code === DUPLICATE_NAME_CODE
  );
}

/** 스마트 작업 중복 실행 코드(WD-368) — api ProactiveJobAlreadyRunningException.CODE 와 같은 값. */
const JOB_ALREADY_RUNNING_CODE = 'PROACTIVE_JOB_ALREADY_RUNNING';

/**
 * 스마트 작업이 이미 실행 중이라 「지금 실행」이 막혔는가(409 + code, WD-368).
 * 목록·상세 화면이 같은 안내와 「실행 이력」 바로가기를 붙이려고 쓴다 — 실패가 아니라 진행 중인 실행이 있다는 뜻이다.
 */
export function isJobAlreadyRunning(error: unknown): boolean {
  return (
    axios.isAxiosError(error) &&
    error.response?.status === 409 &&
    (error.response.data as ErrorResponse | undefined)?.code === JOB_ALREADY_RUNNING_CODE
  );
}

/**
 * 이름 중복 409(WD-824)를 폼의 `name` 칸 오류로 옮긴다 — 서버 문구(자원별 「이미 있는 … 이름입니다…」)를 칸 아래에 보이고, 호출부는 같은 문구가
 * 토스트로 또 보이지 않게 일반 오류 토스트를 건너뛴다.
 *
 * @returns 처리했으면 true(이름 중복이었음)
 */
export function applyDuplicateNameError<T extends FieldValues>(setError: UseFormSetError<T>, err: unknown): boolean {
  if (!isDuplicateName(err)) return false;
  setError('name' as Path<T>, { message: extractApiError(err, '이미 있는 이름입니다. 다른 이름을 입력하세요.') });
  return true;
}
