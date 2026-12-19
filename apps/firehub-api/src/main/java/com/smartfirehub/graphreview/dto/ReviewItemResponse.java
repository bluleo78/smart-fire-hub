package com.smartfirehub.graphreview.dto;

import tools.jackson.databind.JsonNode;

/**
 * graph_review_item API 응답 — payload는 타입별 상세를 담은 JSON 객체(web이 item_type으로 분기 렌더). datasetName 은 출처
 * 데이터셋 이름(검수자가 id 대신 이름으로 알아보도록 — 출처가 없으면 null).
 */
public record ReviewItemResponse(
    Long id,
    String itemType,
    String status,
    Long datasetId,
    String datasetName,
    String signalType,
    Double signalScore,
    String reason,
    JsonNode payload,
    Long decidedBy,
    String decidedAt,
    String createdAt) {}
