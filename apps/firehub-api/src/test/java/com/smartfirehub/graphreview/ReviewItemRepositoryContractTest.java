package com.smartfirehub.graphreview;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.name;
import static org.jooq.impl.DSL.table;

import com.smartfirehub.global.platformdb.mybatis.LongTextAssertions;
import com.smartfirehub.graphreview.dto.ReviewItemCursor;
import com.smartfirehub.graphreview.dto.ReviewItemRecord;
import com.smartfirehub.graphreview.repository.ReviewItemRepository;
import com.smartfirehub.securitylevel.access.DatasetVisibility;
import com.smartfirehub.support.IntegrationTestBase;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.time.LocalDateTime;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * ReviewItemRepository 통합 테스트 — 실제 Postgres(smartfirehub_test). SynonymDecisionRepositoryTest 선례.
 *
 * <p>V102 로 graph_review_item 에 RLS 가 걸린 뒤로는 이 테스트가 직접 쏘는 raw dsl 삭제·조회도 정책의 대상이다. GUC 는 트랜잭션이 열릴
 * 때만 주입되므로 트랜잭션 밖 DELETE 는 0행이 되고, 남은 행이 decided_by FK 를 붙잡아 뒤이은 "user" 삭제가 FK 위반으로 터진다(실제로 그렇게
 * 실패했다). 그래서 정리·검증 조회만 트랜잭션으로 감싼다 — repo 호출은 그 자신의 트랜잭션 배선이 검증 대상이라 그대로 둔다.
 *
 * <p>인터페이스 계약 테스트 — 구현마다 하위 클래스로 실행한다(WD-485).
 */
abstract class ReviewItemRepositoryContractTest extends IntegrationTestBase {

  /** 계약 대상 리포지토리 — 구현별 하위 클래스가 제공한다. */
  protected abstract ReviewItemRepository repository();

  @Autowired private DSLContext dsl;
  @Autowired private TransactionTemplate tx;

  // 테스트 네임스페이스(dedupe_key LIKE 'Test%')를 매 테스트 전 정리한다.
  @BeforeEach
  void cleanup() {
    cleanupFixtures();
  }

  // ── 픽스처 seam(WD-487) ── 데이터 넣기·지우기·원시 조회를 아래 protected 메서드로 모은다. 기본 구현은 PG(지금 코드 그대로)이고,
  // Tibero 하위 클래스가 같은 의미를 Tibero DataSource 위에서 다시 구현한다. 테스트 본문의 단언은 이 seam 과 무관하다.

  /** 이 테스트 네임스페이스의 검수 항목·결정자 사용자를 지운다. */
  protected void cleanupFixtures() {
    // graph_review_item 을 먼저 지워야 decided_by FK 때문에 "user" 삭제가 막히지 않는다.
    TenantRlsTestSupport.runInTenantTransaction(
        tx,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.deleteFrom(table(name("graph_review_item")))
                .where(field(name("dedupe_key"), String.class).like("Test%"))
                .execute());
    // 데이터셋 이름 시험이 만든 데이터셋(created_by FK 가 사용자 삭제를 막는다)을 사용자보다 먼저 지운다.
    TenantRlsTestSupport.runInTenantTransaction(
        tx,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.deleteFrom(table(name("dataset")))
                .where(field(name("name"), String.class).like("TestDs%"))
                .execute());
    // "user" 는 테넌트 경계 위의 전역 테이블(RLS 없음)이라 컨텍스트 없이 지울 수 있다.
    dsl.execute("DELETE FROM \"user\" WHERE username LIKE 'testdecider%'");
  }

