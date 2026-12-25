package com.smartfirehub.dashboard.dto;

import java.time.LocalDateTime;

/** 홈 「최근 임포트」 한 건. id 는 감사 로그 id 이고, 행 링크가 갈 데이터셋은 datasetId 다(WD-1958). */
public record RecentImportResponse(
    Long id,
    Long datasetId,
    String datasetName,
    String fileName,
    String status,
    LocalDateTime createdAt) {}
