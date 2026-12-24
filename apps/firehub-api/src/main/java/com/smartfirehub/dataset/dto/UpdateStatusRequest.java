package com.smartfirehub.dataset.dto;

import jakarta.validation.constraints.Size;

/**
 * 데이터셋 상태(인증·사용 중단) 변경 요청.
 *
 * <p>WD-381: 상태 노트는 데이터셋 상세 머리(제목 아래)에 보이는 짧은 사유라 길이 상한을 둔다. 예전에는 제한이 없어 10만 자 노트가 그대로 저장돼 머리가 수만
 * px 로 늘어나고 탭·본문이 그 아래로 밀렸다.
 *
 * @param expected WD-1914: 화면이 편집을 시작할 때 본 상태·노트. 지금 저장된 값과 다르면 409 EDIT_CONFLICT 로 거부한다. null 이면
 *     비교하지 않는다(옛 웹 번들 등 기준을 보내지 않는 호출부).
 */
public record UpdateStatusRequest(
    String status,
    @Size(max = UpdateStatusRequest.NOTE_MAX_LENGTH, message = "상태 노트는 {max}자 이하여야 합니다.")
        String note,
    Expected expected) {

  /** 상태 노트 최대 길이 — 웹 입력 칸(STATUS_NOTE_MAX_LENGTH)과 같은 값. */
  public static final int NOTE_MAX_LENGTH = 500;

  /** 기준 없이 만드는 호출부용 — 비교하지 않는다(WD-1914). */
  public UpdateStatusRequest(String status, String note) {
    this(status, note, null);
  }

  /**
   * 편집 기준 값(WD-1914). 길이 검증을 걸지 않는다 — 상한이 생기기 전에 저장된 긴 노트도 기준으로 비교할 수 있어야 한다.
   *
   * @param status 화면이 본 상태. null 은 NONE 으로 본다.
   * @param note 화면이 본 노트. null 과 빈 문자열은 같게 본다.
   */
  public record Expected(String status, String note) {}
}
