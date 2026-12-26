package com.smartfirehub.notification.channels.slack;

import static com.github.tomakehurst.wiremock.client.WireMock.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.github.tomakehurst.wiremock.WireMockServer;
import com.github.tomakehurst.wiremock.core.WireMockConfiguration;
import java.time.Duration;
import java.util.concurrent.TimeoutException;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.reactive.function.client.WebClient;
import tools.jackson.databind.JsonNode;

/**
 * SlackApiClient 단위 테스트.
 *
 * <p>WireMock으로 Slack REST API를 모킹하여 신규 메서드(reactionsAdd, postEphemeral, chatPostMessageInThread)의
 * 요청 형식과 응답 파싱을 검증한다.
 */
class SlackApiClientTest {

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

  private SlackApiClient client() {
    return client(SlackApiClient.EXCHANGE_TIMEOUT);
  }

  private SlackApiClient client(Duration exchangeTimeout) {
    // 테스트용 생성자: WireMock baseUrl + 기본 ObjectMapper 주입
    // 운영 생성자와 같은 공유 코덱 팩토리 빌더다 — 응답 JsonNode 를 앱 매퍼 설정의 코덱이 읽는다(WD-793).
    WebClient wc =
        com.smartfirehub.global.util.AppJsonWebClients.webClientBuilder()
            .baseUrl("http://localhost:" + wireMock.port())
            .build();
    return new SlackApiClient(
        wc,
        tools.jackson.databind.json.JsonMapper.builderWithJackson2Defaults().build(),
        exchangeTimeout);
  }

  // -----------------------------------------------------------------------
  // oauthV2Access
  // -----------------------------------------------------------------------

  /** 응답이 없으면 포기한다 — 설정 화면이 실패를 곧 알 수 있게(WD-2016). */
  @Test
  void oauthV2Access_noResponse_givesUp() {
    wireMock.stubFor(
        post(urlEqualTo("/oauth.v2.access"))
            .willReturn(
                aResponse()
                    .withFixedDelay(3_000)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"ok\":true}")));

