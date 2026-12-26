package com.smartfirehub.ontology.repository.jooq;

import static com.smartfirehub.jooq.Tables.DATASET;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.name;
import static org.jooq.impl.DSL.not;
import static org.jooq.impl.DSL.selectOne;
import static org.jooq.impl.DSL.table;

import com.smartfirehub.global.platformdb.ConditionalOnPostgresPlatformDb;
import com.smartfirehub.ontology.repository.GraphCleanupTarget;
import com.smartfirehub.ontology.repository.GraphOntologySourceRepository;
import com.smartfirehub.securitylevel.access.DatasetVisibility;
import com.smartfirehub.securitylevel.repository.jooq.JooqDatasetVisibility;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import lombok.RequiredArgsConstructor;
import org.jooq.Condition;
import org.jooq.DSLContext;
import org.jooq.Field;
import org.jooq.Record2;
import org.jooq.Table;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

/**
 * GraphOntologySourceRepository 의 jOOQ(PostgreSQL) 구현 — WD-485.
 *
 * <p>지식그래프 출처(graph_ontology_source, V135) 저장·판정 쿼리. OntologyRepository 와 같은 plain-SQL DSL(codegen
 * 비의존).
 *
 * <p>클래스 레벨 @Transactional 은 지우지 말 것. RLS GUC 는 트랜잭션 시작 시점에만 주입되는데, 판정 쿼리가 트랜잭션 없이 돌면 출처가 0행으로 보인다.
 * 그러면 {@link #existsUnreadableSource} 가 false 가 되어 게이트가 <b>전부 열린다(fail-open)</b>. 판정 쿼리를
 * GraphReadGate 가 아니라 이 별도 빈에 두는 이유도 같다 — 같은 클래스 안의 자기 호출은 프록시를 우회해 트랜잭션이 걸리지 않는다.
 */
@Repository
@ConditionalOnPostgresPlatformDb
@RequiredArgsConstructor
@Transactional
public class JooqGraphOntologySourceRepository implements GraphOntologySourceRepository {

  private final DSLContext dsl;

  private static final Table<?> GOS = table(name("graph_ontology_source"));
  private static final Field<Long> GOS_ONTOLOGY_ID =
      field(name("graph_ontology_source", "ontology_id"), Long.class);
  private static final Field<Long> GOS_DATASET_ID =
      field(name("graph_ontology_source", "dataset_id"), Long.class);
  private static final Field<OffsetDateTime> GOS_CLEANUP_DUE_AT =
      field(name("graph_ontology_source", "cleanup_due_at"), OffsetDateTime.class);
  private static final Field<Integer> GOS_CLEANUP_ATTEMPTS =
      field(name("graph_ontology_source", "cleanup_attempts"), Integer.class);

  /**
   * (온톨로지, 데이터셋) 출처를 남긴다. 이미 있으면 아무것도 하지 않는다(멱등). tenant_id 는 컬럼 DEFAULT(GUC)가 채운다. 호출자(연결·매핑 저장)의
   * 트랜잭션에 합류하므로, 바인딩이 롤백되면 출처도 함께 롤백된다.
   */
  @Override
  public void record(long ontologyId, long datasetId) {
    dsl.insertInto(GOS)
        .set(GOS_ONTOLOGY_ID, ontologyId)
        .set(GOS_DATASET_ID, datasetId)
        .onConflictDoNothing()
        .execute();
  }

  /** 이 온톨로지의 출처 데이터셋 id(삭제된 데이터셋 포함) — 스마트 작업 리포트 등급 기록용(WD-198). */
  @Transactional(readOnly = true)
  @Override
  public List<Long> findDatasetIds(long ontologyId) {
    return dsl.select(GOS_DATASET_ID)
        .from(GOS)
        .where(GOS_ONTOLOGY_ID.eq(ontologyId))
        .fetch(GOS_DATASET_ID);
  }

  /** 이 데이터셋의 출처 온톨로지 id(오름차순) — 테넌트는 RLS 가 거른다(WD-1880). */
  @Transactional(readOnly = true)
  @Override
  public List<Long> findOntologyIds(long datasetId) {
    return dsl.select(GOS_ONTOLOGY_ID)
        .from(GOS)
        .where(GOS_DATASET_ID.eq(datasetId))
        .orderBy(GOS_ONTOLOGY_ID)
        .fetch(GOS_ONTOLOGY_ID);
  }