  /**
   * 이름이 {@code name} 인 데이터셋 메타 행(물리 테이블 없음)을 넣고 id 를 돌려준다 — datasetName 조인 시험용 픽스처 seam. 가시성 필터는 보안
   * 등급이 있는 행을 요구하므로 기본 등급 트리거가 채우도록 두고, 조회는 UNRESTRICTED 로 한다.
   */
  protected long insertDataset(String name, long createdBy) {
    return TenantRlsTestSupport.runInTenantTransaction(
        tx,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.fetchOne(
                    "INSERT INTO dataset(name, table_name, storage_type, origin_type, created_by)"
                        + " VALUES (?, ?, 'TABLE', 'SOURCE', ?) RETURNING id",
                    name,
                    "testds_" + System.nanoTime(),
                    createdBy)
                .get(0, Long.class));
  }

  /**
   * 기본 테넌트 컨텍스트 + 트랜잭션 안에서 작업을 실행한다 — 동시 결정 시험에서 잠금과 갱신이 한 트랜잭션을 공유해야 해서 둔다. Tibero 하위 클래스는 Tibero
   * 트랜잭션으로 연다(PG 트랜잭션으로 열면 Tibero 잠금이 호출마다 풀린다).
   */
  protected <T> T inTenantTransaction(Supplier<T> work) {
    return TenantRlsTestSupport.runInTenantTransaction(tx, DEFAULT_TEST_TENANT_ID, work);
  }

  @Test
  void upsertPending_thenFindDecisionStatus_returnsPending() {
    repository()
        .upsertPending(
            "synonym_merge",
            "TestCause|a|b",
            null,
            "similarity",
            0.7,
            "reason",
            "{\"entityType\":\"TestCause\",\"nameA\":\"a\",\"nameB\":\"b\"}");

    assertThat(
            repository()
                .findDecisionStatus(
                    "synonym_merge", "TestCause|a|b", DatasetVisibility.UNRESTRICTED))
        .contains("pending");
    assertThat(
            repository()
                .findDecisionStatus(
                    "synonym_merge", "Test|none|none", DatasetVisibility.UNRESTRICTED))
        .isEmpty();
  }

  /** 사유는 LLM 근거·추출 원문으로 조립돼 길이를 통제할 수 없다 — Tibero 바이트 한도를 넘어도 검수 항목은 남아야 한다(WD-728). */
  @Test
  @DisplayName("reason 에 한도+1 바이트 한글 값을 넣어도 저장되고 한도 안으로 잘린다")
  void upsertPending_overLimitReason_isStoredAsPrefix() {
    String reason = LongTextAssertions.overVarchar2Limit();
    repository()
        .upsertPending("synonym_merge", "TestLong|a|b", null, "similarity", 0.7, reason, "{}");

    var row =
        repository()
            .findByStatus("pending", "synonym_merge", null, null, DatasetVisibility.UNRESTRICTED)
            .stream()
            .filter(r -> "TestLong|a|b".equals(dedupeKeyOf(r)))
            .findFirst()
            .orElseThrow();
    LongTextAssertions.assertStoredPrefix(row.reason(), reason);
  }

  @Test
  void upsertPending_duplicateKey_doesNothing() {
    repository()
        .upsertPending("synonym_merge", "TestCause|a|b", null, "similarity", 0.7, "first", "{}");
    repository()
        .upsertPending(
            "synonym_merge", "TestCause|a|b", null, "similarity", 0.7, "second(무시)", "{}");

    var row =
        repository()
            .findByStatus("pending", "synonym_merge", null, null, DatasetVisibility.UNRESTRICTED)
            .stream()
            .filter(r -> "TestCause|a|b".equals(dedupeKeyOf(r)))
            .findFirst()
            .orElseThrow();
    assertThat(row.reason()).isEqualTo("first");
  }

