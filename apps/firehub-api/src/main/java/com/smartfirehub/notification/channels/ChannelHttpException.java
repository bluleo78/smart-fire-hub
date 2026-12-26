package com.smartfirehub.notification.channels;

/** firehub-channel /send 호출 실패 시 발생하는 예외. */
public class ChannelHttpException extends RuntimeException {
  private final int statusCode;

  public ChannelHttpException(String message, int statusCode) {
    super(message);
    this.statusCode = statusCode;
  }

  public int getStatusCode() {
    return statusCode;
  }

  /** 인증 오류 여부 — OutboxWorker가 PermanentFailure로 처리한다. */
  public boolean isAuthError() {
    return statusCode == 401;
  }

  /**
   * 외부 서비스(Slack 등)가 토큰을 거부한 401 인지 여부(WD-2035). 채널 서비스의 내부 토큰 불일치도 401 이라, 그 경우까지 외부 연결 끊김으로 판단하지
   * 않도록 구분한다.
   */
  public boolean isProviderAuthError() {
    return isAuthError() && "auth_error".equals(getMessage());
  }
}