  /**
   * 이 온톨로지의 출처 중 읽기를 막는 것이 하나라도 있는가. 막는 출처는 둘이다.
   *
   * <ul>
   *   <li>존재하는 데이터셋인데 {@code visible} 을 만족하지 않는 것.
   *   <li>삭제된 데이터셋(출처 행은 있는데 dataset 이 없음) — {@code deletedSourceReadable} 이 false 일 때만. 삭제된 데이터셋은
   *       등급이 없어 열람 조건으로 판정할 수 없는데, 그 내용은 Neo4j 그래프에 남아 있다. 그래서 테넌트 관리자만 읽게 한다(스펙 §4).
   * </ul>
   *
   * <p>dataset 과 LEFT JOIN 해 두 조건을 쿼리 하나로 판정한다(N+1 없음).
   *
   * @param visibility 조회자 열람 가시성 — 이 메서드가 {@code Tables.DATASET.ID}·{@code
   *     Tables.DATASET.SECURITY_LEVEL_ID} 컬럼에 걸어 렌더한다(서비스가 생성 테이블을 참조하지 않게, WD-485)
   * @param deletedSourceReadable 삭제된 출처를 막지 않을지(테넌트 관리자면 true)
   */
  @Transactional(readOnly = true)
  @Override
  public boolean existsUnreadableSource(
      long ontologyId, DatasetVisibility visibility, boolean deletedSourceReadable) {
    Condition visible =
        JooqDatasetVisibility.condition(visibility, DATASET.ID, DATASET.SECURITY_LEVEL_ID);
    // 존재하는 출처는 열람 조건으로 — isNotNull 을 명시해 삭제 행의 NULL 비교가 not(visible) 에 섞이지 않게 한다.
    Condition invisibleExisting = DATASET.ID.isNotNull().and(not(visible));
    Condition blocking =
        deletedSourceReadable ? invisibleExisting : invisibleExisting.or(DATASET.ID.isNull());
    return dsl.fetchExists(
        selectOne()
            .from(GOS)
            .leftJoin(DATASET)
            .on(DATASET.ID.eq(GOS_DATASET_ID))
            .where(GOS_ONTOLOGY_ID.eq(ontologyId))
            .and(blocking));
  }

  /**
   * 주어진 데이터셋 중 지식그래프에 내용이 쓰였을 수 있는 것(출처 기록 graph_ontology_source 또는 적재 이력 dataset_graph_ingest 가 있는
   * 것)의 id 를 오름차순으로 돌려준다. 외부 벡터 정리(AiVectorPurgeService)가 "GraphRAG 기적재분 — 자동 회수 불가, 수동 정리 대상"(스펙
   * §4.3·§7.5)을 표시하는 데 쓴다.
   *
   * <p>두 테이블을 합치는 이유: 적재 이력은 문서 GraphRAG 적재만 남고, 표 투영·추론 표본은 출처 기록에만 남는다. 출처 기록은 연결·매핑 저장 시점에 남으므로
   * 실제 적재보다 넓을 수 있다 — 경고 용도라 넓게(안전 쪽) 잡는다. 상태(SUCCESS/FAILED)도 가리지 않는다 — 실패한 적재도 일부를 썼을 수 있다.
   *
   * <p>RLS 와 별개로 {@code tenant_id} 를 명시한다(소유자 커넥션에서 불려도 남의 테넌트 이력을 섞지 않게).
   */
  @Transactional(readOnly = true)
  @Override
  public List<Long> findDatasetsWithGraphHistory(long tenantId, List<Long> datasetIds) {
    if (datasetIds.isEmpty()) {
      return List.of();
    }
    Long[] ids = datasetIds.toArray(Long[]::new);
    return dsl.fetch(
            "SELECT dataset_id FROM graph_ontology_source WHERE tenant_id = ? AND dataset_id = ANY(?)"
                + " UNION"
                + " SELECT dataset_id FROM dataset_graph_ingest WHERE tenant_id = ? AND dataset_id = ANY(?)"
                + " ORDER BY dataset_id",
            tenantId,
            ids,
            tenantId,
            ids)
        .getValues(0, Long.class);
  }

  @Override
  public int requestCleanup(long datasetId, Instant dueAt) {
    return dsl.update(GOS)
        .set(GOS_CLEANUP_DUE_AT, utc(dueAt))
        .set(GOS_CLEANUP_ATTEMPTS, 0)
        .where(GOS_DATASET_ID.eq(datasetId))
        .execute();
  }

