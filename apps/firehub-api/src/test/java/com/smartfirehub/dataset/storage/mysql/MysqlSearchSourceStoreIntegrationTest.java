package com.smartfirehub.dataset.storage.mysql;

import static com.smartfirehub.dataset.storage.mysql.MysqlTestEnvironment.col;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.rowsearch.RowFilter;
import com.smartfirehub.dataset.rowsearch.RowQueryFilter;
import com.smartfirehub.dataset.rowsearch.SearchSourceReader.SourceRow;
import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.external.ExternalStoreConnections;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.support.MysqlTestContainer;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.LongStream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * {@link MysqlSearchSourceStore} 실서버(MySQL 8.4 컨테이너) 시험(WD-1513). 계약 메서드마다 MySQL 에서 실제로 맞는지 본다 —
 * 변경분 가져오기가 책갈피 뒤 커밋된 행을 놓치지 않는지, 교체 두 경로(가져오기 REPLACE 는 테이블 유지, 파이프라인 교체는 맞바꾸기)에서 테이블 식별자가 맞게
 * 움직이는지, {@code toMysql()} 필터 결과 id, IN 나눔, 호출자 트랜잭션 안에서 메타데이터 잠금을 쥐지 않는지.
 */
class MysqlSearchSourceStoreIntegrationTest extends MysqlTenantIntegrationTestBase {

  private static final AtomicInteger SEQ = new AtomicInteger();
  private static final List<String> COLUMNS = List.of("content", "status", "cnt", "done", "day");
  private static final Map<String, String> TYPES =
      Map.of(
          "content", "TEXT", "status", "VARCHAR", "cnt", "INTEGER", "done", "BOOLEAN", "day",
          "DATE");

  @Autowired private MysqlSearchSourceStore store;
  @Autowired private ExternalStoreConnections connections;
  @Autowired private MysqlDataTableStore tableStore;
  @Autowired private MysqlDataRowStore rowStore;
  @Autowired private TransactionTemplate tx;

  /** 시험이 만든 테이블 — 끝나면 DBA 접속으로 지운다. */
  private final List<String> created = new ArrayList<>();

  private String src;

  @BeforeEach
  void setUp() {
    TenantContext.set(env.tenantId);
    src = newSource();
    insert(
        src,
        row("파이프 누수 신고", "미처리", 1L, false, LocalDate.parse("2025-12-01")),
        row("소음 민원 A-1023", "완료", 2L, true, LocalDate.parse("2025-12-02")),
        row("누수 재발", "완료", 3L, true, LocalDate.parse("2025-12-03")));
  }

  @AfterEach
  void cleanUp() {
    for (String t : created) {
      env.dba("DROP TABLE IF EXISTS " + env.qualified(t));
    }
    created.clear();
  }

  @Test
  void backendIsMysqlAndReplaceKeepsTable() {
    assertThat(store.backend()).isEqualTo(DataStoreBackend.MYSQL);
    assertThat(store.replaceKeepsTable()).isTrue();
  }

  // ---------- 테이블 식별자 ----------

  /** 가져오기 REPLACE(DELETE FROM + INSERT … SELECT)는 같은 테이블이다 — 식별자 그대로, id 는 이어져 재사용하지 않는다. */
  @Test
  void importReplaceKeepsOidAndContinuesIds() throws Exception {
    long oid = store.currentOid(src);
    long maxBefore = maxId(src);
    awaitNextSecond(); // 같은 초여서 식별자가 우연히 같아지는 일을 배제한다 — DDL 이 있었다면 반드시 바뀌어야 한다

    String staging = rowStore.createStagingTable(src, COLUMNS);
    try {
      rowStore.insertStagingBatchWithProgress(
          staging,
          COLUMNS,
          List.of(row("교체 행", "완료", 9L, true, LocalDate.parse("2026-01-01"))),
          null);
      tx.executeWithoutResult(
          s -> rowStore.promoteStagingToReplace(staging, src, COLUMNS, List.of()));
    } finally {
      rowStore.dropStagingTable(staging);
    }

    assertThat(store.currentOid(src)).isEqualTo(oid);
    assertThat(idOf(src, "교체 행")).isGreaterThan(maxBefore);
  }

