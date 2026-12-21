package com.smartfirehub.ontology.sync.repository;

import static com.smartfirehub.jooq.Tables.GRAPH_SYNC_JOB;
import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.global.platformdb.mybatis.LongTextAssertions;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.ontology.sync.GraphSyncJob;
import com.smartfirehub.ontology.sync.GraphSyncKind;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executors;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 그래프 반영 작업 저장소(WD-1670) 계약 테스트 — 구현(jOOQ·MyBatis PG·MyBatis Tibero)마다 하위 클래스로 실행한다.
 *
 * <p><b>무엇을.</b> 세대(generation) 규칙(enqueue 가 세대를 올리고, 끝낼 때 집을 때의 세대와 다르면 다시 대기로 돌린다)·집기(SKIP
 * LOCKED)·lease 회수·적체 집계를 한 케이스씩 고정한다. 행 상태는 저장소 반환값(GraphSyncJob 은 일부 열만 담는다)이 아니라 픽스처 seam 의 원시
 * 조회로 본다.
 *
 * <p><b>테넌트.</b> 기본 테넌트가 아니라 이 테스트가 만든 스크래치 테넌트에서 돈다(공유 테스트 DB 의 남의 행을 건드리지 않고, 정리가 안전하다 —
 * NotificationOutboxRepositoryContractTest 와 같은 이유). 시각은 enqueue·claimDue 모두 JVM 시계라 DB 시계 편차로 흔들리지
 * 않는다.
 */
public abstract class GraphSyncJobRepositoryContractTest extends IntegrationTestBase {

  /** 계약 대상 저장소 — 구현별 하위 클래스가 제공한다. */
  protected abstract GraphSyncJobRepository repository();

  @Autowired private DSLContext dsl;

  private long tenantId;
  private long ontologyId;

  /** 한 행의 원시 상태 — 저장소 반환 레코드에 없는 열(status·generation·claim 등)을 단언하려고 seam 으로 읽는다. */
  public record RawJob(
      long tenantId,
      String status,
      int attemptCount,
      Instant nextAttemptAt,
      String lastError,
      Instant lastErrorAt,
      Instant claimedAt,
      String claimedBy,
      Long claimedGeneration,
      long generation,
      Long requestedByUserId,
      String kind,
      String oldName,
      Long subjectTypeId,
      Long objectTypeId) {}

  @BeforeEach
  void createScratchTenant() {
    // IntegrationTestBase 의 @BeforeEach 가 먼저 기본 테넌트를 세우므로 여기서 덮어쓴다.
    tenantId = createTenant("graph-sync");
    TenantContext.set(tenantId);
    ontologyId = createOntology(tenantId, "gs-" + TenantRlsTestSupport.nextTenantId());
  }

  @AfterEach
  void cleanupScratchTenant() {
    cleanupTenant(tenantId);
  }

  // ── 픽스처 seam ── 기본 구현은 PG 이고 Tibero 하위 클래스가 소유자 계정으로 같은 의미를 다시 구현한다. 단언은 바꾸지 않는다.

  /** 활성 테넌트를 새로 만들고 id 를 돌려준다. */
  protected long createTenant(String slugPrefix) {
    return TenantRlsTestSupport.createActiveTenant(dsl, slugPrefix);
  }

  /** 테넌트의 작업·온톨로지 행과 테넌트 자체를 지운다. 지우는 대상은 내가 만든 테넌트뿐. */
  protected void cleanupTenant(long id) {
    inTenantFixture(
        id,
        () -> {
          TenantRlsTestSupport.deleteOntologyGraphCascade(dsl, id);
        });
    TenantRlsTestSupport.deleteTenants(dsl, id);
  }

  /** 온톨로지 한 행을 넣고 id 를 돌려준다(작업 행의 ontology_id FK 대상). */
  protected long createOntology(long forTenant, String domain) {
    return inTenantFixture(
        forTenant,
        () ->
            (Long)
                dsl.fetchValue(
                    "insert into ontology (domain, status) values (?, 'active') returning id",
                    domain));
  }

  /** 시각 열을 Instant 로 읽는다. 값이 null 이면 null. */
  private static Instant instant(Record r, String column) {
    OffsetDateTime value = r.get(column, OffsetDateTime.class);
    return value == null ? null : value.toInstant();
  }

