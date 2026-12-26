package com.smartfirehub.ontology.tablesync.repository.jooq;

import static com.smartfirehub.jooq.Tables.DATASET;
import static com.smartfirehub.jooq.Tables.TABLE_GRAPH_SYNC;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.name;
import static org.jooq.impl.DSL.table;

import com.smartfirehub.global.platformdb.ConditionalOnPostgresPlatformDb;
import com.smartfirehub.ontology.tablesync.TableGraphSyncJob;
import com.smartfirehub.ontology.tablesync.TableGraphSyncRow;
import com.smartfirehub.ontology.tablesync.TableGraphSyncState;
import com.smartfirehub.ontology.tablesync.repository.TableGraphSyncRepository;
import com.smartfirehub.securitylevel.access.DatasetVisibility;
import com.smartfirehub.securitylevel.repository.jooq.JooqDatasetVisibility;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record;
import org.jooq.SelectOnConditionStep;
import org.jooq.Table;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

/**
 * 표 그래프 반영 작업 저장소 jOOQ(PostgreSQL) 구현(WD-1833) — MyBatis 구현과 같은 의미다.
 *
 * <p><b>클래스 레벨 {@code @Transactional}</b> — 테넌트 GUC 는 트랜잭션이 열리는 순간에만 심긴다. 지우지 말 것. 호출자의 쓰기 트랜잭션이
 * 있으면 합류한다(등록이 쓰기와 함께 커밋된다).
 *
 * <p>시각은 DB {@code now()} 가 아니라 호출자의 JVM 시계다 — 집기 비교 기준과 같은 시계여야 한다.
 */
@Repository
@ConditionalOnPostgresPlatformDb
@Transactional
class JooqTableGraphSyncRepository implements TableGraphSyncRepository {

  private static final String PENDING = "PENDING";
  private static final String RUNNING = "RUNNING";
  private static final String DONE = "DONE";

  // 매핑 표는 codegen 에 기대지 않는 기존 매핑 저장소와 같은 방식으로 참조한다.
  private static final Table<?> MAPPING = table(name("dataset_mapping"));
  private static final Field<Long> M_DATASET_ID =
      field(name("dataset_mapping", "dataset_id"), Long.class);
  private static final Field<Long> M_ONTOLOGY_ID =
      field(name("dataset_mapping", "ontology_id"), Long.class);
  private static final Field<String> M_STATUS =
      field(name("dataset_mapping", "status"), String.class);

  private final DSLContext dsl;

  JooqTableGraphSyncRepository(DSLContext dsl) {
    this.dsl = dsl;
  }

  /** 등록·다시 시도가 잠그고 읽는 값. */
  private record Locked(String status, String lastError, Instant firstRequestedAt) {}

