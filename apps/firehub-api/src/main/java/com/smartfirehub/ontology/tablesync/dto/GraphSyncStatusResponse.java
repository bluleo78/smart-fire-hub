package com.smartfirehub.ontology.tablesync.dto;

import com.smartfirehub.ontology.tablesync.TableGraphSyncRow;
import com.smartfirehub.ontology.tablesync.TableGraphSyncState;
import java.time.Instant;

/** 데이터셋 한 건의 그래프 반영 상태 응답(WD-1833). {@code canRetry} 는 요청자가 dataset:write 를 가졌는지다. */
public record GraphSyncStatusResponse(
    long datasetId,
    String datasetName,
    TableGraphSyncState state,
    Instant lastSyncedAt,
    String lastError,
    Long rowCount,
    long progressRows,
    int attemptCount,
    Instant nextAttemptAt,
    boolean canRetry) {

  public static GraphSyncStatusResponse of(TableGraphSyncRow row, boolean canRetry) {
    return new GraphSyncStatusResponse(
        row.datasetId(),
        row.datasetName(),
        row.state(),
        row.lastSyncedAt(),
        row.lastError(),
        row.rowCount(),
        row.progressRows(),
        row.attemptCount(),
        row.nextAttemptAt(),
        canRetry);
  }
}
