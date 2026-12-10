package com.smartfirehub.auth.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** {@link IpRejectionSampler} 단위 테스트 — 스프링 컨텍스트 없이 창별 표본 규칙만 검증한다. */
class IpRejectionSamplerTest {

  private final IpRejectionSampler sampler = new IpRejectionSampler();

  @Test
  void add_newName_returnsSnapshot() {
    Map<String, Object> first = sampler.add("ip1", "a");
    assertThat(first).containsEntry("mergedAttempts", 1);
    assertThat(first).containsEntry("attemptedUsernames", List.of("a"));

    Map<String, Object> second = sampler.add("ip1", "b");
    assertThat(second).containsEntry("mergedAttempts", 2);
    assertThat(second).containsEntry("attemptedUsernames", List.of("a", "b"));
  }

  @Test
  void add_repeatedName_returnsNull_butCounts() {
    sampler.add("ip1", "a");
    assertThat(sampler.add("ip1", "a")).isNull();
    Map<String, Object> third = sampler.add("ip1", "b");
    assertThat(third).containsEntry("mergedAttempts", 3);
  }

  @Test
  void add_beyondMax_returnsNull() {
    for (int i = 0; i < IpRejectionSampler.USERNAME_SAMPLE_MAX; i++) {
      assertThat(sampler.add("ip1", "u" + i)).isNotNull();
    }
    assertThat(sampler.add("ip1", "extra")).isNull();
  }

  @Test
  void windows_areSeparatePerIpKey() {
    assertThat(sampler.add("ip1", "a")).isNotNull();
    Map<String, Object> other = sampler.add("ip2", "a");
    assertThat(other).isNotNull();
    assertThat(other).containsEntry("mergedAttempts", 1);
  }

  @Test
  void forget_allowsRewrite() {
    sampler.add("ip1", "a");
    sampler.forget("ip1", "a");
    Map<String, Object> again = sampler.add("ip1", "a");
    assertThat(again).containsEntry("mergedAttempts", 2);
  }
}