  @Override
  public boolean request(long datasetId, Long changedBy, Instant now) {
    // 잠금 순서: (작업 행이 없을 때만) 데이터셋 KEY SHARE → 매핑 공유 잠금 → 작업 행. 행이 있는데 데이터셋을 잡으면, 데이터셋을
    // FOR UPDATE 로 쥐고 매핑을 고치는 필드 변경·삭제와 매핑 잠금을 쥔 이름 변경이 서로 기다린다. 존재 확인은 잠그지 않는다.
    if (!rowExists(datasetId) && !lockDataset(datasetId)) return false;
    if (!lockActiveMapping(datasetId)) return false;
    Locked row = lockRow(datasetId);
    if (row == null) {
      // 세대 2: 세대 1 은 배포 시드 표지라, 편집으로 생긴 행이 시드 뒤로 밀리지 않게 한 번 올려 넣는다.
      if (insertIfAbsent(
          datasetId, 2, changedBy, now, TableGraphSyncRepository.debouncedNextAttempt(now, now))) {
        return true;
      }
      row = lockRow(datasetId); // 잠금을 기다리는 사이 다른 쓰기가 만들었다.
    }
    var step =
        dsl.update(TABLE_GRAPH_SYNC)
            .set(TABLE_GRAPH_SYNC.GENERATION, TABLE_GRAPH_SYNC.GENERATION.plus(1L))
            .setNull(TABLE_GRAPH_SYNC.ROW_COUNT)
            .set(
                TABLE_GRAPH_SYNC.LAST_CHANGED_BY,
                DSL.coalesce(DSL.val(changedBy, Long.class), TABLE_GRAPH_SYNC.LAST_CHANGED_BY))
            .set(TABLE_GRAPH_SYNC.UPDATED_AT, utc(now));
    // 도는 중이거나 실패로 물러나 있으면 세대만 올린다 — 편집할 때마다 즉시 재시도하지 않게.
    if (DONE.equals(row.status())) {
      step =
          step.set(TABLE_GRAPH_SYNC.STATUS, PENDING)
              .set(TABLE_GRAPH_SYNC.ATTEMPT_COUNT, 0)
              .set(TABLE_GRAPH_SYNC.FIRST_REQUESTED_AT, utc(now))
              .set(
                  TABLE_GRAPH_SYNC.NEXT_ATTEMPT_AT,
                  utc(TableGraphSyncRepository.debouncedNextAttempt(now, now)));
    } else if (PENDING.equals(row.status()) && row.lastError() == null) {
      step =
          step.set(
              TABLE_GRAPH_SYNC.NEXT_ATTEMPT_AT,
              utc(TableGraphSyncRepository.debouncedNextAttempt(now, row.firstRequestedAt())));
    }
    step.where(TABLE_GRAPH_SYNC.DATASET_ID.eq(datasetId)).execute();
    return true;
  }

  @Override
  public boolean lockAndCheckRunning(long datasetId) {
    Locked row = lockRow(datasetId);
    return row != null && RUNNING.equals(row.status());
  }

  private boolean rowExists(long datasetId) {
    return dsl.fetchExists(
        dsl.selectOne().from(TABLE_GRAPH_SYNC).where(TABLE_GRAPH_SYNC.DATASET_ID.eq(datasetId)));
  }

  /**
   * 매핑 행을 공유 잠금으로 읽어 활성인지 본다 — 활성화와 차례를 맞춘다. 상태를 WHERE 로 거르지 않는 것은, 거르면 활성화 중(옛 값 draft)인 행을 기다리지
   * 않고 지나치기 때문이다.
   */
  private boolean lockActiveMapping(long datasetId) {
    String status =
        dsl.select(M_STATUS)
            .from(MAPPING)
            .where(M_DATASET_ID.eq(datasetId))
            .forShare()
            .fetchOne(M_STATUS);
    return "active".equals(status);
  }

  private Locked lockRow(long datasetId) {
    return dsl.select(
            TABLE_GRAPH_SYNC.STATUS,
            TABLE_GRAPH_SYNC.LAST_ERROR,
            TABLE_GRAPH_SYNC.FIRST_REQUESTED_AT)
        .from(TABLE_GRAPH_SYNC)
        .where(TABLE_GRAPH_SYNC.DATASET_ID.eq(datasetId))
        .forUpdate()
        .fetchOne(r -> new Locked(r.value1(), r.value2(), r.value3().toInstant()));
  }

  private boolean lockDataset(long datasetId) {
    return dsl.select(DATASET.ID)
        .from(DATASET)
        .where(DATASET.ID.eq(datasetId))
        .forKeyShare()
        .fetchOptional()
        .isPresent();
  }

  /** 행이 없을 때만 넣는다. 동시에 넣은 쪽이 있으면 그 커밋을 기다린 뒤 false(트랜잭션은 깨지지 않는다). */
  private boolean insertIfAbsent(
      long datasetId, long generation, Long changedBy, Instant now, Instant nextAttemptAt) {
    return dsl.insertInto(TABLE_GRAPH_SYNC)
            .set(TABLE_GRAPH_SYNC.DATASET_ID, datasetId)
            .set(TABLE_GRAPH_SYNC.GENERATION, generation)
            .set(TABLE_GRAPH_SYNC.LAST_CHANGED_BY, changedBy)
            .set(TABLE_GRAPH_SYNC.FIRST_REQUESTED_AT, utc(now))
            .set(TABLE_GRAPH_SYNC.NEXT_ATTEMPT_AT, utc(nextAttemptAt))
            .set(TABLE_GRAPH_SYNC.UPDATED_AT, utc(now))
            .onConflictDoNothing()
            .execute()
        > 0;
  }

