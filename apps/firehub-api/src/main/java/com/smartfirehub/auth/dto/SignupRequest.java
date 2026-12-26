package com.smartfirehub.auth.dto;

import com.smartfirehub.global.validation.TextRules;
import com.smartfirehub.user.dto.PasswordMaxBytes;
import com.smartfirehub.user.dto.PasswordRules;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

public record SignupRequest(
    @NotBlank @Email String username,
    @Email String email,
    // 규칙·한국어 문구는 PasswordRules 공용 (WD-270)
    @NotBlank
        // 길이: 하한은 글자 수, 상한은 BCrypt 가 실제로 쓰는 UTF-8 72바이트 (WD-605)
        @Size(min = PasswordRules.MIN_LENGTH, message = PasswordRules.MIN_LENGTH_MESSAGE)
        @PasswordMaxBytes
        @Pattern(regexp = PasswordRules.PATTERN, message = PasswordRules.PATTERN_MESSAGE)
        String password,
    // 이름 상한은 DB 컬럼(user.name VARCHAR(50))과 같다 — 없으면 51자부터 DB 오류로 거부된다 (WD-125)
    // 폭 없는 문자처럼 보이는 글자가 없는 이름은 @NotBlank 를 지나가므로 TextRules 로 거른다 (WD-2073)
    @NotBlank(message = "이름을 입력하세요")
        @Pattern(regexp = TextRules.HAS_TEXT, message = "이름을 입력하세요")
        @Size(max = 50, message = "이름은 50자 이하여야 합니다")
        String name) {}
