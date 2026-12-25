package com.smartfirehub.notification.channels.kakao;

/**
 * 카카오 토큰 서버가 refresh token 을 invalid_grant 로 거절함 — 다시 시도해도 소용없고 사용자가 다시 연결해야 한다(WD-2024).
 *
 * <p>응답 본문·원인 예외를 담지 않는다. 토큰 관련 내용이 로그로 새지 않게 하기 위해서다.
 */
public class KakaoInvalidGrantException extends RuntimeException {
  public KakaoInvalidGrantException() {
    super("Kakao refresh token rejected: invalid_grant");
  }
}
