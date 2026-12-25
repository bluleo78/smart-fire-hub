package com.smartfirehub.dataset.dto;

import com.smartfirehub.dataset.service.ColumnPhysicalType;

/**
 * 필드 수정 요청 DTO — 모든 항목이 선택(null 이면 바꾸지 않음).
 *
 * <p>WD-636: 타입은 생성·추가와 같은 규칙으로 정규화한다(소문자·앞뒤 공백 허용, 저장은 대문자). 빈 타입은 서비스가 「데이터 타입을 입력하세요」로 막는다.
 *
 * @param expected WD-1953: 수정 창이 본 값. 저장이 바꾸려는 칸을 그사이 남도 바꿨으면 409 EDIT_CONFLICT. null 이면 비교하지 않는다.
 */
public record UpdateColumnRequest(
    String columnName,
    String displayName,
    String dataType,
    Integer maxLength,
    Boolean isNullable,
    Boolean isIndexed,
    String description,
    Boolean isPrimaryKey,
    Expected expected) {
  /**
   * 타입을 입력 경계에서 정규화한다(WD-636) — 소문자·앞뒤 공백 타입도 받아 대문자로 저장한다({@code
   * ColumnPhysicalType#normalizeDataType}).
   */
  public UpdateColumnRequest {
    dataType = ColumnPhysicalType.normalizeDataType(dataType);
  }

  public UpdateColumnRequest(
      String columnName,
      String displayName,
      String dataType,
      Integer maxLength,
      Boolean isNullable,
      Boolean isIndexed,
      String description) {
    this(columnName, displayName, dataType, maxLength, isNullable, isIndexed, description, null);
  }

  /** 기준 없이 만드는 호출부용 — 비교하지 않는다(WD-1953). */
  public UpdateColumnRequest(
      String columnName,
      String displayName,
      String dataType,
      Integer maxLength,
      Boolean isNullable,
      Boolean isIndexed,
      String description,
      Boolean isPrimaryKey) {
    this(
        columnName,
        displayName,
        dataType,
        maxLength,
        isNullable,
        isIndexed,
        description,
        isPrimaryKey,
        null);
  }

  /** 편집 기준 값(WD-1953). 수정 창이 보내지 않는 기본 키는 없다. 길이 검증을 걸지 않는다 — 상한 전에 저장된 옛 값도 기준이 된다. */
  public record Expected(
      String columnName,
      String displayName,
      String dataType,
      Integer maxLength,
      Boolean isNullable,
      Boolean isIndexed,
      String description) {}
}