  /** 작업 행의 원시 상태. 행이 없으면 null. */
  protected RawJob rawJob(long forTenant, long forOntology, long typeId) {
    return rawJob(forTenant, forOntology, "ENTITY_TYPE", typeId);
  }

  /** 종류까지 지정한 작업 행의 원시 상태. 행이 없으면 null. */
  protected RawJob rawJob(long forTenant, long forOntology, String kind, long targetId) {
    return inTenantFixture(
        forTenant,
        () -> {
          var r =
              dsl.fetchOne(
                  "select tenant_id, status, attempt_count, next_attempt_at, last_error,"
                      + " last_error_at, claimed_at, claimed_by, claimed_generation, generation,"
                      + " requested_by_user_id, kind, old_name, subject_type_id, object_type_id"
                      + " from graph_sync_job"
                      + " where ontology_id = ? and kind = ? and target_id = ?",
                  forOntology,
                  kind,
                  targetId);
          if (r == null) return null;
          return new RawJob(
              r.get("tenant_id", Long.class),
              r.get("status", String.class),
              r.get("attempt_count", Integer.class),
              instant(r, "next_attempt_at"),
              r.get("last_error", String.class),
              instant(r, "last_error_at"),
              instant(r, "claimed_at"),
              r.get("claimed_by", String.class),
              r.get("claimed_generation", Long.class),
              r.get("generation", Long.class),
              r.get("requested_by_user_id", Long.class),
              r.get("kind", String.class),
              r.get("old_name", String.class),
              r.get("subject_type_id", Long.class),
              r.get("object_type_id", Long.class));
        });
  }

  /** 집힌 시각(claimed_at)을 임의 시각으로 바꾼다 — lease 회수 시험용. */
  protected void backdateClaim(long forOntology, long typeId, Instant claimedAt) {
    inTenantFixture(
        tenantId,
        () ->
            dsl.update(GRAPH_SYNC_JOB)
                .set(GRAPH_SYNC_JOB.CLAIMED_AT, claimedAt.atOffset(java.time.ZoneOffset.UTC))
                .where(GRAPH_SYNC_JOB.ONTOLOGY_ID.eq(forOntology))
                .and(GRAPH_SYNC_JOB.KIND.eq("ENTITY_TYPE"))
                .and(GRAPH_SYNC_JOB.TARGET_ID.eq(typeId))
                .execute());
  }

  // ── enqueue ──

  @Test
  @DisplayName("enqueue_새_행은_PENDING_세대1")
  void enqueue_새_행은_PENDING_세대1() {
    repository().enqueue(ontologyId, 11L, 7L);

    RawJob row = rawJob(tenantId, ontologyId, 11L);
    assertThat(row).isNotNull();
    assertThat(row.tenantId()).as("tenant_id 는 DEFAULT 가 현재 컨텍스트 테넌트로 채운다").isEqualTo(tenantId);
    assertThat(row.status()).isEqualTo("PENDING");
    assertThat(row.attemptCount()).isZero();
    assertThat(row.generation()).isEqualTo(1);
    assertThat(row.requestedByUserId()).isEqualTo(7L);
    assertThat(row.claimedBy()).isNull();
    assertThat(row.claimedGeneration()).isNull();
    assertThat(Duration.between(row.nextAttemptAt(), Instant.now()).abs())
        .as("시각 왕복이 양방향으로 맞다(시간대 오해석 판별)")
        .isLessThan(Duration.ofMinutes(5));
  }

  @Test
  @DisplayName("enqueue_PENDING_이면_시도0_세대만_오른다")
  void enqueue_PENDING_이면_시도0_세대만_오른다() {
    repository().enqueue(ontologyId, 12L, 7L);
    GraphSyncJob job = claimOne(12L);
    repository().fail(job.id(), "i1", 3, Instant.now().plusSeconds(3600), "boom");
    assertThat(rawJob(tenantId, ontologyId, 12L).attemptCount()).isEqualTo(3);

    repository().enqueue(ontologyId, 12L, 8L);

    RawJob row = rawJob(tenantId, ontologyId, 12L);
    assertThat(row.status()).isEqualTo("PENDING");
    assertThat(row.attemptCount()).as("다시 편집하면 물러남이 풀린다").isZero();
    assertThat(row.nextAttemptAt()).as("다음 시도는 지금으로 당겨진다").isBefore(Instant.now().plusSeconds(60));
    assertThat(row.generation()).isEqualTo(2);
    assertThat(row.requestedByUserId()).isEqualTo(8L);
    assertThat(row.claimedBy()).isNull();
  }

