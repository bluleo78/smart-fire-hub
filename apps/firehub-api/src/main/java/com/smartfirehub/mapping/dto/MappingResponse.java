package com.smartfirehub.mapping.dto;

import java.time.LocalDateTime;

// GET/PUT/activate 응답 — 매핑 문서 + 바인딩 온톨로지 id + 상태 + 버전.
// WD-1887: updatedAt(UTC)은 편집 충돌의 버전이다 — 클라이언트가 그대로(마이크로초까지) 저장 본문의 expectedUpdatedAt 에 돌려보낸다.
public record MappingResponse(
    long datasetId, long ontologyId, MappingSpec spec, String status, LocalDateTime updatedAt) {}
