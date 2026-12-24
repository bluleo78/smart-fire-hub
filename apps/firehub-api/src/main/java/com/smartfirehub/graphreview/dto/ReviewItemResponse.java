package com.smartfirehub.graphreview.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import tools.jackson.databind.JsonNode;

/**
 * graph_review_item API 응답 — payload는 타입별 상세를 담은 JSON 객체(web이 item_type으로 분기 렌더). datasetName 은 출처
 * 데이터셋 이름(검수자가 id 대신 이름으로 알아보도록 — 출처가 없으면 null). mergedIntoName 은 엔티티 승인에서 새 노드가 아니라 같은 key 의 기존
 * 노드로 합쳐졌을 때 그 기존 노드의 이름이다(WD-1668) — 합쳐지지 않았거나 엔티티 승인이 아니면 null 이라 응답에서 키를 뺀다. blockedReason 은 목록
 * 판정(checkTargets)에서 승인할 수 없다고 나온 항목의 화면용 사유(WD-1695) — 처리 가능하거나 판정하지 않았으면 null 이라 키를 뺀다.
 * currentProperty 는 속성 항목이 가리키는 속성의 지금 이름·타입·단위(WD-1920) — 속성 항목이 아니거나 지금 정의를 찾지 못하면 null 이라 키를 빼고,
 * 그때는 payload 의 등록 때 값을 쓴다.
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
    String createdAt,
    @JsonInclude(JsonInclude.Include.NON_NULL) String mergedIntoName,
    @JsonInclude(JsonInclude.Include.NON_NULL) String blockedReason,
    @JsonInclude(JsonInclude.Include.NON_NULL) CurrentProperty currentProperty) {}