  @Test
  void findByStatus_filtersByItemType_andRoundTripsPayloadJson() {
    repository()
        .upsertPending(
            "property_normalization",
            "TestKey|피해액",
            // 출처 데이터셋 가시성 필터(보안 등급)는 실제로 있는 데이터셋 행을 요구한다 — 이 테스트의 관심사는 타입 필터·payload 왕복이라
            // 데이터셋 없는(레거시) 항목으로 둔다. 가시성 필터 자체는 ReviewItemVisibilityTest 가 고정한다.
            null,
            "normalization_failure",
            null,
            "정규화 실패",
            "{\"entityKey\":\"3:화재\",\"propertyName\":\"피해액\",\"rawText\":\"약 3천만\"}");

    var props =
        repository()
            .findByStatus(
                "pending", "property_normalization", null, null, DatasetVisibility.UNRESTRICTED)
            .stream()
            .filter(r -> "TestKey|피해액".equals(dedupeKeyOf(r)))
            .toList();
    assertThat(props).hasSize(1);
    assertThat(props.get(0).datasetId()).isNull();
    assertThat(props.get(0).payloadJson()).contains("\"rawText\"").contains("약 3천만");
    // 다른 타입 필터로는 안 나온다.
    assertThat(
            repository()
                .findByStatus(
                    "pending", "synonym_merge", null, null, DatasetVisibility.UNRESTRICTED)
                .stream()
                .anyMatch(r -> "TestKey|피해액".equals(dedupeKeyOf(r))))
        .isFalse();
  }

  /** WD-1643: 목록·단건 조회가 출처 데이터셋 이름을 싣는다. 데이터셋이 없는(dataset_id null) 항목은 null. */
  @Test
  void findByStatus_andFindById_returnDatasetName() {
    long userId = insertDecider();
    String dsName = "TestDs소방서" + System.nanoTime();
    long datasetId = insertDataset(dsName, userId);
    repository()
        .upsertPending(
            "test_dataset_name_marker", "TestDsName|with", datasetId, "similarity", 0.5, "r", "{}");
    repository()
        .upsertPending(
            "test_dataset_name_marker", "TestDsName|without", null, "similarity", 0.5, "r", "{}");

    var rows =
        repository()
            .findByStatus(
                "pending", "test_dataset_name_marker", null, null, DatasetVisibility.UNRESTRICTED);
    var withDs =
        rows.stream()
            .filter(r -> "TestDsName|with".equals(dedupeKeyOf(r)))
            .findFirst()
            .orElseThrow();
    var withoutDs =
        rows.stream()
            .filter(r -> "TestDsName|without".equals(dedupeKeyOf(r)))
            .findFirst()
            .orElseThrow();

    assertThat(withDs.datasetName()).isEqualTo(dsName);
    assertThat(repository().findById(withDs.id()).orElseThrow().datasetName()).isEqualTo(dsName);
    assertThat(withoutDs.datasetName()).isNull();
    assertThat(repository().findById(withoutDs.id()).orElseThrow().datasetName()).isNull();
  }

  @Test
  void updateStatus_approved_removesFromPending() {
    long userId = insertDecider();
    repository()
        .upsertPending("synonym_merge", "TestCause|a|b", null, "similarity", 0.7, "r", "{}");
    long id =
        repository()
            .findByStatus("pending", "synonym_merge", null, null, DatasetVisibility.UNRESTRICTED)
            .stream()
            .filter(r -> "TestCause|a|b".equals(dedupeKeyOf(r)))
            .findFirst()
            .orElseThrow()
            .id();

    repository().updateStatus(id, "approved", userId);

    assertThat(repository().findById(id).orElseThrow().status()).isEqualTo("approved");
    assertThat(repository().findById(id).orElseThrow().decidedBy()).isEqualTo(userId);
    assertThat(
            repository().findByStatus("pending", null, null, null, DatasetVisibility.UNRESTRICTED))
        .noneMatch(r -> r.id().equals(id));
    assertThat(
            repository()
                .findDecisionStatus(
                    "synonym_merge", "TestCause|a|b", DatasetVisibility.UNRESTRICTED))
        .contains("approved");
    // status 필터가 실제로 동작한다 — 예전에는 'pending' 하드코딩이라 approved 조회가 불가능했다(#318).
    assertThat(
            repository().findByStatus("approved", null, null, null, DatasetVisibility.UNRESTRICTED))
        .anyMatch(r -> r.id().equals(id));
    assertThat(
            repository().findByStatus("rejected", null, null, null, DatasetVisibility.UNRESTRICTED))
        .noneMatch(r -> r.id().equals(id));
  }

