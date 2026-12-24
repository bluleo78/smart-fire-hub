package com.smartfirehub.ontology.tablesync.repository;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.ontology.tablesync.TableGraphSyncJob;
import com.smartfirehub.ontology.tablesync.TableGraphSyncRow;
import com.smartfirehub.ontology.tablesync.TableGraphSyncState;
import com.smartfirehub.securitylevel.access.Clearance;
import com.smartfirehub.securitylevel.access.DatasetVisibility;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 표 그래프 반영 작업 저장소(WD-1833) 계약 테스트 — 구현(jOOQ·MyBatis PG)마다 하위 클래스로 실행한다.
 *
 * <p>스펙 「상태 규칙」을 한 줄씩 고정한다. 공유 테스트 DB 의 남의 행을 건드리지 않도록 이 테스트가 만든 스크래치 테넌트에서 돈다. 행의 원시 상태는 SQL 로 직접
 * 읽는다(저장소 반환값은 일부 열만 담는다).
 */
public abstract class TableGraphSyncRepositoryContractTest extends IntegrationTestBase {

  /** 계약 대상 저장소 — 구현별 하위 클래스가 제공한다. */
  protected abstract TableGraphSyncRepository repository();

  @Autowired private DSLContext dsl;
  @Autowired private TransactionTemplate tx;

  private long tenantId;
  private long userId;
  private long ontologyId;
  private final List<Long> extraTenants = new ArrayList<>();
  private int sequence;

  /** 작업 행의 원시 상태. */
  private record Raw(
      String status,
      long generation,
      Long claimedGeneration,
      String claimToken,
      Instant heartbeatAt,
      int attemptCount,
      Instant firstRequestedAt,
      Instant nextAttemptAt,
      Long rowCount,
      long progressRows,
      String lastError,
      Instant lastSyncedAt,
      Long lastChangedBy) {}

  @BeforeEach
  void createScratchTenant() {
    tenantId = TenantRlsTestSupport.createActiveTenant(dsl, "table-sync");
    userId = TenantRlsTestSupport.insertUser(dsl, "tablesync");
    TenantContext.set(tenantId);
    ontologyId = insertOntology(tenantId);
  }

  @AfterEach
  void cleanupScratchTenant() {
    List<Long> tenants = new ArrayList<>(extraTenants);
    tenants.add(tenantId);
    for (Long id : tenants) {
      inTenantFixture(
          id,
          () -> {
            TenantRlsTestSupport.deleteOntologyGraphCascade(dsl, id);
            dsl.execute("delete from dataset where tenant_id = ?", id);
          });
      TenantRlsTestSupport.deleteTenants(dsl, id);
    }
    TenantRlsTestSupport.deleteUser(dsl, userId);
  }

  // ── 픽스처 ──

  private long insertOntology(long forTenant) {
    return inTenantFixture(
        forTenant,
        () ->
            (Long)
                dsl.fetchValue(
                    "insert into ontology (domain, status) values (?, 'active') returning id",
                    "ts-" + TenantRlsTestSupport.nextTenantId()));
  }

  private long insertDataset(long forTenant) {
    String table = "ts_" + TenantRlsTestSupport.nextTenantId() + "_" + (sequence++);
    return inTenantFixture(
        forTenant,
        () ->
            (Long)
                dsl.fetchValue(
                    "insert into dataset (name, table_name, storage_type, origin_type, created_by)"
                        + " values (?, ?, 'TABLE', 'SOURCE', ?) returning id",
                    table,
                    table,
                    userId));
  }

  private void insertMapping(long forTenant, long datasetId, long forOntology, String status) {
    inTenantFixture(
        forTenant,
        () ->
            dsl.execute(
                "insert into dataset_mapping (dataset_id, ontology_id, spec, status)"
                    + " values (?, ?, '{}'::jsonb, ?)",
                datasetId,
                forOntology,
                status));
  }

  /** 활성 매핑이 있는 데이터셋. */
  private long mappedDataset() {
    long id = insertDataset(tenantId);
    insertMapping(tenantId, id, ontologyId, "active");
    return id;
  }

  private Raw raw(long datasetId) {
    return inTenantFixture(
        tenantId,
        () -> {
          Record r = dsl.fetchOne("select * from table_graph_sync where dataset_id = ?", datasetId);
          if (r == null) return null;
          return new Raw(
              r.get("status", String.class),
              r.get("generation", Long.class),
              r.get("claimed_generation", Long.class),
              r.get("claim_token", String.class),
              instant(r, "heartbeat_at"),
              r.get("attempt_count", Integer.class),
              instant(r, "first_requested_at"),
              instant(r, "next_attempt_at"),
              r.get("row_count", Long.class),
              r.get("progress_rows", Long.class),
              r.get("last_error", String.class),
              instant(r, "last_synced_at"),
              r.get("last_changed_by", Long.class));
        });
  }

