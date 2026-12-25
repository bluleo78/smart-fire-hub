package com.smartfirehub.notification.channels.kakao;

import com.smartfirehub.global.json.JsonConversions;
import com.smartfirehub.global.util.AppJsonWebClients;
import java.time.Duration;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.util.LinkedMultiValueMap;
import org.springframework.web.reactive.function.client.WebClient;
import org.springframework.web.reactive.function.client.WebClientResponseException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * Kakao REST API WebClient 래퍼.
 *
 * <p>인증 서버(kauth.kakao.com, 설정으로 바꿀 수 있다)와 API 서버(kapi.kakao.com) 두 개의 WebClient를 관리한다. -
 * authorization_code → token 교환 - refresh_token → access_token 갱신 - 나에게 보내기 (memo/default/send)
 */
@Component
public class KakaoApiClient {

  /** 토큰 갱신 응답을 기다리는 한도 — 발송 워커 한 스레드가 모든 테넌트를 차례로 처리하므로, 인증 서버가 멈춰도 뒤 알림이 밀리지 않게 짧게 둔다. */
  public static final Duration REFRESH_TIMEOUT = Duration.ofSeconds(3);

  /**
   * 연결할 때 토큰 교환 응답을 기다리는 한도. 제공자가 응답하지 않아도 실패를 곧 알리려는 것이다(WD-2016). 사용자가 기다리는 요청이라 워커용 {@link
   * #REFRESH_TIMEOUT} 보다 길게 둔다.
   */
  static final Duration EXCHANGE_TIMEOUT = Duration.ofSeconds(10);

  private final WebClient authClient; // kauth.kakao.com — 토큰 발급/갱신
  private final WebClient apiClient; // kapi.kakao.com  — 나에게 보내기 등 API 호출
  private final ObjectMapper objectMapper;
  private final Duration exchangeTimeout;

  /**
   * @param authBaseUrl 인증 서버 주소. 시험·로컬 확인에서 가짜 서버를 붙일 수 있게 설정으로 받는다.
   */
  @Autowired
  public KakaoApiClient(
      ObjectMapper objectMapper,
      @Value("${notification.kakao.auth_base_url:https://kauth.kakao.com}") String authBaseUrl) {
    this(objectMapper, authBaseUrl, EXCHANGE_TIMEOUT);
  }

  /** 테스트용 생성자 — 교환 제한 시간을 짧게 주입해 시험이 실제 한도를 기다리지 않게 한다. */
  KakaoApiClient(ObjectMapper objectMapper, String authBaseUrl, Duration exchangeTimeout) {
    this.exchangeTimeout = exchangeTimeout;
    this.authClient = AppJsonWebClients.webClientBuilder().baseUrl(authBaseUrl).build();
    this.apiClient = AppJsonWebClients.webClientBuilder().baseUrl("https://kapi.kakao.com").build();
    this.objectMapper = objectMapper;
  }

  /**
   * authorization_code → token 교환.
   *
   * @param code OAuth 콜백에서 받은 authorization_code
   * @param clientId 카카오 앱 REST API 키
   * @param clientSecret 카카오 앱 Client Secret
   * @param redirectUri 등록된 redirect_uri
   * @return access_token, refresh_token, expires_in 포함한 JSON 응답
   */
  public JsonNode exchangeCode(
      String code, String clientId, String clientSecret, String redirectUri) {
    var form = new LinkedMultiValueMap<String, String>();
    form.add("grant_type", "authorization_code");
    form.add("client_id", clientId);
    form.add("client_secret", clientSecret);
    form.add("redirect_uri", redirectUri);
    form.add("code", code);
    return authClient
        .post()
        .uri("/oauth/token")
        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
        .bodyValue(form)
        .retrieve()
        .bodyToMono(JsonNode.class)
        .timeout(exchangeTimeout)
        .block();
  }

  /**
   * refresh_token으로 access_token 갱신.
   *
   * <p>access_token 만료 시 호출하여 새 토큰을 발급받는다. 카카오는 refresh_token도 갱신 가능하므로 응답에 refresh_token이 포함될 수
   * 있다.
   *
   * @param refreshToken 저장된 refresh_token (복호화된 원문)
   * @param clientId 카카오 앱 REST API 키
   * @param clientSecret 카카오 앱 Client Secret
   * @return 새 access_token 등 포함한 JSON 응답
   * @throws KakaoInvalidGrantException 400/401 + error=invalid_grant — refresh token 이 더는 쓸 수 없다
   */
  public JsonNode refresh(String refreshToken, String clientId, String clientSecret) {
    var form = new LinkedMultiValueMap<String, String>();
    form.add("grant_type", "refresh_token");
    form.add("client_id", clientId);
    form.add("client_secret", clientSecret);
    form.add("refresh_token", refreshToken);
    try {
      return authClient
          .post()
          .uri("/oauth/token")
          .contentType(MediaType.APPLICATION_FORM_URLENCODED)
          .bodyValue(form)
          .retrieve()
          .bodyToMono(JsonNode.class)
          .timeout(REFRESH_TIMEOUT)
          .block();
    } catch (WebClientResponseException e) {
      // 그 밖의 거절(앱 설정 오류 등)·서버 장애는 사용자의 연결 문제가 아니므로 그대로 던진다.
      if (isInvalidGrant(e)) {
        throw new KakaoInvalidGrantException();
      }
      throw e;
    }
  }

  /** 400/401 응답 본문의 error 가 invalid_grant 인지. 본문이 JSON 이 아니면 false. */
  private boolean isInvalidGrant(WebClientResponseException e) {
    int status = e.getStatusCode().value();
    if (status != 400 && status != 401) {
      return false;
    }
    try {
      JsonNode body = objectMapper.readTree(e.getResponseBodyAsString());
      return "invalid_grant".equals(body.path("error").asString(""));
    } catch (JacksonException notJson) {
      return false;
    }
  }

  /**
   * 나에게 보내기 — text 템플릿으로 카카오톡 메시지 전송.
   *
   * <p>v2/api/talk/memo/default/send 엔드포인트를 사용한다. accessToken은 복호화된 원문이어야 한다.
   *
   * @param accessToken 유효한 카카오 access_token (복호화 원문)
   * @param text 전송할 텍스트 내용 (최대 1000자)
   * @param webUrl 링크로 첨부할 웹 URL
   */
  public void sendMemoText(String accessToken, String text, String webUrl) {
    // text 필드는 JSON 직렬화, webUrl은 URL 이스케이프만 적용
    String templateJson =
        "{\"object_type\":\"text\",\"text\":"
            + JsonConversions.valueToTree(objectMapper, text)
            + ",\"link\":{\"web_url\":\""
            + escapeQuotes(webUrl)
            + "\"}}";
    var form = new LinkedMultiValueMap<String, String>();
    form.add("template_object", templateJson);
    apiClient
        .post()
        .uri("/v2/api/talk/memo/default/send")
        .header("Authorization", "Bearer " + accessToken)
        .contentType(MediaType.APPLICATION_FORM_URLENCODED)
        .bodyValue(form)
        .retrieve()
        .bodyToMono(Void.class)
        .block();
  }

  /** JSON 문자열 내에 포함되는 URL의 큰따옴표 이스케이프. */
  private static String escapeQuotes(String s) {
    return s == null ? "" : s.replace("\"", "\\\"");
  }
}