  /**
   * 파이프라인 REPLACE 도 같은 표다(WD-1516) — 스테이징({@code stg_…})의 행을 {@code DELETE FROM} + {@code INSERT …
   * SELECT} 로 옮기므로 식별자 그대로이고 id 는 이어져 재사용하지 않는다. 예전에는 임시 테이블을 RENAME 으로 맞바꿔 식별자가 바뀌고 id 가 1 부터 다시
   * 매겨졌다.
   */
  @Test
  void pipelineSwapKeepsOidAndContinuesIds() throws Exception {
    long oid = store.currentOid(src);
    long maxBefore = maxId(src);
    // CREATE_TIME 은 초 단위다 — 같은 초 안의 DDL 이 식별자를 우연히 같게 두는 일을 배제한다(DDL 이 있었다면 반드시 바뀌어야 한다).
    awaitNextSecond();
    String temp = tableStore.createTempTable(src);
    created.add(temp);
    env.dba(
        "INSERT INTO " + env.qualified(temp) + " (`content`, `status`) VALUES ('전혀 다른 행', '완료')");
    tableStore.swapTable(src, temp);

    assertThat(store.currentOid(src)).isEqualTo(oid);
    assertThat(idOf(src, "전혀 다른 행")).isGreaterThan(maxBefore);
  }

  @Test
  void missingTableFails() {
    assertThatThrownBy(() -> store.currentOid("no_such_tbl"))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("no_such_tbl");
  }

  // ---------- 변경분 ----------

  /** 책갈피가 없으면 전체를 id 순으로, afterId·limit 를 지킨다. 값은 요청 순서·자바 타입으로 읽는다. */
  @Test
  void fetchChangedWithoutCursorPagesById() {
    List<SourceRow> all = store.fetchChanged(src, COLUMNS, null, 0L, 10);
    assertThat(all).extracting(SourceRow::id).isSorted().hasSize(3);
    Map<String, Object> first = all.get(0).values();
    assertThat(first.keySet()).containsExactlyElementsOf(COLUMNS);
    assertThat(first.get("content")).isEqualTo("파이프 누수 신고");
    assertThat(first.get("done")).isEqualTo(false);
    assertThat(first.get("day")).isEqualTo(LocalDate.parse("2025-12-01"));

    List<SourceRow> page = store.fetchChanged(src, List.of("content"), null, all.get(0).id(), 1);
    assertThat(page).extracting(SourceRow::id).containsExactly(all.get(1).id());
  }

  /** 책갈피 뒤에 수정한 행은 가져오고, 책갈피보다 훨씬 오래된 행은 거른다. */
  @Test
  void fetchChangedPicksUpRowsUpdatedAfterCursor() {
    long id = idOf(src, "소음 민원 A-1023");
    OffsetDateTime cursor = store.captureCursorCandidate();
    rowStore.updateRow(src, id, List.of("content"), Map.of("content", "배관 누수 B-77"), TYPES);

    assertThat(store.fetchChanged(src, List.of("content"), cursor, 0L, 10))
        .extracting(SourceRow::id)
        .contains(id);
    // 미래 책갈피면 아무것도 없다 — 조건이 실제로 걸리는지 확인.
    assertThat(
            store.fetchChanged(src, List.of("content"), OffsetDateTime.now().plusDays(1), 0L, 10))
        .isEmpty();
  }