  private static Instant instant(Record r, String column) {
    OffsetDateTime value = r.get(column, OffsetDateTime.class);
    return value == null ? null : value.toInstant();
  }

  /** 시각 열을 시험이 원하는 값으로 바꾼다. 열 이름은 시험 안의 고정 문자열이다. */
  private void setTime(long datasetId, String column, Instant value) {
    inTenantFixture(
        tenantId,
        () ->
            dsl.execute(
                "update table_graph_sync set " + column + " = ?::timestamptz where dataset_id = ?",
                value.atOffset(ZoneOffset.UTC).toString(),
                datasetId));
  }

  /** 등록하고 곧바로 집는다(다른 대기 행이 없어야 한다). */
  private TableGraphSyncJob requestAndClaim(long datasetId) {
    repository().request(datasetId, userId, Instant.now());
    TableGraphSyncJob job =
        repository().claimDue(Instant.now().plusSeconds(60), null).orElseThrow();
    assertThat(job.datasetId()).isEqualTo(datasetId);
    return job;
  }

  private static void assertNear(Instant actual, Instant expected) {
    assertThat(Duration.between(actual, expected).abs()).isLessThan(Duration.ofSeconds(2));
  }

  // ── 등록 ──

  @Test
  void request_새_행은_PENDING_이고_10초_뒤에_돈다() {
    long ds = mappedDataset();
    Instant now = Instant.now();

    assertThat(repository().request(ds, userId, now)).isTrue();

    Raw row = raw(ds);
    assertThat(row.status()).isEqualTo("PENDING");
    assertThat(row.attemptCount()).isZero();
    assertThat(row.lastChangedBy()).isEqualTo(userId);
    assertNear(row.firstRequestedAt(), now);
    assertNear(row.nextAttemptAt(), now.plusSeconds(10));
  }

  @Test
  void request_활성_매핑이_없으면_false_이고_행이_없다() {
    long draft = insertDataset(tenantId);
    insertMapping(tenantId, draft, ontologyId, "draft");
    long none = insertDataset(tenantId);

    assertThat(repository().request(draft, userId, Instant.now())).isFalse();
    assertThat(repository().request(none, userId, Instant.now())).isFalse();
    assertThat(repository().request(-1L, userId, Instant.now())).isFalse();
    assertThat(raw(draft)).isNull();
    assertThat(raw(none)).isNull();
    assertThat(repository().hasActiveMapping(draft)).isFalse();
    assertThat(repository().hasActiveMapping(mappedDataset())).isTrue();
  }

  @Test
  void request_이어지면_10초씩_미루되_첫_요청_30초를_넘지_않는다() {
    long ds = mappedDataset();
    Instant first = Instant.now();
    repository().request(ds, userId, first);
    long generation = raw(ds).generation();

    repository().request(ds, null, first.plusSeconds(8));
    assertNear(raw(ds).nextAttemptAt(), first.plusSeconds(18));
    repository().request(ds, null, first.plusSeconds(25));

    Raw row = raw(ds);
    assertNear(row.nextAttemptAt(), first.plusSeconds(30));
    assertNear(row.firstRequestedAt(), first);
    assertThat(row.generation()).isEqualTo(generation + 2);
    assertThat(row.lastChangedBy()).as("요청자가 없으면 적힌 값을 덮지 않는다").isEqualTo(userId);
  }

  @Test
  void request_RUNNING_이면_세대만_올리고_row_count_를_비운다() {
    long ds = mappedDataset();
    TableGraphSyncJob job = requestAndClaim(ds);
    repository().saveRowCount(ds, job.claimToken(), 20_000);
    Raw before = raw(ds);

    repository().request(ds, userId, Instant.now().plusSeconds(100));

    Raw row = raw(ds);
    assertThat(row.status()).isEqualTo("RUNNING");
    assertThat(row.claimToken()).isEqualTo(job.claimToken());
    assertThat(row.generation()).isEqualTo(before.generation() + 1);
    assertThat(row.claimedGeneration()).isEqualTo(before.claimedGeneration());
    assertThat(row.nextAttemptAt()).isEqualTo(before.nextAttemptAt());
    assertThat(row.rowCount()).isNull();
  }

  @Test
  void request_실패_대기_중이면_세대만_올리고_실패_표시와_물러남을_지킨다() {
    long ds = mappedDataset();
    TableGraphSyncJob job = requestAndClaim(ds);
    Instant retryAt = Instant.now().plusSeconds(600);
    repository().fail(ds, job.claimToken(), Instant.now(), retryAt, "boom");
    long generation = raw(ds).generation();

    repository().request(ds, userId, Instant.now());

    Raw row = raw(ds);
    assertThat(row.generation()).isEqualTo(generation + 1);
    assertThat(row.status()).isEqualTo("PENDING");
    assertThat(row.lastError()).isEqualTo("boom");
    assertThat(row.attemptCount()).isEqualTo(1);
    assertNear(row.nextAttemptAt(), retryAt);
  }

