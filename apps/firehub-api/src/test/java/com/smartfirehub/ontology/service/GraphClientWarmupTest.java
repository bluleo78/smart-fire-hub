package com.smartfirehub.ontology.service;

import static com.github.tomakehurst.wiremock.client.WireMock.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.awaitility.Awaitility.await;

import com.github.tomakehurst.wiremock.WireMockServer;
import com.github.tomakehurst.wiremock.core.WireMockConfiguration;
import com.github.tomakehurst.wiremock.stubbing.Scenario;
import com.smartfirehub.support.IntegrationTestBase;
import java.io.IOException;
import java.net.ConnectException;
import java.net.URI;
import java.time.Duration;
import java.util.concurrent.TimeoutException;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.web.reactive.function.client.WebClientRequestException;
import org.springframework.web.reactive.function.client.WebClientResponseException;

/** WD-1634 api 기동 직후 ai-agent WebClient 워밍업 테스트 — WireMock 이 ai-agent 의 /agent/health 를 흉내 낸다. */
class GraphClientWarmupTest extends IntegrationTestBase {

  // @DynamicPropertySource 가 빈 생성 전에 불리므로 포트가 그 전에 정해져 있어야 한다.
  static WireMockServer wireMock =
      new WireMockServer(WireMockConfiguration.wireMockConfig().dynamicPort());

  @BeforeAll
  static void startWireMock() {
    wireMock.start();
    // 컨텍스트 기동 때 ApplicationReady 리스너의 워밍업이 첫 시도에 성공하고 끝나도록 미리 stub 한다.
    wireMock.stubFor(
        get(urlEqualTo("/agent/health"))
            .willReturn(aResponse().withStatus(200).withBody("{\"status\":\"ok\"}")));
  }

  @AfterAll
  static void stopWireMock() {
    wireMock.stop();
  }

  // 기동 때 리스너가 보낸 health 요청을 봤는지 — 클래스에서 처음 기다린 테스트만 기록을 볼 수 있다(그 뒤엔 resetAll 로 지워진다).
  // 처음 기다릴 때는 어떤 테스트도 아직 요청을 보내지 않았으므로, 거기서 본 요청은 리스너의 것뿐이다.
  private static volatile boolean startupHealthSeen = false;

  // 기동 요청 도착을 (클래스에서 한 번만) 기다려 기록한다 — 리스너 배선 검증과 아래 reset 의 경쟁 방지를 함께 맡는다.
  private static void awaitStartupRequestOnce() {
    if (startupHealthSeen) {
      return;
    }
    await()
        .atMost(Duration.ofSeconds(10))
        .until(() -> !wireMock.findAll(getRequestedFor(urlEqualTo("/agent/health"))).isEmpty());
    startupHealthSeen = true;
  }

  // 기동 때 리스너가 보낸 비동기 요청이 도착한 뒤에야 기록을 비운다 — 안 그러면 늦게 온 요청이 verify 횟수를 오염시킨다.
  private void awaitStartupRequestThenReset() {
    awaitStartupRequestOnce();
    wireMock.resetAll();
  }

  @DynamicPropertySource
  static void overrideAgentUrl(DynamicPropertyRegistry registry) {
    registry.add("agent.url", () -> "http://localhost:" + wireMock.port());
    // 테스트 프로필은 워밍업 리스너를 끈다(application-test.yml) — 이 클래스는 리스너 배선을 확인하므로 켠다.
    registry.add("agent.warmup-enabled", () -> "true");
  }

  @Autowired private OntologyService ontologyService;

  @Test
  @DisplayName("기동 완료 때 리스너가 health 를 부른다")
  void listenerCallsHealthOnReady() {
    // 테스트 순서와 무관하다 — 클래스에서 처음 기다린 쪽(이 테스트든 다른 테스트든)이 기동 요청을 보고 기록해 둔다.
    awaitStartupRequestOnce();
    assertThat(startupHealthSeen).isTrue();
  }

