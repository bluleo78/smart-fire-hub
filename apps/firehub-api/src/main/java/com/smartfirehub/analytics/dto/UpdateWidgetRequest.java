package com.smartfirehub.analytics.dto;

import static com.smartfirehub.analytics.dto.DashboardGridLimits.MAX_POSITION_X;
import static com.smartfirehub.analytics.dto.DashboardGridLimits.MAX_POSITION_Y;
import static com.smartfirehub.analytics.dto.DashboardGridLimits.MAX_SIZE;
import static com.smartfirehub.analytics.dto.DashboardGridLimits.MIN_POSITION;
import static com.smartfirehub.analytics.dto.DashboardGridLimits.MIN_SIZE;

import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;

/**
 * 위젯 단건 수정 요청(부분 수정 — null 인 필드는 바꾸지 않는다).
 *
 * <p>WD-193: 배치 일괄 저장과 같은 범위 규칙(DashboardGridLimits)을 쓴다. 좌표에는 원래 제약이 없어 음수·그리드 밖 좌표가 저장될 수 있었다.
 *
 * <p>WD-2001: {@code expected} 는 편집을 시작할 때의 배치(기준)다. 보내면 그 뒤 다른 곳에서 바뀐 위젯을 덮지 않고 409 로 거절한다. 없으면
 * 그대로 저장한다(AI 도구·덮어쓰기).
 */
public record UpdateWidgetRequest(
    @Min(value = MIN_POSITION, message = "열 위치(positionX)는 {value} 이상이어야 합니다.")
        @Max(value = MAX_POSITION_X, message = "열 위치(positionX)는 {value} 이하여야 합니다.")
        Integer positionX,
    @Min(value = MIN_POSITION, message = "행 위치(positionY)는 {value} 이상이어야 합니다.")
        @Max(value = MAX_POSITION_Y, message = "행 위치(positionY)는 {value} 이하여야 합니다.")
        Integer positionY,
    @Min(value = MIN_SIZE, message = "너비(width)는 {value} 이상이어야 합니다.")
        @Max(value = MAX_SIZE, message = "너비(width)는 {value} 이하여야 합니다.")
        Integer width,
    @Min(value = MIN_SIZE, message = "높이(height)는 {value} 이상이어야 합니다.")
        @Max(value = MAX_SIZE, message = "높이(height)는 {value} 이하여야 합니다.")
        Integer height,
    @Valid ExpectedLayout expected) {

  /** 기준 배치 없이 저장하는 요청(WD-2001). */
  public UpdateWidgetRequest(Integer positionX, Integer positionY, Integer width, Integer height) {
    this(positionX, positionY, width, height, null);
  }

  /** 기준 배치(WD-2001). 비교에만 쓰므로 범위 제약은 걸지 않는다 — 예전에 저장된 범위 밖 값도 기준이 될 수 있다. */
  public record ExpectedLayout(
      @NotNull(message = "기준 열 위치(expected.positionX)는 필수입니다.") Integer positionX,
      @NotNull(message = "기준 행 위치(expected.positionY)는 필수입니다.") Integer positionY,
      @NotNull(message = "기준 너비(expected.width)는 필수입니다.") Integer width,
      @NotNull(message = "기준 높이(expected.height)는 필수입니다.") Integer height) {}
}