  @Test
  void request_DONE_이면_대기로_돌리고_첫_요청_시각을_새로_잡는다() {
    long ds = mappedDataset();
    TableGraphSyncJob job = requestAndClaim(ds);
    repository().complete(ds, job.claimToken(), Instant.now());
    Instant later = Instant.now().plusSeconds(1_000);

    repository().request(ds, userId, later);

    Raw row = raw(ds);
    assertThat(row.status()).isEqualTo("PENDING");
    assertNear(row.firstRequestedAt(), later);
    assertNear(row.nextAttemptAt(), later.plusSeconds(10));
  }

  @Test
  void request_비우기가_데이터셋_행을_쥔_동안_새_행_등록이_겹쳐도_교착하지_않는다() throws Exception {
    long ds = mappedDataset();
    ExecutorService pool = Executors.newFixedThreadPool(2);
    CountDownLatch locked = new CountDownLatch(1);
    CountDownLatch otherStarted = new CountDownLatch(1);
    try {
      // 비우기·교체: 데이터셋 행을 FOR UPDATE 로 쥔 채 본문 끝에서 등록한다.
      CompletableFuture<Boolean> truncating =
          CompletableFuture.supplyAsync(
              () ->
                  TenantContext.runScopedGet(
                      tenantId,
                      () ->
                          tx.execute(
                              s -> {
                                dsl.fetch("select id from dataset where id = ? for update", ds);
                                locked.countDown();
                                await(otherStarted);
                                pause(700);
                                return repository().request(ds, userId, Instant.now());
                              })),
              pool);
      CompletableFuture<Boolean> other =
          CompletableFuture.supplyAsync(
              () -> {
                await(locked);
                otherStarted.countDown();
                return TenantContext.runScopedGet(
                    tenantId, () -> repository().request(ds, userId, Instant.now()));
              },
              pool);

      assertThat(truncating.get(20, TimeUnit.SECONDS)).isTrue();
      assertThat(other.get(20, TimeUnit.SECONDS)).isTrue();
      assertThat(raw(ds).status()).isEqualTo("PENDING");
    } finally {
      pool.shutdownNow();
    }
  }

  // ── 집기·임대 ──

  @Test
  void claimDue_때가_된_행을_한_건_집고_token_과_세대를_적는다() {
    long ds = mappedDataset();
    Instant now = Instant.now();
    repository().request(ds, userId, now);
    assertThat(repository().claimDue(now.plusSeconds(5), null)).isEmpty();

    TableGraphSyncJob job = repository().claimDue(now.plusSeconds(11), null).orElseThrow();

    Raw row = raw(ds);
    assertThat(job.datasetId()).isEqualTo(ds);
    assertThat(job.attemptCount()).isZero();
    assertThat(job.rowCount()).isNull();
    assertThat(row.status()).isEqualTo("RUNNING");
    assertThat(row.claimToken()).isEqualTo(job.claimToken()).hasSize(36);
    assertThat(row.claimedGeneration()).isEqualTo(row.generation());
    assertThat(row.progressRows()).isZero();
    assertNear(row.heartbeatAt(), now.plusSeconds(11));
    assertThat(repository().claimDue(now.plusSeconds(60), null)).as("동시에 하나만 돈다").isEmpty();
  }

  @Test
  void claimDue_배포_시드_행은_맨_뒤에_집는다() {
    long seed = mappedDataset();
    inTenantFixture(
        tenantId,
        () ->
            dsl.execute(
                "insert into table_graph_sync (dataset_id, first_requested_at, next_attempt_at)"
                    + " values (?, now() - interval '1 hour', now() - interval '1 hour')",
                seed));
    long edited = mappedDataset();
    repository().request(edited, userId, Instant.now());
    Instant due = Instant.now().plusSeconds(60);

    assertThat(repository().claimDue(due, null).orElseThrow().datasetId()).isEqualTo(edited);
    assertThat(repository().claimDue(due, null).orElseThrow().datasetId()).isEqualTo(seed);
  }

