package com.smartfirehub.global.security;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/**
 * 비활성화된 계정도 쓰기 요청을 할 수 있는 핸들러 표식(WD-2000).
 *
 * <p>{@code @RequirePermission} 이 없는 쓰기 요청은 {@link PermissionInterceptor} 가 계정 활성 여부를 확인해 막는다. 이
 * 표식은 그 예외다. 정확한 부착 집합은 DeactivatedAccountWriteGateTest.exemptHandlers_areExactlyTheSixAuthWrites 가
 * 고정한다 — 더하거나 빼면 그 테스트를 함께 고칠 것.
 */
@Target(ElementType.METHOD)
@Retention(RetentionPolicy.RUNTIME)
public @interface AllowedForDeactivatedAccount {}
