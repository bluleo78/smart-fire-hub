package com.smartfirehub.notification.channels.kakao;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowableOfType;

import com.smartfirehub.notification.auth.exception.OAuthTokenExchangeException;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.TimeoutException;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.MockWebServer;
import okhttp3.mockwebserver.RecordedRequest;
import okhttp3.mockwebserver.SocketPolicy;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.web.reactive.function.client.WebClientResponseException;
import tools.jackson.databind.json.JsonMapper;

/** KakaoApiClient 토큰 교환·갱신 단위 테스트 — MockWebServer 로 카카오 인증 서버를 흉내 낸다(WD-2024). */
class KakaoApiClientTest {

  private MockWebServer server;
  private KakaoApiClient client;

  @BeforeEach
  void setUp() throws Exception {
    server = new MockWebServer();
    server.start();
    client = new KakaoApiClient(JsonMapper.builder().build(), server.url("/").toString());
  }

  @AfterEach
  void tearDown() throws Exception {
    server.shutdown();
  }

  private void enqueue(int status, String body) {
    server.enqueue(
        new MockResponse()
            .setResponseCode(status)
            .setHeader("Content-Type", "application/json")
            .setBody(body));
  }

  /** 갱신 요청은 /oauth/token 에 폼 값 4개를 보낸다. */
  @Test
  void refresh_postsFormToTokenEndpoint() throws Exception {
    enqueue(200, "{\"access_token\":\"new-access\",\"expires_in\":21599}");

    var response = client.refresh("the-refresh", "the-client", "the-secret");

    assertThat(response.path("access_token").asString()).isEqualTo("new-access");
    RecordedRequest request = server.takeRequest();
    assertThat(request.getMethod()).isEqualTo("POST");
    assertThat(request.getPath()).isEqualTo("/oauth/token");
    assertThat(URLDecoder.decode(request.getBody().readUtf8(), StandardCharsets.UTF_8).split("&"))
        .containsExactlyInAnyOrder(
            "grant_type=refresh_token",
            "client_id=the-client",
            "client_secret=the-secret",
            "refresh_token=the-refresh");
  }

  /** 400/401 의 invalid_grant 만 「다시 연결 필요」 예외다. 메시지에 응답 본문을 담지 않는다. */
  @Test
  void refresh_invalidGrant_throwsInvalidGrantWithoutBody() {
    enqueue(400, "{\"error\":\"invalid_grant\",\"error_description\":\"secret-detail\"}");
    enqueue(401, "{\"error\":\"invalid_grant\"}");

    assertThatThrownBy(() -> client.refresh("r", "c", "s"))
        .isInstanceOf(KakaoInvalidGrantException.class)
        .hasMessageNotContaining("secret-detail")
        .hasNoCause();
    assertThatThrownBy(() -> client.refresh("r", "c", "s"))
        .isInstanceOf(KakaoInvalidGrantException.class);
  }

  /** 앱 설정 오류(invalid_client)는 사용자의 연결 문제가 아니므로 그대로 던진다. */
  @Test
  void refresh_invalidClient_isNotInvalidGrant() {
    enqueue(401, "{\"error\":\"invalid_client\"}");

    assertThatThrownBy(() -> client.refresh("r", "c", "s"))
        .isInstanceOf(WebClientResponseException.class);
  }

  /** 인증 서버가 응답하지 않으면 3초 안팎에 포기한다 — 발송 워커가 붙잡혀 다른 테넌트의 알림이 밀리지 않게. */
  @Test
  void refresh_noResponse_givesUpQuickly() {
    server.enqueue(new MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE));

    long start = System.nanoTime();
    assertThatThrownBy(() -> client.refresh("r", "c", "s"))
        .hasRootCauseInstanceOf(TimeoutException.class);