  @Override
  public int rescheduleCleanupsSharedWith(List<Long> deletedDatasetIds, Instant dueAt) {
    if (deletedDatasetIds.isEmpty()) {
      return 0;
    }
    // 시각·횟수로는 거르지 않고 잠근다 — 지금 집히는 중인 데이터셋은 옛 값으로 보여, 걸러 버리면 물러난 뒤에도 다시 잡히지 않는다.
    // 공유하지 않는 온톨로지의 행도 잠근다 — 한 데이터셋의 예정 행은 늘 같은 시각·횟수여야 한다.
    List<Long> locked =
        dsl
            .select(GOS_DATASET_ID)
            .from(GOS)
            .where(GOS_CLEANUP_DUE_AT.isNotNull())
            .and(GOS_DATASET_ID.notIn(deletedDatasetIds))
            .and(
                GOS_DATASET_ID.in(
                    dsl.select(GOS_DATASET_ID)
                        .from(GOS)
                        .where(GOS_CLEANUP_DUE_AT.isNotNull())
                        .and(
                            GOS_ONTOLOGY_ID.in(
                                dsl.select(GOS_ONTOLOGY_ID)
                                    .from(GOS)
                                    .where(GOS_DATASET_ID.in(deletedDatasetIds))))))
            .orderBy(GOS_DATASET_ID, GOS_ONTOLOGY_ID)
            .forUpdate()
            .fetch(GOS_DATASET_ID)
            .stream()
            .distinct()
            .toList();
    if (locked.isEmpty()) {
      return 0;
    }
    // 잠근 뒤의 값으로 고른다.
    return dsl.update(GOS)
        .set(GOS_CLEANUP_DUE_AT, utc(dueAt))
        .set(GOS_CLEANUP_ATTEMPTS, 0)
        .where(GOS_DATASET_ID.in(locked))
        .and(GOS_CLEANUP_DUE_AT.isNotNull())
        .and(GOS_CLEANUP_ATTEMPTS.gt(0))
        .execute();
  }

  @Override
  public Optional<GraphCleanupTarget> claimDueCleanup(Instant now) {
    // 한 데이터셋의 행들을 두 서버가 나눠 쥐면 서로의 행을 고치다 교착한다. 그래서 "예정 있는 행 중 ontology_id 가 가장 작은 것"
    // 하나만 후보로 잠근다. 예정 있는 행으로 좁혀 보는 이유: 늦게 끼어든 예정 없는 행이 그 데이터셋을 영영 가리지 않게.
    Table<?> smaller = GOS.as("smaller");
    Record2<Long, Integer> head =
        dsl.select(GOS_DATASET_ID, GOS_CLEANUP_ATTEMPTS)
            .from(GOS)
            .where(GOS_CLEANUP_DUE_AT.le(utc(now)))
            .andNotExists(
                selectOne()
                    .from(smaller)
                    .where(field(name("smaller", "dataset_id"), Long.class).eq(GOS_DATASET_ID))
                    .and(field(name("smaller", "ontology_id"), Long.class).lt(GOS_ONTOLOGY_ID))
                    .and(field(name("smaller", "cleanup_due_at")).isNotNull()))
            .orderBy(GOS_CLEANUP_DUE_AT, GOS_DATASET_ID)
            .limit(1)
            .forUpdate()
            .skipLocked()
            .fetchOne();
    if (head == null) {
      return Optional.empty();
    }
    long datasetId = head.value1();
    int attempts = head.value2() + 1;
    Condition scheduled = GOS_DATASET_ID.eq(datasetId).and(GOS_CLEANUP_DUE_AT.isNotNull());
    dsl.update(GOS)
        .set(GOS_CLEANUP_ATTEMPTS, attempts)
        .set(
            GOS_CLEANUP_DUE_AT,
            utc(now.plus(GraphOntologySourceRepository.cleanupBackoff(attempts))))
        .where(scheduled)
        .execute();
    List<Long> ontologyIds =
        dsl.select(GOS_ONTOLOGY_ID)
            .from(GOS)
            .where(scheduled)
            .orderBy(GOS_ONTOLOGY_ID)
            .fetch(GOS_ONTOLOGY_ID);
    // 정리 예정은 데이터셋을 지울 때만 적히므로, 예정 있는 다른 데이터셋은 모두 이미 지운 것이다.
    List<Long> otherDeletedDatasetIds =
        dsl.selectDistinct(GOS_DATASET_ID)
            .from(GOS)
            .where(GOS_ONTOLOGY_ID.in(ontologyIds))
            .and(GOS_DATASET_ID.ne(datasetId))
            .and(GOS_CLEANUP_DUE_AT.isNotNull())
            .orderBy(GOS_DATASET_ID)
            .fetch(GOS_DATASET_ID);
    return Optional.of(new GraphCleanupTarget(datasetId, ontologyIds, otherDeletedDatasetIds));
  }

  @Override
  public boolean removeCleaned(long datasetId, long ontologyId) {
    return dsl.deleteFrom(GOS)
            .where(GOS_DATASET_ID.eq(datasetId))
            .and(GOS_ONTOLOGY_ID.eq(ontologyId))
            .and(GOS_CLEANUP_DUE_AT.isNotNull())
            .execute()
        > 0;
  }

  /** DB 의 timestamptz 에 넘길 UTC 시각. */
  private static OffsetDateTime utc(Instant instant) {
    return instant.atOffset(ZoneOffset.UTC);
  }
}