  /**
   * 한 행 안의 시각 기준이 같다 — created_at 은 DB DEFAULT 가, decided_at 은 앱이 {@code LocalDateTime.now()} 로 쓴다.
   * PG 는 두 값 모두 세션(=JVM) 시간대 벽시계다. Tibero DDL 의 DEFAULT 가 UTC 벽시계면 KST JVM 에서 9시간 어긋나므로 그 회귀를 잡는다(몇
   * 분 여유).
   */
  @Test
  void createdAtAndDecidedAt_useSameClockConvention() {
    long userId = insertDecider();
    long id = insertPendingSynonym();
    repository().updateStatus(id, "approved", userId);

    ReviewItemRecord row = repository().findById(id).orElseThrow();
    assertThat(row.createdAt()).isNotNull();
    assertThat(row.decidedAt()).isNotNull();
    assertThat(java.time.Duration.between(row.createdAt(), row.decidedAt()).abs())
        .as("created_at(DEFAULT)·decided_at(앱) 이 같은 시간대 기준이어야 한다")
        .isLessThan(java.time.Duration.ofMinutes(5));
  }

  // ── 동시 결정(WD-428) ── 승인이 그래프를 바꾸는 사이에 들어온 거부가 pending 으로 보고 「거부했습니다」를 돌려준 뒤, 승인이 approved 로
  // 덮어쓰던 문제. 상태 갱신은 pending 일 때만 되고, 결정 중에는 행을 잠가 뒤 요청이 앞 결정의 결과를 보게 한다.

  @Test
  void updateStatus_alreadyDecided_throwsAndKeepsFirstDecision() {
    long userId = insertDecider();
    long id = insertPendingSynonym();

    repository().updateStatus(id, "approved", userId);

    // 이미 approved 인 항목을 rejected 로 덮어쓰지 않는다 — 예전에는 조건 없는 UPDATE 라 성공했다.
    assertThatThrownBy(() -> repository().updateStatus(id, "rejected", userId))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("이미 다른 사용자가 처리한 항목");
    assertThat(repository().findById(id).orElseThrow().status()).isEqualTo("approved");
  }

  @Test
  void tryLockForDecision_failsAtOnceWhileAnotherDecisionHoldsRow() throws Exception {
    long id = insertPendingSynonym();
    long other = insertPending("synonym_merge", "TestCause|c|d");
    CountDownLatch firstLocked = new CountDownLatch(1);
    CountDownLatch release = new CountDownLatch(1);

    // 첫 결정: 행을 잠근 채 그래프 변경을 기다린다.
    CompletableFuture<Boolean> first =
        CompletableFuture.supplyAsync(
            () ->
                inTenantTransaction(
                    () -> {
                      boolean locked = repository().tryLockForDecision(id);
                      firstLocked.countDown();
                      await(release);
                      return locked;
                    }));
    try {
      assertThat(firstLocked.await(10, TimeUnit.SECONDS)).isTrue();

      // 두 번째 결정: 기다리지 않고 실패하며, 같은 트랜잭션에서 계속 읽을 수 있다(PG 트랜잭션이 중단되지 않는다). 다른 항목은 잠근다.
      CompletableFuture<Void> second =
          CompletableFuture.runAsync(
              () ->
                  inTenantTransaction(
                      () -> {
                        assertThat(repository().tryLockForDecision(id)).isFalse();
                        assertThat(repository().findById(id).orElseThrow().status())
                            .isEqualTo("pending");
                        assertThat(repository().tryLockForDecision(other)).isTrue();
                        return null;
                      }));
      second.get(5, TimeUnit.SECONDS);
    } finally {
      release.countDown();
    }
    assertThat(first.get(15, TimeUnit.SECONDS)).isTrue();

    // 앞 결정이 끝나면 다시 잠글 수 있고, 없는 항목은 false 다.
    assertThat(inTenantTransaction(() -> repository().tryLockForDecision(id))).isTrue();
    assertThat(inTenantTransaction(() -> repository().tryLockForDecision(Long.MAX_VALUE)))
        .isFalse();
  }

