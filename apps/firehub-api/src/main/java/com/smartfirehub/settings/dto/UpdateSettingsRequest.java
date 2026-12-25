package com.smartfirehub.settings.dto;

import jakarta.validation.constraints.NotEmpty;
import java.time.LocalDateTime;
import java.util.Map;

/**
 * 설정 일괄 수정 요청. 빈 맵은 바꿀 것이 없으므로 400 — 문구는 화면에 그대로 보이므로 한국어(WD-570, 예전 영어 문구 대체).
 *
 * @param settings 저장할 키 → 값
 * @param expectedUpdatedAt 편집 충돌 판정의 기준(WD-1985) — 화면을 읽을 때의 키 → 수정 시각. 값이 null 이거나 키가 없으면 "그때 저장
 *     행이 없었다"는 뜻이다. 필드 자체가 없으면(null) 비교하지 않는다.
 */
public record UpdateSettingsRequest(
    @NotEmpty(message = "변경할 설정이 없습니다.") Map<String, String> settings,
    Map<String, LocalDateTime> expectedUpdatedAt) {

  /** 기준 없이 저장하는 요청(비교하지 않음). */
  public UpdateSettingsRequest(Map<String, String> settings) {
    this(settings, null);
  }
}
