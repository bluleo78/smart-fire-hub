package com.smartfirehub.embedding.config.dto;

import java.time.LocalDateTime;
import java.util.Map;

/**
 * 설정 저장·연결 테스트 요청. {@code apiKey} 가 null/빈 값이면 "기존 키 유지"(단, provider·Base URL 이 저장된 값과 같을 때만 — 다른
 * 호스트로 저장된 키를 보내지 않는다). {@code hosting} 은 공급자 호스팅 위치 선언("EXTERNAL"|"SELF_HOSTED") — null 이면
 * provider·Base URL 이 그대로일 때만 기존 선언 유지(바뀌면 외부), 그 외 값은 400.
 *
 * <p>{@code expectedUpdatedAt} 은 화면이 GET·PUT 응답의 {@code updatedAtByKey} 를 받은 그대로 되돌려 보내는 편집 충돌
 * 기준(WD-2011). 생략(null)이면 비교하지 않고 덮어쓰고, 빈 맵은 「그때 저장된 설정이 없었다」는 뜻이다. 연결 테스트는 보지 않는다.
 */
public record EmbeddingConfigRequest(
    String provider,
    String model,
    String baseUrl,
    String apiKey,
    String hosting,
    Map<String, LocalDateTime> expectedUpdatedAt) {

  /** 편집 충돌 기준이 없는 요청(연결 테스트·덮어쓰기). */
  public EmbeddingConfigRequest(
      String provider, String model, String baseUrl, String apiKey, String hosting) {
    this(provider, model, baseUrl, apiKey, hosting, null);
  }
}
