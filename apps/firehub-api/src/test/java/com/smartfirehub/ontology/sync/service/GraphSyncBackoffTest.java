package com.smartfirehub.ontology.sync.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** 그래프 반영 작업 물러남 표(WD-1670) — min(600, 30·2^(n-1)) 초. */
class GraphSyncBackoffTest {

  @Test
  @DisplayName("시도_횟수별_물러남은_30초에서_두_배씩_600초_상한")
  void delayFor_표() {
    assertThat(GraphSyncBackoff.delayFor(1)).isEqualTo(Duration.ofSeconds(30));
    assertThat(GraphSyncBackoff.delayFor(2)).isEqualTo(Duration.ofSeconds(60));
    assertThat(GraphSyncBackoff.delayFor(3)).isEqualTo(Duration.ofSeconds(120));
    assertThat(GraphSyncBackoff.delayFor(4)).isEqualTo(Duration.ofSeconds(240));
    assertThat(GraphSyncBackoff.delayFor(5)).isEqualTo(Duration.ofSeconds(480));
  }

  @Test
  @DisplayName("6_이상은_600초_고정_거대한_시도_횟수도_넘치지_않는다")
  void delayFor_상한() {
    assertThat(GraphSyncBackoff.delayFor(6)).isEqualTo(Duration.ofSeconds(600));
    assertThat(GraphSyncBackoff.delayFor(7)).isEqualTo(Duration.ofSeconds(600));
    assertThat(GraphSyncBackoff.delayFor(11)).isEqualTo(Duration.ofSeconds(600));
    assertThat(GraphSyncBackoff.delayFor(1_000)).isEqualTo(Duration.ofSeconds(600));
    assertThat(GraphSyncBackoff.delayFor(Integer.MAX_VALUE)).isEqualTo(Duration.ofSeconds(600));
  }

  @Test
  @DisplayName("시도_횟수는_1_이상이어야_한다")
  void delayFor_0_이하는_거부() {
    assertThatThrownBy(() -> GraphSyncBackoff.delayFor(0))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