  @Test
  @DisplayName("enqueue_RUNNING_이면_세대만_오르고_집힌_채다")
  void enqueue_RUNNING_이면_세대만_오르고_집힌_채다() {
    repository().enqueue(ontologyId, 13L, 7L);
    claimOne(13L);
    RawJob before = rawJob(tenantId, ontologyId, 13L);

    repository().enqueue(ontologyId, 13L, 9L);

    RawJob row = rawJob(tenantId, ontologyId, 13L);
    assertThat(row.status()).as("두 번째 실행이 겹치지 않게 집힌 채 둔다").isEqualTo("RUNNING");
    assertThat(row.generation()).isEqualTo(2);
    assertThat(row.claimedGeneration()).as("집을 때의 세대는 그대로").isEqualTo(1L);
    assertThat(row.claimedBy()).isEqualTo("i1");
    assertThat(row.claimedAt()).isEqualTo(before.claimedAt());
    assertThat(row.attemptCount()).isEqualTo(before.attemptCount());
    assertThat(row.requestedByUserId()).isEqualTo(9L);
  }

  @Test
  @DisplayName("enqueue_DONE_이면_대기로_시도0")
  void enqueue_DONE_이면_대기로_시도0() {
    repository().enqueue(ontologyId, 14L, 7L);
    GraphSyncJob job = claimOne(14L);
    repository().complete(job.id(), "i1");
    assertThat(rawJob(tenantId, ontologyId, 14L).status()).isEqualTo("DONE");

    repository().enqueue(ontologyId, 14L, 7L);

    RawJob row = rawJob(tenantId, ontologyId, 14L);
    assertThat(row.status()).isEqualTo("PENDING");
    assertThat(row.attemptCount()).isZero();
    assertThat(row.generation()).isEqualTo(2);
    assertThat(row.claimedBy()).isNull();
    assertThat(row.claimedGeneration()).isNull();
  }

  @Test
  @DisplayName("enqueue_같은_타입은_행이_하나다")
  void enqueue_같은_타입은_행이_하나다() {
    repository().enqueue(ontologyId, 15L, 7L);
    repository().enqueue(ontologyId, 15L, 7L);
    repository().enqueue(ontologyId, 16L, 7L);

    assertThat(repository().claimDue(Instant.now(), 100, "i1"))
        .extracting(GraphSyncJob::targetId)
        .containsExactlyInAnyOrder(15L, 16L);
  }

  // ── claimDue ──

  @Test
  @DisplayName("claimDue_집으면_RUNNING_이고_집을_때의_세대를_적는다")
  void claimDue_집으면_RUNNING_이고_집을_때의_세대를_적는다() {
    repository().enqueue(ontologyId, 21L, 7L);

    List<GraphSyncJob> claimed = repository().claimDue(Instant.now(), 10, "i1");

    assertThat(claimed).hasSize(1);
    GraphSyncJob job = claimed.get(0);
    assertThat(job.ontologyId()).isEqualTo(ontologyId);
    assertThat(job.targetId()).isEqualTo(21L);
    assertThat(job.attemptCount()).isZero();
    assertThat(job.claimedGeneration()).isEqualTo(1L);
    assertThat(job.requestedByUserId()).isEqualTo(7L);
    RawJob row = rawJob(tenantId, ontologyId, 21L);
    assertThat(row.status()).isEqualTo("RUNNING");
    assertThat(row.claimedBy()).isEqualTo("i1");
    assertThat(row.claimedAt()).isNotNull();
    assertThat(row.claimedGeneration()).isEqualTo(1L);
  }