  @Test
  void claimDue_최대_행_수를_주면_큰_표는_건너뛰고_모르는_크기는_집는다() {
    long big = mappedDataset();
    TableGraphSyncJob job = requestAndClaim(big);
    repository().saveRowCount(big, job.claimToken(), 10_001);
    assertThat(repository().release(big, job.claimToken(), Instant.now())).isTrue();
    Instant due = Instant.now().plusSeconds(60);

    assertThat(repository().claimDue(due, 10_000L)).isEmpty();
    TableGraphSyncJob again = repository().claimDue(due, null).orElseThrow();
    assertThat(again.rowCount()).isEqualTo(10_001L);

    long small = mappedDataset();
    repository().request(small, userId, Instant.now());
    assertThat(repository().claimDue(due, 10_000L).orElseThrow().datasetId()).isEqualTo(small);
  }

  @Test
  void claimDue_는_다른_트랜잭션이_쥔_행을_기다리지_않는다() throws Exception {
    long ds = mappedDataset();
    repository().request(ds, userId, Instant.now());
    Instant later = Instant.now().plusSeconds(3_600);

    Optional<TableGraphSyncJob> claimed =
        whileRowLocked(ds, () -> repository().claimDue(later, null));

    assertThat(claimed).isEmpty();
    assertThat(repository().claimDue(later, null)).as("잠금이 풀리면 집힌다").isPresent();
  }

  @Test
  void reclaimStale_은_다른_트랜잭션이_쥔_행을_기다리지_않는다() throws Exception {
    long ds = mappedDataset();
    requestAndClaim(ds);
    Instant now = Instant.now();
    // 회수 대상(RUNNING·심장박동 만료)인 행을 잠가야 「건너뜀」이 확인된다.
    setTime(ds, "heartbeat_at", now.minusSeconds(200));
    Instant staleBefore = now.minusSeconds(180);

    int reclaimed = whileRowLocked(ds, () -> repository().reclaimStale(staleBefore, now));

    assertThat(reclaimed).isZero();
    assertThat(repository().reclaimStale(staleBefore, now)).as("잠금이 풀리면 회수한다").isEqualTo(1);
  }

  /** 다른 트랜잭션이 작업 행을 FOR UPDATE 로 쥔 동안 호출을 별도 스레드에서 돌린다. 잠긴 행을 기다리는 구현은 멈추므로 시간 제한으로 실패시킨다. */
  private <T> T whileRowLocked(long datasetId, Supplier<T> call) throws Exception {
    ExecutorService pool = Executors.newFixedThreadPool(2);
    CountDownLatch locked = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    try {
      CompletableFuture<Void> holder =
          CompletableFuture.runAsync(
              () ->
                  TenantContext.runScoped(
                      tenantId,
                      () ->
                          tx.executeWithoutResult(
                              s -> {
                                dsl.fetch(
                                    "select id from table_graph_sync where dataset_id = ? for"
                                        + " update",
                                    datasetId);
                                locked.countDown();
                                await(release);
                              })),
              pool);
      await(locked);
      T result =
          CompletableFuture.supplyAsync(() -> TenantContext.runScopedGet(tenantId, call), pool)
              .get(5, TimeUnit.SECONDS);
      release.countDown();
      holder.get(10, TimeUnit.SECONDS);
      return result;
    } finally {
      release.countDown();
      pool.shutdown();
      pool.awaitTermination(10, TimeUnit.SECONDS);
    }
  }

  @Test
  void claimDataset_행이_없으면_만들고_도는_중이면_비고_만료됐으면_빼앗는다() {
    long ds = mappedDataset();
    Instant now = Instant.now();

    TableGraphSyncJob first =
        repository().claimDataset(ds, now, now.minusSeconds(180)).orElseThrow();

    assertThat(raw(ds).status()).isEqualTo("RUNNING");
    assertThat(repository().claimDataset(ds, now, now.minusSeconds(180))).isEmpty();
    setTime(ds, "heartbeat_at", now.minusSeconds(200));
    TableGraphSyncJob second =
        repository().claimDataset(ds, now, now.minusSeconds(180)).orElseThrow();
    assertThat(second.claimToken()).isNotEqualTo(first.claimToken());
    assertThat(repository().claimDataset(-1L, now, now)).isEmpty();
  }

  @Test
  void claimDataset_PENDING_과_DONE_은_시각과_상관없이_집는다() {
    long ds = mappedDataset();
    Instant now = Instant.now();
    repository().request(ds, userId, now);

    TableGraphSyncJob job = repository().claimDataset(ds, now, now.minusSeconds(180)).orElseThrow();
    repository().complete(ds, job.claimToken(), now);

    assertThat(repository().claimDataset(ds, now, now.minusSeconds(180))).isPresent();
  }

