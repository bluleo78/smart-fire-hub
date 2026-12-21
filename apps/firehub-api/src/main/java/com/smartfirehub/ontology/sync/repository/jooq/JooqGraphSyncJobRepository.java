package com.smartfirehub.ontology.sync.repository.jooq;

import static com.smartfirehub.jooq.Tables.GRAPH_SYNC_JOB;

import com.smartfirehub.global.platformdb.ConditionalOnPostgresPlatformDb;
import com.smartfirehub.jooq.tables.records.GraphSyncJobRecord;
import com.smartfirehub.ontology.sync.GraphSyncJob;
import com.smartfirehub.ontology.sync.GraphSyncKind;
import com.smartfirehub.ontology.sync.repository.GraphSyncJobRepository;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.UpdateSetMoreStep;
import org.jooq.impl.DSL;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

/**
 * 그래프 반영 작업 큐 jOOQ(PostgreSQL) 구현(WD-1670) — MyBatis 구현과 같은 의미다.
 *
 * <p><b>클래스 레벨 {@code @Transactional} 이 왜 필요한가</b> — {@link
 * com.smartfirehub.global.tenant.TenantAwareTransactionManager} 참조. 테넌트 GUC 는 트랜잭션이 열리는 순간에만 심기므로,
 * 이게 없으면 {@code tenant_id} DEFAULT 가 비어 INSERT 가 실패하고 RLS 가 모든 조회를 0행으로 만든다. 지우지 말 것.
 *
 * <p>시각은 DB {@code now()} 가 아니라 JVM 시계({@code OffsetDateTime.now(UTC)})로 적는다 — {@code
 * claimDue(now)} 의 비교 기준이 호출자의 JVM 시계라, 같은 시계로 써야 방금 적은 행이 DB 시계 편차 때문에 아직 "미래" 로 보이는 일이 없다(알림
 * 아웃박스와 같은 이유).
 */
@Repository
@ConditionalOnPostgresPlatformDb
@Transactional
class JooqGraphSyncJobRepository implements GraphSyncJobRepository {

  private static final String PENDING = "PENDING";
  private static final String RUNNING = "RUNNING";
  private static final String DONE = "DONE";

  private final DSLContext dsl;

  JooqGraphSyncJobRepository(DSLContext dsl) {
    this.dsl = dsl;
  }

  @Override
  public void enqueue(long ontologyId, long entityTypeId, Long requestedByUserId) {
    // 엔티티 타입 작업은 관계 칸을 건드리지 않는다(null).
    enqueue(ontologyId, GraphSyncKind.ENTITY_TYPE, entityTypeId, requestedByUserId, null);
  }

  @Override
  public void enqueueRelation(
      long ontologyId,
      long relationId,
      String oldName,
      long subjectTypeId,
      long objectTypeId,
      Long requestedByUserId) {
    enqueue(
        ontologyId,
        GraphSyncKind.RELATION,
        relationId,
        requestedByUserId,
        new RelationColumns(oldName, subjectTypeId, objectTypeId));
  }

  /** 관계 행에 적는 옛 이름·끝점 타입 id 묶음. */
  private record RelationColumns(String oldName, long subjectTypeId, long objectTypeId) {}

