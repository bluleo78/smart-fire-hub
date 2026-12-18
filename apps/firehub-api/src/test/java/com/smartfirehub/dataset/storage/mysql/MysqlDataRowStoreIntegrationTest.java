package com.smartfirehub.dataset.storage.mysql;

import static com.smartfirehub.dataset.storage.mysql.MysqlTestEnvironment.col;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.fail;

import com.smartfirehub.dataset.dto.DatasetColumnRequest;
import com.smartfirehub.dataset.dto.SpatialFilter;
import com.smartfirehub.dataset.exception.InvalidTableNameException;
import com.smartfirehub.dataset.exception.RowNotFoundException;
import com.smartfirehub.dataset.service.DataTableRowService.UpsertResult;
import com.smartfirehub.dataset.service.DataTableService;
import com.smartfirehub.dataset.storage.DataStoreFeatureUnsupportedException;
import com.smartfirehub.global.tenant.TenantContext;
import java.math.BigDecimal;
import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TimeZone;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * MySQL 행 저장소의 조회·단건·일괄 입력 시험(WD-1512) — 실제 Spring 컨텍스트와 Testcontainers MySQL 8.4 위에서 돈다. 검토 초점: 같은
 * 정렬 값 페이징의 빠짐·겹침, 검색어 와일드카드, JVM 시간대와 무관한 날짜·시각 왕복, 가져오기 순서(트랜잭션 안 promote → 커밋 뒤 스테이징 drop)가
 * 메타데이터 잠금에 멈추지 않는 것. Docker 가 없으면 클래스째 건너뛴다.
 */
class MysqlDataRowStoreIntegrationTest extends MysqlTenantIntegrationTestBase {

  private static final AtomicInteger SEQ = new AtomicInteger();

  @Autowired private MysqlDataTableStore tableStore;
  @Autowired private MysqlDataRowStore rowStore;
  @Autowired private TransactionTemplate tx;

  /** 시험이 만든 테이블 — 각 시험이 끝나면 DBA 접속으로 지운다. */
  private final List<String> created = new ArrayList<>();

  private TimeZone savedZone;

  @BeforeEach
  void useMysqlTenant() {
    TenantContext.set(env.tenantId);
    savedZone = TimeZone.getDefault();
  }

  @AfterEach
  void cleanUp() {
    TimeZone.setDefault(savedZone);
    for (String t : created) {
      env.dba("DROP TABLE IF EXISTS " + env.qualified(t));
    }
    created.clear();
  }

  /** 새 테이블을 만들고 정리 대상에 올린다. */
  private String table(DatasetColumnRequest... columns) {
    String t = "mysql_rs_" + SEQ.incrementAndGet();
    created.add(t);
    tableStore.createTable(t, List.of(columns));
    return t;
  }

  private static Map<String, Object> row(Object... kv) {
    Map<String, Object> m = new LinkedHashMap<>();
    for (int i = 0; i < kv.length; i += 2) {
      m.put((String) kv[i], kv[i + 1]);
    }
    return m;
  }

  private List<Map<String, Object>> query(
      String table, List<String> columns, String search, int page, int size, String sortBy) {
    return rowStore.queryData(table, columns, columns, search, page, size, sortBy, "ASC", Map.of());
  }

  @Test
  void 같은_정렬값_페이징은_빠짐_겹침이_없다() {
    String t = table(col("grp", "INTEGER"), col("name", "TEXT"));
    List<Map<String, Object>> rows = new ArrayList<>();
    for (int i = 0; i < 25; i++) {
      rows.add(row("grp", 7, "name", "n" + i));
    }
    rowStore.insertBatch(t, List.of("grp", "name"), rows, Map.of());

    Set<Object> ids = new LinkedHashSet<>();
    int total = 0;
    for (int page = 0; page < 3; page++) {
      List<Map<String, Object>> got =
          rowStore.queryData(
              t,
              List.of("grp", "name"),
              List.of("grp", "name"),
              null,
              page,
              10,
              "grp",
              "ASC",
              Map.of());
      total += got.size();
      got.forEach(r -> ids.add(r.get("id")));
    }

    assertThat(total).isEqualTo(25);
    assertThat(ids).hasSize(25);
  }

  @Test
  void 검색어의_와일드카드는_글자로_찾는다() {
    String t = table(col("name", "TEXT"));
    rowStore.insertBatch(
        t,
        List.of("name"),
        List.of(row("name", "a%b"), row("name", "axb"), row("name", "a_b"), row("name", "a\\b")),
        Map.of());

    assertThat(query(t, List.of("name"), "%", 0, 10, null))
        .extracting(r -> r.get("name"))
        .containsExactly("a%b");
    assertThat(query(t, List.of("name"), "_", 0, 10, null))
        .extracting(r -> r.get("name"))
        .containsExactly("a_b");
    assertThat(query(t, List.of("name"), "\\", 0, 10, null))
        .extracting(r -> r.get("name"))
        .containsExactly("a\\b");
    assertThat(rowStore.countRows(t, List.of("name"), "%", Map.of())).isEqualTo(1);
  }

  @Test
  void 날짜_시각은_시간대와_무관하게_왕복한다() {
    String t = table(col("born", "DATE"), col("seen", "TIMESTAMP"));
    TimeZone.setDefault(TimeZone.getTimeZone("Asia/Seoul"));
    LocalDateTime seen = LocalDateTime.of(2026, 1, 1, 0, 30, 0, 123456000);

    Long id =
        rowStore.insertRow(
            t,
            List.of("born", "seen"),
            row("born", LocalDate.of(2026, 1, 1), "seen", seen),
            Map.of());
    Map<String, Object> got = rowStore.getRow(t, List.of("born", "seen"), id, Map.of());

    assertThat(got.get("born")).isEqualTo(LocalDate.of(2026, 1, 1));
    assertThat(got.get("seen")).isEqualTo(seen);
    // 물리 값도 그대로여야 한다(DBA 접속, 시간대 변환 없음).
    assertThat(env.dbaQuery("SELECT CAST(`seen` AS CHAR) FROM " + env.qualified(t)))
        .containsExactly("2026-01-01 00:30:00.123456");
  }

