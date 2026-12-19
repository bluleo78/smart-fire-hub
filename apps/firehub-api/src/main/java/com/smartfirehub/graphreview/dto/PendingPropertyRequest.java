package com.smartfirehub.graphreview.dto;

/**
 * 정규화 실패 속성 검수 등록 요청(ai-agent → api). entityKey는 canonical 재매핑 후 최종 Neo4j key. entityName 은 검수자가 어느
 * 엔티티인지 알아보도록 payload 에 함께 저장하는 표시용 이름(선택 — 구버전 ai-agent 는 보내지 않는다).
 */
public record PendingPropertyRequest(
    Long datasetId,
    Long chunkId,
    String entityKey,
    String entityType,
    String propertyName,
    String dataType,
    String rawText,
    String entityName) {}
