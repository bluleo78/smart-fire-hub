package com.smartfirehub.pipeline.service.executor;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

/**
 * 비표준 숫자 IPv4 판정이 공용 사례 표({@code fixtures/noncanonical-ipv4-vectors.json})와 같은지 본다(WD-1315). Python
 * executor 테스트가 같은 표로 같은 규칙을 검증하므로, 두 실행기가 같은 호스트를 같게 차단하거나 통과시킨다는 것이 보장된다. 스프링 없이 도는 순수 단위 테스트다.
 */
class NonCanonicalIpv4VectorsTest {

  private static final ObjectMapper MAPPER = JsonMapper.builderWithJackson2Defaults().build();

  /** 표의 한 갈래(호스트 문자열 배열)를 읽는다. */
  private static List<String> hosts(String name) throws IOException {
    try (InputStream in =
        NonCanonicalIpv4VectorsTest.class.getResourceAsStream(
            "/fixtures/noncanonical-ipv4-vectors.json")) {
      List<String> out = new ArrayList<>();
      for (JsonNode h : MAPPER.readTree(in).get(name)) {
        out.add(h.asText());
      }
      return out;
    }
  }

  static Stream<String> nonCanonicalHosts() throws IOException {
    return hosts("nonCanonicalHosts").stream();
  }

  static Stream<String> notNonCanonicalHosts() throws IOException {
    return hosts("notNonCanonicalHosts").stream();
  }

  /** 표가 비면 아래 파라미터 테스트가 공허하게 통과한다 — 두 갈래 모두 사례가 읽혔는지 본다. */
  @Test
  void fixture_isLoaded() throws IOException {
    assertThat(hosts("nonCanonicalHosts")).isNotEmpty();
    assertThat(hosts("notNonCanonicalHosts")).isNotEmpty();
  }

  /** 비표준 숫자 IPv4 로 적힌 호스트는 true 여야 한다. */
  @ParameterizedTest(name = "{0}")
  @MethodSource("nonCanonicalHosts")
  void nonCanonicalHosts_true(String host) {
    assertTrue(SsrfProtectionService.isNonCanonicalNumericIpv4(host), host);
  }

  /** 정상 도메인·표준 IPv4·IPv6 는 false 여야 한다. */
  @ParameterizedTest(name = "{0}")
  @MethodSource("notNonCanonicalHosts")
  void notNonCanonicalHosts_false(String host) {
    assertFalse(SsrfProtectionService.isNonCanonicalNumericIpv4(host), host);
  }
}
