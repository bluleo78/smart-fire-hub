package com.smartfirehub.pipeline.dto;

import com.smartfirehub.global.validation.DescriptionLimits;
import com.smartfirehub.global.validation.TextRules;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.time.LocalDateTime;
import java.util.List;

/**
 * 파이프라인 수정 요청 — 스텝은 전체 교체다.
 *
 * @param expectedUpdatedAt 편집을 시작할 때 읽은 상세의 {@code updatedAt}(WD-353 낙관적 잠금). 지금 저장된 값과 다르면 409
 *     EDIT_CONFLICT 로 거부한다. null 이면 비교하지 않는다(AI 도구 등 기존 호출부, "내 변경으로 덮어쓰기").
 */
public record UpdatePipelineRequest(
    // WD-2072: @NotBlank 는 폭 없는 문자·NBSP 만인 이름을 글자로 보아, 보이는 글자 규칙을 같은 문구로 함께 건다.
    @NotBlank
        @Pattern(regexp = TextRules.HAS_TEXT, message = TextRules.REQUIRED_MESSAGE)
        @Size(max = 100, message = "파이프라인 이름은 100자 이내여야 합니다")
        String name,
    @Size(max = DescriptionLimits.MAX_LENGTH, message = DescriptionLimits.PIPELINE_TOO_LONG)
        String description,
    Boolean isActive,
    // 전체 교체. @Valid 는 요소 형식에 둔다 — 컨테이너에 붙이면 Hibernate Validator 9 가 HV000271 경고를 낸다(WD-792).
    List<@Valid PipelineStepRequest> steps,
    LocalDateTime expectedUpdatedAt) {

  /** 기준 버전 없이 만드는 기존 호출부용 — 비교하지 않는다. */
  public UpdatePipelineRequest(
      String name, String description, Boolean isActive, List<PipelineStepRequest> steps) {
    this(name, description, isActive, steps, null);
  }

  /** steps 만 바꾼 복사본 — 다른 필드는 그대로 둔다(가린 스텝 원문 되채움용, WD-1306). */
  public UpdatePipelineRequest withSteps(List<PipelineStepRequest> newSteps) {
    return new UpdatePipelineRequest(name, description, isActive, newSteps, expectedUpdatedAt);
  }
}
