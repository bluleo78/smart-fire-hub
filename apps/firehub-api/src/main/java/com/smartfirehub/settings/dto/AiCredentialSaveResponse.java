package com.smartfirehub.settings.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.time.LocalDateTime;
import java.util.Map;

/**
 * AI 자격증명·AI 분류 저장 응답(WD-2011).
 *
 * @param warning 저장은 됐지만 알릴 것이 있을 때의 문구(WD-50, /models 미지원 게이트웨이). 없으면 JSON 에서 뺀다
 * @param updatedAtByKey 저장 직후의 키별 수정 시각 — 화면은 다시 조회하지 않고 이 값을 다음 저장의 기준으로 삼는다. 채팅 저장에 {@code model}
 *     을 실었으면 {@code ai.model} 도 담는다(WD-2029)
 */
public record AiCredentialSaveResponse(
    @JsonInclude(JsonInclude.Include.NON_NULL) String warning,
    Map<String, LocalDateTime> updatedAtByKey) {}
