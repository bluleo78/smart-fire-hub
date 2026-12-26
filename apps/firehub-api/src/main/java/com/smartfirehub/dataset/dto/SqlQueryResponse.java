package com.smartfirehub.dataset.dto;

import java.util.List;
import java.util.Map;
import tools.jackson.databind.annotation.JsonSerialize;

public record SqlQueryResponse(
    String queryType,
    List<String> columns,
    /**
     * SELECT 결과 행 — JS double 로 깎이는 소수·큰 정수(배열 원소 포함)는 JSON 문자열로 나간다(WD-104,
     * DatasetRowValuesSerializer). 웹 SQL 탭은 셀을 String(value) 로 그리고, ai-agent 는 JSON 을 그대로 LLM 에
     * 넘긴다.
     */
    @JsonSerialize(contentUsing = DatasetRowValuesSerializer.class) List<Map<String, Object>> rows,
    int affectedRows,
    long executionTimeMs,
    /**
     * 서버 행 상한에서 결과가 잘렸는지(WD-2039) — 상한을 넘는 행이 있었을 때만 true. 정확히 상한 행이거나 DML·오류 응답이면 false 다. PG 는
     * 사용자가 쓴 최상위 LIMIT/FETCH FIRST 를 그대로 따르므로 false 지만, Tibero·MySQL 은 상한보다 큰 LIMIT 도 상한에서 자르므로 true 가 될 수
     * 있다.
     */
    boolean truncated,
    String error) {}