  @Test
  @DisplayName("claimDue_두번째_호출은_이미_집힌_행을_못_집는다")
  void claimDue_두번째_호출은_이미_집힌_행을_못_집는다() {
    repository().enqueue(ontologyId, 22L, 7L);

    assertThat(repository().claimDue(Instant.now(), 10, "i1")).hasSize(1);
    assertThat(repository().claimDue(Instant.now(), 10, "i2")).isEmpty();
  }

  @Test
  @DisplayName("claimDue_다음시도_전은_안_집는다")
  void claimDue_다음시도_전은_안_집는다() {
    repository().enqueue(ontologyId, 23L, 7L);
    GraphSyncJob job = claimOne(23L);
    repository().fail(job.id(), "i1", 1, Instant.now().plusSeconds(3600), "boom");

    assertThat(repository().claimDue(Instant.now(), 10, "i2")).isEmpty();
    assertThat(repository().claimDue(Instant.now().plusSeconds(7200), 10, "i2"))
        .extracting(GraphSyncJob::id)
        .containsExactly(job.id());
  }

  @Test
  @DisplayName("claimDue_batchSize_만큼만_다음시도_순으로_집는다")
  void claimDue_batchSize_만큼만_다음시도_순으로_집는다() {
    // 타입 31 → 32 → 33 순으로 넣는다. 다음 시도 시각이 나중인 것이 뒤에 온다.
    repository().enqueue(ontologyId, 31L, 7L);
    repository().enqueue(ontologyId, 32L, 7L);
    repository().enqueue(ontologyId, 33L, 7L);

    List<GraphSyncJob> first = repository().claimDue(Instant.now(), 2, "i1");
    assertThat(first).hasSize(2);
    List<GraphSyncJob> second = repository().claimDue(Instant.now(), 2, "i1");
    assertThat(second).hasSize(1);
    assertThat(
            java.util.stream.Stream.concat(first.stream(), second.stream())
                .map(GraphSyncJob::targetId))
        .containsExactlyInAnyOrder(31L, 32L, 33L);
    assertThat(first)
        .extracting(GraphSyncJob::targetId)
        .as("먼저 넣은(다음 시도가 이른) 둘이 먼저 집힌다")
        .containsExactly(31L, 32L);
  }

  /** SKIP LOCKED — 두 스레드가 같은 행을 두 번 잡지 않는다. 각 스레드가 스스로 테넌트 스코프를 연다(워커와 같다). */
  @Test
  @DisplayName("claimDue_동시_호출은_한_행을_한_번만_집는다")
  void claimDue_동시_호출은_한_행을_한_번만_집는다() throws Exception {
    repository().enqueue(ontologyId, 34L, 7L);

    var pool = Executors.newFixedThreadPool(2);
    try {
      var f1 =
          CompletableFuture.supplyAsync(
              () ->
                  TenantContext.runScopedGet(
                      tenantId, () -> repository().claimDue(Instant.now(), 10, "i1")),
              pool);
      var f2 =
          CompletableFuture.supplyAsync(
              () ->
                  TenantContext.runScopedGet(
                      tenantId, () -> repository().claimDue(Instant.now(), 10, "i2")),
              pool);
      assertThat(f1.get().size() + f2.get().size())
          .as("0 이면 컨텍스트 배선 결함, 2 면 SKIP LOCKED 결함")
          .isEqualTo(1);
    } finally {
      pool.shutdown();
    }
  }

  // ── complete / fail ──

  @Test
  @DisplayName("complete_세대가_같으면_DONE")
  void complete_세대가_같으면_DONE() {
    repository().enqueue(ontologyId, 41L, 7L);
    GraphSyncJob job = claimOne(41L);
    repository().fail(job.id(), "i1", 2, Instant.now().minusSeconds(1), "old error");
    GraphSyncJob again = claimOne(41L);

    repository().complete(again.id(), "i1");

    RawJob row = rawJob(tenantId, ontologyId, 41L);
    assertThat(row.status()).isEqualTo("DONE");
    assertThat(row.claimedBy()).isNull();
    assertThat(row.claimedAt()).isNull();
    assertThat(row.claimedGeneration()).isNull();
    assertThat(row.lastError()).as("성공하면 지난 오류를 지운다").isNull();
  }

