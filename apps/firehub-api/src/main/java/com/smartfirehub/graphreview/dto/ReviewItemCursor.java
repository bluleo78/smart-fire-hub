package com.smartfirehub.graphreview.dto;

import java.time.LocalDateTime;

/**
 * 검수 목록의 키셋 커서(WD-1721) — 앞 페이지 마지막 행의 (createdAt, id). 정렬 {@code created_at, id} 에서 이 값보다 뒤인 행만
 * 읽는다. offset 과 달리 앞 항목이 처리돼 목록에서 빠져도 다음 페이지의 시작이 밀리지 않는다.
 */
public record ReviewItemCursor(LocalDateTime createdAt, long id) {}
