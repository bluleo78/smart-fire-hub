package com.smartfirehub.pipeline.dto;

import com.smartfirehub.global.validation.DescriptionLimits;
import com.smartfirehub.global.validation.TextRules;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import java.util.List;

public record CreatePipelineRequest(
    // WD-2072: @NotBlank 는 폭 없는 문자·NBSP 만인 이름을 글자로 보아, 보이는 글자 규칙을 같은 문구로 함께 건다.
    @NotBlank
        @Pattern(regexp = TextRules.HAS_TEXT, message = TextRules.REQUIRED_MESSAGE)
        @Size(max = 100, message = "파이프라인 이름은 100자 이내여야 합니다")
        String name,
    @Size(max = DescriptionLimits.MAX_LENGTH, message = DescriptionLimits.PIPELINE_TOO_LONG)
        String description,
    // @Valid 는 요소 형식에 둔다 — 컨테이너에 붙이면 Hibernate Validator 9 가 HV000271 경고를 낸다(WD-792).
    List<@Valid PipelineStepRequest> steps) {}
