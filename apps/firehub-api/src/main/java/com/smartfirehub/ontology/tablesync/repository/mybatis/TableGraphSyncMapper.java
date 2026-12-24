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

  /** 데이터셋이 있고 활성 매핑이 있으면 1(잠금 없음). */
  int countActiveMapping(@Param("datasetId") long datasetId);

  /** 현재 테넌트의 활성 매핑 데이터셋 id(오름차순). */
  List<Long> selectActiveDatasetIds();

  /** 작업 행이 있는지(잠금 없음) — 등록이 데이터셋 행을 잠가야 하는지 가른다. */
  int countRow(@Param("datasetId") long datasetId);

  /** 매핑 행을 공유 잠금(Tibero 는 FOR UPDATE)하고 상태를 돌려준다. 매핑이 없으면 null. */
  String lockMappingStatus(@Param("datasetId") long datasetId);

  /** 작업 행을 FOR UPDATE 로 잡는다. 없으면 null. */
  LockedRow lockRow(@Param("datasetId") long datasetId);

  /** 데이터셋 행 잠금(PG KEY SHARE, Tibero FOR UPDATE). 없으면 null. */
  Long lockDataset(@Param("datasetId") long datasetId);

  /** 행이 없을 때만 넣는다(PG). Tibero 는 중복 키 예외를 구현이 받는다. */
  int insertIfAbsent(
      @Param("datasetId") long datasetId,
      @Param("generation") long generation,
      @Param("changedBy") Long changedBy,
      @Param("now") OffsetDateTime now,
      @Param("nextAttemptAt") OffsetDateTime nextAttemptAt);

  /**
   * 등록의 갱신 한 문장 — 세대를 올리고 row_count 를 비운다. {@code reopen} 이면 DONE 을 대기로 되돌리고, {@code nextAttemptAt}
   * 이 있으면 다음 시도 시각도 바꾼다.
   */
  int bumpOnRequest(
      @Param("datasetId") long datasetId,
      @Param("changedBy") Long changedBy,
      @Param("now") OffsetDateTime now,
      @Param("reopen") boolean reopen,
      @Param("nextAttemptAt") OffsetDateTime nextAttemptAt);

  /** 행 제한은 PG 는 LIMIT, Tibero 는 {@code rowBounds} 다(XML 주석 참조). */
  List<Long> selectDueIdsForUpdate(
      @Param("now") OffsetDateTime now,
      @Param("maxRowCount") Long maxRowCount,
      RowBounds rowBounds);

  /** 잠근 행을 RUNNING 으로 바꾸고 token·지금 세대를 적는다. */
  int markClaimed(
      @Param("id") long id, @Param("token") String token, @Param("now") OffsetDateTime now);

  /** 집은 행을 다시 읽는다. */
  ClaimedRow selectClaimed(@Param("id") long id);

  /** 지금 집을 수 있는 상태면 1. */
  int countClaimable(
      @Param("datasetId") long datasetId, @Param("staleBefore") OffsetDateTime staleBefore);

  /** token 이 맞는 RUNNING 행의 심장박동·진행 행 수를 적고 바뀐 행 수를 돌려준다. */
  int heartbeat(
      @Param("datasetId") long datasetId,
      @Param("token") String token,
      @Param("now") OffsetDateTime now,
      @Param("progressRows") long progressRows);

  /** token 이 맞는 RUNNING 행에 표의 행 수를 적고 바뀐 행 수를 돌려준다. */
  int saveRowCount(
      @Param("datasetId") long datasetId,
      @Param("token") String token,
      @Param("rowCount") long rowCount);

  /** {@link #saveRowCount} 에 「집은 뒤 새 등록이 없을 때만」 조건을 더한 판. */
  int saveRowCountIfUnchanged(
      @Param("datasetId") long datasetId,
      @Param("token") String token,
      @Param("rowCount") long rowCount);

  /** 시도 횟수를 둔 채 즉시 PENDING 으로 내려놓는다. */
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

  /** 미완 — 오류를 지우고 PENDING 으로 돌린다. */
  int requeue(
      @Param("datasetId") long datasetId,
      @Param("token") String token,
      @Param("now") OffsetDateTime now,
      @Param("nextAttemptAt") OffsetDateTime nextAttemptAt);

  /** 실패 — PENDING·시도+1·오류 기록. */
  int fail(
      @Param("datasetId") long datasetId,
      @Param("token") String token,
      @Param("now") OffsetDateTime now,
      @Param("nextAttemptAt") OffsetDateTime nextAttemptAt,
      @Param("error") String error);

  /** 심장박동이 끊긴 RUNNING 행을 잠근다(SKIP LOCKED). */
  List<Long> selectStaleIdsForUpdate(@Param("staleBefore") OffsetDateTime staleBefore);

  /** 끊긴 행들을 PENDING 으로 되돌린다. */
  int reclaim(@Param("ids") List<Long> ids, @Param("now") OffsetDateTime now);

  /** 사용자의 다시 시도 — PENDING·즉시·시도 0. */
  int retry(@Param("datasetId") long datasetId, @Param("now") OffsetDateTime now);

  /** 도는 중의 다시 시도 — 시도 횟수만 0 으로 되돌린다. */
  int resetAttempts(@Param("datasetId") long datasetId, @Param("now") OffsetDateTime now);

  /** 온톨로지의 활성 매핑 데이터셋 중 볼 수 있는 것의 상태. */
  List<ViewRow> selectByOntology(
      @Param("ontologyId") long ontologyId, @Param("vis") VisibilityParams vis);

  /** 데이터셋의 작업 행. */
  ViewRow selectByDataset(@Param("datasetId") long datasetId);
}
