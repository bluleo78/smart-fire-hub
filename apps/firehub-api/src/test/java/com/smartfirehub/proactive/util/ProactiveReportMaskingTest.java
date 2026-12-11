package com.smartfirehub.proactive.util;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** 가림 제목 대체 규칙(WD-1442) — 작업 이름이 있으면 그대로, 없으면 고정 문구. */
class ProactiveReportMaskingTest {

  @Test
  void fallbackTitle_usesJobName() {
    assertThat(ProactiveReportMasking.fallbackTitle("주간 감사")).isEqualTo("주간 감사");
  }

  @Test
  void fallbackTitle_nullOrBlank_usesFixedTitle() {
    assertThat(ProactiveReportMasking.fallbackTitle(null)).isEqualTo("AI 리포트");
    assertThat(ProactiveReportMasking.fallbackTitle("  ")).isEqualTo("AI 리포트");
  }

  @Test
  void maskBlockedContent_dropsBodyAndReplacesTitleWithJobName() {
    Map<String, Object> masked =
        ProactiveReportMasking.maskBlockedContent(
            Map.of(
                "title", "AI제목", "summary", "s", "sections", List.of(), "rawText", "r", "jobId", 3),
            "작업");

    assertThat(masked).isEqualTo(Map.of("title", "작업", "jobId", 3));
  }

  @Test
  void maskBlockedContent_nullJobName_usesFixedTitle_evenWithoutTitleKey() {
    assertThat(ProactiveReportMasking.maskBlockedContent(Map.of("summary", "s"), null))
        .isEqualTo(Map.of("title", "AI 리포트"));
    assertThat(ProactiveReportMasking.maskBlockedContent(null, "작업"))
        .isEqualTo(Map.of("title", "작업"));
  }

  @Test
  void maskBlockedContent_doesNotMutateInput() {
    Map<String, Object> input = new HashMap<>(Map.of("title", "AI제목", "summary", "s"));

    ProactiveReportMasking.maskBlockedContent(input, "작업");

    assertThat(input).isEqualTo(Map.of("title", "AI제목", "summary", "s"));
  }
}