  @Test
  @DisplayName("complete_세대가_달라졌으면_PENDING_시도0")
  void complete_세대가_달라졌으면_PENDING_시도0() {
    repository().enqueue(ontologyId, 42L, 7L);
    GraphSyncJob job = claimOne(42L);
    repository().enqueue(ontologyId, 42L, 7L); // 실행 중 다시 편집 → 세대 2

    repository().complete(job.id(), "i1");

    RawJob row = rawJob(tenantId, ontologyId, 42L);
    assertThat(row.status()).isEqualTo("PENDING");
    assertThat(row.attemptCount()).isZero();
    assertThat(row.claimedBy()).isNull();
    assertThat(row.claimedGeneration()).isNull();
    assertThat(row.generation()).isEqualTo(2);
    assertThat(row.nextAttemptAt()).isBefore(Instant.now().plusSeconds(60));
    // 다시 집어 돌릴 수 있고, 이번에는 새 세대를 적는다.
    GraphSyncJob next = claimOne(42L);
    assertThat(next.claimedGeneration()).isEqualTo(2L);
  }

  @Test
  @DisplayName("claimed_by_다르면_complete_는_0건")
  void claimed_by_다르면_complete_는_0건() {
    repository().enqueue(ontologyId, 43L, 7L);
    GraphSyncJob job = claimOne(43L);

    repository().complete(job.id(), "다른-인스턴스");
    repository().fail(job.id(), "다른-인스턴스", 5, Instant.now().plusSeconds(3600), "x");

    RawJob row = rawJob(tenantId, ontologyId, 43L);
    assertThat(row.status()).as("집은 워커가 아니면 아무것도 바뀌지 않는다").isEqualTo("RUNNING");
    assertThat(row.claimedBy()).isEqualTo("i1");
    assertThat(row.attemptCount()).isZero();
    assertThat(row.lastError()).isNull();
  }

  @Test
  @DisplayName("RUNNING_이_아니면_complete_는_0건")
  void RUNNING_이_아니면_complete_는_0건() {
    repository().enqueue(ontologyId, 44L, 7L);
    GraphSyncJob job = claimOne(44L);
    repository().complete(job.id(), "i1"); // DONE

    repository().fail(job.id(), "i1", 5, Instant.now().plusSeconds(3600), "late");

    RawJob row = rawJob(tenantId, ontologyId, 44L);
    assertThat(row.status()).isEqualTo("DONE");
    assertThat(row.attemptCount()).isZero();
  }

  @Test
  @DisplayName("fail_세대가_같으면_시도와_다음시도_기록")
  void fail_세대가_같으면_시도와_다음시도_기록() {
    repository().enqueue(ontologyId, 51L, 7L);
    GraphSyncJob job = claimOne(51L);
    Instant next = Instant.now().plusSeconds(120);

    repository().fail(job.id(), "i1", 3, next, "연결 실패");

    RawJob row = rawJob(tenantId, ontologyId, 51L);
    assertThat(row.status()).isEqualTo("PENDING");
    assertThat(row.attemptCount()).isEqualTo(3);
    assertThat(Duration.between(row.nextAttemptAt(), next).abs()).isLessThan(Duration.ofSeconds(1));
    assertThat(row.lastError()).isEqualTo("연결 실패");
    assertThat(row.lastErrorAt()).isNotNull();
    assertThat(row.claimedBy()).isNull();
    assertThat(row.claimedAt()).isNull();
    assertThat(row.claimedGeneration()).isNull();
  }

  @Test
  @DisplayName("fail_세대가_달라졌으면_시도0_즉시대기")
  void fail_세대가_달라졌으면_시도0_즉시대기() {
    repository().enqueue(ontologyId, 52L, 7L);
    GraphSyncJob job = claimOne(52L);
    repository().enqueue(ontologyId, 52L, 7L); // 실행 중 다시 편집

    repository().fail(job.id(), "i1", 4, Instant.now().plusSeconds(3600), "boom");

    RawJob row = rawJob(tenantId, ontologyId, 52L);
    assertThat(row.status()).isEqualTo("PENDING");
    assertThat(row.attemptCount()).as("옛 세대의 실패는 새 편집의 시도에 세지 않는다").isZero();
    assertThat(row.nextAttemptAt()).as("물러남 없이 즉시 다시 돈다").isBefore(Instant.now().plusSeconds(60));
    assertThat(row.claimedBy()).isNull();
    assertThat(repository().claimDue(Instant.now(), 10, "i2")).hasSize(1);
  }

