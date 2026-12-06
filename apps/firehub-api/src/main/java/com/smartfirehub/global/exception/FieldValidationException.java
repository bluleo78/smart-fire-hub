package com.smartfirehub.global.exception;

import java.util.Objects;

/**
 * 서비스 레이어에서 특정 입력 필드 하나가 잘못됐을 때 던지는 400 예외(WD-1200).
 *
 * <p>일반 {@link IllegalArgumentException} 은 메시지만 있는 400 이라 화면이 어느 칸의 오류인지 알 수 없다. 이 예외는 필드 이름을 함께
 * 싣고, {@link GlobalExceptionHandler} 가 {@code errors:{필드:메시지}} + {@code VALIDATION_FAILED} 모양으로 바꿔
 * 폼 칸에 오류를 달 수 있게 한다. {@link IllegalArgumentException} 을 상속하므로 이 예외를 따로 처리하지 않는 호출부는 기존처럼 400 으로
 * 동작한다.
 */
public class FieldValidationException extends IllegalArgumentException {

  /** 오류가 속한 요청 필드 이름(클라이언트가 보낸 JSON 키 그대로). */
  private final String field;

  /**
   * @param field 오류가 속한 요청 필드 이름. 응답 {@code errors} 맵의 키가 되므로 null 일 수 없다.
   * @param message 칸 아래에 그대로 보일 한국어 문구. null 이면 칸에 달 문구가 없으므로 허용하지 않는다.
   */
  public FieldValidationException(String field, String message) {
    super(Objects.requireNonNull(message, "message"));
    this.field = Objects.requireNonNull(field, "field");
  }

  /** 오류가 속한 요청 필드 이름을 돌려준다(응답 {@code errors} 맵의 키). */
  public String getField() {
    return field;
  }
}