  /** 종류 공용 enqueue — 엔티티 타입은 relation 이 null 이다. */
  private void enqueue(
      long ontologyId,
      GraphSyncKind kind,
      long targetId,
      Long requestedByUserId,
      RelationColumns relation) {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    // UPDATE 먼저. 실행 중이면 상태·시도·다음 시도·claim 은 그대로 두고 세대만 올린다(두 번째 실행이 겹치지 않게).
    // 그 밖이면 대기·시도 0·다음 시도 지금으로 되돌리고 claim 을 푼다. SET 우변은 갱신 전 값을 본다.
    var step =
        dsl.update(GRAPH_SYNC_JOB)
            .set(GRAPH_SYNC_JOB.GENERATION, GRAPH_SYNC_JOB.GENERATION.plus(1L))
            // 요청자가 null 이면 이미 적힌 신원을 지우지 않는다.
            .set(
                GRAPH_SYNC_JOB.REQUESTED_BY_USER_ID,
                DSL.coalesce(
                    DSL.val(requestedByUserId, Long.class), GRAPH_SYNC_JOB.REQUESTED_BY_USER_ID))
            .set(GRAPH_SYNC_JOB.STATUS, keepIfRunning(GRAPH_SYNC_JOB.STATUS, PENDING))
            .set(GRAPH_SYNC_JOB.ATTEMPT_COUNT, keepIfRunning(GRAPH_SYNC_JOB.ATTEMPT_COUNT, 0))
            .set(GRAPH_SYNC_JOB.NEXT_ATTEMPT_AT, keepIfRunning(GRAPH_SYNC_JOB.NEXT_ATTEMPT_AT, now))
            .set(GRAPH_SYNC_JOB.CLAIMED_AT, keepIfRunning(GRAPH_SYNC_JOB.CLAIMED_AT, null))
            .set(GRAPH_SYNC_JOB.CLAIMED_BY, keepIfRunning(GRAPH_SYNC_JOB.CLAIMED_BY, null))
            .set(
                GRAPH_SYNC_JOB.CLAIMED_GENERATION,
                keepIfRunning(GRAPH_SYNC_JOB.CLAIMED_GENERATION, null))
            .set(GRAPH_SYNC_JOB.UPDATED_AT, now);
    if (relation != null) {
      // 관계 칸 — 대기·실행 중이면 처음 적힌 옛 값을 유지하고, 끝난(DONE) 행이면 이번 값으로 덮는다.
      step =
          step.set(
                  GRAPH_SYNC_JOB.OLD_NAME,
                  keepIfPendingOrRunning(GRAPH_SYNC_JOB.OLD_NAME, relation.oldName()))
              .set(
                  GRAPH_SYNC_JOB.SUBJECT_TYPE_ID,
                  keepIfPendingOrRunning(GRAPH_SYNC_JOB.SUBJECT_TYPE_ID, relation.subjectTypeId()))
              .set(
                  GRAPH_SYNC_JOB.OBJECT_TYPE_ID,
                  keepIfPendingOrRunning(GRAPH_SYNC_JOB.OBJECT_TYPE_ID, relation.objectTypeId()));
    }
    int updated =
        step.where(GRAPH_SYNC_JOB.ONTOLOGY_ID.eq(ontologyId))
            .and(GRAPH_SYNC_JOB.KIND.eq(kind.name()))
            .and(GRAPH_SYNC_JOB.TARGET_ID.eq(targetId))
            .execute();
    if (updated > 0) return;

    // 행이 없다 — 새로 만든다. tenant_id 는 GUC 파생 DEFAULT 가 채우고 세대·상태·시도는 컬럼 DEFAULT(1·PENDING·0)다.
    var insert =
        dsl.insertInto(GRAPH_SYNC_JOB)
            .set(GRAPH_SYNC_JOB.ONTOLOGY_ID, ontologyId)
            .set(GRAPH_SYNC_JOB.KIND, kind.name())
            .set(GRAPH_SYNC_JOB.TARGET_ID, targetId)
            .set(GRAPH_SYNC_JOB.REQUESTED_BY_USER_ID, requestedByUserId)
            .set(GRAPH_SYNC_JOB.NEXT_ATTEMPT_AT, now);
    if (relation != null) {
      insert =
          insert
              .set(GRAPH_SYNC_JOB.OLD_NAME, relation.oldName())
              .set(GRAPH_SYNC_JOB.SUBJECT_TYPE_ID, relation.subjectTypeId())
              .set(GRAPH_SYNC_JOB.OBJECT_TYPE_ID, relation.objectTypeId());
    }
    insert.execute();
  }