  @Override
  public Optional<TableGraphSyncJob> claimDue(Instant now, Long maxRowCount) {
    Condition due =
        TABLE_GRAPH_SYNC.STATUS.eq(PENDING).and(TABLE_GRAPH_SYNC.NEXT_ATTEMPT_AT.le(utc(now)));
    if (maxRowCount != null) {
      due =
          due.and(
              TABLE_GRAPH_SYNC.ROW_COUNT.isNull().or(TABLE_GRAPH_SYNC.ROW_COUNT.le(maxRowCount)));
    }
    // 배포 시드(반영한 적 없음·세대 1·오류 없음)는 맨 뒤 — 사용자의 편집이 배포 뒤 밀린 일에 가려지지 않게.
    Field<Integer> seedLast =
        DSL.when(
                TABLE_GRAPH_SYNC
                    .LAST_SYNCED_AT
                    .isNull()
                    .and(TABLE_GRAPH_SYNC.GENERATION.eq(DSL.inline(1L)))
                    .and(TABLE_GRAPH_SYNC.LAST_ERROR.isNull()),
                DSL.inline(1))
            .otherwise(DSL.inline(0));
    Long id =
        dsl.select(TABLE_GRAPH_SYNC.ID)
            .from(TABLE_GRAPH_SYNC)
            .where(due)
            .orderBy(seedLast, TABLE_GRAPH_SYNC.NEXT_ATTEMPT_AT, TABLE_GRAPH_SYNC.ID)
            .limit(1)
            .forUpdate()
            .skipLocked()
            .fetchOne(TABLE_GRAPH_SYNC.ID);
    return id == null
        ? Optional.empty()
        : Optional.of(markClaimed(TABLE_GRAPH_SYNC.ID.eq(id), now));
  }

  @Override
  public Optional<TableGraphSyncJob> claimDataset(
      long datasetId, Instant now, Instant staleBefore) {
    if (lockRow(datasetId) == null) {
      if (!lockDataset(datasetId)) return Optional.empty();
      insertIfAbsent(datasetId, 1, null, now, now);
      lockRow(datasetId);
    }
    Condition claimable =
        TABLE_GRAPH_SYNC
            .DATASET_ID
            .eq(datasetId)
            .and(
                TABLE_GRAPH_SYNC
                    .STATUS
                    .ne(RUNNING)
                    .or(TABLE_GRAPH_SYNC.HEARTBEAT_AT.lt(utc(staleBefore))));
    if (!dsl.fetchExists(dsl.selectOne().from(TABLE_GRAPH_SYNC).where(claimable))) {
      return Optional.empty();
    }
    return Optional.of(markClaimed(claimable, now));
  }

  /** 잠근 행 하나를 RUNNING 으로 바꾸고 새 token 과 지금 세대를 적는다. */
  private TableGraphSyncJob markClaimed(Condition row, Instant now) {
    Record r =
        dsl.update(TABLE_GRAPH_SYNC)
            .set(TABLE_GRAPH_SYNC.STATUS, RUNNING)
            .set(TABLE_GRAPH_SYNC.CLAIM_TOKEN, UUID.randomUUID().toString())
            .set(TABLE_GRAPH_SYNC.HEARTBEAT_AT, utc(now))
            .set(TABLE_GRAPH_SYNC.CLAIMED_GENERATION, TABLE_GRAPH_SYNC.GENERATION)
            .set(TABLE_GRAPH_SYNC.PROGRESS_ROWS, 0L)
            .set(TABLE_GRAPH_SYNC.UPDATED_AT, utc(now))
            .where(row)
            .returning()
            .fetchOne();
    return new TableGraphSyncJob(
        r.get(TABLE_GRAPH_SYNC.ID),
        r.get(TABLE_GRAPH_SYNC.DATASET_ID),
        r.get(TABLE_GRAPH_SYNC.CLAIM_TOKEN),
        r.get(TABLE_GRAPH_SYNC.ATTEMPT_COUNT),
        r.get(TABLE_GRAPH_SYNC.ROW_COUNT));
  }

