package com.smartfirehub.notification.auth.exception;

import com.smartfirehub.global.util.AppJsonWebClients;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.springframework.core.NestedExceptionUtils;
import org.springframework.web.reactive.function.client.WebClientResponseException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.JsonNode;

/**
 * OAuth 콜백의 code → 토큰 교환이 실패했을 때 던진다(WD-2016).
 *
 * <p>제공자 쪽 실패를 우리 쪽 결함(500)과 갈라, 콜백이 읽을 수 있는 안내로 바꿀 수 있게 한다. {@code IllegalStateException} 을 상속하지
 * 않는다 — 배선 결함 계열과 섞이지 않게 한다. 사유는 로그용 짧은 코드이며 화면에는 넣지 않는다.
 */
public class OAuthTokenExchangeException extends RuntimeException {

  /** 로그에 남겨도 되는 오류 코드의 모양 — 공백·줄바꿈이 없는 짧은 값. */
  private static final Pattern SHORT_CODE = Pattern.compile("[A-Za-z0-9._-]{1,64}");

  private final String reason;

  public OAuthTokenExchangeException(String reason) {
    this(reason, null);
  }

  public OAuthTokenExchangeException(String reason, Throwable cause) {
    super("oauth token exchange failed: " + reason, cause);
    this.reason = reason;
  }

  /** 제공자 호출이 던진 예외를 교환 실패로 바꾼다. 사유는 {@link #reasonOf} 가 정한다. */
  public static OAuthTokenExchangeException fromCallFailure(RuntimeException e) {
    return new OAuthTokenExchangeException(reasonOf(e), e);
  }

  /**
   * 제공자 호출이 던진 예외에서 로그에 남겨도 되는 짧은 사유를 뽑는다. HTTP 오류는 상태 코드와 본문의 짧은 오류 코드(예: {@code
   * http_401:invalid_client:KOE010}), 그 밖에는 가장 안쪽 원인의 클래스 이름만 사유로 남긴다 — 앱 설정 오류와 만료된 code 를 로그에서
   * 가르게 하되, 본문 전체와 설명 문구는 싣지 않는다.
   *
   * <p>본문을 해석하지 못한 2xx 도 WebClientResponseException 으로 온다. 상태 코드로 적으면 정상 응답처럼 보이므로 4xx·5xx 만 상태 코드로
   * 남긴다.
   */
  public static String reasonOf(RuntimeException e) {
    return e instanceof WebClientResponseException response && response.getStatusCode().isError()
        ? "http_" + response.getStatusCode().value() + errorCodes(response)
        : NestedExceptionUtils.getMostSpecificCause(e).getClass().getSimpleName();
  }

  /**
   * 오류 응답 본문의 {@code error}·{@code error_code} 를 「:값」으로 이어 돌려준다. 코드 모양이 아닌 값은 버린다 — 제공자가 보낸 문장이나
   * 줄바꿈이 로그에 섞이지 않게. 본문이 JSON 이 아니면 빈 문자열이다.
   */
  private static String errorCodes(WebClientResponseException response) {
    JsonNode body;
    try {
      body = AppJsonWebClients.sharedMapper().readTree(response.getResponseBodyAsString());
    } catch (JacksonException notJson) {
      return "";
    }
    return Stream.of("error", "error_code")
        .map(field -> body.path(field).asString(""))
        .filter(value -> SHORT_CODE.matcher(value).matches())
        .map(value -> ":" + value)
        .collect(Collectors.joining());
  }

  /** 로그용 사유 코드. */
  public String getReason() {
    return reason;
  }
}
