package com.smartfirehub.pipeline.dto;

import com.smartfirehub.global.validation.TextRules;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import java.util.Map;

public record CreateTriggerRequest(
    // WD-2072: 파이프라인 이름과 같이, 보이는 글자가 없는 이름은 빈 이름과 같은 문구로 거절한다.
    @NotBlank @Pattern(regexp = TextRules.HAS_TEXT, message = TextRules.REQUIRED_MESSAGE)
        String name,
    @NotNull TriggerType triggerType,
    String description,
    Map<String, Object> config) {}
