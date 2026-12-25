package com.smartfirehub.dashboard.dto;

import java.time.LocalDateTime;
import java.util.List;

/**
 * 활동 피드 응답.
 *
 * <p>listVersion 은 페이지로 자르기 전 필터·정렬이 끝난 전체 목록의 지문(16자 소문자 hex)이다. 화면이 페이지를 이어 붙이는 동안 목록이 바뀌었는지(앞쪽
 * 추가·삭제로 항목이 밀리거나 중복·누락이 생겼는지) 판정하는 데 쓴다(WD-1391).
 */
public record ActivityFeedResponse(
    List<ActivityItem> items, int totalCount, boolean hasMore, String listVersion) {

  public record ActivityItem(
      Long id,
      String eventType, // PIPELINE_COMPLETED, PIPELINE_FAILED, IMPORT_COMPLETED,
      // IMPORT_FAILED, DATASET_CREATED. DASHBOARD_CREATED 는 WD-464 에서 뺐다
      // (가시성 판정 없이 비공개 대시보드 생성이 모두에게 보이게 되므로)
      String title,
      String description,
      String severity, // INFO, CRITICAL — 실패 항목은 모두 CRITICAL(WD-1938)
      String entityType, // PIPELINE, DATASET
      Long entityId,
      LocalDateTime occurredAt,
      boolean isResolved // 실패 후 복구된 경우 true
      ) {}
}