  @Override
  public List<GraphSyncJob> claimDue(Instant now, int batchSize, String instanceId) {
    // 선택(FOR UPDATE SKIP LOCKED)과 RUNNING 표시를 한 트랜잭션에서 한다 — 바깥 트랜잭션이 있으면 합류한다.
    return dsl.transactionResult(
        cfg -> {
          DSLContext tx = cfg.dsl();
          List<Long> ids =
              tx.select(GRAPH_SYNC_JOB.ID)
                  .from(GRAPH_SYNC_JOB)
                  .where(GRAPH_SYNC_JOB.STATUS.eq(PENDING))
                  .and(GRAPH_SYNC_JOB.NEXT_ATTEMPT_AT.le(now.atOffset(ZoneOffset.UTC)))
                  .orderBy(GRAPH_SYNC_JOB.NEXT_ATTEMPT_AT.asc(), GRAPH_SYNC_JOB.ID.asc())
                  .limit(batchSize)
                  .forUpdate()
                  .skipLocked()
                  .fetchInto(Long.class);
          if (ids.isEmpty()) return List.of();

          tx.update(GRAPH_SYNC_JOB)
              .set(GRAPH_SYNC_JOB.STATUS, RUNNING)
              .set(GRAPH_SYNC_JOB.CLAIMED_AT, OffsetDateTime.now(ZoneOffset.UTC))
              .set(GRAPH_SYNC_JOB.CLAIMED_BY, instanceId)
              // 집을 때의 세대 — 끝낼 때 지금 세대와 비교해 실행 중 재편집을 가른다.
              .set(GRAPH_SYNC_JOB.CLAIMED_GENERATION, GRAPH_SYNC_JOB.GENERATION)
              .where(GRAPH_SYNC_JOB.ID.in(ids))
              .execute();

          return tx.selectFrom(GRAPH_SYNC_JOB)
              .where(GRAPH_SYNC_JOB.ID.in(ids))
              .orderBy(GRAPH_SYNC_JOB.NEXT_ATTEMPT_AT.asc(), GRAPH_SYNC_JOB.ID.asc())
              .fetch(
                  r ->
                      new GraphSyncJob(
                          r.getId(),
                          r.getOntologyId(),
                          GraphSyncKind.valueOf(r.getKind()),
                          r.getTargetId(),
                          r.getAttemptCount(),
                          r.getClaimedGeneration(),
                          r.getRequestedByUserId(),
                          r.getLastError(),
                          r.getOldName(),
                          r.getSubjectTypeId(),
                          r.getObjectTypeId()));
        });
  }

  @Override
  public void complete(long id, String instanceId) {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    // 한 문장에서 세대를 비교한다 — 같으면 DONE(오류 지움), 다르면 실행 중 재편집이라 시도 0·즉시 대기로 되돌려 다시 돈다.
    releaseClaim(
            dsl.update(GRAPH_SYNC_JOB)
                .set(GRAPH_SYNC_JOB.STATUS, ifSameGeneration(DSL.val(DONE), DSL.val(PENDING)))
                .set(GRAPH_SYNC_JOB.ATTEMPT_COUNT, 0)
                .set(
                    GRAPH_SYNC_JOB.NEXT_ATTEMPT_AT,
                    ifSameGeneration(GRAPH_SYNC_JOB.NEXT_ATTEMPT_AT, DSL.val(now)))
                .set(
                    GRAPH_SYNC_JOB.LAST_ERROR,
                    ifSameGeneration(DSL.inline((String) null), GRAPH_SYNC_JOB.LAST_ERROR)))
        .set(GRAPH_SYNC_JOB.UPDATED_AT, now)
        .where(ownRunningJob(id, instanceId))
        .execute();
  }

  @Override
  public void fail(
      long id, String instanceId, int newAttemptCount, Instant nextAttemptAt, String error) {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    // 같은 세대면 물러남 예약, 달라졌으면 옛 세대의 실패라 시도 0·즉시 대기(오류·시도를 새 편집에 물려주지 않는다).
    releaseClaim(
            dsl.update(GRAPH_SYNC_JOB)
                .set(GRAPH_SYNC_JOB.STATUS, PENDING)
                .set(
                    GRAPH_SYNC_JOB.ATTEMPT_COUNT,
                    ifSameGeneration(DSL.val(newAttemptCount), DSL.inline(0)))
                .set(
                    GRAPH_SYNC_JOB.NEXT_ATTEMPT_AT,
                    ifSameGeneration(DSL.val(nextAttemptAt.atOffset(ZoneOffset.UTC)), DSL.val(now)))
                .set(
                    GRAPH_SYNC_JOB.LAST_ERROR,
                    ifSameGeneration(DSL.val(error, String.class), GRAPH_SYNC_JOB.LAST_ERROR))
                .set(
                    GRAPH_SYNC_JOB.LAST_ERROR_AT,
                    ifSameGeneration(DSL.val(now), GRAPH_SYNC_JOB.LAST_ERROR_AT)))
        .set(GRAPH_SYNC_JOB.UPDATED_AT, now)
        .where(ownRunningJob(id, instanceId))
        .execute();
  }