  // ── 근거를 잃은 대기 항목의 교체(WD-1759) ── 같은 키로 다시 등록될 때 서비스가 쓰는 조회·삭제 계약.

  @Test
  void findPendingByKey_returnsOnlyPendingRowOfThatDataset() {
    long userId = insertDecider();
    long datasetA = insertDataset("TestDsA" + System.nanoTime(), userId);
    long datasetB = insertDataset("TestDsB" + System.nanoTime(), userId);
    upsertRefreshFixture("TestRefresh|key", datasetA);
    upsertRefreshFixture("TestRefresh|key", datasetB);

    ReviewItemRecord a = findPending("TestRefresh|key", datasetA).orElseThrow();
    assertThat(a.datasetId()).isEqualTo(datasetA);
    // 키나 타입이 다르면 없다.
    assertThat(findPending("TestRefresh|none", datasetA)).isEmpty();
    assertThat(repository().findPendingByKey("synonym_merge_other", "TestRefresh|key", datasetA))
        .isEmpty();

    repository().updateStatus(a.id(), "approved", userId);

    assertThat(findPending("TestRefresh|key", datasetA)).isEmpty();
    assertThat(findPending("TestRefresh|key", datasetB).orElseThrow().datasetId())
        .isEqualTo(datasetB);
  }

  @Test
  void findByKey_returnsRowOfThatDataset_evenAfterDecision() {
    long userId = insertDecider();
    long datasetA = insertDataset("TestDsA" + System.nanoTime(), userId);
    long datasetB = insertDataset("TestDsB" + System.nanoTime(), userId);
    upsertRefreshFixture("TestRefresh|key", datasetA);
    long id = findPending("TestRefresh|key", datasetA).orElseThrow().id();
    repository().updateStatus(id, "rejected", userId);

    ReviewItemRecord found =
        repository().findByKey("synonym_merge", "TestRefresh|key", datasetA).orElseThrow();
    assertThat(found.id()).isEqualTo(id);
    assertThat(found.status()).isEqualTo("rejected");
    // 다른 데이터셋이나 다른 키·타입이면 없다.
    assertThat(repository().findByKey("synonym_merge", "TestRefresh|key", datasetB)).isEmpty();
    assertThat(repository().findByKey("synonym_merge", "TestRefresh|none", datasetA)).isEmpty();
    assertThat(repository().findByKey("synonym_merge_other", "TestRefresh|key", datasetA))
        .isEmpty();
  }

  @Test
  void deletePending_removesOnlyThatRow_andKeyCanBeRegisteredAgain() {
    long userId = insertDecider();
    long datasetA = insertDataset("TestDsA" + System.nanoTime(), userId);
    long datasetB = insertDataset("TestDsB" + System.nanoTime(), userId);
    upsertRefreshFixture("TestRefresh|key", datasetA);
    upsertRefreshFixture("TestRefresh|key", datasetB);
    long id = findPending("TestRefresh|key", datasetA).orElseThrow().id();
    ReviewItemRecord other = findPending("TestRefresh|key", datasetB).orElseThrow();

    assertThat(repository().deletePending(id)).isTrue();

    assertThat(repository().findById(id)).isEmpty();
    // 다른 데이터셋의 같은 키 행은 그대로다.
    assertThat(repository().findById(other.id()).orElseThrow()).isEqualTo(other);
    upsertRefreshFixture("TestRefresh|key", datasetA);
    assertThat(findPending("TestRefresh|key", datasetA).orElseThrow().id()).isNotEqualTo(id);
  }

