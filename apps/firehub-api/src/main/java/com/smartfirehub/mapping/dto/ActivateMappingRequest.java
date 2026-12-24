package com.smartfirehub.mapping.dto;

import java.time.LocalDateTime;

/**
 * POST 매핑 활성화 본문(선택) — 화면이 보고 있던 매핑의 버전(WD-1887).
 *
 * <p>왜 기준을 받나: 활성화는 저장된 매핑을 그대로 그래프에 반영한다. 읽은 뒤 다른 곳에서 바뀌었으면 사용자가 보지 못한 매핑이 반영된다. {@code
 * expectedUpdatedAt} 은 읽은 응답의 updatedAt 이고, 본문이나 값이 없으면 비교하지 않는다(AI 도구 등).
 */
public record ActivateMappingRequest(LocalDateTime expectedUpdatedAt) {}