  /**
   * 책갈피를 잡을 때 아직 커밋되지 않은 쓰기 — {@code _updated_at} 은 문장 시작 시각이라 책갈피보다 이르다. 그 트랜잭션이 나중에 커밋해도 다음 동기화가
   * 놓치면 안 된다(안전 여유가 0 이면 이 시험이 실패한다).
   */
  @Test
  void rowWrittenByTransactionOpenAtCaptureIsNotMissed() throws Exception {
    long id;
    OffsetDateTime cursor;
    try (Connection w = MysqlTestContainer.openDba()) {
      try (Statement st = w.createStatement()) {
        st.execute("SET SESSION time_zone = '+00:00'");
      }
      w.setAutoCommit(false);
      try (Statement st = w.createStatement()) {
        st.executeUpdate("INSERT INTO " + env.qualified(src) + " (`content`) VALUES ('늦게 커밋된 행')");
      }
      Thread.sleep(50); // 문장 시각과 책갈피 시각이 확실히 벌어지게
      cursor = store.captureCursorCandidate();
      w.commit();
    }
    id = idOf(src, "늦게 커밋된 행");

    assertThat(store.fetchChanged(src, List.of("content"), cursor, 0L, 100))
        .extracting(SourceRow::id)
        .contains(id);
  }

  /** 책갈피 후보 = MySQL 서버 지금(UTC) − 안전 여유. */
  @Test
  void cursorCandidateIsServerUtcMinusMargin() {
    LocalDateTime before = serverUtcNow();
    OffsetDateTime candidate = store.captureCursorCandidate();
    LocalDateTime after = serverUtcNow();

    assertThat(candidate.getOffset()).isEqualTo(ZoneOffset.UTC);
    LocalDateTime local = candidate.toLocalDateTime();
    assertThat(local).isAfterOrEqualTo(before.minus(MysqlSearchSourceStore.CURSOR_SAFETY_MARGIN));
    assertThat(local).isBeforeOrEqualTo(after.minus(MysqlSearchSourceStore.CURSOR_SAFETY_MARGIN));
    assertThat(MysqlSearchSourceStore.CURSOR_SAFETY_MARGIN).isGreaterThan(Duration.ofSeconds(1));
  }

  /**
   * 이 JVM 에서 호출자 트랜잭션에 묶여 열려 있는 쓰기가 있으면 후보는 그 시작(MySQL 시계로 옮김) − 시계 여유 아래다 — 안전 여유보다 오래 열려 있어도 그
   * 트랜잭션의 행을 넘지 않는다(WD-1513 Task 8 수정 1). 트랜잭션이 끝나면 다시 안전 여유 기준으로 돌아간다.
   */
  @Test
  void cursorCandidateStaysBelowOpenBoundTransaction() throws Exception {
    java.util.concurrent.CountDownLatch bound = new java.util.concurrent.CountDownLatch(1);
    java.util.concurrent.CountDownLatch release = new java.util.concurrent.CountDownLatch(1);
    LocalDateTime serverBeforeBind = serverUtcNow();
    Thread writer =
        new Thread(
            () ->
                TenantContext.runScoped(
                    env.tenantId,
                    () ->
                        tx.executeWithoutResult(
                            s -> {
                              insert(
                                  src, row("열린 쓰기", "완료", 5L, true, LocalDate.parse("2026-01-05")));
                              bound.countDown();
                              try {
                                release.await(60, java.util.concurrent.TimeUnit.SECONDS);
                              } catch (InterruptedException e) {
                                Thread.currentThread().interrupt();
                              }
                            })));
    // 안전 여유를 0 으로 둔 인스턴스 — 여유가 후보를 낮추지 않아 「열린 묶인 트랜잭션」 쪽 겹만 드러난다.
    MysqlSearchSourceStore zeroMargin = new MysqlSearchSourceStore(connections, Duration.ZERO);
    try {
      writer.start();
      assertThat(bound.await(60, java.util.concurrent.TimeUnit.SECONDS)).isTrue();
      Thread.sleep(200);
      LocalDateTime open = zeroMargin.captureCursorCandidate().toLocalDateTime();
      // 묶기 직전 서버 시각 − 시계 여유 이하 근처: 지금(여유 0)이 아니라 열린 트랜잭션 시작 쪽으로 내려와 있다.
      assertThat(open)
          .isBeforeOrEqualTo(serverBeforeBind.plusSeconds(1))
          .isBefore(
              serverUtcNow().minus(MysqlSearchSourceStore.CLOCK_SKEW_ALLOWANCE).plusSeconds(1));
      release.countDown();
      writer.join(60_000);

      LocalDateTime closed = zeroMargin.captureCursorCandidate().toLocalDateTime();
      assertThat(closed).isAfter(open);
      // 커밋된 열린 쓰기의 행은 열려 있을 때 잡은 후보로 가져온다.
      assertThat(
              zeroMargin.fetchChanged(
                  src, List.of("content"), open.atOffset(ZoneOffset.UTC), 0L, 100))
          .extracting(r -> r.values().get("content"))
          .contains("열린 쓰기");
    } finally {
      release.countDown();
      writer.join(60_000);
    }
  }

