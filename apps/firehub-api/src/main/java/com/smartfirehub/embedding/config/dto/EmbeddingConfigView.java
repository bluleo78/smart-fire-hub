package com.smartfirehub.embedding.config.dto;

import java.time.LocalDateTime;
import java.util.Map;

/**
 * GET·PUT /settings/embedding 응답. 미설정이면 configured=false 이고 나머지는 null/빈 값. 키는 마스킹만. {@code hosting}
 * 은 공급자 호스팅 위치 선언("EXTERNAL"|"SELF_HOSTED") — 미설정이면 "EXTERNAL". {@code updatedAtByKey} 는 저장된 행의 수정
 * 시각(키 → 시각, 행이 없으면 빈 맵) — 다음 저장의 편집 충돌 기준이다(WD-2011). 손상된 행은 configured=false 여도 시각을 준다(그 기준으로 다시
 * 저장해 복구한다).
 */
public record EmbeddingConfigView(
    boolean configured,
    String provider,
    String model,
    String baseUrl,
    Integer dimension,
    String apiKeyMasked,
    String hosting,
    Map<String, LocalDateTime> updatedAtByKey) {

  /** 수정 시각이 없는 뷰(행 없음). */
  public EmbeddingConfigView(
      boolean configured,
      String provider,
      String model,
      String baseUrl,
      Integer dimension,
      String apiKeyMasked,
      String hosting) {
    this(configured, provider, model, baseUrl, dimension, apiKeyMasked, hosting, Map.of());
  }

  /** 행이 없는 미설정. */
  public static EmbeddingConfigView notConfigured() {
    return notConfigured(Map.of());
  }

  /** 미설정 모양 — 행은 있지만 해석할 수 없을 때도 시각은 준다. */
  public static EmbeddingConfigView notConfigured(Map<String, LocalDateTime> updatedAtByKey) {
    return new EmbeddingConfigView(false, null, null, null, null, "", "EXTERNAL", updatedAtByKey);
  }
}
