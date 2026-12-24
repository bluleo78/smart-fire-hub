package com.smartfirehub.ontology.tablesync.dto;

import jakarta.validation.constraints.NotNull;

/**
 * 채팅 투영의 끝내기(WD-1833).
 *
 * @param outcome SUCCESS(끝) · RETRY(도는 중 표·매핑이 바뀌어 미완) · FAILED
 * @param error FAILED 일 때 사용자에게 보여 줄 한국어 문구(없으면 기본 문구)
 */
public record GraphSyncFinishRequest(@NotNull Outcome outcome, String error) {

  public enum Outcome {
    SUCCESS,
    RETRY,
    FAILED
  }
}