  @Test
  void insertRow_후_getRow_는_같은_트랜잭션에서_보인다() {
    String t = table(col("name", "TEXT"));

    Map<String, Object> got =
        tx.execute(
            status -> {
              Long id = rowStore.insertRow(t, List.of("name"), row("name", "tx"), Map.of());
              // 다른 세션(DBA)에서는 아직 안 보여야 한다 — 묶인 커넥션 안의 미커밋 쓰기라는 증거.
              assertThat(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(t)))
                  .containsExactly("0");
              return rowStore.getRow(t, List.of("name"), id, Map.of());
            });

    assertThat(got).containsEntry("name", "tx").containsKey("created_at");
  }

  @Test
  void 읽은_값은_Tibero_와_같은_자바_타입이다() {
    String t =
        table(
            col("name", "TEXT"),
            col("qty", "INTEGER"),
            col("price", "DECIMAL"),
            col("active", "BOOLEAN"));
    rowStore.insertBatch(
        t,
        List.of("name", "qty", "price", "active"),
        List.of(row("name", "x", "qty", 5, "price", new BigDecimal("1.5"), "active", true)),
        Map.of());

    Map<String, Object> got =
        rowStore
            .queryData(
                t,
                List.of("name", "qty", "price", "active"),
                List.of(),
                null,
                0,
                10,
                null,
                "ASC",
                Map.of())
            .get(0);

    assertThat(got.get("id")).isInstanceOf(Long.class);
    assertThat(got.get("qty")).isEqualTo(5L);
    assertThat((BigDecimal) got.get("price")).isEqualByComparingTo("1.5");
    assertThat(got.get("active")).isEqualTo(Boolean.TRUE);
    assertThat(got.get("name")).isEqualTo("x");
  }

  @Test
  void 검색은_대소문자를_무시하고_불리언은_true_false_로_찾으며_출력과_검색_컬럼이_분리된다() {
    String t = table(col("name", "TEXT"), col("active", "BOOLEAN"), col("qty", "INTEGER"));
    rowStore.insertBatch(
        t,
        List.of("name", "active", "qty"),
        List.of(
            row("name", "Apple", "active", true, "qty", 1),
            row("name", "Banana", "active", false, "qty", 2)),
        Map.of());

    assertThat(query(t, List.of("name", "active", "qty"), "APPLE", 0, 10, null)).hasSize(1);
    assertThat(query(t, List.of("name", "active", "qty"), "false", 0, 10, null))
        .extracting(r -> r.get("name"))
        .containsExactly("Banana");
    // 출력은 name 만, 검색은 qty 에 건다.
    List<Map<String, Object>> got =
        rowStore.queryData(t, List.of("name"), List.of("qty"), "2", 0, 10, null, "ASC", Map.of());
    assertThat(got).hasSize(1);
    assertThat(got.get(0)).containsEntry("name", "Banana").doesNotContainKey("qty");
  }

  @Test
  void NULL_은_정렬_방향과_무관하게_맨_뒤다() {
    String t = table(col("qty", "INTEGER"));
    rowStore.insertBatch(
        t,
        List.of("qty"),
        List.of(row("qty", null), row("qty", 2), row("qty", null), row("qty", 1)),
        Map.of());

    List<Map<String, Object>> asc =
        rowStore.queryData(t, List.of("qty"), List.of(), null, 0, 10, "qty", "ASC", Map.of());
    List<Map<String, Object>> desc =
        rowStore.queryData(t, List.of("qty"), List.of(), null, 0, 10, "qty", "DESC", Map.of());

    assertThat(asc).extracting(r -> r.get("qty")).containsExactly(1L, 2L, null, null);
    assertThat(desc).extracting(r -> r.get("qty")).containsExactly(2L, 1L, null, null);
  }

  @Test
  void 검색은_대소문자를_무시하고_악센트는_구분한다() {
    String t = table(col("name", "TEXT"));
    rowStore.insertBatch(
        t, List.of("name"), List.of(row("name", "cafe"), row("name", "café")), Map.of());

    assertThat(query(t, List.of("name"), "CAFÉ", 0, 10, null))
        .extracting(r -> r.get("name"))
        .containsExactly("café");
    assertThat(query(t, List.of("name"), "CAFE", 0, 10, null))
        .extracting(r -> r.get("name"))
        .containsExactly("cafe");
    assertThat(rowStore.countRows(t, List.of("name"), "café", Map.of())).isEqualTo(1);
  }

  @Test
  void 단건_수정_삭제와_없는_행() {
    String t = table(col("name", "TEXT"));
    Long id1 = rowStore.insertRow(t, List.of("name"), row("name", "one"), Map.of());
    Long id2 = rowStore.insertRow(t, List.of("name"), row("name", "two"), Map.of());

    rowStore.updateRow(t, id1, List.of("name"), row("name", "uno"), Map.of());
    assertThat(rowStore.getRow(t, List.of("name"), id1, Map.of())).containsEntry("name", "uno");
    assertThatThrownBy(
            () -> rowStore.updateRow(t, 999_999L, List.of("name"), row("name", "x"), Map.of()))
        .isInstanceOf(RowNotFoundException.class);

    assertThat(rowStore.deleteRows(t, List.of())).isZero();
    assertThat(rowStore.deleteRows(t, List.of(id2))).isEqualTo(1);
    assertThatThrownBy(() -> rowStore.getRow(t, List.of("name"), id2, Map.of()))
        .isInstanceOf(RowNotFoundException.class);

    rowStore.truncateTable(t);
    assertThat(rowStore.countRows(t, List.of("name"), null, Map.of())).isZero();
  }

  @Test
  void 일괄_입력은_청크마다_진행을_알리고_importId_를_채운다() {
    String t = table(col("qty", "INTEGER"));
    List<Map<String, Object>> rows = new ArrayList<>();
    for (int i = 0; i < 1200; i++) {
      rows.add(row("qty", i));
    }
    List<String> calls = new ArrayList<>();

    rowStore.insertBatchWithProgress(
        t, List.of("qty"), rows, 42L, (done, total) -> calls.add(done + "/" + total), Map.of());

    assertThat(calls).containsExactly("500/1200", "1000/1200", "1200/1200");
    assertThat(rowStore.countRows(t, List.of("qty"), null, Map.of())).isEqualTo(1200);
    assertThat(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(t) + " WHERE import_id = 42"))
        .containsExactly("1200");
  }

  @Test
  void 유일성_NULL_중복_검사() {
    String t = table(col("name", "TEXT"), col("a", "INTEGER"), col("b", "INTEGER"));
    rowStore.insertBatch(
        t,
        List.of("name", "a", "b"),
        List.of(
            row("name", "x", "a", 1, "b", null),
            row("name", "y", "a", 1, "b", null),
            row("name", "y", "a", 2, "b", 3)),
        Map.of());

    assertThat(rowStore.hasNulls(t, "b")).isTrue();
    assertThat(rowStore.hasNulls(t, "a")).isFalse();
    assertThat(rowStore.checkDataUniqueness(t, List.of("name"))).isFalse();
    assertThat(rowStore.checkDataUniqueness(t, List.of("a", "b"))).isFalse();
    assertThat(rowStore.checkDataUniqueness(t, List.of("a", "name"))).isTrue();
    List<Map<String, Object>> dups = rowStore.findDuplicateRows(t, List.of("name"), 10);
    assertThat(dups).hasSize(1);
    assertThat(dups.get(0)).containsEntry("name", "y").containsEntry("duplicate_count", 2L);
  }

  @Test
  void 공간_필터와_GEOMETRY_힌트는_422_거부다() {
    String t = table(col("name", "TEXT"));
    SpatialFilter filter = new SpatialFilter.Nearby("geom", 127.0, 37.0, 100.0);

    assertThatThrownBy(() -> rowStore.countRows(t, List.of(), Map.of(), null, filter))
        .isInstanceOf(DataStoreFeatureUnsupportedException.class);
    assertThatThrownBy(
            () ->
                rowStore.insertBatch(
                    t, List.of("name"), List.of(row("name", "x")), Map.of("name", "GEOMETRY")))
        .isInstanceOf(DataStoreFeatureUnsupportedException.class);
  }

  /** PK 컬럼 요청(NOT NULL). */
  private static DatasetColumnRequest pk(String name, String type) {
    return pk(name, type, null);
  }

  private static DatasetColumnRequest pk(String name, String type, Integer maxLength) {
    return new DatasetColumnRequest(name, name, type, maxLength, false, false, null, true);
  }

  // ---------- upsert·스테이징(WD-1512 Task 2) ----------

  /**
   * {@code DataImportService} 와 같은 순서 — 스테이징 만들기·채우기는 트랜잭션 밖, promote 는 트랜잭션 안, 스테이징 drop 은 커밋 뒤.
   * MySQL 은 트랜잭션 안에서 읽은 스테이징의 메타데이터 잠금을 커밋까지 쥐므로 drop 이 커밋 전에 불리면 멈춘다 — 20초 안에 끝나야 한다. 별도 스레드로 돌리므로
   * 테넌트 컨텍스트를 이 스레드에서 다시 건다.
   */
  @Test
  @Timeout(value = 20, threadMode = Timeout.ThreadMode.SEPARATE_THREAD)
  void 가져오기_순서대로_promote_커밋_뒤_drop_은_멈추지_않는다() {
    TenantContext.set(env.tenantId);
    String t = table(pk("name", "TEXT"), col("qty", "INTEGER"));
    List<String> cols = List.of("name", "qty");
    rowStore.insertBatch(t, cols, List.of(row("name", "x", "qty", 1)), Map.of());

    String staging = rowStore.createStagingTable(t, cols);
    rowStore.insertStagingBatchWithProgress(
        staging,
        cols,
        List.of(row("name", "x", "qty", 10), row("name", "y", "qty", 2)),
        (done, total) -> {});
    UpsertResult result =
        tx.execute(s -> rowStore.promoteStagingToUpsert(staging, t, cols, List.of("name"), 7L));
    rowStore.dropStagingTable(staging);

    assertThat(result).isEqualTo(new UpsertResult(1, 1));
    assertThat(
            env.dbaQuery("SELECT CONCAT(name, ':', qty, ':', import_id) FROM " + env.qualified(t)))
        .containsExactlyInAnyOrder("x:10:7", "y:2:7");
    assertThat(env.tableExists(staging)).isFalse();
  }

  @Test
  void 고아_스테이징은_나이를_넘으면_지운다() {
    String t = table(pk("name", "TEXT"));
    String staging = rowStore.createStagingTable(t, List.of("name"));

    assertThat(rowStore.dropStaleStagingTables(env.tenantId, Duration.ofHours(1))).isZero();
    assertThat(env.tableExists(staging)).isTrue();
    assertThat(rowStore.dropStaleStagingTables(env.tenantId, Duration.ZERO)).isEqualTo(1);
    assertThat(env.tableExists(staging)).isFalse();
    assertThat(rowStore.dropStaleStagingTables(env.tenantId, Duration.ZERO)).isZero();
  }

  @Test
  void 고아_정리는_스테이징_모양의_사용자_테이블을_지우지_않는다() {
    // 이름이 stg_<24hex> 모양이어도 _seq 컬럼이 없는 사용자 테이블은 스테이징이 아니다.
    String lookalike = "stg_0123456789abcdef01234567";
    created.add(lookalike);
    tableStore.createTable(lookalike, List.of(col("name", "TEXT")));

    assertThat(rowStore.dropStaleStagingTables(env.tenantId, Duration.ZERO)).isZero();
    assertThat(env.tableExists(lookalike)).isTrue();
  }

  @Test
  void 스테이징_삭제는_없어도_조용하고_스테이징_이름이_아니면_거부한다() {
    String t = table(pk("name", "TEXT"));
    String staging = rowStore.createStagingTable(t, List.of("name"));

    rowStore.dropStagingTable(staging);
    rowStore.dropStagingTable(staging);

    assertThatThrownBy(() -> rowStore.dropStagingTable(t))
        .isInstanceOf(InvalidTableNameException.class);
    assertThat(env.tableExists(t)).isTrue();
    assertThatThrownBy(
            () -> rowStore.insertTempBatch(t, List.of("name"), List.of(row("name", "x")), Map.of()))
        .isInstanceOf(InvalidTableNameException.class);
  }

  @Test
  void insertTempBatch_는_스테이징에만_쓰고_교체_반영은_마지막_행_우선이다() {
    String t = table(pk("name", "TEXT"), col("qty", "INTEGER"));
    List<String> cols = List.of("name", "qty");
    rowStore.insertBatch(t, cols, List.of(row("name", "old", "qty", 1)), Map.of());
    String staging = rowStore.createStagingTable(t, cols);

    rowStore.insertTempBatch(
        staging,
        cols,
        List.of(row("name", "a", "qty", 1), row("name", "b", "qty", 2), row("name", "a", "qty", 3)),
        Map.of());
    rowStore.promoteStagingToReplace(staging, t, cols, List.of("name"));
    rowStore.dropStagingTable(staging);

    List<Map<String, Object>> rows = query(t, cols, null, 0, 10, null);
    assertThat(rows).extracting(r -> r.get("name")).containsExactly("b", "a");
    assertThat(rows).extracting(r -> r.get("qty")).containsExactly(2L, 3L);
  }

  /**
   * 최종 리뷰 I1 — 교체 가져오기는 한 트랜잭션 안에서 반영 뒤 행 수를 센다. 읽기가 별도 자동 커밋 커넥션이면 교체 전(커밋된) 행 수가 나와 반영·중복 행 수가
   * 틀린다. 묶인 커넥션이 있으면 그것으로 읽어 자기 쓰기가 보여야 한다.
   */
  @Test
  void 교체_반영_뒤_같은_트랜잭션에서_센_행_수와_조회는_새_행을_본다() {
    String t = table(pk("name", "TEXT"), col("qty", "INTEGER"));
    List<String> cols = List.of("name", "qty");
    rowStore.insertBatch(
        t,
        cols,
        List.of(
            row("name", "o1", "qty", 1), row("name", "o2", "qty", 2), row("name", "o3", "qty", 3)),
        Map.of());
    String staging = rowStore.createStagingTable(t, cols);
    rowStore.insertTempBatch(
        staging,
        cols,
        List.of(
            row("name", "a", "qty", 1),
            row("name", "b", "qty", 2),
            row("name", "c", "qty", 3),
            row("name", "d", "qty", 4),
            row("name", "e", "qty", 5)),
        Map.of());

    List<Long> seen =
        tx.execute(
            s -> {
              // 묶인 커넥션이 아직 없을 때: 자동 커밋 읽기 — 기존 3행.
              long before = rowStore.countRows(t, cols, null, Map.of());
              rowStore.promoteStagingToReplace(staging, t, cols, List.of("name"));
              long after = rowStore.countRows(t, cols, null, Map.of());
              long queried = query(t, cols, null, 0, 100, null).size();
              long searched = rowStore.countRows(t, cols, "c", Map.of());
              return List.of(before, after, queried, searched);
            });
    rowStore.dropStagingTable(staging);

    assertThat(seen).containsExactly(3L, 5L, 5L, 1L);
    // 커밋 뒤 트랜잭션 밖(자동 커밋) 읽기도 같은 값이다.
    assertThat(rowStore.countRows(t, cols, null, Map.of())).isEqualTo(5);
  }

  @Test
  @Timeout(value = 20, threadMode = Timeout.ThreadMode.SEPARATE_THREAD)
  void 쓰기_없는_트랜잭션과_트랜잭션_밖의_읽기는_묶지_않고_자동_커밋으로_읽는다() {
    TenantContext.set(env.tenantId);
    String t = table(col("qty", "INTEGER"));
    rowStore.insertBatch(t, List.of("qty"), List.of(row("qty", 1), row("qty", 2)), Map.of());

    assertThat(rowStore.countRows(t, List.of("qty"), null, Map.of())).isEqualTo(2);
    Long inTx = tx.execute(s -> rowStore.countRows(t, List.of("qty"), null, Map.of()));
    assertThat(inTx).isEqualTo(2);
    // 쓰기 없이 읽기만 한 트랜잭션 뒤에도 별도 DDL 이 잠금에 멈추지 않는다 — 읽기가 묶인 커넥션을 새로 만들지 않았다.
    env.dba("ALTER TABLE " + env.qualified(t) + " ADD COLUMN extra INT NULL");
  }

  @Test
  void 교체_반영은_PK_가_없으면_입력_순서대로_모두_복사한다() {
    String t = table(col("qty", "INTEGER"));
    String staging = rowStore.createStagingTable(t, List.of("qty"));
    rowStore.insertStagingBatchWithProgress(
        staging,
        List.of("qty"),
        List.of(row("qty", 5), row("qty", 5), row("qty", 4)),
        (done, total) -> {});

    rowStore.promoteStagingToReplace(staging, t, List.of("qty"), List.of());
    rowStore.dropStagingTable(staging);

    assertThat(query(t, List.of("qty"), null, 0, 10, null))
        .extracting(r -> r.get("qty"))
        .containsExactly(5L, 5L, 4L);
  }

  @Test
  void 교체_반영_뒤_트랜잭션이_롤백되면_기존_행이_남는다() {
    String t = table(pk("name", "TEXT"));
    rowStore.insertBatch(t, List.of("name"), List.of(row("name", "keep")), Map.of());
    String staging = rowStore.createStagingTable(t, List.of("name"));
    rowStore.insertStagingBatchWithProgress(
        staging, List.of("name"), List.of(row("name", "new")), (done, total) -> {});

    assertThatThrownBy(
            () ->
                tx.executeWithoutResult(
                    s -> {
                      rowStore.promoteStagingToReplace(
                          staging, t, List.of("name"), List.of("name"));
                      throw new IllegalStateException("롤백");
                    }))
        .isInstanceOf(IllegalStateException.class);
    rowStore.dropStagingTable(staging);

    assertThat(query(t, List.of("name"), null, 0, 10, null))
        .extracting(r -> r.get("name"))
        .containsExactly("keep");
  }

  @Test
  void 스테이징은_대상의_물리_타입을_따른다() {
    String t = table(pk("name", "VARCHAR", 20), col("n", "INTEGER"), col("d", "DECIMAL"));
    String staging = rowStore.createStagingTable(t, List.of("name", "n", "d"));

    assertThat(staging).matches("stg_[0-9a-f]{24}");
    assertThat(env.columnTypes(staging))
        .containsEntry("name", "varchar(20)")
        .containsEntry("n", "bigint")
        .containsEntry("d", "decimal(18,6)")
        .containsKey("_seq");
    rowStore.dropStagingTable(staging);
  }

  @Test
  void 직접_upsert_는_청크_안_중복을_마지막_행_우선으로_정리하고_갱신_수를_센다() {
    String t = table(pk("name", "TEXT"), col("qty", "INTEGER"));
    List<String> cols = List.of("name", "qty");
    rowStore.insertBatch(t, cols, List.of(row("name", "x", "qty", 1)), Map.of());
    List<String> progress = new ArrayList<>();

    UpsertResult result =
        rowStore.upsertBatchWithProgress(
            t,
            cols,
            List.of("name"),
            List.of(
                row("name", "x", "qty", 5),
                row("name", "y", "qty", 6),
                row("name", "y", "qty", 7),
                row("name", "z", "qty", 8)),
            9L,
            (done, total) -> progress.add(done + "/" + total),
            Map.of());

    assertThat(result).isEqualTo(new UpsertResult(2, 1));
    assertThat(progress).containsExactly("4/4");
    assertThat(
            env.dbaQuery("SELECT CONCAT(name, ':', qty, ':', import_id) FROM " + env.qualified(t)))
        .containsExactlyInAnyOrder("x:5:9", "y:7:9", "z:8:9");
  }

  @Test
  void 직접_upsert_는_복합_키와_청크_경계를_넘어서도_센다() {
    String t = table(pk("a", "INTEGER"), pk("b", "VARCHAR"), col("v", "INTEGER"));
    List<String> cols = List.of("a", "b", "v");
    List<Map<String, Object>> first = new ArrayList<>();
    for (int i = 0; i < 700; i++) {
      first.add(row("a", i, "b", "k", "v", 0));
    }
    UpsertResult r1 = rowStore.upsertBatch(t, cols, List.of("a", "b"), first, null, Map.of());
    // 1000 행 중 앞 700 은 기존 키(청크 경계 500 을 가로지른다), 뒤 300 은 새 키.
    List<Map<String, Object>> second = new ArrayList<>();
    for (int i = 0; i < 1000; i++) {
      second.add(row("a", i, "b", i < 700 ? "k" : "n", "v", 1));
    }
    UpsertResult r2 = rowStore.upsertBatch(t, cols, List.of("a", "b"), second, null, Map.of());

    assertThat(r1).isEqualTo(new UpsertResult(700, 0));
    assertThat(r2).isEqualTo(new UpsertResult(300, 700));
    assertThat(rowStore.countRows(t, cols, null, Map.of())).isEqualTo(1000);
    assertThat(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(t) + " WHERE v = 1"))
        .containsExactly("1000");
  }

  @Test
  void 직접_upsert_의_키_비교는_숫자_스케일과_무관하다() {
    String t = table(pk("amount", "DECIMAL"), col("v", "INTEGER"));
    List<String> cols = List.of("amount", "v");
    rowStore.insertBatch(t, cols, List.of(row("amount", new BigDecimal("1.50"), "v", 1)), Map.of());

    UpsertResult result =
        rowStore.upsertBatch(
            t,
            cols,
            List.of("amount"),
            List.of(row("amount", new BigDecimal("1.5"), "v", 2)),
            null,
            Map.of());

    assertThat(result).isEqualTo(new UpsertResult(0, 1));
  }

  @Test
  void 직접_upsert_의_입력_오류() {
    String t = table(pk("name", "TEXT"), col("qty", "INTEGER"));

    assertThat(rowStore.upsertBatch(t, List.of("name"), List.of("name"), List.of(), null, Map.of()))
        .isEqualTo(new UpsertResult(0, 0));
    assertThatThrownBy(
            () ->
                rowStore.upsertBatch(
                    t, List.of("name"), List.of(), List.of(row("name", "x")), null, Map.of()))
        .isInstanceOf(IllegalStateException.class);
    assertThatThrownBy(
            () ->
                rowStore.upsertBatch(
                    t, List.of("qty"), List.of("name"), List.of(row("qty", 1)), null, Map.of()))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(
            () ->
                rowStore.upsertBatch(
                    t,
                    List.of("name"),
                    List.of("name"),
                    List.of(row("name", "x")),
                    null,
                    Map.of("name", "GEOMETRY")))
        .isInstanceOf(DataStoreFeatureUnsupportedException.class);
  }

  @Test
  void 앞_1100자가_같은_두_TEXT_키는_스테이징_upsert_에서_둘_다_남는다() {
    String prefix = "p".repeat(1100);
    String t = table(pk("name", "TEXT"), col("qty", "INTEGER"));
    List<String> cols = List.of("name", "qty");
    String staging = rowStore.createStagingTable(t, cols);
    rowStore.insertStagingBatchWithProgress(
        staging,
        cols,
        List.of(
            row("name", prefix + "A", "qty", 1),
            row("name", prefix + "B", "qty", 2),
            row("name", prefix + "A", "qty", 3)),
        (done, total) -> {});

    UpsertResult first =
        tx.execute(s -> rowStore.promoteStagingToUpsert(staging, t, cols, List.of("name"), null));
    UpsertResult second =
        tx.execute(s -> rowStore.promoteStagingToUpsert(staging, t, cols, List.of("name"), null));
    rowStore.dropStagingTable(staging);

    assertThat(first).isEqualTo(new UpsertResult(2, 0));
    assertThat(second).isEqualTo(new UpsertResult(0, 2));
    assertThat(env.dbaQuery("SELECT RIGHT(name, 1), qty FROM " + env.qualified(t) + " ORDER BY 1"))
        .containsExactly("A", "B");
    assertThat(env.dbaQuery("SELECT SUM(qty) FROM " + env.qualified(t))).containsExactly("5");
  }

  @Test
  void 직접_upsert_의_해시_키_조회는_긴_TEXT_키도_기존_키로_센다() {
    String prefix = "q".repeat(1100);
    String t = table(pk("name", "TEXT"), col("qty", "INTEGER"));
    List<String> cols = List.of("name", "qty");
    rowStore.insertBatch(
        t,
        cols,
        List.of(row("name", prefix + "A", "qty", 1), row("name", prefix + "B", "qty", 2)),
        Map.of());

    UpsertResult result =
        rowStore.upsertBatch(
            t,
            cols,
            List.of("name"),
            List.of(row("name", prefix + "A", "qty", 10), row("name", prefix + "C", "qty", 3)),
            null,
            Map.of());

    assertThat(result).isEqualTo(new UpsertResult(1, 1));
    assertThat(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(t))).containsExactly("3");
  }

  @Test
  void 직접_upsert_의_날짜_키는_문자열로_와도_같은_키로_센다() {
    String t = table(pk("born", "DATE"), pk("seen", "TIMESTAMP"), col("v", "INTEGER"));
    List<String> cols = List.of("born", "seen", "v");
    rowStore.insertBatch(
        t,
        cols,
        List.of(
            row(
                "born",
                LocalDate.of(2026, 1, 2),
                "seen",
                LocalDateTime.of(2026, 1, 2, 3, 4, 5),
                "v",
                1)),
        Map.of());

    UpsertResult result =
        rowStore.upsertBatch(
            t,
            cols,
            List.of("born", "seen"),
            List.of(row("born", "2026-01-02", "seen", "2026-01-02 03:04:05", "v", 2)),
            null,
            Map.of());

    assertThat(result).isEqualTo(new UpsertResult(0, 1));
    assertThat(rowStore.countRows(t, cols, null, Map.of())).isEqualTo(1);
  }

  /**
   * 해시 키(긴 TEXT PK)의 개수 집계가 PK 유일 색인({@code ux_<table>_pk})을 타는지 {@code EXPLAIN} 으로 확인한다 — 색인을 못 타면
   * 스테이징 행마다 대상을 훑는다. 빈 테이블에서는 옵티마이저가 색인과 무관한 계획을 고르므로 대상에 행을 충분히 넣고 통계를 갱신한 뒤 본다.
   */
  @Test
  void 스테이징_개수_집계는_PK_유일_색인을_탄다() {
    String t = table(pk("name", "TEXT"), col("qty", "INTEGER"));
    List<String> cols = List.of("name", "qty");
    List<Map<String, Object>> rows = new ArrayList<>();
    for (int i = 0; i < 5000; i++) {
      rows.add(row("name", "key-" + i + "-" + "x".repeat(200), "qty", i));
    }
    rowStore.insertBatch(t, cols, rows, Map.of());
    String staging = rowStore.createStagingTable(t, cols);
    rowStore.insertStagingBatchWithProgress(staging, cols, rows.subList(0, 5), (done, total) -> {});
    env.dba("ANALYZE TABLE " + env.qualified(t) + ", " + env.qualified(staging));
    String sql =
        MysqlDmlSql.promoteUpsertCount(
            env.schema, t, staging, cols, List.of("name"), Set.of("name"), Set.of("name"));

    String plan = String.join("\n", env.dbaQuery("EXPLAIN FORMAT=TREE " + sql));
    UpsertResult result =
        tx.execute(s -> rowStore.promoteStagingToUpsert(staging, t, cols, List.of("name"), null));
    rowStore.dropStagingTable(staging);

    assertThat(plan).contains("index lookup on t using " + MysqlNames.pkIndex(t));
    assertThat(result).isEqualTo(new UpsertResult(0, 5));
  }

  /**
   * WD-1516 으로 뒤집은 시험 — 예전에는 {@code createTempTable} 이 원본 모양 {@code rtmp_…} 를 돌려줘 일반 삽입으로 썼다. 이제는
   * 사용자 컬럼 + {@code _seq} 의 {@code stg_…} 스테이징이라 스테이징 전용 삽입을 하고, {@code id} 는 없다. 실제 테이블 이름과 옛
   * {@code rtmp_…} 모양은 거부한다.
   */
  @Test
  void REPLACE_임시_테이블_stg_에는_스테이징_삽입으로_쓰고_실제_테이블과_rtmp_이름은_거부한다() {
    String t = table(col("name", "TEXT"), col("qty", "INTEGER"));
    List<String> cols = List.of("name", "qty");
    String temp = tableStore.createTempTable(t);
    try {
      assertThat(MysqlNames.isStagingName(temp)).isTrue();
      rowStore.insertTempBatch(
          temp, cols, List.of(row("name", "a", "qty", 1), row("name", "b", "qty", 2)), Map.of());

      assertThat(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(temp))).containsExactly("2");
      // 스테이징 모양이라 id 컬럼이 없고 입력 순번 _seq 가 매겨진다 — 스테이징 전용 삽입 경로로 썼다는 증거.
      assertThat(env.dbaQuery("SELECT MIN(`_seq`) FROM " + env.qualified(temp)))
          .doesNotContainNull();
      assertThat(env.columnTypes(temp)).doesNotContainKey("id");
      assertThatThrownBy(
              () ->
                  rowStore.insertTempBatch(t, cols, List.of(row("name", "c", "qty", 3)), Map.of()))
          .isInstanceOf(InvalidTableNameException.class);
      String rtmp = DataTableService.newTempTableName(t);
      assertThatThrownBy(
              () ->
                  rowStore.insertTempBatch(
                      rtmp, cols, List.of(row("name", "d", "qty", 4)), Map.of()))
          .isInstanceOf(InvalidTableNameException.class);
      assertThat(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(t))).containsExactly("0");
    } finally {
      tableStore.dropTempTable(t, temp);
    }
  }

  @Test
  void 직접_upsert_의_VARCHAR_키는_숫자로_와도_저장된_문자열과_같은_키로_센다() {
    String t = table(pk("code", "VARCHAR", 50), col("v", "INTEGER"));
    List<String> cols = List.of("code", "v");
    rowStore.insertBatch(t, cols, List.of(row("code", "100", "v", 1)), Map.of());

    UpsertResult result =
        rowStore.upsertBatch(
            t, cols, List.of("code"), List.of(row("code", 100, "v", 2)), null, Map.of());

    assertThat(result).isEqualTo(new UpsertResult(0, 1));
    assertThat(rowStore.countRows(t, cols, null, Map.of())).isEqualTo(1);
  }

  @Test
  void 직접_upsert_의_VARCHAR_키는_청크_안_100_과_문자열_100_을_한_행으로_정리한다() {
    String t = table(pk("code", "VARCHAR", 50), col("v", "INTEGER"));
    List<String> cols = List.of("code", "v");

    UpsertResult result =
        rowStore.upsertBatch(
            t,
            cols,
            List.of("code"),
            List.of(
                row("code", 100, "v", 1),
                row("code", "100", "v", 2),
                row("code", new BigDecimal("100"), "v", 3),
                row("code", true, "v", 4),
                row("code", "1", "v", 5)),
            null,
            Map.of());

    // 100·"100"·BigDecimal 100 은 같은 키 "100", true 는 MySQL 이 "1" 로 저장해 "1" 과 같은 키.
    assertThat(result).isEqualTo(new UpsertResult(2, 0));
    assertThat(
            env.dbaQuery("SELECT CONCAT(code, ':', v) FROM " + env.qualified(t) + " ORDER BY code"))
        .containsExactly("1:5", "100:3");
  }

  @Test
  void 직접_upsert_의_DECIMAL_키는_문자열_스케일과_무관하게_기존_키로_센다() {
    String t = table(pk("amount", "DECIMAL"), col("v", "INTEGER"));
    List<String> cols = List.of("amount", "v");
    rowStore.insertBatch(t, cols, List.of(row("amount", new BigDecimal("1.5"), "v", 1)), Map.of());

    UpsertResult result =
        rowStore.upsertBatch(
            t,
            cols,
            List.of("amount"),
            List.of(row("amount", "1.50", "v", 2), row("amount", 1.5d, "v", 3)),
            null,
            Map.of());

    assertThat(result).isEqualTo(new UpsertResult(0, 1));
    assertThat(rowStore.countRows(t, cols, null, Map.of())).isEqualTo(1);
  }

  @Test
  void 직접_upsert_의_시각_키는_나노초를_마이크로초로_반올림한_키로_센다() {
    String t = table(pk("seen", "TIMESTAMP"), col("v", "INTEGER"));
    List<String> cols = List.of("seen", "v");
    rowStore.insertBatch(
        t,
        cols,
        List.of(row("seen", LocalDateTime.of(2026, 1, 2, 3, 4, 5, 123_457_000), "v", 1)),
        Map.of());

    UpsertResult result =
        rowStore.upsertBatch(
            t,
            cols,
            List.of("seen"),
            List.of(row("seen", LocalDateTime.of(2026, 1, 2, 3, 4, 5, 123_456_789), "v", 2)),
            null,
            Map.of());

    assertThat(result).isEqualTo(new UpsertResult(0, 1));
    assertThat(rowStore.countRows(t, cols, null, Map.of())).isEqualTo(1);
  }

  @Test
  void 직접_upsert_의_DECIMAL_키는_컬럼_스케일_반올림_문자열도_기존_키로_센다() {
    String t = table(pk("amount", "DECIMAL"), col("v", "INTEGER"));
    List<String> cols = List.of("amount", "v");
    rowStore.insertBatch(
        t, cols, List.of(row("amount", new BigDecimal("1.234568"), "v", 1)), Map.of());

    // 문자열 1.2345675 를 그대로 바인딩하면 MySQL 이 double 로 비교해 기존 키를 놓친다 — 컬럼 스케일로 반올림해 바인딩한다.
    UpsertResult result =
        rowStore.upsertBatch(
            t,
            cols,
            List.of("amount"),
            List.of(row("amount", "1.2345675", "v", 2)),
            null,
            Map.of());

    assertThat(result).isEqualTo(new UpsertResult(0, 1));
    assertThat(rowStore.countRows(t, cols, null, Map.of())).isEqualTo(1);
  }

  @Test
  void 직접_upsert_의_DATE_와_시각_키는_문자열과_나노초로_와도_기존_키로_센다() {
    String t = table(pk("born", "DATE"), pk("seen", "TIMESTAMP"), col("v", "INTEGER"));
    List<String> cols = List.of("born", "seen", "v");
    rowStore.insertBatch(
        t,
        cols,
        List.of(
            row(
                "born",
                LocalDate.of(2026, 1, 1),
                "seen",
                LocalDateTime.of(2026, 1, 1, 3, 4, 5, 123_457_000),
                "v",
                1)),
        Map.of());

    UpsertResult result =
        rowStore.upsertBatch(
            t,
            cols,
            List.of("born", "seen"),
            List.of(row("born", "2026-01-01", "seen", "2026-01-01 03:04:05.123456789", "v", 2)),
            null,
            Map.of());

    assertThat(result).isEqualTo(new UpsertResult(0, 1));
    assertThat(rowStore.countRows(t, cols, null, Map.of())).isEqualTo(1);
  }

  @Test
  void 직접_upsert_의_BIGINT_키는_문자열_100_도_기존_키로_센다() {
    String t = table(pk("id_no", "INTEGER"), col("v", "INTEGER"));
    List<String> cols = List.of("id_no", "v");
    rowStore.insertBatch(t, cols, List.of(row("id_no", 100L, "v", 1)), Map.of());

    UpsertResult result =
        rowStore.upsertBatch(
            t, cols, List.of("id_no"), List.of(row("id_no", "100", "v", 2)), null, Map.of());

    assertThat(result).isEqualTo(new UpsertResult(0, 1));
    assertThat(rowStore.countRows(t, cols, null, Map.of())).isEqualTo(1);
  }

  @Test
  void 직접_upsert_의_BIGINT_키는_청크_안_100_과_문자열_100_을_한_행으로_정리한다() {
    String t = table(pk("id_no", "INTEGER"), col("v", "INTEGER"));
    List<String> cols = List.of("id_no", "v");

    UpsertResult result =
        rowStore.upsertBatch(
            t,
            cols,
            List.of("id_no"),
            List.of(
                row("id_no", 100, "v", 1), row("id_no", "100", "v", 2), row("id_no", 200L, "v", 3)),
            null,
            Map.of());

    assertThat(result).isEqualTo(new UpsertResult(2, 0));
    assertThat(
            env.dbaQuery(
                "SELECT CONCAT(id_no, ':', v) FROM " + env.qualified(t) + " ORDER BY id_no"))
        .containsExactly("100:2", "200:3");
  }

  @Test
  void 직접_upsert_의_BOOLEAN_키는_Boolean_과_문자열_1_을_같은_키로_센다() {
    String t = table(pk("flag", "BOOLEAN"), col("v", "INTEGER"));
    List<String> cols = List.of("flag", "v");
    rowStore.insertBatch(t, cols, List.of(row("flag", true, "v", 1)), Map.of());

    UpsertResult existing =
        rowStore.upsertBatch(
            t, cols, List.of("flag"), List.of(row("flag", "1", "v", 2)), null, Map.of());
    UpsertResult inChunk =
        rowStore.upsertBatch(
            t,
            cols,
            List.of("flag"),
            List.of(row("flag", false, "v", 3), row("flag", "0", "v", 4)),
            null,
            Map.of());

    assertThat(existing).isEqualTo(new UpsertResult(0, 1));
    assertThat(inChunk).isEqualTo(new UpsertResult(1, 0));
    assertThat(rowStore.countRows(t, cols, null, Map.of())).isEqualTo(2);
  }

  @Test
  void 직접_upsert_의_BOOLEAN_키는_0_1_밖_값도_저장된_숫자로_기존_키로_센다() {
    String t = table(pk("flag", "BOOLEAN"), col("v", "INTEGER"));
    List<String> cols = List.of("flag", "v");
    // TINYINT(1) 은 2 를 2 로, 0.4 를 0 으로 저장한다 — 읽을 때 getBoolean(1/0) 으로 접으면 기존 키 2 를 놓친다.
    rowStore.insertBatch(
        t, cols, List.of(row("flag", 2, "v", 1), row("flag", false, "v", 1)), Map.of());

    UpsertResult result =
        rowStore.upsertBatch(
            t,
            cols,
            List.of("flag"),
            List.of(
                row("flag", 2, "v", 2),
                row("flag", -1, "v", 3),
                row("flag", 0.4d, "v", 4),
                row("flag", "2", "v", 5)),
            null,
            Map.of());

    // 2("2" 와 한 행으로 정리)·0(0.4) 는 갱신, -1 은 삽입.
    assertThat(result).isEqualTo(new UpsertResult(1, 2));
    assertThat(
            env.dbaQuery(
                "SELECT CONCAT(flag, ':', v) FROM " + env.qualified(t) + " ORDER BY flag"))
        .containsExactly("-1:3", "0:4", "2:5");
  }

  @Test
  void 직접_upsert_의_DECIMAL_키는_컬럼의_실제_스케일로_반올림해_비교한다() {
    String t = table(pk("amount", "DECIMAL"), col("v", "INTEGER"));
    // 플랫폼이 만든 DECIMAL(19,6) 이 아닌 사용자 정의 스케일(2) 컬럼 — 1.005 는 1.01 로 저장된다(실제 MySQL 8.4 확인).
    env.dba("ALTER TABLE " + env.qualified(t) + " MODIFY COLUMN amount DECIMAL(10,2) NOT NULL");
    List<String> cols = List.of("amount", "v");
    rowStore.insertBatch(
        t, cols, List.of(row("amount", new BigDecimal("1.01"), "v", 1)), Map.of());

    // 1.005 는 1.01 로 저장되므로 기존 키다(스케일 6 으로 맞추면 1.005000 ≠ 1.01 이라 삽입으로 센다).
    UpsertResult existing =
        rowStore.upsertBatch(
            t, cols, List.of("amount"), List.of(row("amount", "1.005", "v", 2)), null, Map.of());
    // 1.004·1.0049996 은 둘 다 1.00 이라 한 행으로 정리돼 새 키 하나다.
    UpsertResult inChunk =
        rowStore.upsertBatch(
            t,
            cols,
            List.of("amount"),
            List.of(row("amount", "1.004", "v", 3), row("amount", "1.0049996", "v", 4)),
            null,
            Map.of());

    assertThat(existing).isEqualTo(new UpsertResult(0, 1));
    assertThat(inChunk).isEqualTo(new UpsertResult(1, 0));
    assertThat(
            env.dbaQuery(
                "SELECT CONCAT(amount, ':', v) FROM " + env.qualified(t) + " ORDER BY amount"))
        .containsExactly("1.00:4", "1.01:2");
  }

  @Test
  @Timeout(value = 20, threadMode = Timeout.ThreadMode.SEPARATE_THREAD)
  void 쓰기_없는_트랜잭션의_getRow_는_묶지_않고_자동_커밋으로_읽는다() {
    TenantContext.set(env.tenantId);
    String t = table(col("name", "TEXT"));
    Long id = rowStore.insertRow(t, List.of("name"), row("name", "a"), Map.of());

    // 트랜잭션이 아직 열린 채(커밋 전) 다른 연결에서 DDL 을 건다 — getRow 가 트랜잭션에 커넥션을 묶었다면 그 연결이 쥔 메타데이터 잠금 때문에
    // ALTER 가 커밋까지 멈춘다. 커밋 뒤에 DDL 을 걸면 잠금이 이미 풀려 옛 코드(withDml)도 통과하므로 반드시 트랜잭션 안에서 건다.
    tx.executeWithoutResult(
        s -> {
          Map<String, Object> got = rowStore.getRow(t, List.of("name"), id, Map.of());
          assertThat(got).containsEntry("name", "a");
          CompletableFuture<Void> ddl =
              CompletableFuture.runAsync(
                  () -> env.dba("ALTER TABLE " + env.qualified(t) + " ADD COLUMN extra INT NULL"));
          try {
            ddl.get(5, TimeUnit.SECONDS);
          } catch (TimeoutException e) {
            fail("getRow 가 트랜잭션에 커넥션을 묶어 다른 연결의 ALTER 가 메타데이터 잠금에 멈췄다");
          } catch (InterruptedException | ExecutionException e) {
            throw new IllegalStateException(e);
          }
        });
  }
}
