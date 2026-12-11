package com.smartfirehub.dataset.dto;

import java.time.LocalDateTime;

/**
 * 쿼리 이력 한 행.
 *
 * @param sqlHidden 보는 사람이 그 SQL 을 실행할 수 없어(참조 데이터셋 열람 불가) sql·error 를 가렸으면 true (WD-1409)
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

  /** SQL 텍스트와 오류 메시지를 가린 사본(WD-1409). 오류 메시지에도 테이블·컬럼 이름이 실릴 수 있어 함께 지우고, 시각·소요 시간 같은 메타는 둔다. */
  public QueryHistoryResponse hidden() {
    return new QueryHistoryResponse(
        id, null, queryType, affectedRows, executionTimeMs, success, null, executedAt, true);
  }
}
