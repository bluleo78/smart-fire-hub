package com.smartfirehub.settings.dto;

import java.time.LocalDateTime;
import java.util.Map;

/**
 * 설정 해제 요청(SMTP·AI 분류, WD-1985 리뷰 후속·WD-2011). 본문은 선택이다 — 없으면 비교하지 않고 지운다.
 *
 * @param expectedUpdatedAt 편집 충돌 판정의 기준. 뜻은 {@link UpdateSettingsRequest#expectedUpdatedAt} 과 같다.
 */
public record ClearSettingsRequest(Map<String, LocalDateTime> expectedUpdatedAt) {}
