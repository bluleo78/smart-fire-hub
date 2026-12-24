package com.smartfirehub.graphreview.dto;

import java.util.List;
import java.util.Map;
import tools.jackson.databind.JsonNode;

/** 저신뢰 엔티티 검수 등록 요청(ai-agent → api). properties는 정규화된 속성 객체(그대로 저장·재전달). */
public record PendingEntityRequest(
    Long datasetId,
    String entityType,
    String name,
    JsonNode properties,
    List<Long> sourceChunkIds,
    Double confidence,
    String reason,
    List<EntityRelationRef> relations,
    // 타입 id — 승인 때 타입의 지금 이름을 찾는 열쇠(없으면 옛 클라이언트). 이름이 바뀌어도 적재가 따라가게 한다.
    Long entityTypeId,
    // 속성 이름(properties 의 키) → 속성 id — 승인 때 속성의 지금 이름을 찾는 열쇠(없으면 옛 클라이언트, WD-1922).
    Map<String, Long> propertyIds) {}
