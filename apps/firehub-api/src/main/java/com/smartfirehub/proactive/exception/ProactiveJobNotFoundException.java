package com.smartfirehub.proactive.exception;

/** 존재하지 않는 Proactive Job 조회 시 404를 반환하기 위한 예외 (#41) */
public class ProactiveJobNotFoundException extends RuntimeException {
  /**
   * 기본 404 안내 문구 — 사용자 화면에 그대로 노출되므로 내부 영문 용어(Proactive Job)와 원시 ID 없이 한 곳에서만 정의한다(WD-1448).
   * 호출처는 기본 생성자로 이 상수를 던진다.
   */
  public static final String MESSAGE = "스마트 작업을 찾을 수 없습니다. 이미 삭제되었을 수 있습니다.";

  /** 원시 ID 를 넣지 않는 기본 404 — 상수 문구만 사용한다(WD-1448) */
  public ProactiveJobNotFoundException() {
    super(MESSAGE);
  }

  public ProactiveJobNotFoundException(String message) {
    super(message);
  }
}