  /** 오류 문구는 외부 응답이라 길이를 통제할 수 없다 — Tibero 바이트 한도를 넘어도 기록은 남아야 한다(WD-728). */
  @Test
  @DisplayName("fail_한도를_넘는_오류도_저장되고_접두어로_남는다")
  void fail_한도를_넘는_오류도_저장되고_접두어로_남는다() {
    repository().enqueue(ontologyId, 53L, 7L);
    GraphSyncJob job = claimOne(53L);
    String error = LongTextAssertions.overVarchar2Limit();

    repository().fail(job.id(), "i1", 1, Instant.now().plusSeconds(60), error);

    assertThat(rawJob(tenantId, ontologyId, 53L).attemptCount()).isEqualTo(1);
    LongTextAssertions.assertStoredPrefix(rawJob(tenantId, ontologyId, 53L).lastError(), error);
  }

  // ── reclaimZombies / countStuck ──

  @Test
  @DisplayName("reclaimZombies_lease_지난_RUNNING_만_대기로")
  void reclaimZombies_lease_지난_RUNNING_만_대기로() {
    repository().enqueue(ontologyId, 61L, 7L); // lease 지남
    repository().enqueue(ontologyId, 62L, 7L); // 방금 집힘
    claimAll();
    repository().enqueue(ontologyId, 63L, 7L); // 대기 중(집지 않음)
    backdateClaim(ontologyId, 61L, Instant.now().minusSeconds(3600));

    int reclaimed = repository().reclaimZombies(Instant.now().minusSeconds(600));

    assertThat(reclaimed).isEqualTo(1);
    RawJob zombie = rawJob(tenantId, ontologyId, 61L);
    assertThat(zombie.status()).isEqualTo("PENDING");
    assertThat(zombie.claimedBy()).isNull();
    assertThat(zombie.claimedAt()).isNull();
    assertThat(zombie.claimedGeneration()).isNull();
    assertThat(rawJob(tenantId, ontologyId, 62L).status()).isEqualTo("RUNNING");
    assertThat(rawJob(tenantId, ontologyId, 63L).status()).isEqualTo("PENDING");
  }

  @Test
  @DisplayName("reclaimZombies_는_시도_횟수를_유지한다")
  void reclaimZombies_는_시도_횟수를_유지한다() {
    repository().enqueue(ontologyId, 64L, 7L);
    GraphSyncJob first = claimOne(64L);
    repository().fail(first.id(), "i1", 5, Instant.now().minusSeconds(1), "boom");
    claimOne(64L);
    backdateClaim(ontologyId, 64L, Instant.now().minusSeconds(3600));

    repository().reclaimZombies(Instant.now().minusSeconds(600));

    assertThat(rawJob(tenantId, ontologyId, 64L).attemptCount()).isEqualTo(5);
  }

  @Test
  @DisplayName("countStuck_시도_11은_세고_10은_안_센다")
  void countStuck_시도_11은_세고_10은_안_센다() {
    repository().enqueue(ontologyId, 71L, 7L);
    repository().enqueue(ontologyId, 72L, 7L);
    repository().enqueue(ontologyId, 73L, 7L);
    var claimed = claimAll();
    GraphSyncJob a = claimed.get(71L);
    GraphSyncJob b = claimed.get(72L);
    repository().complete(claimed.get(73L).id(), "i1"); // 끝난 행은 세지 않는다
    repository().fail(a.id(), "i1", 11, Instant.now().plusSeconds(3600), "x");
    repository().fail(b.id(), "i1", 10, Instant.now().plusSeconds(3600), "x");

    assertThat(repository().countStuck(10)).isEqualTo(1);
  }

  @Test
  @DisplayName("countStuck_는_PENDING_만_센다")
  void countStuck_는_PENDING_만_센다() {
    repository().enqueue(ontologyId, 74L, 7L);
    GraphSyncJob a = claimOne(74L);
    repository().fail(a.id(), "i1", 12, Instant.now().minusSeconds(1), "x");
    assertThat(repository().countStuck(10)).isEqualTo(1);

    claimOne(74L); // RUNNING
    assertThat(repository().countStuck(10)).isZero();
  }

