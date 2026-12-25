package com.smartfirehub.notification.auth.exception;

import org.springframework.core.NestedExceptionUtils;
import org.springframework.web.reactive.function.client.WebClientResponseException;

/**
 * OAuth 콜백의 code → 토큰 교환이 실패했을 때 던진다(WD-2016).
 *
 * <p>제공자 쪽 실패를 우리 쪽 결함(500)과 갈라, 콜백이 읽을 수 있는 안내로 바꿀 수 있게 한다. {@code IllegalStateException} 을 상속하지
 * 않는다 — 배선 결함 계열과 섞이지 않게 한다. 사유는 로그용 짧은 코드이며 화면에는 넣지 않는다.
 */
public class OAuthTokenExchangeException extends RuntimeException {

  private final String reason;

  public OAuthTokenExchangeException(String reason) {
    this(reason, null);
  }

  public OAuthTokenExchangeException(String reason, Throwable cause) {
    super("oauth token exchange failed: " + reason, cause);
    this.reason = reason;
  }

  /**
   * 제공자 호출이 던진 예외를 교환 실패로 바꾼다. HTTP 오류는 상태 코드, 그 밖에는 가장 안쪽 원인의 클래스 이름만 사유로 남긴다 — 응답 본문은 싣지 않는다.
   *
   * <p>본문을 해석하지 못한 2xx 도 WebClientResponseException 으로 온다. 상태 코드로 적으면 정상 응답처럼 보이므로 4xx·5xx 만 상태 코드로
   * 남긴다.
   */
  public static OAuthTokenExchangeException fromCallFailure(RuntimeException e) {
    String reason =
        e instanceof WebClientResponseException response && response.getStatusCode().isError()
            ? "http_" + response.getStatusCode().value()
            : NestedExceptionUtils.getMostSpecificCause(e).getClass().getSimpleName();
    return new OAuthTokenExchangeException(reason, e);
  }

  /** 로그용 사유 코드. */
  public String getReason() {
    return reason;
  }
}
