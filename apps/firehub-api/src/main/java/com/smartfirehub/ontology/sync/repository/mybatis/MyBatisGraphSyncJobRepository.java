package com.smartfirehub.ontology.sync.repository.mybatis;

import com.smartfirehub.global.platformdb.mybatis.PlatformMyBatisRepository;
import com.smartfirehub.global.platformdb.mybatis.TiberoTextLimits;
import com.smartfirehub.ontology.sync.GraphSyncJob;
import com.smartfirehub.ontology.sync.GraphSyncKind;
import com.smartfirehub.ontology.sync.repository.GraphSyncJobRepository;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import org.apache.ibatis.session.RowBounds;
import org.springframework.transaction.annotation.Transactional;

/**
 * GraphSyncJobRepository 의 MyBatis 구현(WD-1670) — {@code JooqGraphSyncJobRepository} 와 같은 의미.
 *
 * <p>{@code @PlatformMyBatisRepository} 로 등록기가 빈으로 등록하며, Tibero 설치본에서만 주입 후보다(그 밖에는 서비스가 jOOQ 구현을
 * 받는다).
 */
// 클래스 레벨 @Transactional 이유: RLS 테넌트 GUC 는 트랜잭션이 열리는 순간에만 심기고, 컨텍스트 공급은
// 호출자 책임이다(TenantAwareTransactionManager 참조). 열지 않으면 tenant_id 기본값이 비어 INSERT 가
// 실패하고 조회는 0행이 된다. 지우지 말 것.
@PlatformMyBatisRepository
@Transactional
public class MyBatisGraphSyncJobRepository implements GraphSyncJobRepository {

  private final GraphSyncJobMapper mapper;

  public MyBatisGraphSyncJobRepository(GraphSyncJobMapper mapper) {
    this.mapper = mapper;
  }

  @Override
  public void enqueue(long ontologyId, long entityTypeId, Long requestedByUserId) {
    enqueue(
        ontologyId, GraphSyncKind.ENTITY_TYPE, entityTypeId, requestedByUserId, null, null, null);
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
        oldName,
        subjectTypeId,
        objectTypeId);
  }

  /** 종류 공용 enqueue — 엔티티 타입은 관계 칸 인자가 모두 null 이다. */
  private void enqueue(
      long ontologyId,
      GraphSyncKind kind,
      long targetId,
      Long requestedByUserId,
      String oldName,
      Long subjectTypeId,
      Long objectTypeId) {
    // CASE 없이 서로 겹치지 않는 술어의 문장을 차례로 실행한다(XML 머리말 참조). RUNNING 행 → PENDING 행 → DONE 행 → 새 행 순이다.
    // 관계 칸은 PENDING·RUNNING 행에서 유지하고 DONE 행에서만 덮으므로 문장을 상태별로 나눈다.
    // 원자성: generation 은 늘기만 하고 각 문장의 술어는 행 잠금 아래에서 다시 평가된다. 두 문장 사이에 늦은 enqueue 가 끼어도
    // 행이 다른 분기로 옮겨질 뿐이라(다음 문장이 처리한다) 잘못 분류되지 않는다. upsert 문(PG ON CONFLICT·Tibero MERGE)을 쓰지 않아
    // 두 DB 가 같은 의미다.
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    String k = kind.name();
    if (mapper.bumpRunningOnEnqueue(ontologyId, k, targetId, requestedByUserId, now) > 0) return;
    if (mapper.resetPendingOnEnqueue(ontologyId, k, targetId, requestedByUserId, now) > 0) return;
    if (mapper.resetDoneOnEnqueue(
            ontologyId, k, targetId, requestedByUserId, oldName, subjectTypeId, objectTypeId, now)
        > 0) return;
    mapper.insert(
        ontologyId, k, targetId, requestedByUserId, oldName, subjectTypeId, objectTypeId, now);
  }

  /**
   * select-for-update → update → select 를 한 트랜잭션에서 수행한다. 클래스 레벨 {@code @Transactional}(REQUIRED)이라
   * 바깥 트랜잭션이 있으면 합류한다.
   */
  @Override
  public List<GraphSyncJob> claimDue(Instant now, int batchSize, String instanceId) {
    // 시각은 jOOQ 와 같이 자바에서 바인딩한다. RowBounds 는 Tibero 판의 유일한 행 제한이다(XML selectDueIdsForUpdate 참조).
    List<Long> ids =
        mapper.selectDueIdsForUpdate(
            now.atOffset(ZoneOffset.UTC), batchSize, new RowBounds(0, batchSize));
    if (ids.isEmpty()) return List.of();
    mapper.markClaimed(ids, OffsetDateTime.now(ZoneOffset.UTC), instanceId);
    return mapper.findByIds(ids);
  }

  @Override
  public void complete(long id, String instanceId) {
    // 같은 세대면 DONE, 아니면(둘째 문장) 다시 대기 — 술어가 서로 겹치지 않고 한 행은 둘 중 하나에만 맞는다(원자성 근거는 enqueue 주석과 같다).
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    if (mapper.completeSameGeneration(id, instanceId, now) > 0) return;
    mapper.requeueChangedGeneration(id, instanceId, now);
  }

  @Override
  public void fail(
      long id, String instanceId, int newAttemptCount, Instant nextAttemptAt, String error) {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    if (mapper.failSameGeneration(
            id,
            instanceId,
            newAttemptCount,
            nextAttemptAt.atOffset(ZoneOffset.UTC),
            // 오류는 ai-agent 응답·예외 문구라 길이를 통제할 수 없다 — Tibero VARCHAR2(65532) 바이트 한도 안으로 자른다(WD-728).
            TiberoTextLimits.truncateErrorMessage(error),
            now)
        > 0) return;
    // 세대가 달라졌으면 옛 세대의 실패라 시도 0·즉시 대기(complete 의 재편집 분기와 같다).
    mapper.requeueChangedGeneration(id, instanceId, now);
  }

  @Override
  public int reclaimZombies(Instant cutoff) {
    return mapper.reclaimZombies(
        cutoff.atOffset(ZoneOffset.UTC), OffsetDateTime.now(ZoneOffset.UTC));
  }

  @Override
  public long countStuck(int attemptThreshold) {
    return mapper.countStuck(attemptThreshold);
  }
}
