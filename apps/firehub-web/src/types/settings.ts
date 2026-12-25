// 플래그 없는 `SettingResponse`(백엔드 DTO)는 web 에서 지웠다 — 마지막 소비자였던
// `GET /settings/smtp` 가 P7-c1 에서 사라졌고, 화면이 읽는 모든 설정은 이제 해석된
// `ResolvedSettingResponse` 다.

/**
 * 테넌트 설정 화면용 "해석된" 설정 1건 — 백엔드 `ResolvedSettingResponse` DTO와 1:1 대응.
 * `GET /settings?prefix=...` 가 이 형태로 응답한다.
 *
 * - `value`: 키마다 출처가 다르다. AI 동작 설정(`ai.*`)은 워크스페이스 저장값, 없으면 코드 기본값.
 *   SMTP(`smtp.*`)는 워크스페이스 저장값뿐이다(#712) — 저장하지 않은 키는 응답에 아예 없다.
 *   임베딩은 이 경로가 아니라 `/settings/embedding` 전용 API 를 쓴다(#713). 비밀 키는 `****` 로 마스킹된다.
 * - `overridden`: 지금 보이는 값이 워크스페이스 저장값에서 왔는지(AI 탭의 "기본값" 힌트에 쓴다).
 * - `tenantEditable`: 이 키를 워크스페이스가 바꿀 수 있는지(저장 여부와 무관한 키 고유 성질).
 *
 * `value`/`description` 이 null 일 수 있는 이유: 플랫폼 행 없이 워크스페이스 값만 존재하는 키는
 * 설명을 줄 시스템 설정 행이 없다.
 *
 * 워크스페이스 저장 행이 있는 키의 `updatedAt` 은 그 행의 수정 시각이다(SMTP 편집 충돌 기준, WD-1985). 마이크로초까지
 * 담긴 문자열이라 `Date` 를 거치지 말고 받은 그대로 되돌려 보낸다.
 */
export interface ResolvedSettingResponse {
  key: string;
  value: string | null;
  description: string | null;
  updatedAt: string | null;
  overridden: boolean;
  tenantEditable: boolean;
}

export interface UpdateSettingsRequest {
  settings: Record<string, string>;
  /**
   * 편집을 시작할 때 본 키별 수정 시각(WD-1985). 저장된 값과 다르면 서버가 409 EDIT_CONFLICT 로 거부한다.
   * 키가 없거나 null 이면 "그때는 행이 없었다"는 뜻이다. 필드 자체를 생략하면 비교하지 않는다(덮어쓰기).
   */
  expectedUpdatedAt?: Record<string, string | null>;
}

/**
 * `GET /settings/ai-credential` 응답 — 백엔드 `AiCredentialService.AiCredentialView` 와 1:1 대응.
 * 자격증명은 테넌트 전용이다(#706) — 플랫폼 값으로 폴백하지 않는다.
 *
 * `ai.credential` 은 하위 필드(secret)에 비밀이 있는 JSON 문서라 `ResolvedSettingResponse`
 * (문자열 단일 값 전제)로 표현할 수 없어 별도 타입을 둔다.
 *
 * - `payload`: 평문(비밀 아님) — baseURL·providerId·reasoningEffort 등.
 * - `secretFieldNames`: 값이 실재하는 비밀 필드 이름만. **값 자체는 어떤 경로로도 내려오지
 *   않는다** — 서버가 절대 평문/마스크를 돌려주지 않으므로, 화면은 이 목록으로만 "설정됨"을
 *   판정한다.
 * - `configured`: 이 테넌트에 자격증명 행이 저장돼 있는지. `false` 면 서버는 빈 `sdk` 문서
 *   (`payload:{}`, `secretFieldNames:[]`)를 돌려주고, 이 조직의 AI 기능은 설정 전까지 동작하지 않는다.
 */
export interface AiCredentialResponse {
  agentType: string;
  payload: Record<string, unknown>;
  secretFieldNames: string[];
  configured: boolean;
  /** 행이 있는 키 → 수정 시각(WD-2011, 미설정이면 빈 객체). 편집 충돌의 기준 — 받은 문자열 그대로 되돌려 보낸다. */
  updatedAtByKey?: Record<string, string>;
}

/**
 * `PUT /settings/ai-credential` 요청 바디 — 백엔드 `AiCredentialUpsertRequest` 와 1:1 대응.
 *
 * `secret` 의 계약: **필드를 생략하면 현재 값을 유지**하고, 빈 문자열이면 삭제한다. 서버가
 * 저장된 비밀을 절대 평문으로 돌려주지 않으므로 "건드리지 않았다"를 표현하는 유일한 방법이
 * 생략이다 — `null` 은 서버가 400 으로 거부한다.
 */
export interface AiCredentialUpsertPayload {
  agentType: string;
  payload: Record<string, string>;
  secret: Record<string, string>;
  /** 함께 저장할 채팅 `ai.model`(선택, WD-778) — 이유는 서버 `SettingsService.saveChatCredential` 참고. */
  model?: string;
  /** 편집 충돌 기준(WD-2011) — 뜻은 {@link UpdateSettingsRequest.expectedUpdatedAt} 과 같다. 생략하면 덮어쓰기다. */
  expectedUpdatedAt?: Record<string, string | null>;
}

/** 자격증명·분류 PUT 의 저장 응답(WD-2011) — 언제나 200 이다. 백엔드 `AiCredentialSaveResponse` 와 1:1. */
export interface AiCredentialSaveResponse {
  /** 저장은 됐지만 알릴 것이 있을 때만(WD-50 — /models 미지원 게이트웨이 등). */
  warning?: string;
  /** 저장 직후의 키별 수정 시각 — 다음 저장의 기준이다. */
  updatedAtByKey?: Record<string, string>;
}

/** `POST /settings/ai-credential/probe` 요청 바디 — opencode 전용 모델 목록 조회. */
export interface AiCredentialProbeRequest {
  baseURL: string;
  /** 생략하면 서버가 이 테넌트에 저장된 값을 재사용한다. */
  apiKey?: string;
}

/**
 * 프로브 응답 — 성공·실패 모두 HTTP 200 으로 오고(`SMTP 연결 테스트` 선례), 이 바디의 `ok` 로
 * 판정한다. 요청 형태 자체가 잘못됐을 때만 4xx 다.
 */
export interface AiCredentialProbeResponse {
  ok: boolean;
  models: string[];
  message: string | null;
  /** 실패 종류(서버 `ProbeResult.Reason` 이름) — 구버전 서버 응답에는 없을 수 있다. */
  reason?: string;
}

/**
 * `GET /settings/ai-classify-credential` 응답(#707) — 백엔드 `AiClassifyCredentialView` 와 1:1.
 * 자격증명 필드는 채팅(`AiCredentialResponse`)과 같고 분류 모델이 더해진다. 미설정이면
 * `configured:false, model:''` — 이때 AI 분류는 AI 에이전트(채팅) 설정을 통째로 쓴다.
 */
export interface AiClassifyCredentialResponse extends AiCredentialResponse {
  model: string;
}

/** `PUT /settings/ai-classify-credential` 요청 바디 — 모델 필수(서버가 공백을 400 으로 거부). */
export interface AiClassifyCredentialUpsertPayload extends AiCredentialUpsertPayload {
  model: string;
}