  // ── 테넌트 격리 ──

  @Test
  @DisplayName("다른_테넌트_행은_보이지_않는다")
  void 다른_테넌트_행은_보이지_않는다() {
    repository().enqueue(ontologyId, 81L, 7L);
    GraphSyncJob job = claimOne(81L);
    repository().fail(job.id(), "i1", 20, Instant.now().minusSeconds(1), "x");

    long otherTenant = createTenant("graph-sync-other");
    try {
      TenantContext.runScopedGet(
          otherTenant,
          () -> {
            assertThat(repository().claimDue(Instant.now(), 10, "i2")).as("집기").isEmpty();
            assertThat(repository().countStuck(10)).as("적체 집계").isZero();
            assertThat(repository().reclaimZombies(Instant.now().plusSeconds(60)))
                .as("회수")
                .isZero();
            repository().complete(job.id(), "i1"); // 남의 행이라 0건
            return null;
          });
    } finally {
      cleanupTenant(otherTenant);
    }
    assertThat(rawJob(tenantId, ontologyId, 81L).status()).isEqualTo("PENDING");
    // 내 테넌트에서는 그대로 보인다.
    assertThat(repository().countStuck(10)).isEqualTo(1);
  }

  /** 같은 타입 id 라도 온톨로지가 다르면 별개 행이다(유일키 (tenant, ontology, type)). */
  @Test
  @DisplayName("온톨로지가_다르면_같은_타입_id_도_별개_행")
  void 온톨로지가_다르면_같은_타입_id_도_별개_행() {
    long other = createOntology(tenantId, "gs-other-" + TenantRlsTestSupport.nextTenantId());
    repository().enqueue(ontologyId, 91L, 7L);
    repository().enqueue(other, 91L, 7L);

    assertThat(repository().claimDue(Instant.now(), 10, "i1"))
        .extracting(GraphSyncJob::ontologyId)
        .containsExactlyInAnyOrder(ontologyId, other);
  }

  // ── 관계 작업(WD-1673) ──

  @Test
  @DisplayName("enqueueRelation_새행_종류와옛이름이적힌다")
  void enqueueRelation_새행_종류와옛이름이적힌다() {
    repository().enqueueRelation(ontologyId, 501L, "옛이름", 11L, 12L, 7L);

    GraphSyncJob job = claimOne(501L);

    assertThat(job.kind()).isEqualTo(GraphSyncKind.RELATION);
    assertThat(job.oldName()).isEqualTo("옛이름");
    assertThat(job.subjectTypeId()).isEqualTo(11L);
    assertThat(job.objectTypeId()).isEqualTo(12L);
    assertThat(job.requestedByUserId()).isEqualTo(7L);
  }

  @Test
  @DisplayName("enqueueRelation_대기중재편집_옛이름을유지한다")
  void enqueueRelation_대기중재편집_옛이름을유지한다() {
    repository().enqueueRelation(ontologyId, 502L, "A", 11L, 12L, 7L);
    repository().enqueueRelation(ontologyId, 502L, "B", 21L, 22L, 7L);

    GraphSyncJob job = claimOne(502L);

    // 처음 이름 A 와 처음 끝점이 남아야 ai-agent 가 아직 그래프에 있는 옛 간선을 찾는다.
    assertThat(job.oldName()).isEqualTo("A");
    assertThat(job.subjectTypeId()).isEqualTo(11L);
    assertThat(job.objectTypeId()).isEqualTo(12L);
    assertThat(rawJob(tenantId, ontologyId, "RELATION", 502L).generation()).isEqualTo(2L);
  }