  @Test
  void token_이_다르면_심장박동도_끝내기도_0건이다() {
    long ds = mappedDataset();
    TableGraphSyncJob job = requestAndClaim(ds);
    Raw before = raw(ds);
    Instant now = Instant.now();
    String stale = "00000000-0000-0000-0000-000000000000";

    assertThat(repository().heartbeat(ds, stale, now, 5)).isFalse();
    assertThat(repository().saveRowCount(ds, stale, 5)).isFalse();
    assertThat(repository().release(ds, stale, now)).isFalse();
    assertThat(repository().complete(ds, stale, now)).isFalse();
    assertThat(repository().requeue(ds, stale, now)).isFalse();
    assertThat(repository().fail(ds, stale, now, now, "x")).isFalse();
    assertThat(raw(ds)).isEqualTo(before);

    assertThat(repository().heartbeat(ds, job.claimToken(), now.plusSeconds(20), 400)).isTrue();
    assertThat(raw(ds).progressRows()).isEqualTo(400);
    assertNear(raw(ds).heartbeatAt(), now.plusSeconds(20));
    assertThat(repository().complete(ds, job.claimToken(), now)).isTrue();
    assertThat(repository().heartbeat(ds, job.claimToken(), now, 1)).isFalse();
  }

  // ── 끝내기 ──

  @Test
  void complete_같은_세대면_DONE_이고_오류와_시도를_지운다() {
    long ds = mappedDataset();
    TableGraphSyncJob job = requestAndClaim(ds);
    repository().fail(ds, job.claimToken(), Instant.now(), Instant.now(), "boom");
    TableGraphSyncJob again =
        repository().claimDue(Instant.now().plusSeconds(1), null).orElseThrow();
    Instant now = Instant.now();

    assertThat(repository().complete(ds, again.claimToken(), now)).isTrue();

    Raw row = raw(ds);
    assertThat(row.status()).isEqualTo("DONE");
    assertThat(row.claimToken()).isNull();
    assertThat(row.lastError()).isNull();
    assertThat(row.attemptCount()).isZero();
    assertNear(row.lastSyncedAt(), now);
  }

  @Test
  void complete_도는_중_편집됐으면_5초_뒤_다시_돈다() {
    long ds = mappedDataset();
    TableGraphSyncJob job = requestAndClaim(ds);
    repository().request(ds, userId, Instant.now());
    Instant now = Instant.now().plusSeconds(50);

    assertThat(repository().complete(ds, job.claimToken(), now)).isTrue();

    Raw row = raw(ds);
    assertThat(row.status()).isEqualTo("PENDING");
    assertThat(row.lastError()).isNull();
    assertNear(row.firstRequestedAt(), now);
    assertNear(row.nextAttemptAt(), now.plusSeconds(5));
    assertNear(row.lastSyncedAt(), now);
  }

  @Test
  void completeWithoutSync_는_complete_처럼_닫되_반영_시각을_바꾸지_않는다() {
    long ds = mappedDataset();
    Instant synced = Instant.now().minusSeconds(3_600);
    repository().complete(ds, requestAndClaim(ds).claimToken(), synced);
    TableGraphSyncJob failed = requestAndClaim(ds);
    repository().fail(ds, failed.claimToken(), Instant.now(), Instant.now(), "boom");
    TableGraphSyncJob same =
        repository().claimDue(Instant.now().plusSeconds(1), null).orElseThrow();
    Instant now = Instant.now();

    assertThat(repository().completeWithoutSync(ds, "other", now)).isFalse();
    assertThat(repository().completeWithoutSync(ds, same.claimToken(), now)).isTrue();

    Raw done = raw(ds);
    assertThat(done.status()).isEqualTo("DONE");
    assertThat(done.lastError()).isNull();
    assertThat(done.attemptCount()).isZero();
    assertNear(done.lastSyncedAt(), synced);

    // 도는 중 편집됐으면 complete 와 같이 다시 돈다.
    TableGraphSyncJob edited = requestAndClaim(ds);
    repository().request(ds, userId, Instant.now());
    assertThat(repository().completeWithoutSync(ds, edited.claimToken(), now)).isTrue();
    assertThat(raw(ds).status()).isEqualTo("PENDING");
    assertNear(raw(ds).lastSyncedAt(), synced);
  }

  @Test
  void requeue_오류_없이_대기로_돌리고_첫_요청_시각을_새로_잡고_시도_횟수는_둔다() {
    long ds = mappedDataset();
    TableGraphSyncJob failed = requestAndClaim(ds);
    repository().fail(ds, failed.claimToken(), Instant.now(), Instant.now(), "boom");
    TableGraphSyncJob job = repository().claimDue(Instant.now().plusSeconds(1), null).orElseThrow();
    setTime(ds, "first_requested_at", Instant.now().minusSeconds(3_600));
    Instant next = Instant.now().plusSeconds(30);

    assertThat(repository().requeue(ds, job.claimToken(), next)).isTrue();

    Raw row = raw(ds);
    assertThat(row.status()).isEqualTo("PENDING");
    assertThat(row.lastError()).isNull();
    assertThat(row.claimToken()).isNull();
    assertThat(row.lastSyncedAt()).isNull();
    assertThat(row.attemptCount()).as("실패와 미완이 번갈아 나와도 물러남이 처음부터 다시 시작하지 않는다").isEqualTo(1);
    assertNear(row.firstRequestedAt(), Instant.now());
    assertNear(row.nextAttemptAt(), next);
  }

