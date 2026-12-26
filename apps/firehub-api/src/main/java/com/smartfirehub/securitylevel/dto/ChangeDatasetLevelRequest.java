package com.smartfirehub.securitylevel.dto;

import jakarta.validation.constraints.NotNull;

/**
 * 데이터셋 등급 변경. 하향이면 reason(10자 이상) 필수(스펙 §4.7).
 *
 * @param expectedSecurityLevelId 변경 화면이 본 현재 등급(선택). 그사이 바뀌었으면 편집 충돌로 거부한다(WD-2062). null 이면 비교하지
 *     않는다 — 기준값을 보내지 않는 호출부는 예전처럼 동작한다.
 */
public record ChangeDatasetLevelRequest(
    @NotNull Long securityLevelId, String reason, Long expectedSecurityLevelId) {

  /** 기준값 없이 부르는 기존 호출부용. */
  public ChangeDatasetLevelRequest(Long securityLevelId, String reason) {
    this(securityLevelId, reason, null);
  }
}