  /** token 이 맞는 RUNNING 행. */
  private static Condition owned(long datasetId, String token) {
    return TABLE_GRAPH_SYNC
        .DATASET_ID
        .eq(datasetId)
        .and(TABLE_GRAPH_SYNC.STATUS.eq(RUNNING))
        .and(TABLE_GRAPH_SYNC.CLAIM_TOKEN.eq(token));
  }

  @Override
  public boolean heartbeat(long datasetId, String token, Instant now, long progressRows) {
    return dsl.update(TABLE_GRAPH_SYNC)
            .set(TABLE_GRAPH_SYNC.HEARTBEAT_AT, utc(now))
            .set(TABLE_GRAPH_SYNC.PROGRESS_ROWS, progressRows)
            .set(TABLE_GRAPH_SYNC.UPDATED_AT, utc(now))
            .where(owned(datasetId, token))
            .execute()
        > 0;
  }

  @Override
  public boolean saveRowCount(long datasetId, String token, long rowCount) {
    return dsl.update(TABLE_GRAPH_SYNC)
            .set(TABLE_GRAPH_SYNC.ROW_COUNT, rowCount)
            .where(owned(datasetId, token))
            .execute()
        > 0;
  }

  /** 끝내기 공통 — 대기·완료로 바꾸며 임대를 푼다. */
  private org.jooq.UpdateSetMoreStep<?> finish(String status, Instant now) {
    return dsl.update(TABLE_GRAPH_SYNC)
        .set(TABLE_GRAPH_SYNC.STATUS, status)
        .setNull(TABLE_GRAPH_SYNC.CLAIM_TOKEN)
        .setNull(TABLE_GRAPH_SYNC.CLAIMED_GENERATION)
        .setNull(TABLE_GRAPH_SYNC.HEARTBEAT_AT)
        .set(TABLE_GRAPH_SYNC.UPDATED_AT, utc(now));
  }

  @Override
  public boolean saveRowCountIfUnchanged(long datasetId, String token, long rowCount) {
    return dsl.update(TABLE_GRAPH_SYNC)
            .set(TABLE_GRAPH_SYNC.ROW_COUNT, rowCount)
            .where(owned(datasetId, token))
            .and(TABLE_GRAPH_SYNC.GENERATION.eq(TABLE_GRAPH_SYNC.CLAIMED_GENERATION))
            .execute()
        > 0;
  }

  @Override
  public boolean release(long datasetId, String token, Instant now) {
    return finish(PENDING, now)
            .set(TABLE_GRAPH_SYNC.NEXT_ATTEMPT_AT, utc(now))
            .where(owned(datasetId, token))
            .execute()
        > 0;
  }

  /**
   * 성공으로 끝내기 공통 — 시도·오류를 지운다.
   *
   * @param syncedAt 반영한 시각. 반영한 것이 없으면 null 이고 앞서 적힌 시각을 둔다.
   */
  private org.jooq.UpdateSetMoreStep<?> finishSuccess(
      String status, Instant now, Instant syncedAt) {
    var step =
        finish(status, now)
            .set(TABLE_GRAPH_SYNC.ATTEMPT_COUNT, 0)
            .setNull(TABLE_GRAPH_SYNC.LAST_ERROR)
            .setNull(TABLE_GRAPH_SYNC.LAST_ERROR_AT);
    return syncedAt == null ? step : step.set(TABLE_GRAPH_SYNC.LAST_SYNCED_AT, utc(syncedAt));
  }

  @Override
  public boolean complete(long datasetId, String token, Instant now) {
    return complete(datasetId, token, now, now);
  }

  @Override
  public boolean completeWithoutSync(long datasetId, String token, Instant now) {
    return complete(datasetId, token, now, null);
  }

