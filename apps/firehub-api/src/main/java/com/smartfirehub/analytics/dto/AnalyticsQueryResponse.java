package com.smartfirehub.analytics.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.smartfirehub.global.util.JsSafeNumbers;
import java.util.List;
import java.util.Map;

/**
 * 분석 쿼리 결과.
 *
 * @param totalRows 응답에 실은 행 수(SELECT). 전체 결과 수(COUNT)가 아니다 — 행 상한을 넘었는지는 {@code truncated} 로 안다.
 * @param truncated 서버가 붙인 행 상한(maxRows)에 결과가 잘렸는지. 실행기가 상한+1 행을 읽어 판정하므로 정확히 상한만큼인 결과는 false 다.
 *     사용자가 최상위 LIMIT/FETCH FIRST 를 직접 쓴 결과는 서버가 자르지 않으므로(#749) 크기와 무관하게 false 다(WD-454).
 * @param exportAllowed 조회자 기준 내보내기 가능(EXPORT 정책 AND data:export). 애드혹·저장 쿼리 실행 응답에만 싣는다 — 대시보드 공유
 *     캐시에 들어가는 결과는 null(조회자별 값은 ChartDataResponse.exportAllowed, 설계 결정 5).
 * @param runId 애드혹 실행 기록 id(쿼리 결과 내보내기용, V136 analytics_query_run). 그 외 null.
 * @param exactValues 결과 표 전용 원문(WD-105) — 행 인덱스 → {컬럼명: 원문 텍스트}. {@code rows} 의 NUMERIC·BIGINT 는
 *     차트·대시보드가 {@code typeof number} 로 쓰므로 JSON 숫자로 두는데, 그중 브라우저 double 로 깎이는 칸만 원문을 여기 함께 싣는다(판정은
 *     {@link JsSafeNumbers}). 값을 그대로 보여 주는 웹 응답(애드혹·저장 쿼리 실행, 차트 단건 데이터 — 그림 차트도 값 표가 있다)에만 채우고,
 *     대시보드 일괄 응답은 null. AI 대행 응답에는 싣지 않고 깎이는 칸을 {@code rows} 안에서 글자로 준다(WD-1972). 비었으면 JSON 에서
 *     빠진다(응답 크기 유지).
 */
public record AnalyticsQueryResponse(
    String queryType,
    List<String> columns,
    List<Map<String, Object>> rows,
    int affectedRows,
    long executionTimeMs,
    int totalRows,
    boolean truncated,
    String error,
    Boolean exportAllowed,
    String runId,
    @JsonInclude(JsonInclude.Include.NON_EMPTY) Map<Integer, Map<String, String>> exactValues) {

  /** 기존 호출부 호환 — 내보내기 정보·원문 없음. */
  public AnalyticsQueryResponse(
      String queryType,
      List<String> columns,
      List<Map<String, Object>> rows,
      int affectedRows,
      long executionTimeMs,
      int totalRows,
      boolean truncated,
      String error) {
    this(
        queryType,
        columns,
        rows,
        affectedRows,
        executionTimeMs,
        totalRows,
        truncated,
        error,
        null,
        null,
        null);
  }

  /** 내보내기 정보를 채운 사본 — 결과 본문·원문은 그대로 두고 플래그·실행 기록 id 만 바꾼다. */
  public AnalyticsQueryResponse withExportInfo(Boolean exportAllowed, String runId) {
    return new AnalyticsQueryResponse(
        queryType,
        columns,
        rows,
        affectedRows,
        executionTimeMs,
        totalRows,
        truncated,
        error,
        exportAllowed,
        runId,
        exactValues);
  }

  /**
   * 결과 표 원문을 채운 사본(WD-105) — rows 는 그대로(숫자 유지) 두고, 브라우저 double 로 깎이는 칸만 원문을 {@code exactValues} 에
   * 담는다. 웹이 값을 표로 보이는 응답(애드혹·저장 쿼리 실행, 차트 단건 데이터)에서만 부른다.
   */
  public AnalyticsQueryResponse withExactValues() {
    return new AnalyticsQueryResponse(
        queryType,
        columns,
        rows,
        affectedRows,
        executionTimeMs,
        totalRows,
        truncated,
        error,
        exportAllowed,
        runId,
        JsSafeNumbers.exactValues(rows));
  }

  /**
   * AI 대행 응답용 사본(WD-1972) — AI 는 JSON 숫자를 읽는 순간 값이 깎이므로, 깎이는 칸만 rows 안에서 원문 글자로 바꾼다. 원문 맵은 싣지 않고 원본
   * rows 는 건드리지 않는다.
   */
  public AnalyticsQueryResponse withLossyAsText() {
    return new AnalyticsQueryResponse(
        queryType,
        columns,
        JsSafeNumbers.withLossyAsText(rows),
        affectedRows,
        executionTimeMs,
        totalRows,
        truncated,
        error,
        exportAllowed,
        runId,
        null);
  }
}
