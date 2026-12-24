package com.smartfirehub.ontology.tablesync.dto;

import com.smartfirehub.ontology.tablesync.TableGraphSyncRow;
import com.smartfirehub.ontology.tablesync.TableGraphSyncState;
import java.time.Instant;

/**
 * 데이터셋 한 건의 그래프 반영 상태 응답(WD-1833). {@code canRetry} 는 요청자가 dataset:write 를 가졌는지다. {@code rowCount}
 * 는 세기가 시간 제한을 넘은 표라면 반영에 성공하기 전까지 「이보다 많음」의 하한값이다(큰 표 기준 + 1).
 */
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