  @Test
  void deletePending_keepsDecidedRow() {
    long userId = insertDecider();
    long datasetId = insertDataset("TestDsA" + System.nanoTime(), userId);
    upsertRefreshFixture("TestRefresh|key", datasetId);
    long id = findPending("TestRefresh|key", datasetId).orElseThrow().id();
    repository().updateStatus(id, "rejected", userId);
    ReviewItemRecord decided = repository().findById(id).orElseThrow();

    assertThat(repository().deletePending(id)).isFalse();

    assertThat(repository().findById(id).orElseThrow()).isEqualTo(decided);
  }

  /** 정리 API(WD-1764)가 읽는 목록 — 그 데이터셋의 대기 항목만 등록순으로. */
  @Test
  void findPendingByDataset_returnsOnlyPendingOfThatDataset() {
    long userId = insertDecider();
    long datasetA = insertDataset("TestDsA" + System.nanoTime(), userId);
    long datasetB = insertDataset("TestDsB" + System.nanoTime(), userId);
    upsertRefreshFixture("TestPending|1", datasetA);
    upsertRefreshFixture("TestPending|2", datasetA);
    upsertRefreshFixture("TestPending|3", datasetA);
    upsertRefreshFixture("TestPending|other", datasetB);
    long first = findPending("TestPending|1", datasetA).orElseThrow().id();
    long second = findPending("TestPending|2", datasetA).orElseThrow().id();
    long decided = findPending("TestPending|3", datasetA).orElseThrow().id();
    repository().updateStatus(decided, "approved", userId);

    assertThat(repository().findPendingByDataset(datasetA))
        .extracting(ReviewItemRecord::id)
        .containsExactly(first, second);
  }

  // ── 데이터셋 삭제와 함께 지우는 대기 항목(WD-1819) ──

  @Test
  void countAndDeletePendingByDataset_touchOnlyPendingOfThatDataset() {
    long userId = insertDecider();
    long datasetA = insertDataset("TestDsA" + System.nanoTime(), userId);
    long datasetB = insertDataset("TestDsB" + System.nanoTime(), userId);
    upsertRefreshFixture("TestPurge|1", datasetA);
    upsertRefreshFixture("TestPurge|2", datasetA);
    upsertRefreshFixture("TestPurge|approved", datasetA);
    upsertRefreshFixture("TestPurge|other", datasetB);
    long approved = findPending("TestPurge|approved", datasetA).orElseThrow().id();
    repository().updateStatus(approved, "approved", userId);
    // dataset_id 가 없는 레거시 대기 항목은 어느 데이터셋의 것도 아니다.
    long legacy = insertPending("synonym_merge", "TestPurge|legacy");
    long other = findPending("TestPurge|other", datasetB).orElseThrow().id();

    assertThat(repository().countPendingByDataset(datasetA)).isEqualTo(2);
    assertThat(repository().deletePendingByDataset(datasetA)).isEqualTo(2);

    assertThat(repository().countPendingByDataset(datasetA)).isZero();
    assertThat(repository().findById(approved).orElseThrow().status()).isEqualTo("approved");
    assertThat(repository().findById(other)).isPresent();
    assertThat(repository().findById(legacy)).isPresent();
  }

  @Test
  void countAndDeletePendingByDataset_missingDataset_isZero() {
    assertThat(repository().countPendingByDataset(-1L)).isZero();
    assertThat(repository().deletePendingByDataset(-1L)).isZero();
  }

  /** 교체 시험의 공통 등록 — 근거 청크 11 을 가진 대기 항목. */
  private void upsertRefreshFixture(String dedupeKey, long datasetId) {
    repository()
        .upsertPending(
            "synonym_merge",
            dedupeKey,
            datasetId,
            "similarity",
            0.7,
            "옛 사유",
            "{\"sourceChunkIds\":[11]}");
  }

  private java.util.Optional<ReviewItemRecord> findPending(String dedupeKey, long datasetId) {
    return repository().findPendingByKey("synonym_merge", dedupeKey, datasetId);
  }

