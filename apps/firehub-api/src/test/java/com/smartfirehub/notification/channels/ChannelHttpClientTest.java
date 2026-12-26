package com.smartfirehub.notification.channels;

import static com.github.tomakehurst.wiremock.client.WireMock.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;

import com.github.tomakehurst.wiremock.WireMockServer;
import com.github.tomakehurst.wiremock.core.WireMockConfiguration;
import java.util.Map;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * ChannelHttpClient 단위 테스트.
 *
 * <p>WireMock 으로 firehub-channel /send 를 모킹해, 외부 서비스의 토큰 폐기(401 auth_error)와 내부 토큰 불일치(401
 * unauthorized)를 구분하는지 검증한다(WD-2035).
 */
class ChannelHttpClientTest {

  static WireMockServer wireMock;

  @BeforeAll
  static void startWireMock() {
    wireMock = new WireMockServer(WireMockConfiguration.wireMockConfig().dynamicPort());
    wireMock.start();
  }

  @AfterAll
  static void stopWireMock() {
    wireMock.stop();
  }

  @BeforeEach
  void resetWireMock() {
    wireMock.resetAll();
  }

  /** /send 가 주어진 상태·본문으로 답할 때 클라이언트가 던지는 예외를 돌려준다. */
  private ChannelHttpException sendExpectingFailure(int status, String body) {
    wireMock.stubFor(
        post(urlEqualTo("/send"))
            .willReturn(
                aResponse()
                    .withStatus(status)
                    .withHeader("Content-Type", "application/json")
                    .withBody(body)));
    ChannelHttpClient client =
        new ChannelHttpClient("http://localhost:" + wireMock.port(), "internal-token");
    return catchThrowableOfType(
        ChannelHttpException.class, () -> client.send("SLACK", Map.of(), Map.of()));
  }

  @Test
  void send_401AuthError_isProviderAuthError() {
    ChannelHttpException e = sendExpectingFailure(401, "{\"ok\":false,\"error\":\"auth_error\"}");

    assertThat(e.getStatusCode()).isEqualTo(401);
    assertThat(e.isProviderAuthError()).isTrue();
  }

  @Test
  void send_401Unauthorized_isNotProviderAuthError() {
    ChannelHttpException e = sendExpectingFailure(401, "{\"ok\":false,\"error\":\"unauthorized\"}");

    assertThat(e.isAuthError()).isTrue();
    assertThat(e.isProviderAuthError()).isFalse();
  }

  @Test
  void send_401EmptyBody_throwsButNotProviderAuthError() {
    ChannelHttpException e = sendExpectingFailure(401, "");

    assertThat(e).isNotNull();
    assertThat(e.getStatusCode()).isEqualTo(401);
    assertThat(e.isProviderAuthError()).isFalse();
  }

  @Test
  void send_503EmptyBody_keepsStatus() {
    ChannelHttpException e = sendExpectingFailure(503, "");

    assertThat(e).isNotNull();
    assertThat(e.getStatusCode()).isEqualTo(503);
    assertThat(e.isProviderAuthError()).isFalse();
  }
}
