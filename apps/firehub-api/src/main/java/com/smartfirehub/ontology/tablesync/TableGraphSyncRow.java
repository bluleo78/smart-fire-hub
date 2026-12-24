package com.smartfirehub.ontology.tablesync;

import java.time.Instant;

/**
 * 상태 조회 API 가 내보내는 데이터셋 한 건의 반영 상태(WD-1833). {@code canRetry} 는 컨트롤러가 권한을 보고 덧붙인다. {@code rowCount}
 * 는 세기가 시간 제한을 넘은 표라면 반영에 성공하기 전까지 「이보다 많음」의 하한값이다(큰 표 기준 + 1).
 */
public record TableGraphSyncRow(
    long datasetId,
    String datasetName,
    TableGraphSyncState state,
    Instant lastSyncedAt,
    String lastError,
    Long rowCount,
    long progressRows,
    int attemptCount,
    Instant nextAttemptAt) {}