  /** 결정자 사용자 'testdecider' 를 넣고 id 를 돌려준다. */
  protected long insertDecider() {
    return dsl.fetchOne(
            "INSERT INTO \"user\"(username, password, name, email) VALUES ('testdecider','x','T','testdecider@example.com') RETURNING id")
        .get(0, Long.class);
  }

  private long insertPendingSynonym() {
    return insertPending("synonym_merge", "TestCause|a|b");
  }

  /** pending 항목을 넣고 dedupe_key 로 찾아 id 를 돌려준다. */
  private long insertPending(String type, String dedupeKey) {
    repository().upsertPending(type, dedupeKey, null, "similarity", 0.7, "r", "{}");
    return repository()
        .findByStatus("pending", type, null, null, DatasetVisibility.UNRESTRICTED)
        .stream()
        .filter(r -> dedupeKey.equals(dedupeKeyOf(r)))
        .findFirst()
        .orElseThrow()
        .id();
  }

  private static void await(CountDownLatch latch) {
    try {
      assertThat(latch.await(20, TimeUnit.SECONDS)).isTrue();
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new IllegalStateException(e);
    }
  }

  // ── page/size(opt-in, #422) ── limit/offset 이 실제로 행 수를 제한하고, orderBy(CREATED_AT, ID) 2차
  // 정렬키 덕에 동시각 삽입 행에서도 경계 없이 전량을 커버한다(중복·누락 없음)를 검증한다.
  @Test
  void findByStatus_withLimit_boundsRowCountAndCoversAllPagesWithoutOverlap() {
    // 공유 test DB에는 다른 테스트가 남긴 pending 행이 섞여 있을 수 있다(참고: 공유 test DB 오염 함정).
    // item_type을 이 테스트 전용 값으로 써서 실제 4종(synonym_merge 등)과 절대 겹치지 않게 격리한다 —
    // repo.findByStatus 자체는 item_type 값을 검증하지 않으므로(허용값 검증은 서비스 계층) 가능하다.
    String isolatedType = "test_pagination_marker";
    for (int i = 0; i < 5; i++) {
      repository().upsertPending(isolatedType, "TestPage|" + i, null, "similarity", 0.5, "r", "{}");
    }

    var page0 =
        repository().findByStatus("pending", isolatedType, 0, 2, DatasetVisibility.UNRESTRICTED);
    assertThat(page0).hasSize(2);
    var page1 =
        repository().findByStatus("pending", isolatedType, 2, 2, DatasetVisibility.UNRESTRICTED);
    assertThat(page1).hasSize(2);
    var page2 =
        repository().findByStatus("pending", isolatedType, 4, 2, DatasetVisibility.UNRESTRICTED);
    // 마지막 페이지는 남은 1건만 — 요청한 size보다 적게 와도 됨을 확인.
    assertThat(page2).hasSize(1);

    var ids0 = page0.stream().map(ReviewItemRecord::id).toList();
    var ids1 = page1.stream().map(ReviewItemRecord::id).toList();
    var ids2 = page2.stream().map(ReviewItemRecord::id).toList();
    // 세 페이지를 합치면 limit 없이 조회한 전체와 정확히 일치해야 한다(중복도 누락도 없이).
    var all =
        repository()
            .findByStatus("pending", isolatedType, null, null, DatasetVisibility.UNRESTRICTED)
            .stream()
            .map(ReviewItemRecord::id)
            .toList();
    var paged = new java.util.ArrayList<Long>();
    paged.addAll(ids0);
    paged.addAll(ids1);
    paged.addAll(ids2);
    assertThat(paged).hasSize(all.size());
    assertThat(new java.util.HashSet<>(paged)).isEqualTo(new java.util.HashSet<>(all));
  }

