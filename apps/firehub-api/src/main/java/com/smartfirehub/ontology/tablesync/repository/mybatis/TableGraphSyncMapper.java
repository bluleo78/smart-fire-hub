package com.smartfirehub.ontology.tablesync.repository.mybatis;

import com.smartfirehub.global.platformdb.mybatis.PlatformMapper;
import com.smartfirehub.securitylevel.repository.mybatis.MyBatisDatasetVisibility.VisibilityParams;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.session.RowBounds;

/**
 * table_graph_sync MyBatis 매퍼(WD-1833). SQL 은 {@code mybatis/ontology/TableGraphSyncMapper.xml}. 문장
 * 1:1 바인딩만 한다.
 */
@PlatformMapper
public interface TableGraphSyncMapper {

  /** 등록·다시 시도가 잠그고 읽는 값. */
  record LockedRow(long id, String status, String lastError, Instant firstRequestedAt) {}

  /** 상태 조회의 원시 행 — 상태 파생은 구현이 한다. */
  record ViewRow(
      long datasetId,
      String datasetName,
      String status,
      Instant lastSyncedAt,
      String lastError,
      Long rowCount,
      long progressRows,
      int attemptCount,
      Instant nextAttemptAt) {}

  /** 집은 행. */
  record ClaimedRow(long id, long datasetId, String claimToken, int attemptCount, Long rowCount) {}

  int countActiveMapping(@Param("datasetId") long datasetId);

  List<Long> selectActiveDatasetIds();

  LockedRow lockRow(@Param("datasetId") long datasetId);

  Long lockDataset(@Param("datasetId") long datasetId);

  int insertIfAbsent(
      @Param("datasetId") long datasetId,
      @Param("generation") long generation,
      @Param("changedBy") Long changedBy,
      @Param("now") OffsetDateTime now,
      @Param("nextAttemptAt") OffsetDateTime nextAttemptAt);

  /** 세대만 올리고 row_count 를 비운다(모든 등록 공통). */
  int bumpOnRequest(
      @Param("datasetId") long datasetId,
      @Param("changedBy") Long changedBy,
      @Param("now") OffsetDateTime now);

  int reopenDone(
      @Param("datasetId") long datasetId,
      @Param("now") OffsetDateTime now,
      @Param("nextAttemptAt") OffsetDateTime nextAttemptAt);

  int postpone(
      @Param("datasetId") long datasetId, @Param("nextAttemptAt") OffsetDateTime nextAttemptAt);

  /** 행 제한은 PG 는 LIMIT, Tibero 는 {@code rowBounds} 다(XML 주석 참조). */
  List<Long> selectDueIdsForUpdate(
      @Param("now") OffsetDateTime now,
      @Param("maxRowCount") Long maxRowCount,
      RowBounds rowBounds);

  int markClaimed(
      @Param("id") long id, @Param("token") String token, @Param("now") OffsetDateTime now);

  ClaimedRow selectClaimed(@Param("id") long id);

  int countClaimable(
      @Param("datasetId") long datasetId, @Param("staleBefore") OffsetDateTime staleBefore);

  int heartbeat(
      @Param("datasetId") long datasetId,
      @Param("token") String token,
      @Param("now") OffsetDateTime now,
      @Param("progressRows") long progressRows);

  int saveRowCount(
      @Param("datasetId") long datasetId,
      @Param("token") String token,
      @Param("rowCount") long rowCount);

  int release(
      @Param("datasetId") long datasetId,
      @Param("token") String token,
      @Param("now") OffsetDateTime now);

  /** {@code syncedAt} 이 null 이면 last_synced_at 을 바꾸지 않는다. */
  int completeSameGeneration(
      @Param("datasetId") long datasetId,
      @Param("token") String token,
      @Param("now") OffsetDateTime now,
      @Param("syncedAt") OffsetDateTime syncedAt);

  /** {@code syncedAt} 이 null 이면 last_synced_at 을 바꾸지 않는다. */
  int completeChangedGeneration(
      @Param("datasetId") long datasetId,
      @Param("token") String token,
      @Param("now") OffsetDateTime now,
      @Param("syncedAt") OffsetDateTime syncedAt,
      @Param("nextAttemptAt") OffsetDateTime nextAttemptAt);

  int requeue(
      @Param("datasetId") long datasetId,
      @Param("token") String token,
      @Param("now") OffsetDateTime now,
      @Param("nextAttemptAt") OffsetDateTime nextAttemptAt);

  int fail(
      @Param("datasetId") long datasetId,
      @Param("token") String token,
      @Param("now") OffsetDateTime now,
      @Param("nextAttemptAt") OffsetDateTime nextAttemptAt,
      @Param("error") String error);

  List<Long> selectStaleIdsForUpdate(@Param("staleBefore") OffsetDateTime staleBefore);

  int reclaim(@Param("ids") List<Long> ids, @Param("now") OffsetDateTime now);

  int retry(@Param("datasetId") long datasetId, @Param("now") OffsetDateTime now);

  /** 도는 중의 다시 시도 — 시도 횟수만 0 으로 되돌린다. */
  int resetAttempts(@Param("datasetId") long datasetId, @Param("now") OffsetDateTime now);

  List<ViewRow> selectByOntology(
      @Param("ontologyId") long ontologyId, @Param("vis") VisibilityParams vis);

  ViewRow selectByDataset(@Param("datasetId") long datasetId);
}