    assertThat(Duration.ofNanos(System.nanoTime() - start)).isLessThan(Duration.ofSeconds(6));
  }

  /** 연결할 때의 교환도 응답이 없으면 포기한다 — 설정 화면이 실패를 곧 알 수 있게(WD-2016). */
  @Test
  void exchangeCode_noResponse_givesUp() {
    server.enqueue(new MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE));
    var impatient =
        new KakaoApiClient(
            JsonMapper.builder().build(), server.url("/").toString(), Duration.ofMillis(300));

    assertThatThrownBy(() -> impatient.exchangeCode("code", "c", "s", "https://app/callback"))
        .hasRootCauseInstanceOf(TimeoutException.class);
  }

  /** JSON 이 아닌 200 응답도 교환 실패이고, 사유가 정상 응답처럼 보이는 http_200 이 아니다(WD-2016). */
  @Test
  void exchangeCode_unreadableBody_isExchangeFailureWithoutHttp200Reason() {
    enqueue(200, "<html>점검 중</html>");
    server.enqueue(
        new MockResponse().setHeader("Content-Type", "text/html").setBody("<html>점검 중</html>"));

    for (int i = 0; i < 2; i++) {
      var thrown =
          catchThrowableOfType(
              RuntimeException.class,
              () -> client.exchangeCode("code", "c", "s", "https://app/callback"));
      assertThat(thrown).isNotNull();
      assertThat(OAuthTokenExchangeException.fromCallFailure(thrown).getReason())
          .isNotBlank()
          .doesNotStartWith("http_");
    }
  }

  /** 거절 사유에 오류 코드를 더해 앱 설정 오류와 만료된 코드를 로그에서 가른다. 설명 문구는 싣지 않는다(WD-2016). */
  @Test
  void exchangeCode_rejected_reasonHasErrorCodesWithoutDescription() {
    enqueue(
        401,
        "{\"error\":\"invalid_client\",\"error_description\":\"secret-detail\",\"error_code\":\"KOE010\"}");
    enqueue(400, "{\"error\":\"invalid_grant\",\"error_code\":\"KOE320\"}");
    enqueue(400, "{\"error\":\"invalid_grant\"}");
    enqueue(400, "{\"error_code\":-401}");

    assertThat(exchangeFailure().getReason()).isEqualTo("http_401:invalid_client:KOE010");
    assertThat(exchangeFailure().getReason()).isEqualTo("http_400:invalid_grant:KOE320");
    assertThat(exchangeFailure().getReason()).isEqualTo("http_400:invalid_grant");
    assertThat(exchangeFailure().getReason()).isEqualTo("http_400:-401");
  }

  /** 코드 모양이 아닌 값(문장·줄바꿈·긴 글·객체)과 JSON 이 아닌 본문은 버리고 상태 코드만 남긴다 — 로그에 본문이 새지 않게. */
  @Test
  void exchangeCode_rejected_ignoresValuesThatAreNotShortCodes() {
    enqueue(400, "{\"error\":\"a long sentence\",\"error_code\":\"X\\nWARN forged\"}");
    enqueue(400, "{\"error\":\"" + "a".repeat(65) + "\",\"error_code\":{\"detail\":\"x\"}}");
    enqueue(400, "[\"error\"]");
    enqueue(502, "<html>upstream down</html>");
    enqueue(500, "");

    assertThat(exchangeFailure().getReason()).isEqualTo("http_400");
    assertThat(exchangeFailure().getReason()).isEqualTo("http_400");
    assertThat(exchangeFailure().getReason()).isEqualTo("http_400");
    assertThat(exchangeFailure().getReason()).isEqualTo("http_502");
    assertThat(exchangeFailure().getReason()).isEqualTo("http_500");
  }

  /** 교환을 한 번 부르고, 던져진 예외를 콜백이 로그에 쓰는 교환 실패로 바꾼다. */
  private OAuthTokenExchangeException exchangeFailure() {
    var thrown =
        catchThrowableOfType(
            WebClientResponseException.class,
            () -> client.exchangeCode("code", "c", "s", "https://app/callback"));
    assertThat(thrown).isNotNull();
    return OAuthTokenExchangeException.fromCallFailure(thrown);
  }

  /** 인증 서버의 일시 장애도 그대로 던진다. */
  @Test
  void refresh_serverError_isNotInvalidGrant() {
    enqueue(503, "upstream down");

    assertThatThrownBy(() -> client.refresh("r", "c", "s"))
        .isInstanceOf(WebClientResponseException.class);
  }
}