  @Test
  void fail_시도를_올리고_오류를_남긴다_도는_중_편집됐어도_같다() {
    long ds = mappedDataset();
    TableGraphSyncJob job = requestAndClaim(ds);
    repository().request(ds, userId, Instant.now());
    Instant next = Instant.now().plusSeconds(30);

    assertThat(repository().fail(ds, job.claimToken(), Instant.now(), next, "boom")).isTrue();

    Raw row = raw(ds);
    assertThat(row.status()).isEqualTo("PENDING");
    assertThat(row.attemptCount()).isEqualTo(1);
    assertThat(row.lastError()).isEqualTo("boom");
    assertThat(row.claimToken()).isNull();
    assertNear(row.nextAttemptAt(), next);
    assertThat(repository().findByDataset(ds).orElseThrow().state())
        .isEqualTo(TableGraphSyncState.FAILED);
  }

  @Test
  void release_시도를_유지하고_즉시_대기로_돌린다() {
    long ds = mappedDataset();
    TableGraphSyncJob job = requestAndClaim(ds);
    repository().fail(ds, job.claimToken(), Instant.now(), Instant.now(), "boom");
    TableGraphSyncJob again =
        repository().claimDue(Instant.now().plusSeconds(1), null).orElseThrow();
    Instant now = Instant.now();

    repository().release(ds, again.claimToken(), now);

    Raw row = raw(ds);
    assertThat(row.status()).isEqualTo("PENDING");
    assertThat(row.attemptCount()).isEqualTo(1);
    assertThat(row.claimToken()).isNull();
    assertNear(row.nextAttemptAt(), now);
  }

  @Test
  void reclaimStale_심장박동이_끊긴_행만_즉시_대기로_돌린다() {
    long ds = mappedDataset();
    TableGraphSyncJob job = requestAndClaim(ds);
    Instant now = Instant.now();
    setTime(ds, "heartbeat_at", now.minusSeconds(100));
    assertThat(repository().reclaimStale(now.minusSeconds(180), now)).isZero();
    setTime(ds, "heartbeat_at", now.minusSeconds(200));

    assertThat(repository().reclaimStale(now.minusSeconds(180), now)).isEqualTo(1);

    Raw row = raw(ds);
    assertThat(row.status()).isEqualTo("PENDING");
    assertThat(row.claimToken()).isNull();
    assertThat(row.attemptCount()).isZero();
    assertNear(row.nextAttemptAt(), now);
    assertThat(repository().complete(ds, job.claimToken(), now)).isFalse();
  }

  @Test
  void retry_실패_행을_즉시_대기로_시도0_오류_지움() {
    long ds = mappedDataset();
    TableGraphSyncJob job = requestAndClaim(ds);
    repository().fail(ds, job.claimToken(), Instant.now(), Instant.now().plusSeconds(600), "boom");
    Instant now = Instant.now();

    assertThat(repository().retry(ds, now)).isTrue();

    Raw row = raw(ds);
    assertThat(row.status()).isEqualTo("PENDING");
    assertThat(row.attemptCount()).isZero();
    assertThat(row.lastError()).isNull();
    assertNear(row.nextAttemptAt(), now);
  }

  @Test
  void retry_RUNNING_은_시도_횟수만_0으로_되돌리고_활성_매핑이_없으면_false() {
    long ds = mappedDataset();
    TableGraphSyncJob failed = requestAndClaim(ds);
    repository().fail(ds, failed.claimToken(), Instant.now(), Instant.now(), "boom");
    repository().claimDue(Instant.now().plusSeconds(1), null).orElseThrow();
    Raw before = raw(ds);
    assertThat(before.attemptCount()).isEqualTo(1);

    assertThat(repository().retry(ds, Instant.now())).isTrue();

    // 임대(상태·token·세대)와 오류 표시는 그대로다 — 도는 실행이 끝나며 정리한다.
    assertThat(raw(ds)).usingRecursiveComparison().ignoringFields("attemptCount").isEqualTo(before);
    assertThat(raw(ds).attemptCount()).isZero();
    assertThat(repository().retry(insertDataset(tenantId), Instant.now())).isFalse();

    long fresh = mappedDataset();
    assertThat(repository().retry(fresh, Instant.now())).isTrue();
    assertThat(raw(fresh).status()).isEqualTo("PENDING");
  }

