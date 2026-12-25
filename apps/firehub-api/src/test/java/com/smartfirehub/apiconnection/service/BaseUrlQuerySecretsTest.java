package com.smartfirehub.apiconnection.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Base URL 쿼리·프래그먼트의 비밀 값 가리기·되살리기 규칙(WD-1999). 가리기 사례는 Python 실행기와 함께 읽는 공용 표({@code
 * fixtures/base-url-query-secret-vectors.json})로 본다. 스프링 없이 도는 순수 단위 테스트다.
 */
class BaseUrlQuerySecretsTest {

  private static final String STORED = "https://e.com/api?token=A%2B1&x=1&token=B";

  static Stream<Arguments> maskVectors() throws IOException {
    try (InputStream in =
        BaseUrlQuerySecretsTest.class.getResourceAsStream(
            "/fixtures/base-url-query-secret-vectors.json")) {
      JsonNode cases = JsonMapper.builderWithJackson2Defaults().build().readTree(in).get("mask");
      List<Arguments> out = new ArrayList<>();
      for (JsonNode c : cases) {
        out.add(
            Arguments.of(
                c.get("name").asText(), c.get("url").asText(), c.get("expected").asText()));
      }
      return out.stream();
    }
  }

  /** 공용 표의 모든 사례 — 표가 비면 JUnit 이 인자 없음으로 실패한다. */
  @ParameterizedTest(name = "{0}")
  @MethodSource("maskVectors")
  void mask_matchesSharedVector(String name, String url, String expected) {
    assertThat(BaseUrlQuerySecrets.mask(url)).isEqualTo(expected);
  }

  /** null 은 그대로, 표시용은 사용자 정보 비밀번호까지 함께 가린다. */
  @Test
  void mask_null_and_maskAll() {
    assertThat(BaseUrlQuerySecrets.mask(null)).isNull();
    assertThat(BaseUrlQuerySecrets.maskAll(null)).isNull();
    assertThat(BaseUrlQuerySecrets.maskAll("https://u:p@e.com/a?key=k"))
        .isEqualTo("https://u:****@e.com/a?key=****");
  }

  /** 같은 주소면 가린 값을 순번대로 저장값(인코딩 그대로)으로 되살리고 나머지는 요청 값을 쓴다. */
  @Test
  void restoreStored_restoresMaskedValuesByOrder() {
    assertThat(
            BaseUrlQuerySecrets.restoreStored(
                "https://E.com:443/v2?x=2&token=****&token=****", STORED))
        .contains("https://E.com:443/v2?x=2&token=A%2B1&token=B");
    assertThat(
            BaseUrlQuerySecrets.restoreStored(
                "https://e.com/api?token=%2A%2A%2A%2A&token=****", STORED))
        .contains("https://e.com/api?token=A%2B1&token=B");
    assertThat(BaseUrlQuerySecrets.restoreStored("https://e.com/api?x=2", STORED))
        .contains("https://e.com/api?x=2");
  }

  /** 프래그먼트의 가린 값은 저장값의 프래그먼트에서만 되살린다(쿼리의 값을 옮겨 붙이지 않는다). */
  @Test
  void restoreStored_fragmentAndQueryAreSeparate() {
    assertThat(
            BaseUrlQuerySecrets.restoreStored(
                "https://e.com/api?a=2#access_token=****",
                "https://e.com/api?a=1#access_token=abc"))
        .contains("https://e.com/api?a=2#access_token=abc");
    assertThat(
            BaseUrlQuerySecrets.restoreStored(
                "https://e.com/api#token=****", "https://e.com/api?token=abc"))
        .isEmpty();
  }

  /** 다른 주소·개수 다름·이름 없음·잘린 가린 값은 되살리지 않는다 — 비밀이 다른 서버로 가거나 **** 가 저장되지 않게. */
  @ParameterizedTest
  @ValueSource(
      strings = {
        "https://evil.com/api?token=****&token=****",
        "http://e.com/api?token=****&token=****",
        "https://e.com:8443/api?token=****&token=****",
        "https://e.com/api?token=****",
        "https://e.com/api?api_key=****",
        "https://e.com/api?foo=****",
        "https://e.com/api?token=****abc&token=B",
        // 되풀이되는 이름에서 하나를 지우고 하나를 더하면 순번이 밀린다 — 다른 토큰이 저장되지 않게 거절한다(리뷰 후속)
        "https://e.com/api?token=****&token=new",
        "https://e.com/api?token=new&token=****",
        "e.com/api?token=****&token=****"
      })
  void restoreStored_refuses(String requested) {
    assertThat(BaseUrlQuerySecrets.restoreStored(requested, STORED)).isEmpty();
  }

  /** 저장값이 없거나 같은 순번의 저장값이 비어 있으면 되살릴 것이 없다. */
  @ParameterizedTest
  @NullSource
  @ValueSource(strings = {"https://e.com/api?token="})
  void restoreStored_withoutStoredSecret_isEmpty(String stored) {
    assertThat(BaseUrlQuerySecrets.restoreStored("https://e.com/api?token=****", stored)).isEmpty();
  }

