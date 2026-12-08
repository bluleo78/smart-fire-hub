package com.smartfirehub.apiconnection.exception;

/**
 * API 연결 입력·검증 오류(지원하지 않는 인증 방식, 잘못된 기준 URL, 내부 주소 거절 등) — HTTP 400 으로 나간다(WD-180).
 *
 * <p>연결이 없음은 하위 클래스 {@link ApiConnectionNotFoundException}(404)으로 던진다. 메시지는 화면·AI 챗에 그대로 보이므로 한국어
 * 안내 문장으로 쓴다.
 */
public class ApiConnectionException extends RuntimeException {
  /** Base URL 입력 칸의 이름 — 400 응답 errors 의 키(웹 폼 필드명 baseUrl 과 같다, WD-1249). */
  public static final String FIELD_BASE_URL = "baseUrl";

  /** 오류가 가리키는 입력 칸. 특정 칸 오류가 아니면 null(응답에 errors 를 싣지 않는다). */
  private final String field;

  public ApiConnectionException(String message) {
    this(message, null);
  }

  /** 특정 입력 칸에 대한 거절 — 화면이 토스트뿐 아니라 그 칸 밑에도 같은 문구를 보이도록 400 응답에 errors[field] 로 싣는다(WD-1249). */
  public ApiConnectionException(String message, String field) {
    super(message);
    this.field = field;
  }

  /**
   * Base URL 칸 거절 — {@link #FIELD_BASE_URL} 칸을 지목하는 예외(WD-1249). 서비스의 Base URL 검증 거절이 모두 이것을 쓴다.
   */
  public static ApiConnectionException baseUrl(String message) {
    return new ApiConnectionException(message, FIELD_BASE_URL);
  }

  public String getField() {
    return field;
  }
}
