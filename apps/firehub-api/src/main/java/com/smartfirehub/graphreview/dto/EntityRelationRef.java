package com.smartfirehub.graphreview.dto;

/**
 * 저신뢰 엔티티가 끌린 보류 관계 참조 — 승인 시 add-entity로 함께 적재된다. relationId 는 승인 때 관계의 지금 이름을 찾는 열쇠다(없으면 옛
 * 클라이언트·옛 항목, WD-1922).
 */
public record EntityRelationRef(
    String relType, String direction, String otherKey, Long relationId) {}
