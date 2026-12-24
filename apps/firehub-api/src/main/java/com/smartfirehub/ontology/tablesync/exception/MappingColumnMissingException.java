package com.smartfirehub.ontology.tablesync.exception;

/**
 * 매핑이 쓰는 필드가 데이터셋에 없다(WD-1833). 사용자가 매핑이나 필드를 고쳐야 풀리므로 메시지를 화면에 그대로 남긴다 — 그래서 다른 {@link
 * IllegalStateException} 과 섞이지 않는 전용 타입이다. 메시지에는 필드 이름만 싣는다.
 */
public class MappingColumnMissingException extends RuntimeException {

  public MappingColumnMissingException(String column) {
    super("매핑이 쓰는 필드가 데이터셋에 없습니다: " + column);
  }
}
