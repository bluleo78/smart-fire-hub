package com.smartfirehub.securitylevel.sql;

import com.smartfirehub.pipeline.service.executor.ExecutorClient;
import java.util.List;
import java.util.Map;

/**
 * 외부 저장소(Tibero·MySQL) 테넌트의 분석 SQL 실행 결과. {@code error != null} 이면 실패이며 나머지 값은 비어 있다.
 *
 * <p>{@link TiberoQueryService}·{@link MysqlQueryService} 가 같은 모양을 돌려주도록 한 곳에 둔다 — 호출자(분석 실행·데이터셋 조회·관문)가 저장소별
 * 결과 타입을 따로 알 필요가 없다.
 *
 * @param truncated 결과가 {@code maxRows} 행을 넘어 잘렸는지(상한+1 행으로 판정)
 * @param executionTimeMs 실행에 걸린 시간(검증 실패면 0)
 */
public record ExternalQueryOutcome(
    List<String> columns,
    List<Map<String, Object>> rows,
    boolean truncated,
    long executionTimeMs,
    String error) {

  /** 폴러가 쓰는 결과 모양({@code QueryExecuteResult})으로 바꾼다 — 성공 여부는 {@code error == null}, 변경 행 수는 0. */
  public ExecutorClient.QueryExecuteResult toQueryExecuteResult() {
    return new ExecutorClient.QueryExecuteResult(
        error == null, "SELECT", columns, rows, rows.size(), 0, executionTimeMs, truncated, error);
  }
}
