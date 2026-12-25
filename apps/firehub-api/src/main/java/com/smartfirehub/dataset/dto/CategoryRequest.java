package com.smartfirehub.dataset.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/**
 * 카테고리 생성/수정 요청 DTO. 서버 레벨 검증으로 DB 컬럼 길이 초과 방지 (#97)
 *
 * @param expected WD-1953: 수정 창이 본 이름·설명. 저장이 바꾸려는 칸을 그사이 남도 바꿨으면 409 EDIT_CONFLICT. null 이면 비교하지
 *     않는다(생성, 「내 변경으로 덮어쓰기」, 옛 웹 번들).
 */
public record CategoryRequest(
    @NotBlank(message = "카테고리 이름은 필수입니다.") @Size(max = 50, message = "카테고리 이름은 50자 이하여야 합니다.")
        String name,
    @Size(max = 255, message = "설명은 255자 이하여야 합니다.") String description,
    Expected expected) {

  /** 기준 없이 만드는 호출부용 — 비교하지 않는다(WD-1953). */
  public CategoryRequest(String name, String description) {
    this(name, description, null);
  }

  /** 편집 기준 값(WD-1953). 길이 검증을 걸지 않는다 — 상한 전에 저장된 옛 값도 기준이 된다. */
  public record Expected(String name, String description) {}
}