  // ---------- 원본 조회·필터·대조 ----------

  /** id 목록이 IN 나눔(1000)을 넘어도 원본 조회·대조·필터 2단계가 모두 맞는다. */
  @Test
  void idListsOverChunkSizeAreSplit() {
    List<Long> real = List.of(idOf(src, "파이프 누수 신고"), idOf(src, "누수 재발"));
    List<Long> ids = new ArrayList<>(LongStream.rangeClosed(100_000, 102_500).boxed().toList());
    ids.addAll(real);

    assertThat(store.existingIds(src, ids)).containsExactlyInAnyOrderElementsOf(real);
    Map<Long, Map<String, Object>> rows = store.fetchRows(src, List.of("content", "cnt"), ids);
    assertThat(rows.keySet()).containsExactlyInAnyOrderElementsOf(real);
    assertThat(rows.get(real.get(1))).containsEntry("content", "누수 재발").containsEntry("cnt", 3L);
    RowQueryFilter done = filter(new RowFilter.Condition("done", "eq", true));
    assertThat(store.filterIds(src, ids, done)).containsExactly(idOf(src, "누수 재발"));

    assertThat(store.existingIds(src, List.of())).isEmpty();
    assertThat(store.fetchRows(src, List.of("content"), List.of())).isEmpty();
    assertThat(store.filterIds(src, List.of(), done)).isEmpty();
  }

  /** {@code toMysql()} 로 컴파일한 필터 — 문자열 eq·정수 in·BOOLEAN·DATE 비교 — 가 MySQL 에서 맞는 id 를 id 순으로 낸다. */
  @Test
  void filtersCompiledToMysqlSelectExpectedIds() {
    long leak = idOf(src, "파이프 누수 신고");
    long noise = idOf(src, "소음 민원 A-1023");
    long again = idOf(src, "누수 재발");

    assertThat(store.matchingIds(src, filter(new RowFilter.Condition("status", "eq", "완료")), 10))
        .containsExactly(noise, again);
    RowQueryFilter combined =
        filter(
            new RowFilter.Condition("cnt", "in", List.of(1, 3)),
            new RowFilter.Condition("done", "eq", true),
            new RowFilter.Condition("day", "gte", "2025-12-02"));
    assertThat(store.matchingIds(src, combined, 10)).containsExactly(again);
    assertThat(store.matchingIds(src, filter(new RowFilter.Condition("done", "eq", false)), 10))
        .containsExactly(leak);
    // limit 는 id 순 앞쪽부터 자른다.
    assertThat(store.matchingIds(src, filter(new RowFilter.Condition("cnt", "gte", 1)), 2))
        .containsExactly(leak, noise);
    assertThat(store.filterIds(src, List.of(leak, noise, again), combined)).containsExactly(again);
  }