    SlackApiClient impatient = client(Duration.ofMillis(300));
    assertThatThrownBy(() -> impatient.oauthV2Access("code", "c", "s", "https://app/callback"))
        .hasRootCauseInstanceOf(TimeoutException.class);
  }

  /** 연결 확인용 호출(DM 열기·코드 발송)은 응답이 없으면 포기한다 — 요청이 무한정 매달리지 않게(WD-2017). */
  @Test
  void linkCalls_noResponse_giveUp() {
    wireMock.stubFor(
        post(urlMatching("/(conversations.open|chat.postMessage)"))
            .willReturn(
                aResponse()
                    .withFixedDelay(3_000)
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"ok\":true}")));
    Duration limit = Duration.ofMillis(300);

    assertThatThrownBy(() -> client().openConversation("tok", "U1", limit))
        .hasRootCauseInstanceOf(TimeoutException.class);
    assertThatThrownBy(() -> client().chatPostMessage("tok", "D1", null, "text", limit))
        .hasRootCauseInstanceOf(TimeoutException.class);
  }

  /** 운영 생성자는 설정한 기본 주소로 보낸다(WD-2017). */
  @Test
  void configuredBaseUrl_isUsed() {
    wireMock.stubFor(
        get(urlEqualTo("/api/users.info?user=U1"))
            .willReturn(
                aResponse()
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"ok\":true}")));
    SlackApiClient configured =
        new SlackApiClient(
            tools.jackson.databind.json.JsonMapper.builderWithJackson2Defaults().build(),
            "http://localhost:" + wireMock.port() + "/api");

    assertThat(configured.usersInfo("tok", "U1").get("ok").asBoolean()).isTrue();
  }

  // -----------------------------------------------------------------------
  // reactionsAdd
  // -----------------------------------------------------------------------

  @Test
  void reactionsAdd_callsPostWithAuthorizationAndBody() {
    wireMock.stubFor(
        post(urlEqualTo("/reactions.add"))
            .willReturn(
                aResponse()
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"ok\":true}")));

    JsonNode result = client().reactionsAdd("bot-token", "C123", "1234567890.000100", "eyes");

    assertThat(result.get("ok").asBoolean()).isTrue();

    // Authorization 헤더 검증
    wireMock.verify(
        postRequestedFor(urlEqualTo("/reactions.add"))
            .withHeader("Authorization", equalTo("Bearer bot-token"))
            .withRequestBody(matchingJsonPath("$.channel", equalTo("C123")))
            .withRequestBody(matchingJsonPath("$.timestamp", equalTo("1234567890.000100")))
            .withRequestBody(matchingJsonPath("$.name", equalTo("eyes"))));
  }

  // -----------------------------------------------------------------------
  // postEphemeral
  // -----------------------------------------------------------------------

  @Test
  void postEphemeral_sendsUserAndChannel() {
    wireMock.stubFor(
        post(urlEqualTo("/chat.postEphemeral"))
            .willReturn(
                aResponse()
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"ok\":true,\"message_ts\":\"1234\"}")));

    JsonNode result = client().postEphemeral("bot-token", "C456", "U789", "안내 메시지");

    assertThat(result.get("ok").asBoolean()).isTrue();

    wireMock.verify(
        postRequestedFor(urlEqualTo("/chat.postEphemeral"))
            .withHeader("Authorization", equalTo("Bearer bot-token"))
            .withRequestBody(matchingJsonPath("$.channel", equalTo("C456")))
            .withRequestBody(matchingJsonPath("$.user", equalTo("U789")))
            .withRequestBody(matchingJsonPath("$.text", equalTo("안내 메시지"))));
  }

  // -----------------------------------------------------------------------
  // chatPostMessageInThread
  // -----------------------------------------------------------------------

  @Test
  void chatPostMessageInThread_includesThreadTs() {
    wireMock.stubFor(
        post(urlEqualTo("/chat.postMessage"))
            .willReturn(
                aResponse()
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"ok\":true,\"ts\":\"9999\"}")));

    JsonNode result =
        client()
            .chatPostMessageInThread(
                "bot-token", "C111", "1234567890.000200", null, "fallback text");

    assertThat(result.get("ok").asBoolean()).isTrue();

    // thread_ts가 body에 포함됐는지 검증
    wireMock.verify(
        postRequestedFor(urlEqualTo("/chat.postMessage"))
            .withHeader("Authorization", equalTo("Bearer bot-token"))
            .withRequestBody(matchingJsonPath("$.thread_ts", equalTo("1234567890.000200")))
            .withRequestBody(matchingJsonPath("$.text", equalTo("fallback text"))));
  }

  @Test
  void chatPostMessageInThread_withBlocksJson_includesBlocksNode() {
    wireMock.stubFor(
        post(urlEqualTo("/chat.postMessage"))
            .willReturn(
                aResponse()
                    .withHeader("Content-Type", "application/json")
                    .withBody("{\"ok\":true}")));

    String blocksJson = "[{\"type\":\"section\",\"text\":{\"type\":\"mrkdwn\",\"text\":\"hi\"}}]";

    JsonNode result =
        client().chatPostMessageInThread("bot-token", "C222", "111.222", blocksJson, "hi");

    assertThat(result.get("ok").asBoolean()).isTrue();

    // blocks 배열이 body에 포함됐는지 검증
    wireMock.verify(
        postRequestedFor(urlEqualTo("/chat.postMessage"))
            .withRequestBody(matchingJsonPath("$.blocks[0].type", equalTo("section"))));
  }

  @Test
  void chatPostMessageInThread_invalidBlocksJson_throwsIllegalArgument() {
    // 잘못된 JSON blocks → IllegalArgumentException 발생해야 함
    assertThatThrownBy(
            () -> client().chatPostMessageInThread("tok", "C", "ts", "NOT_JSON", "fallback"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("blocksJson 파싱 실패");
  }
}