  /** 저장값에 **** 가 글자로 든 연결도 받은 그대로 되돌려 보내면 저장값 그대로다 — 다른 칸만 고친 저장이 막히지 않게(리뷰 후속). */
  @ParameterizedTest
  @ValueSource(
      strings = {
        "https://e.com/api?token=****",
        "https://e.com/api?token=****abc",
        "https://e.com/api?mask=****&token=abc",
        "https://e.com/api?mask=a&mask=****&token=&token=abc#key=****"
      })
  void restoreStored_storedLiteralMask_roundTrips(String stored) {
    assertThat(BaseUrlQuerySecrets.restoreStored(BaseUrlQuerySecrets.mask(stored), stored))
        .contains(stored);
  }

  /** 헬스체크 경로는 주소가 없어 주소 비교 없이 되살리고, 짝이 안 맞거나 저장값이 없으면 되살리지 않는다(리뷰 후속). */
  @Test
  void restoreStoredPath_restoresWithoutAddress() {
    assertThat(BaseUrlQuerySecrets.restoreStoredPath("/ping?token=****&x=2", "/health?token=A%2B1"))
        .contains("/ping?token=A%2B1&x=2");
    assertThat(BaseUrlQuerySecrets.restoreStoredPath("/health", null)).contains("/health");
    assertThat(BaseUrlQuerySecrets.restoreStoredPath("/health?token=****", null)).isEmpty();
    assertThat(BaseUrlQuerySecrets.restoreStoredPath("/health?token=****", "/health")).isEmpty();
    assertThat(BaseUrlQuerySecrets.restoreStoredPath("/health?key=****", "/health?token=a"))
        .isEmpty();
  }

  /** 이름에 key 가 들었을 뿐인 값은 길어도 값만으로 지우지 않고, 분명한 키 이름은 값만 나와도 지운다(리뷰 후속). */
  @ParameterizedTest
  @CsvSource({
    "sortKey, false",
    "group_key, false",
    "key, true",
    "api_key, true",
    "serviceKey, true",
    "X-Api-Key, true",
    "access_token, true",
    "sig, true"
  })
  void echoedSecrets_bareValueOnlyForClearSecretNames(String name, boolean bare) {
    List<BaseUrlQuerySecrets.EchoedSecret> echoed =
        BaseUrlQuerySecrets.echoedSecrets("https://e.com/a?" + name + "=registeredDateTime");

    assertThat(echoed)
        .contains(
            new BaseUrlQuerySecrets.EchoedSecret(name + "=registeredDateTime", name + "=****"));
    assertThat(echoed.contains(new BaseUrlQuerySecrets.EchoedSecret("registeredDateTime", "****")))
        .isEqualTo(bare);
  }

  /** 끝말 목록에 없는 key 이름도 값이 필드 이름처럼 생기지 않았으면(숫자 섞인 키) 값만 나와도 지운다(리뷰 후속). */
  @ParameterizedTest
  @ValueSource(strings = {"userKey", "encKey", "hmac_key", "apiKey2", "api_key_v1"})
  void echoedSecrets_unlistedKeyName_scrubsKeyLikeValue(String name) {
    assertThat(
            BaseUrlQuerySecrets.echoedSecrets("https://e.com/a?" + name + "=9f8a7b6c5d4e3f2a1b0c"))
        .contains(new BaseUrlQuerySecrets.EchoedSecret("9f8a7b6c5d4e3f2a1b0c", "****"));
  }

  /** 되울림 가림용 — 짧은 값은 응답의 평범한 글자와 겹치므로 「이름=값」 모양만, 긴 값은 값만 나온 것도 준다. 끝 4자는 남기지 않는다. */
  @Test
  void echoedSecrets_shortValuesOnlyWithName() {
    assertThat(
            BaseUrlQuerySecrets.echoedSecrets(
                "https://e.com/a?code=1234&token=abc%2Bdefghijklmnop&key=****&q=plain-value#sig=x1"))
        .containsExactly(
            new BaseUrlQuerySecrets.EchoedSecret("token=abc%2Bdefghijklmnop", "token=****"),
            new BaseUrlQuerySecrets.EchoedSecret("token=abc+defghijklmnop", "token=****"),
            new BaseUrlQuerySecrets.EchoedSecret("abc%2Bdefghijklmnop", "****"),
            new BaseUrlQuerySecrets.EchoedSecret("abc+defghijklmnop", "****"),
            new BaseUrlQuerySecrets.EchoedSecret("code=1234", "code=****"),
            new BaseUrlQuerySecrets.EchoedSecret("sig=x1", "sig=****"));
    assertThat(BaseUrlQuerySecrets.echoedSecrets(null)).isEmpty();
  }

  /** 가린 값은 이름과 무관하게, 가린 값으로 시작하는 값은 비밀 이름일 때만 잡는다. */
  @ParameterizedTest
  @ValueSource(
      strings = {
        "https://e.com/api?token=****",
        "https://e.com/api?token=****abc",
        "https://e.com/api?foo=****",
        "https://e.com/api?token=%2A%2A%2A%2A",
        "https://e.com/api#access_token=****"
      })
  void hasMaskedValue_true(String url) {
    assertThat(BaseUrlQuerySecrets.hasMaskedValue(url)).isTrue();
  }

  /** 사용자 정보의 가린 비밀번호는 {@link BaseUrlUserInfo} 몫이라 여기서는 보지 않는다. */
  @ParameterizedTest
  @NullSource
  @ValueSource(
      strings = {
        "https://e.com/api?q=****abc",
        "https://e.com/api?token=abc",
        "https://u:****@e.com"
      })
  void hasMaskedValue_false(String url) {
    assertThat(BaseUrlQuerySecrets.hasMaskedValue(url)).isFalse();
  }
}