  private boolean complete(long datasetId, String token, Instant now, Instant syncedAt) {
    // 같은 세대면 DONE, 아니면 둘째 문장으로 다시 대기 — 술어가 겹치지 않고 세대는 늘기만 해 잘못 분류되지 않는다.
    int same =
        finishSuccess(DONE, now, syncedAt)
            .where(owned(datasetId, token))
            .and(TABLE_GRAPH_SYNC.GENERATION.eq(TABLE_GRAPH_SYNC.CLAIMED_GENERATION))
            .execute();
    if (same > 0) return true;
    return finishSuccess(PENDING, now, syncedAt)
            .set(TABLE_GRAPH_SYNC.FIRST_REQUESTED_AT, utc(now))
            .set(TABLE_GRAPH_SYNC.NEXT_ATTEMPT_AT, utc(now.plus(RERUN_AFTER_COMPLETE)))
            .where(owned(datasetId, token))
            .execute()
        > 0;
  }

  @Override
  public boolean requeue(long datasetId, String token, Instant nextAttemptAt) {
    Instant now = Instant.now();
    return finish(PENDING, now)
            // 시도 횟수는 둔다 — 실패와 미완이 번갈아 나올 때 물러남이 처음부터 다시 시작하지 않게.
            .setNull(TABLE_GRAPH_SYNC.LAST_ERROR)
            .setNull(TABLE_GRAPH_SYNC.LAST_ERROR_AT)
            .set(TABLE_GRAPH_SYNC.FIRST_REQUESTED_AT, utc(now))
            .set(TABLE_GRAPH_SYNC.NEXT_ATTEMPT_AT, utc(nextAttemptAt))
            .where(owned(datasetId, token))
            .execute()
        > 0;
  }

  @Override
  public boolean fail(
      long datasetId, String token, Instant now, Instant nextAttemptAt, String error) {
    return finish(PENDING, now)
            .set(TABLE_GRAPH_SYNC.ATTEMPT_COUNT, TABLE_GRAPH_SYNC.ATTEMPT_COUNT.plus(1))
            // 오류 문구가 비면 실패 표시가 사라지므로 기본 문구를 적는다.
            .set(
                TABLE_GRAPH_SYNC.LAST_ERROR, error == null || error.isBlank() ? "알 수 없는 오류" : error)
            .set(TABLE_GRAPH_SYNC.LAST_ERROR_AT, utc(now))
            .set(TABLE_GRAPH_SYNC.NEXT_ATTEMPT_AT, utc(nextAttemptAt))
            .where(owned(datasetId, token))
            .execute()
        > 0;
  }

  @Override
  public int reclaimStale(Instant staleBefore, Instant now) {
    // 쓰기 트랜잭션이 쥔 행은 건너뛴다(다음 순회가 다시 본다).
    List<Long> ids =
        dsl.select(TABLE_GRAPH_SYNC.ID)
            .from(TABLE_GRAPH_SYNC)
            .where(TABLE_GRAPH_SYNC.STATUS.eq(RUNNING))
            .and(TABLE_GRAPH_SYNC.HEARTBEAT_AT.lt(utc(staleBefore)))
            .forUpdate()
            .skipLocked()
            .fetch(TABLE_GRAPH_SYNC.ID);
    if (ids.isEmpty()) return 0;
    return finish(PENDING, now)
        .set(TABLE_GRAPH_SYNC.NEXT_ATTEMPT_AT, utc(now))
        .where(TABLE_GRAPH_SYNC.ID.in(ids))
        .execute();
  }