  @Override
  public int reclaimZombies(Instant cutoff) {
    return releaseClaim(dsl.update(GRAPH_SYNC_JOB).set(GRAPH_SYNC_JOB.STATUS, PENDING))
        .set(GRAPH_SYNC_JOB.UPDATED_AT, OffsetDateTime.now(ZoneOffset.UTC))
        .where(GRAPH_SYNC_JOB.STATUS.eq(RUNNING))
        .and(GRAPH_SYNC_JOB.CLAIMED_AT.lt(cutoff.atOffset(ZoneOffset.UTC)))
        .execute();
  }

  @Override
  public long countStuck(int attemptThreshold) {
    return dsl.fetchCount(
        GRAPH_SYNC_JOB,
        GRAPH_SYNC_JOB.STATUS.eq(PENDING).and(GRAPH_SYNC_JOB.ATTEMPT_COUNT.gt(attemptThreshold)));
  }

  /** 지금 세대가 집을 때의 세대와 같다 — 같으면 실행 중 다시 편집되지 않았다. */
  private static Condition sameGeneration() {
    return GRAPH_SYNC_JOB.GENERATION.eq(GRAPH_SYNC_JOB.CLAIMED_GENERATION);
  }

  /** 세대가 같으면 {@code same}, 달라졌으면 {@code otherwise} 로 갱신하는 값 식 — 완료·실패가 한 문장에서 세대를 비교한다. */
  private static <T> Field<T> ifSameGeneration(Field<T> same, Field<T> otherwise) {
    return DSL.when(sameGeneration(), same).otherwise(otherwise);
  }

  /**
   * 행이 {@code RUNNING} 이면 열의 현재 값을 그대로 두고, 아니면 {@code orElse} 로 바꾸는 값 식 — enqueue 가 실행 중인 행은 세대만
   * 올리고 나머지는 건드리지 않게 한다. {@code orElse} 가 null 이면 타입 있는 {@code NULL} 리터럴로 쓴다(바인드 파라미터는 CASE 안에서 타입을
   * 못 정할 수 있다).
   */
  private static <T> Field<T> keepIfRunning(Field<T> column, T orElse) {
    Field<T> other =
        orElse == null
            ? DSL.inline((T) null, column.getDataType())
            : DSL.val(orElse, column.getDataType());
    return DSL.when(GRAPH_SYNC_JOB.STATUS.eq(RUNNING), column).otherwise(other);
  }

  /**
   * 행이 {@code PENDING}·{@code RUNNING} 이면 열의 현재 값을 그대로 두고(아직 그래프에 반영되지 않은 처음 값 보존), 그 밖({@code
   * DONE})이면 {@code value} 로 덮는 값 식 — 관계 행의 옛 이름·끝점 타입 id 에 쓴다.
   */
  private static <T> Field<T> keepIfPendingOrRunning(Field<T> column, T value) {
    return DSL.when(GRAPH_SYNC_JOB.STATUS.in(PENDING, RUNNING), column)
        .otherwise(DSL.val(value, column.getDataType()));
  }

  /** claim 표시({@code claimed_at·by·generation})를 푼다 — 완료·실패·좀비 회수가 같이 쓴다. */
  private static UpdateSetMoreStep<GraphSyncJobRecord> releaseClaim(
      UpdateSetMoreStep<GraphSyncJobRecord> step) {
    return step.setNull(GRAPH_SYNC_JOB.CLAIMED_AT)
        .setNull(GRAPH_SYNC_JOB.CLAIMED_BY)
        .setNull(GRAPH_SYNC_JOB.CLAIMED_GENERATION);
  }

  /** 내가({@code instanceId}) 집어 실행 중인 그 행만 — 다른 워커가 집은 행·이미 끝난 행은 갱신하지 않는다. */
  private static Condition ownRunningJob(long id, String instanceId) {
    return GRAPH_SYNC_JOB
        .ID
        .eq(id)
        .and(GRAPH_SYNC_JOB.STATUS.eq(RUNNING))
        .and(GRAPH_SYNC_JOB.CLAIMED_BY.eq(instanceId));
  }
}