  /**
   * 호출자 트랜잭션 안에서 읽어도 메타데이터 잠금을 쥐지 않는다 — 같은 트랜잭션이 끝나기 전에 그 테이블에 별도 커넥션 DDL 이 바로 돈다. 묶인 커넥션으로 읽으면 DDL
   * 이 잠금 대기 상한(여기서는 3초)에 걸려 실패한다.
   */
  @Test
  void readsInsideCallerTransactionDoNotHoldMetadataLock() {
    tx.executeWithoutResult(
        s -> {
          store.currentOid(src);
          store.fetchChanged(src, COLUMNS, null, 0L, 10);
          store.fetchRows(src, COLUMNS, List.of(1L, 2L));
          store.matchingIds(src, filter(new RowFilter.Condition("done", "eq", true)), 10);
          store.filterIds(src, List.of(1L), filter(new RowFilter.Condition("done", "eq", true)));
          store.existingIds(src, List.of(1L));
          store.captureCursorCandidate();
          try (Connection ddl = MysqlTestContainer.openDba();
              Statement st = ddl.createStatement()) {
            st.execute("SET SESSION lock_wait_timeout = 3");
            st.execute("ALTER TABLE " + env.qualified(src) + " ADD COLUMN `probe_col` BIGINT");
          } catch (java.sql.SQLException e) {
            throw new IllegalStateException(e);
          }
        });
    assertThat(env.columnType(src, "probe_col")).isNotNull();
  }

  // ---------- 도우미 ----------

  private String newSource() {
    String t = "mysql_rss_" + SEQ.incrementAndGet();
    created.add(t);
    tableStore.createTable(
        t,
        List.of(
            col("content", "TEXT"),
            col("status", "VARCHAR", 20),
            col("cnt", "INTEGER"),
            col("done", "BOOLEAN"),
            col("day", "DATE")));
    return t;
  }

  private static Map<String, Object> row(
      String content, String status, long cnt, boolean done, LocalDate day) {
    Map<String, Object> m = new HashMap<>();
    m.put("content", content);
    m.put("status", status);
    m.put("cnt", cnt);
    m.put("done", done);
    m.put("day", day);
    return m;
  }

  @SafeVarargs
  private void insert(String table, Map<String, Object>... rows) {
    rowStore.insertBatch(table, COLUMNS, List.of(rows), TYPES);
  }

  private static RowQueryFilter filter(RowFilter.Condition... conditions) {
    return RowQueryFilter.validated(new RowFilter(List.of(conditions)), TYPES);
  }

  /** content 가 같은 행의 id(DBA 접속으로 원본에서 직접). */
  private long idOf(String table, String content) {
    try (Connection c = MysqlTestContainer.openDba();
        var ps =
            c.prepareStatement(
                "SELECT `id` FROM " + env.qualified(table) + " WHERE `content` = ?")) {
      ps.setString(1, content);
      try (ResultSet rs = ps.executeQuery()) {
        assertThat(rs.next()).as("행 '%s'", content).isTrue();
        return rs.getLong(1);
      }
    } catch (java.sql.SQLException e) {
      throw new IllegalStateException(e);
    }
  }

  private long maxId(String table) {
    return Long.parseLong(env.dbaQuery("SELECT MAX(`id`) FROM " + env.qualified(table)).get(0));
  }

  /** MySQL 서버 지금(UTC). */
  private LocalDateTime serverUtcNow() {
    try (Connection c = MysqlTestContainer.openDba();
        Statement st = c.createStatement();
        ResultSet rs = st.executeQuery("SELECT UTC_TIMESTAMP(6)")) {
      rs.next();
      return rs.getObject(1, LocalDateTime.class);
    } catch (java.sql.SQLException e) {
      throw new IllegalStateException(e);
    }
  }

  /** MySQL 서버 시계가 다음 초로 넘어갈 때까지 기다린다 — 초 단위 CREATE_TIME 이 앞 DDL 과 겹치지 않게. */
  private void awaitNextSecond() throws InterruptedException {
    LocalDateTime start = serverUtcNow().withNano(0);
    while (!serverUtcNow().withNano(0).isAfter(start)) {
      Thread.sleep(50);
    }
  }
}