  @Override
  public boolean retry(long datasetId, Instant now) {
    if (!hasActiveMapping(datasetId)) return false;
    Locked row = lockRow(datasetId);
    if (row == null) {
      if (!lockDataset(datasetId)) return false;
      if (insertIfAbsent(datasetId, 2, null, now, now)) return true;
      row = lockRow(datasetId);
    }
    if (RUNNING.equals(row.status())) {
      // 임대는 그대로 두고 시도 횟수만 되돌린다.
      dsl.update(TABLE_GRAPH_SYNC)
          .set(TABLE_GRAPH_SYNC.ATTEMPT_COUNT, 0)
          .set(TABLE_GRAPH_SYNC.UPDATED_AT, utc(now))
          .where(TABLE_GRAPH_SYNC.DATASET_ID.eq(datasetId))
          .execute();
      return true;
    }
    dsl.update(TABLE_GRAPH_SYNC)
        .set(TABLE_GRAPH_SYNC.STATUS, PENDING)
        // 세대를 올려 한 번도 성공 못 한 행이 배포 시드로 분류돼 뒤로 밀리지 않게 한다.
        .set(TABLE_GRAPH_SYNC.GENERATION, TABLE_GRAPH_SYNC.GENERATION.plus(1L))
        .set(TABLE_GRAPH_SYNC.ATTEMPT_COUNT, 0)
        .setNull(TABLE_GRAPH_SYNC.LAST_ERROR)
        .setNull(TABLE_GRAPH_SYNC.LAST_ERROR_AT)
        .set(TABLE_GRAPH_SYNC.FIRST_REQUESTED_AT, utc(now))
        .set(TABLE_GRAPH_SYNC.NEXT_ATTEMPT_AT, utc(now))
        .set(TABLE_GRAPH_SYNC.UPDATED_AT, utc(now))
        .where(TABLE_GRAPH_SYNC.DATASET_ID.eq(datasetId))
        .execute();
    return true;
  }

  @Override
  public List<Long> findActiveMappingDatasetIds() {
    return dsl.select(M_DATASET_ID)
        .from(MAPPING)
        .where(M_STATUS.eq("active"))
        .orderBy(M_DATASET_ID)
        .fetch(M_DATASET_ID);
  }

  @Override
  public boolean hasActiveMapping(long datasetId) {
    return dsl.fetchExists(
        dsl.selectOne()
            .from(MAPPING)
            .join(DATASET)
            .on(DATASET.ID.eq(M_DATASET_ID))
            .where(M_DATASET_ID.eq(datasetId))
            .and(M_STATUS.eq("active")));
  }

  private SelectOnConditionStep<Record> selectRows() {
    return dsl.select(TABLE_GRAPH_SYNC.asterisk())
        .select(DATASET.NAME)
        .from(TABLE_GRAPH_SYNC)
        .join(DATASET)
        .on(DATASET.ID.eq(TABLE_GRAPH_SYNC.DATASET_ID));
  }

  @Override
  public List<TableGraphSyncRow> findByOntology(long ontologyId, DatasetVisibility visibility) {
    return selectRows()
        .join(MAPPING)
        .on(M_DATASET_ID.eq(TABLE_GRAPH_SYNC.DATASET_ID))
        .where(M_ONTOLOGY_ID.eq(ontologyId))
        .and(M_STATUS.eq("active"))
        .and(JooqDatasetVisibility.condition(visibility, DATASET.ID, DATASET.SECURITY_LEVEL_ID))
        .orderBy(TABLE_GRAPH_SYNC.DATASET_ID)
        .fetch(JooqTableGraphSyncRepository::toRow);
  }

  @Override
  public Optional<TableGraphSyncRow> findByDataset(long datasetId) {
    return selectRows()
        .where(TABLE_GRAPH_SYNC.DATASET_ID.eq(datasetId))
        .fetchOptional(JooqTableGraphSyncRepository::toRow);
  }

  private static TableGraphSyncRow toRow(Record r) {
    String lastError = r.get(TABLE_GRAPH_SYNC.LAST_ERROR);
    OffsetDateTime synced = r.get(TABLE_GRAPH_SYNC.LAST_SYNCED_AT);
    return new TableGraphSyncRow(
        r.get(TABLE_GRAPH_SYNC.DATASET_ID),
        r.get(DATASET.NAME),
        TableGraphSyncState.derive(r.get(TABLE_GRAPH_SYNC.STATUS), lastError),
        synced == null ? null : synced.toInstant(),
        lastError,
        r.get(TABLE_GRAPH_SYNC.ROW_COUNT),
        r.get(TABLE_GRAPH_SYNC.PROGRESS_ROWS),
        r.get(TABLE_GRAPH_SYNC.ATTEMPT_COUNT),
        r.get(TABLE_GRAPH_SYNC.NEXT_ATTEMPT_AT).toInstant());
  }

  private static OffsetDateTime utc(Instant instant) {
    return instant.atOffset(ZoneOffset.UTC);
  }
}