  @Test
  void findActiveMappingDatasetIds_는_활성_매핑_데이터셋만_id_순으로_준다() {
    long a = mappedDataset();
    long b = mappedDataset();
    long draft = insertDataset(tenantId);
    insertMapping(tenantId, draft, ontologyId, "draft");

    assertThat(repository().findActiveMappingDatasetIds()).containsExactly(a, b);
    assertThat(raw(draft)).isNull();
  }

  // ── 조회 ──

  @Test
  void findByOntology_상태를_파생하고_볼_수_있는_활성_매핑_데이터셋만_준다() {
    long running = mappedDataset();
    TableGraphSyncJob job = requestAndClaim(running);
    repository().heartbeat(running, job.claimToken(), Instant.now(), 200);
    long done = mappedDataset();
    TableGraphSyncJob doneJob = requestAndClaim(done);
    repository().complete(done, doneJob.claimToken(), Instant.now());
    long pending = mappedDataset();
    repository().request(pending, userId, Instant.now());
    long otherOntology = insertDataset(tenantId);
    insertMapping(tenantId, otherOntology, insertOntology(tenantId), "active");
    repository().request(otherOntology, userId, Instant.now());

    List<TableGraphSyncRow> rows =
        repository().findByOntology(ontologyId, DatasetVisibility.UNRESTRICTED);

    assertThat(rows)
        .extracting(TableGraphSyncRow::datasetId, TableGraphSyncRow::state)
        .containsExactly(
            org.assertj.core.api.Assertions.tuple(running, TableGraphSyncState.SYNCING),
            org.assertj.core.api.Assertions.tuple(done, TableGraphSyncState.SYNCED),
            org.assertj.core.api.Assertions.tuple(pending, TableGraphSyncState.SYNCING));
    assertThat(rows.get(0).datasetName()).isNotBlank();
    assertThat(rows.get(0).progressRows()).isEqualTo(200);
    assertThat(rows.get(1).lastSyncedAt()).isNotNull();
    assertThat(rows.get(2).nextAttemptAt()).isNotNull();

    // 기본 등급 rank 2 — 자격 rank 2 는 보이고 1 은 안 보인다.
    assertThat(repository().findByOntology(ontologyId, clearance(2))).hasSize(3);
    assertThat(repository().findByOntology(ontologyId, clearance(1))).isEmpty();
  }

  private DatasetVisibility clearance(int rank) {
    return new DatasetVisibility(
        new Clearance(userId, tenantId, rank, Set.of(), false, Set.of()), null, false);
  }

  @Test
  void 다른_테넌트의_작업은_보이지도_집히지도_않는다() {
    long ds = mappedDataset();
    repository().request(ds, userId, Instant.now());
    long other = TenantRlsTestSupport.createActiveTenant(dsl, "table-sync-other");
    extraTenants.add(other);
    TenantContext.set(other);
    Instant later = Instant.now().plusSeconds(60);

    assertThat(repository().claimDue(later, null)).isEmpty();
    assertThat(repository().findByDataset(ds)).isEqualTo(Optional.empty());
    assertThat(repository().findByOntology(ontologyId, DatasetVisibility.UNRESTRICTED)).isEmpty();
    assertThat(repository().request(ds, userId, later)).isFalse();
    assertThat(repository().retry(ds, later)).isFalse();

    TenantContext.set(tenantId);
    assertThat(repository().findByDataset(ds)).isPresent();
  }

  // ── 활성화와 행 쓰기의 차례(매핑 행 공유 잠금) ──

  @Test
  void request_초안을_본_쓰기가_커밋_전이면_활성화가_기다렸다가_등록한다() throws Exception {
    long ds = insertDataset(tenantId);
    insertMapping(tenantId, ds, ontologyId, "draft");

    boolean activated =
        secondWaitsForFirst(
            () -> assertThat(repository().request(ds, userId, Instant.now())).isFalse(),
            () -> {
              activate(ds);
              return repository().request(ds, userId, Instant.now());
            });

    assertThat(activated).isTrue();
    assertThat(raw(ds).status()).isEqualTo("PENDING");
  }

  @Test
  void request_활성화가_커밋_전이면_쓰기의_등록이_기다렸다가_등록한다() throws Exception {
    long ds = insertDataset(tenantId);
    insertMapping(tenantId, ds, ontologyId, "draft");

    boolean registered =
        secondWaitsForFirst(
            () -> {
              activate(ds);
              assertThat(repository().request(ds, userId, Instant.now())).isTrue();
            },
            () -> repository().request(ds, userId, Instant.now()));

    assertThat(registered).isTrue();
    assertThat(raw(ds).generation()).isEqualTo(3);
  }

