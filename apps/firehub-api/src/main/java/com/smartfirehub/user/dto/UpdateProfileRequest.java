package com.smartfirehub.user.dto;

import com.smartfirehub.global.validation.TextRules;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/**
 * 프로필 수정 요청 DTO. name 의 상한은 DB 컬럼(user.name VARCHAR(50))과 같은 50자 — 프론트엔드 우회 시에도 DB 오류가 아니라 검증 400
 * 으로 안내한다 (#26, WD-125: 예전 100자 상한은 51~100자를 통과시킨 뒤 DB 에서 거부됐다).
 */
public record UpdateProfileRequest(
    // 폭 없는 문자처럼 보이는 글자가 없는 이름은 @NotBlank 를 지나가므로 TextRules 로 거른다 (WD-2073)
    @NotBlank(message = "이름을 입력하세요")
        @Pattern(regexp = TextRules.HAS_TEXT, message = "이름을 입력하세요")
        @Size(max = 50, message = "이름은 50자 이하여야 합니다")
        String name,
    @Email String email) {

  /** 이름 앞뒤 공백은 잘라서 검증·저장한다 — 화면 trim 을 우회한 요청도 「 홍길동 」이 그대로 저장되지 않게 (WD-275). */
  public UpdateProfileRequest {
    if (name != null) name = name.strip();
    // email 앞뒤 공백을 잘라 「공백만」을 빈 문자열(=삭제)로 만든다. null·빈 문자열 규칙은 UserService.updateProfile (WD-1665).
    if (email != null) email = email.strip();
  }
}
