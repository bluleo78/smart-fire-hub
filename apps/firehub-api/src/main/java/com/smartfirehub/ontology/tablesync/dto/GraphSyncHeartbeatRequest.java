package com.smartfirehub.ontology.tablesync.dto;

import jakarta.validation.constraints.PositiveOrZero;

/** 채팅 투영의 심장박동(WD-1833) — 지금까지 처리한 행 수. */
public record GraphSyncHeartbeatRequest(@PositiveOrZero long rowsDone) {}
