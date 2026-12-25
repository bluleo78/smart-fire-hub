package com.smartfirehub.settings.dto;

import java.time.LocalDateTime;
import java.util.Map;

/**
 * {@code PUT /settings/ai-credential} 요청 바디.
 *
 * <p>{@link com.smartfirehub.settings.service.AiCredentialService.AiCredentialUpsert} 와 필드가 같지만 별도
 * record 를 둔다 — 그 record 는 {@code payload}/{@code secret} 이 {@code null} 이면 {@code forEach} 에서 그대로
 * NPE 가 나(계약은 400) 서비스 내부 전용으로 남겨두고, 이 클래스가 정규화를 맡는다. 화면이 "유형만 바꾸는" 요청처럼 {@code payload}/{@code
 * secret} 을 통째로 생략해 보낼 수 있으므로, 정식 캐노니컬 접근자를 오버라이드해 {@code null} 을 빈 맵으로 바꾼다(레코드 컴포넌트 접근자는 명시적으로
 * 재정의할 수 있다).
 *
 * <p>{@code model}(선택, WD-778) — 채팅 {@code ai.model} 을 자격증명과 한 짝으로 저장할 때 싣는다. 생략(null)하면 자격증명만
 * 저장한다. 이유는 {@code SettingsService#saveChatCredential} 참고.
 *
 * <p>{@code expectedUpdatedAt}(선택, WD-2011) — 편집 충돌 판정의 기준(GET·저장 응답의 {@code updatedAtByKey}). 생략하면
 * 덮어쓰고, 맵에 키가 없으면 「그때 행이 없었다」다. 단 {@code ai.model} 은 키가 있을 때만 비교하며(값 null = 「그때 행이 없었다」), 키가 없으면
 * 모델은 비교하지 않는다(WD-2029).
 */
public record AiCredentialUpsertRequest(
    String agentType,
    Map<String, Object> payload,
    Map<String, String> secret,
    String model,
    Map<String, LocalDateTime> expectedUpdatedAt) {

  /** 기준 없는(덮어쓰기) 요청을 만드는 편의 생성자. */
  public AiCredentialUpsertRequest(
      String agentType, Map<String, Object> payload, Map<String, String> secret, String model) {
    this(agentType, payload, secret, model, null);
  }

  @Override
  public Map<String, Object> payload() {
    return payload == null ? Map.of() : payload;
  }

  @Override
  public Map<String, String> secret() {
    return secret == null ? Map.of() : secret;
  }
}
