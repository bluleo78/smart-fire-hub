package com.smartfirehub.dataset.dto;

import java.time.LocalDateTime;

/**
 * 쿼리 이력 한 행.
 *
 * @param sqlHidden 보는 사람이 그 SQL 이 참조한 데이터를 열람할 수 없거나 판정할 수 없어 sql·error 와 실행 규모(affectedRows·
 *     executionTimeMs)를 가렸으면 true (WD-1409)
 */
public record QueryHistoryResponse(
    Long id,
    String sql,
    String queryType,
    int affectedRows,
    long executionTimeMs,
    boolean success,
    String error,
    LocalDateTime executedAt,
    boolean sqlHidden) {

  /**
   * SQL 텍스트·오류 메시지와 실행 규모를 가린 사본(WD-1409). 오류 메시지에도 테이블·컬럼 이름이 실릴 수 있어 함께 지우고, 처리 행 수·소요 시간도 0 으로
   * 지운다 — 가린 데이터셋에 쿼리가 몇 행을 건드렸는지 드러내지 않게(리뷰 후속). 0 으로 두는 까닭: 필드가 원시 타입이라 웹·매퍼 계약(숫자)을 바꾸지 않으려고 —
   * 웹은 sqlHidden 행에 규모를 그리지 않는다. 문장 종류(queryType)·성공 여부·시각은 목록 모양을 위해 둔다.
   */
  public QueryHistoryResponse hidden() {
    return new QueryHistoryResponse(id, null, queryType, 0, 0L, success, null, executedAt, true);
  }
}
