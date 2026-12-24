package com.smartfirehub.graphreview.dto;

/**
 * 정규화 실패 속성 검수 등록 요청(ai-agent → api). entityKey는 canonical 재매핑 후 최종 Neo4j key. entityName 은 검수자가 어느
 * 엔티티인지 알아보도록 payload 에 함께 저장하는 표시용 이름(선택 — 구버전 ai-agent 는 보내지 않는다). unit 은 검수자가 입력할 정정값의 기준 단위(예:
 * 만원)다(선택 — 구버전 ai-agent 는 보내지 않는다). 숫자 속성에만 싣는 판단은 보내는 쪽과 보이는 쪽이 한다. propertyId 는 승인 때 속성의 지금 이름을
 * 찾는 열쇠다(선택 — WD-1920).
 */
public record PendingPropertyRequest(
    Long datasetId,
    Long chunkId,
    String entityKey,
    String entityType,
    String propertyName,
    String dataType,
    String rawText,
    String entityName,
    String unit,
    Long propertyId) {}
