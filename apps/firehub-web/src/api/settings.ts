import type {
  AiClassifyCredentialResponse,
  AiClassifyCredentialUpsertPayload,
  AiCredentialProbeRequest,
  AiCredentialProbeResponse,
  AiCredentialResponse,
  AiCredentialSaveResponse,
  AiCredentialUpsertPayload,
  ResolvedSettingResponse,
  UpdateSettingsRequest,
} from '../types/settings';
import { client } from './client';

export const settingsApi = {
  // 해석된 값 + overridden/tenantEditable 플래그를 함께 받는다 (P7-b). `prefix=smtp` 는 이
  // 워크스페이스가 저장한 키만 온다(#712) — 미설정이면 빈 배열이다.
  getByPrefix: (prefix: string) =>
    client.get<ResolvedSettingResponse[]>('/settings', { params: { prefix } }),

  // 저장한 묶음의 저장 직후 행을 조회와 같은 모양으로 돌려준다(WD-1985) — 다시 조회하지 않고 값과 다음 저장의 기준을 맞춘다.
  update: (data: UpdateSettingsRequest) =>
    client.put<ResolvedSettingResponse[]>('/settings', data),

  // 워크스페이스 SMTP 설정 해제(#712) — 6키(발신자 주소 포함)를 한 번에 지운다. 멱등(204).
  // 해제 뒤에는 미설정 상태가 되어 이메일 발송이 실패한다(되돌아갈 다른 값이 없다).
  // 기준(expectedUpdatedAt)을 주면 그사이 바뀐 설정은 지우지 않고 409 EDIT_CONFLICT 로 거부한다(WD-1985).
  clearSmtp: (expectedUpdatedAt?: UpdateSettingsRequest['expectedUpdatedAt']) =>
    client.delete('/settings/smtp', expectedUpdatedAt && { data: { expectedUpdatedAt } }),

  verifyAuthStatus: () =>
    client.get<{ valid: boolean; email?: string; subscriptionType?: string }>('/ai/auth-status'),

  // `ai.credential` 은 하위 필드(secret)에 비밀이 있는 JSON 문서라 위 범용 `/settings` 경로
  // (문자열 키·값 전제)에 얹을 수 없다 — 타입형 전환(2026-09)으로 전용 엔드포인트가 생겼다
  // (Task 7). 세 메서드 모두 `ai:settings` 권한이 필요하다. 자격증명은 테넌트 전용이라(#706)
  // "플랫폼 값으로 복귀"(DELETE) 경로는 없다 — 서버도 DELETE 를 405 로 거부한다.
  getAiCredential: () => client.get<AiCredentialResponse>('/settings/ai-credential'),

  // 저장 응답은 언제나 200 {warning?, updatedAtByKey}(WD-2011). warning 은 공급자가 /models 를 지원하지
  // 않는 등 완전 검증은 못 했지만 저장은 된 경우다(WD-50·WD-52). 기준(expectedUpdatedAt)이 다르면 409 EDIT_CONFLICT.
  putAiCredential: (data: AiCredentialUpsertPayload) =>
    client.put<AiCredentialSaveResponse>('/settings/ai-credential', data),

  // opencode 전용 모델 목록 조회. 인증된 외부 호출(임의 baseURL 에 Bearer 전송)을 일으키므로
  // 쓰기 권한(`ai:settings`)이 필요하다 — 조회 전용처럼 보여도 GET 이 아니라 POST 인 이유다.
  probeAiCredential: (data: AiCredentialProbeRequest) =>
    client.post<AiCredentialProbeResponse>('/settings/ai-credential/probe', data),
};

/**
 * AI 분류 전용 공급자(#707) — 채팅 자격증명과 같은 문서 구조에 모델이 더해진 별도 자원.
 * 네 메서드 모두 `ai:settings` 권한. DELETE 는 "설정 해제"(= 채팅 설정 사용으로 복귀, 멱등).
 * 프로브가 생략된 apiKey 를 채울 때는 분류 슬롯의 저장 키만 쓴다(채팅 키를 빌리지 않는다).
 */
export const aiClassifyCredentialApi = {
  get: () => client.get<AiClassifyCredentialResponse>('/settings/ai-classify-credential'),
  // 응답·충돌 규칙은 putAiCredential 과 같다.
  put: (data: AiClassifyCredentialUpsertPayload) =>
    client.put<AiCredentialSaveResponse>('/settings/ai-classify-credential', data),
  // 기준을 주면 그사이 바뀐 설정은 지우지 않고 409 로 거부한다(WD-2011) — clearSmtp 와 같은 모양.
  delete: (expectedUpdatedAt?: AiCredentialUpsertPayload['expectedUpdatedAt']) =>
    client.delete('/settings/ai-classify-credential', expectedUpdatedAt && { data: { expectedUpdatedAt } }),
  probe: (data: AiCredentialProbeRequest) =>
    client.post<AiCredentialProbeResponse>('/settings/ai-classify-credential/probe', data),
};