  @Test
  void request_작업_행이_있고_다시_활성화하는_중이어도_쓰기의_등록이_기다린다() throws Exception {
    long ds = mappedDataset();
    repository().request(ds, userId, Instant.now());
    inTenantFixture(
        tenantId,
        () -> dsl.execute("update dataset_mapping set status = 'draft' where dataset_id = ?", ds));

    boolean registered =
        secondWaitsForFirst(
            () -> activate(ds), () -> repository().request(ds, userId, Instant.now()));

    assertThat(registered).isTrue();
    assertThat(raw(ds).generation()).isEqualTo(3);
  }

  @Test
  void request_작업_행이_있으면_데이터셋_행을_잠그지_않는다() throws Exception {
    long ds = mappedDataset();
    repository().request(ds, userId, Instant.now());
    ExecutorService pool = Executors.newFixedThreadPool(2);
    CountDownLatch locked = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);
    try {
      CompletableFuture<Void> holder =
          CompletableFuture.runAsync(
              () ->
                  inTx(
                      () -> {
                        dsl.fetch("select id from dataset where id = ? for update", ds);
                        locked.countDown();
                        await(release);
                        return null;
                      }),
              pool);
      await(locked);
      CompletableFuture<Boolean> request =
          CompletableFuture.supplyAsync(
              () ->
                  TenantContext.runScopedGet(
                      tenantId, () -> repository().request(ds, userId, Instant.now())),
              pool);

      assertThat(request.get(10, TimeUnit.SECONDS)).isTrue();
      release.countDown();
      holder.get(10, TimeUnit.SECONDS);
    } finally {
      release.countDown();
      pool.shutdownNow();
    }
  }

  private void activate(long datasetId) {
    dsl.execute("update dataset_mapping set status = 'active' where dataset_id = ?", datasetId);
  }

  private <T> T inTx(Supplier<T> body) {
    return TenantContext.runScopedGet(tenantId, () -> tx.execute(s -> body.get()));
  }

  /**
   * 첫 트랜잭션이 본문을 마치고 커밋하기 전에 둘째를 시작해, 둘째의 백엔드가 첫째에게 막힌 것을 DB 에서 확인한 뒤 커밋한다. 막히지 않고 끝나면 실패다. 시험 커넥션
   * 풀이 작아 대기 확인도 첫째의 커넥션으로 한다.
   */
  private <T> T secondWaitsForFirst(Runnable first, Supplier<T> second) throws Exception {
    ExecutorService pool = Executors.newFixedThreadPool(2);
    CountDownLatch firstDone = new CountDownLatch(1);
    AtomicInteger secondPid = new AtomicInteger();
    try {
      CompletableFuture<T> waiter =
          CompletableFuture.supplyAsync(
              () -> {
                await(firstDone);
                return inTx(
                    () -> {
                      secondPid.set((Integer) dsl.fetchValue("select pg_backend_pid()"));
                      return second.get();
                    });
              },
              pool);
      CompletableFuture<Void> holder =
          CompletableFuture.runAsync(
              () ->
                  inTx(
                      () -> {
                        first.run();
                        firstDone.countDown();
                        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
                        while (secondPid.get() == 0
                            || !(Boolean)
                                dsl.fetchValue(
                                    "select pg_backend_pid() = any(pg_blocking_pids(?))",
                                    secondPid.get())) {
                          if (waiter.isDone() || System.nanoTime() > deadline) {
                            throw new AssertionError("둘째 트랜잭션이 첫째를 기다리지 않았다");
                          }
                          pause(20);
                        }
                        return null;
                      }),
              pool);
      holder.get(20, TimeUnit.SECONDS);
      return waiter.get(20, TimeUnit.SECONDS);
    } finally {
      pool.shutdownNow();
    }
  }

  @Test
  void saveRowCountIfUnchanged_는_도는_동안_새_등록이_없을_때만_쓴다() {
    long ds = mappedDataset();
    TableGraphSyncJob job = requestAndClaim(ds);

    assertThat(repository().saveRowCountIfUnchanged(ds, job.claimToken(), 12)).isTrue();
    assertThat(raw(ds).rowCount()).isEqualTo(12);
    assertThat(repository().saveRowCountIfUnchanged(ds, "other", 13)).isFalse();

    repository().request(ds, userId, Instant.now());

    assertThat(repository().saveRowCountIfUnchanged(ds, job.claimToken(), 14)).isFalse();
    assertThat(raw(ds).rowCount()).isNull();
  }

  private static void await(CountDownLatch latch) {
    try {
      if (!latch.await(15, TimeUnit.SECONDS)) throw new IllegalStateException("latch timeout");
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException(e);
    }
  }

  private static void pause(long millis) {
    try {
      Thread.sleep(millis);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
    }
  }
}
