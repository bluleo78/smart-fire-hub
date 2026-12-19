package com.smartfirehub.graphreview.dto;

import java.time.LocalDateTime;

/**
 * graph_review_item 1행 — repository/service 내부 전달용(payload는 JSON 문자열, 서비스가 파싱). datasetName 은 조회 시
 * dataset 테이블에서 함께 읽는 출처 데이터셋 이름(dataset_id 가 null 이거나 데이터셋이 없으면 null).
 */
public record ReviewItemRecord(
    Long id,
    String itemType,
    String status,
    Long datasetId,
    String signalType,
    Double signalScore,
    String reason,
    String payloadJson,
    Long decidedBy,
    LocalDateTime decidedAt,
    LocalDateTime createdAt,
    String datasetName) {}
