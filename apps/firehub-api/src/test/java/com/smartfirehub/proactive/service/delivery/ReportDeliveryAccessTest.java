package com.smartfirehub.proactive.service.delivery;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.proactive.dto.ProactiveResult;
import org.junit.jupiter.api.Test;

/** titleOr — 열 수 없는 리포트는 AI 제목 대신 작업 이름(WD-1442). */
class ReportDeliveryAccessTest {

  @Test
  void titleOr_visible_keepsOriginalTitle() {
    assertThat(ReportDeliveryAccess.VISIBLE.titleOr("AI제목", "작업")).isEqualTo("AI제목");
  }

  @Test
  void titleOr_blockedAndUnknown_useJobName() {
    assertThat(ReportDeliveryAccess.BLOCKED.titleOr("AI제목", "작업")).isEqualTo("작업");
    assertThat(ReportDeliveryAccess.UNKNOWN.titleOr("AI제목", "작업")).isEqualTo("작업");
  }

  @Test
  void titleOr_blockedWithoutJobName_usesFixedTitle() {
    assertThat(ReportDeliveryAccess.BLOCKED.titleOr("AI제목", null)).isEqualTo("AI 리포트");
  }

  /** reportTitle — AI 제목이 비면 작업 이름, 막히면 AI 제목이 있어도 작업 이름(발송 경로의 한 입구). */
  @Test
  void reportTitle_usesEffectiveTitleThenMasks() {
    ProactiveResult withTitle = new ProactiveResult("AI제목", null, null, null, null, null);
    ProactiveResult noTitle = new ProactiveResult(" ", null, null, null, null, null);
    assertThat(ReportDeliveryAccess.VISIBLE.reportTitle(withTitle, "작업")).isEqualTo("AI제목");
    assertThat(ReportDeliveryAccess.VISIBLE.reportTitle(noTitle, "작업")).isEqualTo("작업");
    assertThat(ReportDeliveryAccess.BLOCKED.reportTitle(withTitle, "작업")).isEqualTo("작업");
  }

  /** stricter — 선언 순서(VISIBLE < BLOCKED < UNKNOWN)에서 뒤쪽이 더 엄격하다. */
  @Test
  void stricter_picksHigherOrdinal() {
    assertThat(ReportDeliveryAccess.VISIBLE.stricter(ReportDeliveryAccess.BLOCKED))
        .isEqualTo(ReportDeliveryAccess.BLOCKED);
    assertThat(ReportDeliveryAccess.UNKNOWN.stricter(ReportDeliveryAccess.BLOCKED))
        .isEqualTo(ReportDeliveryAccess.UNKNOWN);
    assertThat(ReportDeliveryAccess.VISIBLE.stricter(ReportDeliveryAccess.VISIBLE))
        .isEqualTo(ReportDeliveryAccess.VISIBLE);
  }
}