  @Test
  @DisplayName("warmUpGraphClient 는 Internal 인증으로 /agent/health 를 한 번 부른다")
  void callsHealthOnceWithInternalAuth() {
    awaitStartupRequestThenReset();
    wireMock.stubFor(
        get(urlEqualTo("/agent/health"))
            .willReturn(aResponse().withStatus(200).withBody("{\"status\":\"ok\"}")));

    ontologyService.warmUpGraphClient().block(Duration.ofSeconds(10));

    wireMock.verify(
        1,
        getRequestedFor(urlEqualTo("/agent/health"))
            .withHeader("Authorization", matching("Internal .+")));
  }

  @Test
  @DisplayName("ai-agent 가 500 이어도 예외 없이 끝난다 (첫 시도 + 재시도 2)")
  void swallowsServerError() {
    awaitStartupRequestThenReset();
    wireMock.stubFor(get(urlEqualTo("/agent/health")).willReturn(aResponse().withStatus(500)));

    assertThatCode(
            () ->
                ontologyService
                    .warmUpGraphClient(2, Duration.ofMillis(10))
                    .block(Duration.ofSeconds(10)))
        .doesNotThrowAnyException();

    wireMock.verify(3, getRequestedFor(urlEqualTo("/agent/health")));
  }

  @Test
  @DisplayName("401 같은 영구 오류는 재시도하지 않는다")
  void doesNotRetryClientError() {
    awaitStartupRequestThenReset();
    wireMock.stubFor(get(urlEqualTo("/agent/health")).willReturn(aResponse().withStatus(401)));

    assertThatCode(
            () ->
                ontologyService
                    .warmUpGraphClient(5, Duration.ofMillis(10))
                    .block(Duration.ofSeconds(10)))
        .doesNotThrowAnyException();

    wireMock.verify(1, getRequestedFor(urlEqualTo("/agent/health")));
  }

  @Test
  @DisplayName("재시도 판정 — 연결 실패·timeout·5xx 만 다시 하고 설정·코드 오류는 바로 포기한다 (WD-1634 리뷰 후속)")
  void retryableWarmupErrorOnlyForTransientFailures() {
    WebClientRequestException connectFailure =
        new WebClientRequestException(
            new ConnectException("Connection refused"),
            HttpMethod.GET,
            URI.create("http://localhost:1/agent/health"),
            new HttpHeaders());

    assertThat(OntologyService.isRetryableWarmupError(connectFailure)).isTrue();
    assertThat(OntologyService.isRetryableWarmupError(new TimeoutException("5s"))).isTrue();
    assertThat(
            OntologyService.isRetryableWarmupError(
                WebClientResponseException.create(503, "Service Unavailable", null, null, null)))
        .isTrue();
    assertThat(
            OntologyService.isRetryableWarmupError(
                WebClientResponseException.create(401, "Unauthorized", null, null, null)))
        .isFalse();
    // 잘못된 agent.url 등 응답 없는 비일시 오류
    assertThat(OntologyService.isRetryableWarmupError(new IllegalArgumentException("bad url")))
        .isFalse();
    assertThat(OntologyService.isRetryableWarmupError(new IllegalStateException("decode")))
        .isFalse();
    // 본문을 읽다 끊긴 연결(PrematureCloseException 은 IOException) — 감싸여 와도 원인 사슬로 재시도한다
    assertThat(
            OntologyService.isRetryableWarmupError(
                new IllegalStateException(
                    "wrapped", new IOException("Connection prematurely closed"))))
        .isTrue();
  }

  @Test
  @DisplayName("처음 실패해도 재시도해 성공한다")
  void retriesAfterFirstFailure() {
    awaitStartupRequestThenReset();
    wireMock.stubFor(
        get(urlEqualTo("/agent/health"))
            .inScenario("retry")
            .whenScenarioStateIs(Scenario.STARTED)
            .willReturn(aResponse().withStatus(503))
            .willSetStateTo("recovered"));
    wireMock.stubFor(
        get(urlEqualTo("/agent/health"))
            .inScenario("retry")
            .whenScenarioStateIs("recovered")
            .willReturn(aResponse().withStatus(200).withBody("{\"status\":\"ok\"}")));

    ontologyService.warmUpGraphClient(5, Duration.ofMillis(10)).block(Duration.ofSeconds(10));

    wireMock.verify(2, getRequestedFor(urlEqualTo("/agent/health")));
  }
}