  // ── 키셋 커서(WD-1721) ── 앞 항목이 처리돼도 다음 페이지가 밀리지 않아야 한다. created_at 이 같은 행은 id 로 이어 받는다.
  @Test
  void findByStatusAfter_continuesAfterCursor() {
    String type = "test_keyset_marker";
    // 마이크로초까지 채운 시각 — 응답 문자열 왕복에서 잘리면 커서 행이 겹치거나 빠진다.
    LocalDateTime at = LocalDateTime.of(2026, 1, 1, 10, 0, 0, 123_456_000);
    // 늦은 행을 먼저 넣어 id 순서와 시각 순서를 어긋나게 한다.
    long late = insertKeyset(type, "TestKeyset|late", at.plusSeconds(1));
    long first = insertKeyset(type, "TestKeyset|1", at);
    long second = insertKeyset(type, "TestKeyset|2", at);
    // 같은 시각·중간 id 의 다른 타입 — 타입 필터가 OR 에 뚫리면 섞인다.
    insertKeyset("test_keyset_other", "TestKeyset|other", at);
    long third = insertKeyset(type, "TestKeyset|3", at);

    var head = repository().findByStatus("pending", type, 0, 1, DatasetVisibility.UNRESTRICTED);
    assertThat(head).extracting(ReviewItemRecord::id).containsExactly(first);
    // 커서는 DB 에서 읽어 온 값으로 만든다 — 왕복 정밀도까지 검증한다.
    var cursor = new ReviewItemCursor(head.get(0).createdAt(), head.get(0).id());
    assertThat(cursor.createdAt()).isEqualTo(at);

    assertThat(after(type, cursor, 2))
        .extracting(ReviewItemRecord::id)
        .containsExactly(second, third);

    // 커서 행이 그사이 처리돼도 결과가 같다.
    repository().updateStatus(first, "approved", insertDecider());
    assertThat(after(type, cursor, 2))
        .extracting(ReviewItemRecord::id)
        .containsExactly(second, third);

    // 같은 시각 묶음 뒤에는 id 가 더 작아도 늦은 시각 행이 이어진다.
    assertThat(after(type, new ReviewItemCursor(at, third), 2))
        .extracting(ReviewItemRecord::id)
        .containsExactly(late);
  }

  /** 키셋 조회 단축 — pending·가시성 제한 없음. */
  private java.util.List<ReviewItemRecord> after(String type, ReviewItemCursor cursor, int limit) {
    return repository()
        .findByStatusAfter("pending", type, cursor, limit, DatasetVisibility.UNRESTRICTED);
  }

  /** pending 항목을 넣고 created_at 을 지정한 값으로 고친 뒤 id 를 돌려준다. */
  private long insertKeyset(String type, String dedupeKey, LocalDateTime createdAt) {
    long id = insertPending(type, dedupeKey);
    setCreatedAt(id, createdAt);
    return id;
  }

  /** id 의 created_at 을 바꾼다(픽스처 seam). */
  protected void setCreatedAt(long id, LocalDateTime createdAt) {
    inTenantTransaction(
        () ->
            dsl.update(table(name("graph_review_item")))
                .set(field(name("created_at"), LocalDateTime.class), createdAt)
                .where(field(name("id"), Long.class).eq(id))
                .execute());
  }

  // dedupe_key는 Record에 노출하지 않으므로(내부 조회 키) 테스트에선 id로 DB에서 직접 읽어 비교한다.
  private String dedupeKeyOf(ReviewItemRecord r) {
    return dedupeKeyOf(r.id());
  }

  /** id 의 dedupe_key 원시 조회(픽스처 seam). */
  protected String dedupeKeyOf(long id) {
    // RLS 대상 조회 — 트랜잭션(=GUC) 안에서 읽어야 한다.
    return TenantRlsTestSupport.runInTenantTransaction(
        tx,
        DEFAULT_TEST_TENANT_ID,
        () ->
            dsl.select(field(name("dedupe_key"), String.class))
                .from(table(name("graph_review_item")))
                .where(field(name("id"), Long.class).eq(id))
                .fetchOne(0, String.class));
  }
}
