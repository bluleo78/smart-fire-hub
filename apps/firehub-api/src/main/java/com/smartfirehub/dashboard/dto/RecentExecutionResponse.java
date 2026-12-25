package com.smartfirehub.dashboard.dto;

import java.time.LocalDateTime;

/** 홈 「최근 실행」 한 건. id 는 실행 id, pipelineId 는 행 링크 주소에 함께 쓴다 — 이름은 겹칠 수 있다(WD-1958). */
public record RecentExecutionResponse(
    Long id, Long pipelineId, String pipelineName, String status, LocalDateTime createdAt) {}