  @Test
  @DisplayName("enqueueRelation_완료뒤재편집_새옛이름으로덮는다")
  void enqueueRelation_완료뒤재편집_새옛이름으로덮는다() {
    repository().enqueueRelation(ontologyId, 503L, "A", 11L, 12L, 7L);
    claimOne(503L);
    repository().complete(rawIdOf(503L), "i1");
    assertThat(rawJob(tenantId, ontologyId, "RELATION", 503L).status()).isEqualTo("DONE");

    repository().enqueueRelation(ontologyId, 503L, "B", 21L, 22L, 7L);

    GraphSyncJob job = claimOne(503L);
    assertThat(job.oldName()).isEqualTo("B");
    assertThat(job.subjectTypeId()).isEqualTo(21L);
    assertThat(job.objectTypeId()).isEqualTo(22L);
  }

  @Test
  @DisplayName("enqueueRelation_실행중재편집_옛이름과상태유지세대만오른다")
  void enqueueRelation_실행중재편집_옛이름과상태유지세대만오른다() {
    repository().enqueueRelation(ontologyId, 504L, "A", 11L, 12L, 7L);
    claimOne(504L);

    repository().enqueueRelation(ontologyId, 504L, "B", 21L, 22L, 7L);

    RawJob row = rawJob(tenantId, ontologyId, "RELATION", 504L);
    assertThat(row.status()).isEqualTo("RUNNING");
    assertThat(row.generation()).isEqualTo(2L);
    assertThat(row.oldName()).isEqualTo("A");
    assertThat(row.subjectTypeId()).isEqualTo(11L);
    assertThat(row.objectTypeId()).isEqualTo(12L);
  }

  @Test
  @DisplayName("같은id의엔티티타입과관계는_별개행이다")
  void 같은id의엔티티타입과관계는_별개행이다() {
    repository().enqueue(ontologyId, 505L, 7L);
    repository().enqueueRelation(ontologyId, 505L, "A", 11L, 12L, 7L);

    assertThat(rawJob(tenantId, ontologyId, "ENTITY_TYPE", 505L)).isNotNull();
    assertThat(rawJob(tenantId, ontologyId, "RELATION", 505L)).isNotNull();
    assertThat(repository().claimDue(Instant.now(), 100, "i1"))
        .filteredOn(j -> j.ontologyId() == ontologyId)
        .hasSize(2);
  }

  @Test
  @DisplayName("기존엔티티타입작업은_kind가ENTITY_TYPE이다")
  void 기존엔티티타입작업은_kind가ENTITY_TYPE이다() {
    repository().enqueue(ontologyId, 506L, 7L);

    GraphSyncJob job = claimOne(506L);

    assertThat(job.kind()).isEqualTo(GraphSyncKind.ENTITY_TYPE);
    assertThat(job.oldName()).isNull();
    assertThat(job.subjectTypeId()).isNull();
    assertThat(job.objectTypeId()).isNull();
  }

  /** 이 온톨로지 관계 작업 행의 id — complete 호출용(작업 id 는 claim 결과에서 얻는다). */
  private long rawIdOf(long relationId) {
    return inTenantFixture(
        tenantId,
        () ->
            dsl.select(GRAPH_SYNC_JOB.ID)
                .from(GRAPH_SYNC_JOB)
                .where(GRAPH_SYNC_JOB.ONTOLOGY_ID.eq(ontologyId))
                .and(GRAPH_SYNC_JOB.KIND.eq("RELATION"))
                .and(GRAPH_SYNC_JOB.TARGET_ID.eq(relationId))
                .fetchOne(GRAPH_SYNC_JOB.ID));
  }

  /** 대기 중인 이 온톨로지의 작업을 모두 집어 타입 id → 작업으로 돌려준다(인스턴스 id 는 i1). */
  private java.util.Map<Long, GraphSyncJob> claimAll() {
    var result = new java.util.HashMap<Long, GraphSyncJob>();
    for (GraphSyncJob j : repository().claimDue(Instant.now(), 100, "i1")) {
      if (j.ontologyId() == ontologyId) result.put(j.targetId(), j);
    }
    return result;
  }

  /** 타입 하나를 집어 돌려준다(인스턴스 id 는 i1). 대기 행이 없으면 실패한다. */
  private GraphSyncJob claimOne(long typeId) {
    return repository().claimDue(Instant.now(), 100, "i1").stream()
        .filter(j -> j.ontologyId() == ontologyId && j.targetId() == typeId)
        .findFirst()
        .orElseThrow(() -> new AssertionError("집을 대기 행이 없다: type=" + typeId));
  }
}
