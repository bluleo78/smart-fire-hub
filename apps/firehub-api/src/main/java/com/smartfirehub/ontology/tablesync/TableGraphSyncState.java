package com.smartfirehub.ontology.tablesync;

/** 화면에 보이는 표 그래프 반영 상태(WD-1833) — 저장하지 않고 작업 행의 status·last_error 에서 파생한다. */
public enum TableGraphSyncState {
  SYNCING,
  FAILED,
  SYNCED;

  /**
   * RUNNING 은 반영 중, PENDING 은 오류가 있으면 실패·없으면 반영 중, DONE 은 반영 끝이다.
   *
   * @param status 작업 행 status(PENDING·RUNNING·DONE)
   * @param lastError 마지막 실패 내용(null 이면 없음)
   */
  public static TableGraphSyncState derive(String status, String lastError) {
    if ("DONE".equals(status)) return SYNCED;
    if ("PENDING".equals(status) && lastError != null) return FAILED;
    return SYNCING;
  }
}
