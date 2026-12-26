package com.smartfirehub.securitylevel.dto;

import jakarta.validation.constraints.NotNull;

/**
 * 역할 자격 변경 요청.
 *
 * @param expectedSecurityLevelId 화면이 본 지금 등급(선택). 그사이 바뀌었으면 저장을 편집 충돌로 거부한다(WD-2111). null 이면 비교하지
 *     않는다 — 기준값을 보내지 않는 호출부는 예전처럼 동작한다. 영향 미리보기는 이 값을 쓰지 않는다.
 */
public record RoleClearanceRequest(@NotNull Long securityLevelId, Long expectedSecurityLevelId) {}
