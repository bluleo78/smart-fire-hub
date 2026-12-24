package com.smartfirehub.mapping.repository;

import java.time.Instant;

// MappingRepository 반환 형태 — spec은 raw JSON 문자열(서비스가 MappingSpec으로 역직렬화). updatedAt 은 편집 충돌의
// 버전(WD-1887).
public record StoredMapping(long ontologyId, String specJson, String status, Instant updatedAt) {}
