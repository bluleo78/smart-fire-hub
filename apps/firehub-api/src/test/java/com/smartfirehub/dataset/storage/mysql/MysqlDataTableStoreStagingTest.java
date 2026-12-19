package com.smartfirehub.dataset.storage.mysql;

import static com.smartfirehub.dataset.storage.mysql.MysqlTestEnvironment.col;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dataset.exception.InvalidTableNameException;
import com.smartfirehub.dataset.exception.OutputStructureChangedException;
import com.smartfirehub.dataset.service.DataTableService;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.pipeline.exception.ScriptExecutionException;
import com.smartfirehub.pipeline.service.executor.ExecutorClient;
import com.smartfirehub.support.MysqlTestContainer;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * MySQL 파이프라인 스테이징 → 출력 옮기기 시험(WD-1516) — Testcontainers MySQL 8.4 위에서 {@link MysqlDataTableStore}
 * 의 {@code createTempTable}·{@code swapTable}·{@code finishAppend} 를 실제 SQL 로 돌린다. 물리 확인은 DBA 접속으로
 * 해 시험 대상 코드와 독립적이다.
 *
 * <p>핵심 성질: 출력 표가 <b>같은 표로 남고</b>(RENAME 맞바꿈 아님) 표 단위 GRANT 가 그대로이며, 스테이징은 <b>커밋 뒤에야</b> 지워지고, 잠금
 * 충돌(1205·1213)은 롤백이라 출력이 온전한 채 {@link MysqlPipelineSql#OUTPUT_BUSY} 안내가 된다. Docker 가 없으면 클래스째
 * 건너뛴다.
 */
class MysqlDataTableStoreStagingTest extends MysqlTenantIntegrationTestBase {

  @Autowired private MysqlDataTableStore tableStore;
  @Autowired private MysqlDataRowStore rowStore;

  /** 시험이 만든 테이블 — 끝나면 모두 지운다. */
  private final List<String> created = new ArrayList<>();

  /** 시험이 만든 MySQL 계정 — 끝나면 모두 지운다. */
  private final List<String> users = new ArrayList<>();

  @BeforeEach
  void useMysqlTenant() {
    TenantContext.set(env.tenantId);
  }

  @AfterEach
  void dropFixtures() {
    for (String t : created) {
      try {
        env.dba("DROP TABLE IF EXISTS " + env.qualified(t));
      } catch (RuntimeException e) {
        // 정리 실패는 다음 시험에 영향이 없다(이름이 매번 다르다).
      }
    }
    created.clear();
    for (String u : users) {
      try {
        env.dba("DROP USER IF EXISTS '" + u + "'@'%'");
      } catch (RuntimeException e) {
        // 같은 이유.
      }
    }
    users.clear();
  }

  /** 출력 표(name TEXT, qty INTEGER)를 만들고 정리 대상에 올린다. */
  private String newOutput() {
    String t = "st_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
    created.add(t);
    tableStore.createTable(t, List.of(col("name", "TEXT"), col("qty", "INTEGER")));
    return t;
  }

  /** 스테이징을 만들고(정리 대상에 올리고) DBA 접속으로 행을 입력 순서대로 넣는다. */
  private String stagingWith(String output, String... namesInOrder) {
    String stg = tableStore.createTempTable(output);
    created.add(stg);
    for (int i = 0; i < namesInOrder.length; i++) {
      env.dba(
          "INSERT INTO "
              + env.qualified(stg)
              + " (`name`, `qty`) VALUES ('"
              + namesInOrder[i]
              + "', "
              + i
              + ")");
    }
    return stg;
  }

  /**
   * 출력 표(name VARCHAR(10), amount DECIMAL)를 만든 뒤 amount 를 플랫폼 기본이 아닌 DECIMAL(10,2) 로 바꿔 정리 대상에 올린다.
   */
  private String newDecimalOutput() {
    String t = "st_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
    created.add(t);
    tableStore.createTable(t, List.of(col("name", "VARCHAR", 10), col("amount", "DECIMAL", null)));
    env.dba("ALTER TABLE " + env.qualified(t) + " MODIFY COLUMN `amount` DECIMAL(10,2) NULL");
    return t;
  }

  private List<String> names(String table) {
    return env.dbaQuery("SELECT `name` FROM " + env.qualified(table) + " ORDER BY `id`");
  }

  // ---------- 스테이징 만들기 ----------

  @Test
  void createTempTable_returnsLowercaseStg_userColumnsAndSeq() {
    String t = newOutput();

    String stg = tableStore.createTempTable(t);
    created.add(stg);

    assertThat(stg).matches("stg_[0-9a-f]{24}");
    // 사용자 컬럼 + 입력 순번뿐 — id·import_id·created_at·_updated_at 은 옮길 때 채운다.
    assertThat(env.columnTypes(stg).keySet()).containsExactly("name", "qty", "_seq");
    assertThat(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(stg))).containsExactly("0");
  }

  @Test
  void requireTempTable_rejectsRtmpAndRealName() {
    String t = newOutput();
    String stg = tableStore.createTempTable(t);
    created.add(stg);

    tableStore.requireTempTable(t, stg);
    // 옛 rtmp_ 모양·실제 데이터 테이블·대문자 변형·null 은 거부한다.
    assertThatThrownBy(() -> tableStore.requireTempTable(t, DataTableService.newTempTableName(t)))
        .isInstanceOf(InvalidTableNameException.class);
    assertThatThrownBy(() -> tableStore.requireTempTable(t, t))
        .isInstanceOf(InvalidTableNameException.class);
    assertThatThrownBy(() -> tableStore.requireTempTable(t, stg.toUpperCase()))
        .isInstanceOf(InvalidTableNameException.class);
    assertThatThrownBy(() -> tableStore.requireTempTable(t, null))
        .isInstanceOf(InvalidTableNameException.class);
    // 파괴 연산도 같은 관문 — 실제 표는 지워지지 않는다.
    assertThatThrownBy(() -> tableStore.dropTempTable(t, t))
        .isInstanceOf(InvalidTableNameException.class);
    assertThat(env.tableExists(t)).isTrue();
  }

  // ---------- 옮기기(REPLACE) ----------

  @Test
  void swapTable_keepsSameTable_rowsInSeqOrder_grantSurvives() {
    String t = newOutput();
    env.dba("INSERT INTO " + env.qualified(t) + " (`name`, `qty`) VALUES ('old', 0)");
    String user = "stg_grant_" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
    users.add(user);
    env.dba("CREATE USER '" + user + "'@'%'");
    env.dba("GRANT SELECT ON " + env.qualified(t) + " TO '" + user + "'@'%'");
    String tableId = env.tableId(t);
    // 입력 순서(_seq)가 이름 정렬 순서와 다르게 넣는다.
    String stg = stagingWith(t, "zeta", "alpha", "mid");

    tableStore.swapTable(t, stg);

    // 같은 표다 — InnoDB 표 식별자가 그대로이고 슬롯 표 GRANT 가 남는다.
    assertThat(env.tableId(t)).isNotNull().isEqualTo(tableId);
    assertThat(
            env.dbaQuery(
                "SELECT PRIVILEGE_TYPE FROM information_schema.TABLE_PRIVILEGES"
                    + " WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND GRANTEE = ?",
                env.schema,
                t,
                "'" + user + "'@'%'"))
        .containsExactly("SELECT");
    // 옛 행은 사라지고 스테이징 행이 _seq 순서대로 id 를 받는다. _updated_at 은 채워진다.
    assertThat(names(t)).containsExactly("zeta", "alpha", "mid");
    assertThat(
            env.dbaQuery(
                "SELECT COUNT(*) FROM " + env.qualified(t) + " WHERE `_updated_at` IS NULL"))
        .containsExactly("0");
    assertThat(env.tableExists(stg)).isFalse();
  }

  @Test
  void swapTable_withoutOuterTransaction_isAtomicAndDropsStagingRightAway() {
    String t = newOutput();
    env.dba("INSERT INTO " + env.qualified(t) + " (`name`, `qty`) VALUES ('old', 0)");
    String stg = stagingWith(t, "n1", "n2");

    tableStore.swapTable(t, stg);

    assertThat(names(t)).containsExactly("n1", "n2");
    assertThat(env.tableExists(stg)).isFalse();
  }

  @Test
  void swapTable_dropsStagingOnlyAfterCommit() {
    String t = newOutput();
    env.dba("INSERT INTO " + env.qualified(t) + " (`name`, `qty`) VALUES ('old', 0)");
    String stg = stagingWith(t, "new1", "new2");

    fixtureTransactionTemplate.execute(
        status -> {
          tableStore.swapTable(t, stg);
          // 트랜잭션 안: 옮기기는 아직 커밋 전(다른 접속에는 옛 행)이고 스테이징은 남아 있다.
          assertThat(names(t)).containsExactly("old");
          assertThat(env.tableExists(stg)).isTrue();
          return null;
        });

    // 커밋 뒤: 새 행이 보이고 스테이징은 지워진다.
    assertThat(names(t)).containsExactly("new1", "new2");
    assertThat(env.tableExists(stg)).isFalse();
  }

  @Test
  void swapTable_rollback_keepsOriginalRows_andCallerDropsStaging() {
    String t = newOutput();
    env.dba("INSERT INTO " + env.qualified(t) + " (`name`, `qty`) VALUES ('old', 0)");
    String stg = stagingWith(t, "new1", "new2");

    fixtureTransactionTemplate.execute(
        status -> {
          tableStore.swapTable(t, stg);
          status.setRollbackOnly();
          return null;
        });

    // 롤백 뒤: 원본 행 그대로. 스테이징은 저장소가 지우지 않는다 — 호출자의 dropTempTable 몫.
    assertThat(names(t)).containsExactly("old");
    assertThat(env.tableExists(stg)).isTrue();
    tableStore.dropTempTable(t, stg);
    assertThat(env.tableExists(stg)).isFalse();
  }

  @Test
  void swapTable_columnSetMismatch_throwsOutputStructureChanged() {
    String t = newOutput();
    env.dba("INSERT INTO " + env.qualified(t) + " (`name`, `qty`) VALUES ('keep', 1)");
    String stg = stagingWith(t, "x");
    // 스테이징을 만든 뒤 출력에 필드가 추가됐다 — 스테이징과 출력의 사용자 컬럼 집합이 다르다.
    tableStore.addColumn(t, col("extra", "INTEGER"));

    assertThatThrownBy(() -> tableStore.swapTable(t, stg))
        .isInstanceOf(OutputStructureChangedException.class);
    assertThatThrownBy(() -> tableStore.finishAppend(t, stg, 1))
        .isInstanceOf(OutputStructureChangedException.class);

    // 아무것도 옮기지 않고 원본을 둔다.
    assertThat(names(t)).containsExactly("keep");
    assertThat(env.tableExists(stg)).isTrue();
  }

  /**
   * 컬럼 이름이 같아도 스테이징을 만든 뒤 출력 컬럼의 논리 타입이 바뀌었으면(여기서는 INTEGER → TEXT) 옮기지 않는다 — 이름 집합만 보던 검사는 이 경우를
   * 통과시켜 INSERT … SELECT 가 값을 조용히 변환했다.
   */
  @Test
  void swapTable_sameNamesDifferentType_throwsOutputStructureChanged() {
    String t = newOutput();
    env.dba("INSERT INTO " + env.qualified(t) + " (`name`, `qty`) VALUES ('keep', 1)");
    String stg = stagingWith(t, "x");
    env.dba("ALTER TABLE " + env.qualified(t) + " MODIFY COLUMN `qty` TEXT NULL");

    assertThatThrownBy(() -> tableStore.swapTable(t, stg))
        .isInstanceOf(OutputStructureChangedException.class);
    assertThatThrownBy(() -> tableStore.finishAppend(t, stg, 1))
        .isInstanceOf(OutputStructureChangedException.class);

    // 아무것도 옮기지 않고 원본을 둔다.
    assertThat(names(t)).containsExactly("keep");
    assertThat(env.tableExists(stg)).isTrue();
  }

  /** 같은 이름·같은 논리 타입(VARCHAR)이어도 길이가 달라졌으면 옮기지 않는다. 길이가 같으면(NOT NULL 여부만 달라도) 정상으로 옮겨진다. */
  @Test
  void swapTable_sameNamesDifferentLength_throwsOutputStructureChanged_butSameShapeMoves() {
    String t = "st_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
    created.add(t);
    tableStore.createTable(t, List.of(col("name", "VARCHAR", 10), col("qty", "INTEGER")));
    env.dba("INSERT INTO " + env.qualified(t) + " (`name`, `qty`) VALUES ('keep', 1)");
    String stg = tableStore.createTempTable(t);
    created.add(stg);
    env.dba("INSERT INTO " + env.qualified(stg) + " (`name`, `qty`) VALUES ('new', 2)");
    env.dba("ALTER TABLE " + env.qualified(t) + " MODIFY COLUMN `name` VARCHAR(20) NULL");

    assertThatThrownBy(() -> tableStore.swapTable(t, stg))
        .isInstanceOf(OutputStructureChangedException.class);
    assertThat(names(t)).containsExactly("keep");

    // 길이를 되돌리고 NOT NULL 만 다르게 — 스테이징은 늘 NULL 허용이라 이 차이는 구조 변경이 아니다.
    env.dba("ALTER TABLE " + env.qualified(t) + " MODIFY COLUMN `name` VARCHAR(10) NOT NULL");
    tableStore.swapTable(t, stg);
    assertThat(names(t)).containsExactly("new");
  }

  /**
   * 대상 DECIMAL 이 플랫폼 기본(18,6)이 아닌 (10,2) 여도 스테이징이 대상 자릿수로 만들어져 구조 검사가 통과하고, 값은 스테이징 INSERT 때 대상
   * 자릿수로 반올림돼 옮겨진다(WD-1620).
   */
  @Test
  void swapTable_targetDecimalScaleNotPlatformDefault_movesWithTargetScale() {
    String t = newDecimalOutput();
    String stg = tableStore.createTempTable(t);
    created.add(stg);
    env.dba("INSERT INTO " + env.qualified(stg) + " (`name`, `amount`) VALUES ('new', 1.005)");

    tableStore.swapTable(t, stg);

    assertThat(names(t)).containsExactly("new");
    assertThat(env.dbaQuery("SELECT CAST(`amount` AS CHAR) FROM " + env.qualified(t) + " LIMIT 1"))
        .containsExactly("1.01");
    assertThat(env.tableExists(stg)).isFalse();
  }

  /** 스테이징을 만든 뒤 대상 DECIMAL 자릿수가 바뀌면(10,2 → 10,3) 구조 변경으로 옮기지 않고 원본을 둔다. */
  @Test
  void swapTable_decimalScaleChangedAfterStaging_stillThrows() {
    String t = newDecimalOutput();
    env.dba("INSERT INTO " + env.qualified(t) + " (`name`, `amount`) VALUES ('keep', 1.5)");
    String stg = tableStore.createTempTable(t);
    created.add(stg);
    env.dba("INSERT INTO " + env.qualified(stg) + " (`name`, `amount`) VALUES ('new', 2.5)");
    env.dba("ALTER TABLE " + env.qualified(t) + " MODIFY COLUMN `amount` DECIMAL(10,3) NULL");

    assertThatThrownBy(() -> tableStore.swapTable(t, stg))
        .isInstanceOf(OutputStructureChangedException.class);

    assertThat(names(t)).containsExactly("keep");
    assertThat(env.tableExists(stg)).isTrue();
  }

  @Test
  void swapTable_missingStaging_isRejected() {
    String t = newOutput();
    env.dba("INSERT INTO " + env.qualified(t) + " (`name`, `qty`) VALUES ('keep', 1)");
    String ghost = MysqlNames.stagingTableName();

    assertThatThrownBy(() -> tableStore.swapTable(t, ghost))
        .isInstanceOf(InvalidTableNameException.class);
    assertThat(names(t)).containsExactly("keep");
  }

  // ---------- 옮기기(APPEND) ----------

  @Test
  void finishAppend_rows_appendsAfterExistingRowsInSeqOrder() {
    String t = newOutput();
    env.dba("INSERT INTO " + env.qualified(t) + " (`name`, `qty`) VALUES ('old', 0)");
    String stg = stagingWith(t, "b", "a");

    tableStore.finishAppend(t, stg, 2);

    assertThat(names(t)).containsExactly("old", "b", "a");
    assertThat(env.tableExists(stg)).isFalse();
  }

  /** APPEND 도 같다 — 대상 DECIMAL(10,2) 이면 스테이징이 같은 자릿수라 구조 검사를 통과해 행이 이어 붙는다(WD-1620). */
  @Test
  void finishAppend_targetDecimalScaleNotPlatformDefault_appends() {
    String t = newDecimalOutput();
    env.dba("INSERT INTO " + env.qualified(t) + " (`name`, `amount`) VALUES ('old', 0.5)");
    String stg = tableStore.createTempTable(t);
    created.add(stg);
    env.dba("INSERT INTO " + env.qualified(stg) + " (`name`, `amount`) VALUES ('new', 1.005)");

    tableStore.finishAppend(t, stg, 1);

    assertThat(names(t)).containsExactly("old", "new");
    assertThat(
            env.dbaQuery(
                "SELECT CAST(`amount` AS CHAR) FROM " + env.qualified(t) + " ORDER BY `id`"))
        .containsExactly("0.50", "1.01");
    assertThat(env.tableExists(stg)).isFalse();
  }

  @Test
  void finishAppend_zeroRows_dropsStagingOnly() {
    String t = newOutput();
    env.dba("INSERT INTO " + env.qualified(t) + " (`name`, `qty`) VALUES ('keep', 0)");
    String stg = tableStore.createTempTable(t);
    created.add(stg);

    tableStore.finishAppend(t, stg, 0);

    assertThat(names(t)).containsExactly("keep");
    assertThat(env.tableExists(stg)).isFalse();
  }

  // ---------- SQL 스텝 적재 문장(실제 MySQL 에서 실행) ----------

  /** PK({@code k}) 가 있는 출력 표(k, v)를 만들고 정리 대상에 올린다. */
  private String newKeyedOutput(String keyType, Integer keyLength) {
    String t = "st_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
    created.add(t);
    tableStore.createTable(
        t,
        List.of(
            new com.smartfirehub.dataset.dto.DatasetColumnRequest(
                "k", "k", keyType, keyLength, false, false, null, true),
            col("v", "INTEGER")));
    return t;
  }

  /** 문장을 DBA 접속의 한 트랜잭션으로 실행한다(db-executor 가 api 의 SQL 을 그대로 실행하는 것과 같다). */
  private void runInTransaction(String... statements) throws SQLException {
    try (Connection c = MysqlTestContainer.openDba()) {
      c.setAutoCommit(false);
      try (Statement st = c.createStatement()) {
        for (String sql : statements) {
          st.executeUpdate(sql);
        }
        c.commit();
      } catch (SQLException e) {
        c.rollback();
        throw e;
      }
    }
  }

  /**
   * MERGE 는 {@code ON DUPLICATE KEY UPDATE c = src.c} 로 값을 갱신하고 {@code _updated_at} 을 움직인다 — 파생 테이블
   * 별칭 컬럼 참조가 실제 MySQL 8.4 에서 도는지(행 별칭을 못 쓰는 {@code INSERT … SELECT} 형태)를 본다. 새 키는 삽입되고 PK 컬럼은
   * 그대로다.
   */
  @Test
  void mergeSelect_updatesValuesAndUpdatedAt_onRealMysql() throws Exception {
    String t = newKeyedOutput("VARCHAR", 50);
    env.dba("INSERT INTO " + env.qualified(t) + " (`k`, `v`) VALUES ('a', 1), ('c', 3)");
    env.dba("UPDATE " + env.qualified(t) + " SET `_updated_at` = '2000-01-01 00:00:00.000000'");

    runInTransaction(
        MysqlPipelineSql.mergeSelect(
            env.schema,
            t,
            List.of("k", "v"),
            rowStore.mergeKeyRules(t, List.of("k")),
            "SELECT 'a' AS k, 5 AS v UNION ALL SELECT 'b', 7;"));

    assertThat(
            env.dbaQuery("SELECT CONCAT(`k`, '=', `v`) FROM " + env.qualified(t) + " ORDER BY `k`"))
        .containsExactly("a=5", "b=7", "c=3");
    // 충돌해 갱신된 행(a)과 새로 삽입된 행(b)은 _updated_at 이 움직이고, 손대지 않은 행(c)은 그대로다.
    assertThat(
            env.dbaQuery(
                "SELECT `k` FROM "
                    + env.qualified(t)
                    + " WHERE `_updated_at` > '2001-01-01' ORDER BY `k`"))
        .containsExactly("a", "b");
  }

  /** 원본에 같은 키가 둘 이상이면(기존 키든 새 키든) 문장째 실패해 표식 오류 1292 가 돌아오고 출력은 그대로다. */
  @Test
  void mergeSelect_duplicateKeyInSource_failsWithMarker_outputUnchanged() throws Exception {
    String t = newKeyedOutput("VARCHAR", 50);
    env.dba("INSERT INTO " + env.qualified(t) + " (`k`, `v`) VALUES ('a', 1), ('c', 3)");

    for (String dup :
        List.of(
            "SELECT 'a' AS k, 5 AS v UNION ALL SELECT 'a', 6",
            "SELECT 'b' AS k, 7 AS v UNION ALL SELECT 'b', 8")) {
      assertThatThrownBy(
              () ->
                  runInTransaction(
                      MysqlPipelineSql.mergeSelect(
                          env.schema,
                          t,
                          List.of("k", "v"),
                          rowStore.mergeKeyRules(t, List.of("k")),
                          dup)))
          .isInstanceOfSatisfying(
              SQLException.class,
              e ->
                  assertThat(MysqlPipelineSql.isMergeDuplicateKey(e.getErrorCode(), e.getMessage()))
                      .as(e.getMessage())
                      .isTrue());
    }

    assertThat(
            env.dbaQuery("SELECT CONCAT(`k`, '=', `v`) FROM " + env.qualified(t) + " ORDER BY `k`"))
        .containsExactly("a=1", "c=3");
  }

  /**
   * 대상 행의 {@code _updated_at} 이 문장 시각과 정확히 같아도(세션 {@code SET timestamp} 로 시각을 고정해 시드 쓰기와 MERGE 가 같은
   * 시각) 중복 없는 MERGE 는 성공하고 행을 갱신한다 — 대상 행의 시각을 읽는 검사의 오탐을 고정한다.
   */
  @Test
  void mergeSelect_targetUpdatedAtEqualsStatementTime_noFalsePositive() throws Exception {
    String t = newKeyedOutput("VARCHAR", 50);
    try (Connection c = MysqlTestContainer.openDba();
        Statement st = c.createStatement()) {
      st.execute("SET timestamp = 1700000000");
      st.executeUpdate("INSERT INTO " + env.qualified(t) + " (`k`, `v`) VALUES ('a', 1), ('c', 3)");
      c.setAutoCommit(false);
      st.executeUpdate(
          MysqlPipelineSql.mergeSelect(
              env.schema,
              t,
              List.of("k", "v"),
              rowStore.mergeKeyRules(t, List.of("k")),
              "SELECT 'a' AS k, 5 AS v UNION ALL SELECT 'b', 7"));
      c.commit();
    }

    assertThat(
            env.dbaQuery("SELECT CONCAT(`k`, '=', `v`) FROM " + env.qualified(t) + " ORDER BY `k`"))
        .containsExactly("a=5", "b=7", "c=3");
  }

  /**
   * 사용자 SELECT 가 {@code _updated_at} 을 내놓아도(데이터셋 표 {@code SELECT *}) 모호성(1052) 없이 성공하고, 갱신된 행의
   * {@code _updated_at} 은 원본 값이 아니라 새 시각이다.
   */
  @Test
  void mergeSelect_sourceExposesUpdatedAt_isNotAmbiguous() throws Exception {
    String out = newKeyedOutput("VARCHAR", 50);
    env.dba("INSERT INTO " + env.qualified(out) + " (`k`, `v`) VALUES ('a', 1)");
    String src = newKeyedOutput("VARCHAR", 50);
    env.dba("INSERT INTO " + env.qualified(src) + " (`k`, `v`) VALUES ('a', 5), ('b', 7)");
    env.dba("UPDATE " + env.qualified(src) + " SET `_updated_at` = '2000-01-01 00:00:00.000000'");

    runInTransaction(
        MysqlPipelineSql.mergeSelect(
            env.schema,
            out,
            List.of("k", "v"),
            rowStore.mergeKeyRules(out, List.of("k")),
            "SELECT * FROM " + env.qualified(src)));

    assertThat(
            env.dbaQuery(
                "SELECT CONCAT(`k`, '=', `v`) FROM " + env.qualified(out) + " ORDER BY `k`"))
        .containsExactly("a=5", "b=7");
    assertThat(
            env.dbaQuery(
                "SELECT COUNT(*) FROM "
                    + env.qualified(out)
                    + " WHERE `_updated_at` > '2001-01-01'"))
        .containsExactly("2");
  }

  /** 긴 문자열 PK(LONGTEXT → {@code SHA2} 함수 키 유일 색인)도 같은 문장으로 충돌을 잡는다. */
  @Test
  void mergeSelect_hashedTextPrimaryKey_conflictsOnFunctionalUniqueIndex() throws Exception {
    String t = newKeyedOutput("TEXT", null);
    env.dba("INSERT INTO " + env.qualified(t) + " (`k`, `v`) VALUES ('a', 1)");

    runInTransaction(
        MysqlPipelineSql.mergeSelect(
            env.schema,
            t,
            List.of("k", "v"),
            rowStore.mergeKeyRules(t, List.of("k")),
            "SELECT 'a' AS k, 9 AS v"));

    assertThat(env.dbaQuery("SELECT CONCAT(`k`, '=', `v`) FROM " + env.qualified(t)))
        .containsExactly("a=9");
  }

  /**
   * 긴 문자열(해시 키) 값이 1024바이트 넘게 앞부분이 같아도 중복이 아니다 — 회귀 방지 시험이다(MySQL 8.4 의 창 함수 PARTITION BY 는 {@code
   * max_sort_length} 로 자르지 않아 옛 식에서도 통과했다). SHA2 값 전체로 묶는 지금 식이 이 성질을 잃지 않게 지킨다.
   */
  @Test
  void mergeSelect_hashedTextKey_samePrefixOver1024Bytes_isNotDuplicate() throws Exception {
    String t = newKeyedOutput("TEXT", null);

    runInTransaction(
        MysqlPipelineSql.mergeSelect(
            env.schema,
            t,
            List.of("k", "v"),
            rowStore.mergeKeyRules(t, List.of("k")),
            "SELECT CONCAT(REPEAT('a',1100),'1') AS k, 1 AS v"
                + " UNION ALL SELECT CONCAT(REPEAT('a',1100),'2'), 2"));

    assertThat(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(t))).containsExactly("2");
  }

  /** 해시 키는 SHA2 로 비교하므로 대소문자만 다른 값은 서로 다른 키다(출력 색인과 같다). */
  @Test
  void mergeSelect_hashedTextKey_caseOnlyDifferent_isNotDuplicate() throws Exception {
    String t = newKeyedOutput("TEXT", null);

    runInTransaction(
        MysqlPipelineSql.mergeSelect(
            env.schema,
            t,
            List.of("k", "v"),
            rowStore.mergeKeyRules(t, List.of("k")),
            "SELECT 'Seoul' AS k, 1 AS v UNION ALL SELECT 'seoul', 2"));

    assertThat(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(t))).containsExactly("2");
  }

  /** 짧은 문자열 키는 출력 열 콜레이션(utf8mb4_0900_bin)으로 비교하므로 대소문자만 다른 값은 다른 키다. */
  @Test
  void mergeSelect_varcharKey_caseOnlyDifferent_isNotDuplicate() throws Exception {
    String t = newKeyedOutput("VARCHAR", 50);

    runInTransaction(
        MysqlPipelineSql.mergeSelect(
            env.schema,
            t,
            List.of("k", "v"),
            rowStore.mergeKeyRules(t, List.of("k")),
            "SELECT 'Seoul' AS k, 1 AS v UNION ALL SELECT 'seoul', 2"));

    assertThat(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(t))).containsExactly("2");
  }

  /**
   * 해시가 아닌 긴 VARCHAR 키(700자, 한글 400자 = 1200바이트)가 1024바이트 뒤에서만 달라도 중복이 아니다 — max_sort_length 에 기대는
   * 비교의 오탐 여부를 고정한다.
   */
  @Test
  void mergeSelect_varcharKey_longValuesDifferingAfter1024Bytes_isNotDuplicate() throws Exception {
    String t = newKeyedOutput("VARCHAR", 700);

    runInTransaction(
        MysqlPipelineSql.mergeSelect(
            env.schema,
            t,
            List.of("k", "v"),
            rowStore.mergeKeyRules(t, List.of("k")),
            "SELECT CONCAT(REPEAT('가',399),'나') AS k, 1 AS v"
                + " UNION ALL SELECT CONCAT(REPEAT('가',399),'다'), 2"));

    assertThat(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(t))).containsExactly("2");
  }

  /** 해시 키라도 진짜 같은 값이 둘이면 표식 오류로 실패하고 출력은 그대로다. */
  @Test
  void mergeSelect_hashedTextKey_trueDuplicate_stillFails() throws Exception {
    String t = newKeyedOutput("TEXT", null);
    env.dba("INSERT INTO " + env.qualified(t) + " (`k`, `v`) VALUES ('keep', 1)");

    assertThatThrownBy(
            () ->
                runInTransaction(
                    MysqlPipelineSql.mergeSelect(
                        env.schema,
                        t,
                        List.of("k", "v"),
                        rowStore.mergeKeyRules(t, List.of("k")),
                        "SELECT 'x' AS k, 1 AS v UNION ALL SELECT 'x', 2")))
        .isInstanceOfSatisfying(
            SQLException.class,
            e ->
                assertThat(MysqlPipelineSql.isMergeDuplicateKey(e.getErrorCode(), e.getMessage()))
                    .as(e.getMessage())
                    .isTrue());

    assertThat(env.dbaQuery("SELECT `k` FROM " + env.qualified(t))).containsExactly("keep");
  }

  /** 카탈로그에서 해시 키 여부와 문자열 열의 문자셋·콜레이션을 읽는다(숫자 키는 없다). */
  @Test
  void mergeKeyRules_readsHashedAndCollation() {
    String text = newKeyedOutput("TEXT", null);
    String varchar = newKeyedOutput("VARCHAR", 50);
    String integer = newKeyedOutput("INTEGER", null);

    assertThat(rowStore.mergeKeyRules(text, List.of("k")))
        .singleElement()
        .satisfies(r -> assertThat(r.hashed()).isTrue());
    assertThat(rowStore.mergeKeyRules(varchar, List.of("k")))
        .containsExactly(
            new MysqlPipelineSql.MergeKeyRule("k", false, "utf8mb4", "utf8mb4_0900_bin", null));
    assertThat(rowStore.mergeKeyRules(integer, List.of("k")))
        .containsExactly(MysqlPipelineSql.MergeKeyRule.cast("k", "INTEGER"));
  }

  /** 문자열이 아닌 키는 출력 열 형(자릿수 포함)을 CAST 대상으로 읽는다(WD-1623). */
  @Test
  void mergeKeyRules_castsNonStringKeys() {
    String date = newKeyedOutput("DATE", null);
    String ts = newKeyedOutput("TIMESTAMP", null);
    String dec = newKeyedOutput("DECIMAL", null);

    assertThat(rowStore.mergeKeyRules(date, List.of("k")))
        .containsExactly(MysqlPipelineSql.MergeKeyRule.cast("k", "DATE"));
    assertThat(rowStore.mergeKeyRules(ts, List.of("k")))
        .containsExactly(MysqlPipelineSql.MergeKeyRule.cast("k", "DATETIME(6)"));
    assertThat(rowStore.mergeKeyRules(dec, List.of("k")))
        .containsExactly(MysqlPipelineSql.MergeKeyRule.cast("k", "DECIMAL(18,6)"));
  }

  /** 출력 표에 첫 행 하나를 넣고 원본 SQL 을 MERGE 해 「같은 키가 두 번 이상」 표식으로 실패하는지, 출력이 그대로인지 본다. */
  private void assertMergeFailsAsDuplicate(String t, String firstKey, String source)
      throws Exception {
    env.dba("INSERT INTO " + env.qualified(t) + " (`k`, `v`) VALUES (" + firstKey + ", 0)");
    assertThatThrownBy(
            () ->
                runInTransaction(
                    MysqlPipelineSql.mergeSelect(
                        env.schema,
                        t,
                        List.of("k", "v"),
                        rowStore.mergeKeyRules(t, List.of("k")),
                        source)))
        .isInstanceOfSatisfying(
            SQLException.class,
            e ->
                assertThat(MysqlPipelineSql.isMergeDuplicateKey(e.getErrorCode(), e.getMessage()))
                    .as(e.getMessage())
                    .isTrue());
    assertThat(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(t))).containsExactly("1");
  }

  /** 정수 키에 '1'·'01' 이 오면 출력 색인에서 합쳐지기 전에 중복으로 실패한다. */
  @Test
  void mergeSelect_integerKey_stringVariants_failsAsDuplicate_outputUnchanged() throws Exception {
    String t = newKeyedOutput("INTEGER", null);
    assertMergeFailsAsDuplicate(t, "9", "SELECT '1' AS k, 5 AS v UNION ALL SELECT '01', 6");
    assertThat(env.dbaQuery("SELECT CONCAT(`k`, '=', `v`) FROM " + env.qualified(t)))
        .containsExactly("9=0");
  }

  /** DATE 키에 같은 날의 다른 표기가 오면 중복으로 실패한다. */
  @Test
  void mergeSelect_dateKey_sameDayDifferentText_failsAsDuplicate() throws Exception {
    String t = newKeyedOutput("DATE", null);
    assertMergeFailsAsDuplicate(
        t,
        "'2023-12-31'",
        "SELECT '2024-01-01' AS k, 1 AS v UNION ALL SELECT '2024-01-01 00:00:00', 2");
  }

  /** DECIMAL(18,6) 키 '1.0000001'·'1.0000004' 는 출력에서 같은 1.000000 으로 반올림되므로 중복으로 실패한다. */
  @Test
  void mergeSelect_decimalKey_roundsToSame_failsAsDuplicate() throws Exception {
    String t = newKeyedOutput("DECIMAL", null);
    assertMergeFailsAsDuplicate(
        t, "9", "SELECT '1.0000001' AS k, 1 AS v UNION ALL SELECT '1.0000004', 2");
  }

  /** 서로 다른 정수 키는 오탐 없이 통과한다. */
  @Test
  void mergeSelect_integerKey_distinctValues_passes() throws Exception {
    String t = newKeyedOutput("INTEGER", null);
    runInTransaction(
        MysqlPipelineSql.mergeSelect(
            env.schema,
            t,
            List.of("k", "v"),
            rowStore.mergeKeyRules(t, List.of("k")),
            "SELECT '1' AS k, 5 AS v UNION ALL SELECT '2', 6"));
    assertThat(
            env.dbaQuery("SELECT CONCAT(`k`, '=', `v`) FROM " + env.qualified(t) + " ORDER BY `k`"))
        .containsExactly("1=5", "2=6");
  }

  /**
   * 키를 출력 열 형으로 CAST 해도(WD-1623) 중복이 없는 원본의 결과는 CAST 없이 묶던 때와 같아야 한다 — 엄격 모드에서 CAST 경고가 오류로 바뀌어 지금
   * 들어가는 값('1.5'·'1e3' 처럼 열이 반올림·지수로 받는 값)을 새로 거부하거나, 거부되던 값의 오류가 달라지면 안 된다. 같은 원본 한 행을 키 규칙만 바꿔(값
   * 그대로 vs 카탈로그 규칙) 각각 새 출력에 MERGE 해 결과(행 또는 오류 코드)를 견준다.
   */
  @Test
  void mergeSelect_castKey_sameOutcomeAsPlainColumn_forSingleRowSources() throws Exception {
    List<String[]> cases =
        List.of(
            new String[] {"INTEGER", "'1.5'"},
            new String[] {"INTEGER", "'1e3'"},
            new String[] {"INTEGER", "' 1'"},
            new String[] {"INTEGER", "'1.0'"},
            new String[] {"INTEGER", "1.5"},
            new String[] {"INTEGER", "'abc'"},
            new String[] {"DATE", "'20240101'"},
            new String[] {"DATE", "'2024-01-01T00:00:00'"},
            new String[] {"DATE", "'2024-02-30'"},
            new String[] {"TIMESTAMP", "'2024-01-01 00:00:00.1234567'"},
            new String[] {"DECIMAL", "' 1.5 '"},
            new String[] {"DECIMAL", "'1e-7'"});
    for (String[] c : cases) {
      String source = "SELECT " + c[1] + " AS k, 1 AS v";
      String plainTable = newKeyedOutput(c[0], null);
      String castTable = newKeyedOutput(c[0], null);
      String plain =
          mergeOutcome(plainTable, List.of(MysqlPipelineSql.MergeKeyRule.plain("k")), source);
      String cast =
          mergeOutcome(castTable, rowStore.mergeKeyRules(castTable, List.of("k")), source);
      assertThat(cast).as(c[0] + " " + c[1]).isEqualTo(plain);
    }
  }

  /**
   * 두 행 원본 쌍(리뷰 반려 — 한 행 시험은 두 행에서만 나는 차이를 못 잡았다). 키 규칙을 바꿔도 정상 실행을 새로 거부하면 안 된다. 기대는 세 갈래다.
   *
   * <ul>
   *   <li>{@code yes} — 열에 저장된 값이 같아 출력 유일 색인에서 합쳐질 쌍. 반드시 표식 중복으로 실패한다. 표기만 다른 같은 수(`'1'·'01'`,
   *       `'1e3'·'1000'`)와, 열 저장 반올림으로 겹치는 쌍(`'1.5'·'2'`, `'2.5'·'3'`, `'-2.5'·'-3'`, DOUBLE
   *       `2.5e0`·`2` — 문자열·DECIMAL 은 반올림 때 0 에서 먼 쪽, DOUBLE 은 짝수 쪽으로 저장된다)가 여기다. 실패 뒤 출력은 비어 있어야
   *       한다.
   *   <li>{@code ok} — 열에 저장된 값이 서로 달라 두 행이 모두 들어가야 하는 쌍(`'1.5'·'1'` → 2·1, `'2.5'·'2'` → 3·2,
   *       DOUBLE `2.5e0`·`3` → 2·3, `0.5e0`·`1` → 0·1, 부호가 다른 `'-1'·'1'`, 2^53 을 넘어 DOUBLE 로는 구별되지
   *       않는 `'9007199254740993'·'9007199254740992'`). 반올림 겹침을 넓게 잡아 정상 실행을 새로 거부하면 안 된다.
   *   <li>{@code no} — 값 그대로(CAST 없이)와 결과가 같거나, 달라진다면 값 그대로는 한 행으로 합쳐지던 쌍이 표식 중복으로 바뀐 것뿐이어야 한다.
   * </ul>
   *
   * 엄격 모드에서 문자열 → 정수 CAST 가 '1.5'·'1e3' 원본을 오류로 만들던 회귀도 막는다. 원본 쌍은 UNION ALL 로 만들므로 DOUBLE 과 문자열은
   * 문자열 열이 되고(`2.5e0` → `'2.5'`), DOUBLE 과 정수는 DOUBLE 열이 된다.
   */
  @Test
  void mergeSelect_castKey_twoRowSources_neverRejectNewlyExceptRealDuplicates() throws Exception {
    // {출력 키 형, 첫 행 키, 둘째 행 키, 기대(yes: 중복 실패 / ok: 두 행 성공 / no: 값 그대로와 견줌)}
    List<String[]> cases =
        List.of(
            new String[] {"INTEGER", "'1.5'", "'1'", "ok"},
            new String[] {"INTEGER", "'1e3'", "'1'", "ok"},
            new String[] {"INTEGER", "'-1'", "'1'", "ok"},
            new String[] {"INTEGER", "2.5e0", "3", "ok"},
            new String[] {"INTEGER", "0.5e0", "1", "ok"},
            new String[] {"INTEGER", "'2.5'", "'2'", "ok"},
            new String[] {"INTEGER", "2.5", "2", "ok"},
            new String[] {"INTEGER", "'9007199254740993'", "'9007199254740992'", "ok"},
            new String[] {"INTEGER", "'1.5'", "'2'", "yes"},
            new String[] {"INTEGER", "2.5e0", "2", "yes"},
            new String[] {"INTEGER", "2.5e0", "'3'", "yes"},
            new String[] {"INTEGER", "CONCAT(2.5e0)", "'3'", "yes"},
            new String[] {"INTEGER", "CONCAT(2.5e0)", "'2'", "ok"},
            new String[] {"INTEGER", "'2.5'", "'3'", "yes"},
            new String[] {"INTEGER", "2.5", "3", "yes"},
            new String[] {"INTEGER", "'-2.5'", "'-3'", "yes"},
            new String[] {"INTEGER", "'1'", "'01'", "yes"},
            new String[] {"INTEGER", "'1e3'", "'1000'", "yes"},
            new String[] {"INTEGER", "1.0e0", "'1'", "yes"},
            new String[] {"DECIMAL", "' 1.5 '", "'2'", "no"},
            new String[] {"DECIMAL", "2.5e0", "'2.5'", "yes"},
            new String[] {"DECIMAL", "'1e3'", "'1000'", "yes"},
            new String[] {"DECIMAL", "'1.0000004'", "'1'", "yes"},
            new String[] {"DECIMAL", "'1.0000006'", "'1'", "no"},
            new String[] {"DATE", "'2024-01-01'", "'2024-01-02'", "no"},
            new String[] {"DATE", "'20240101'", "'2024-01-01'", "yes"},
            new String[] {"TIMESTAMP", "'2024-01-01 00:00:00'", "'2024-01-01 00:00:01'", "no"},
            new String[] {"TIMESTAMP", "'2024-01-01T00:00:00'", "'2024-01-01 00:00:00'", "yes"});
    for (String[] c : cases) {
      String source = "SELECT " + c[1] + " AS k, 1 AS v UNION ALL SELECT " + c[2] + ", 2";
      String castTable = newKeyedOutput(c[0], null);
      String cast =
          mergeOutcome(castTable, rowStore.mergeKeyRules(castTable, List.of("k")), source);
      String label = c[0] + " " + c[1] + "," + c[2];
      if ("yes".equals(c[3])) {
        assertThat(cast).as(label).isEqualTo("duplicate");
        // 중복으로 실패한 쌍은 출력을 건드리지 않는다(실패한 MERGE 는 한 트랜잭션이라 비어 있다).
        assertThat(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(castTable)))
            .as(label)
            .containsExactly("0");
      } else if ("ok".equals(c[3])) {
        // 열 저장값이 다른 쌍은 두 행 모두 들어가야 한다(결과 문자열 "ok [k=v, k=v]" 에 행이 둘).
        assertThat(cast).as(label).startsWith("ok").contains(",");
      } else {
        // no 쌍만 값 그대로(CAST 없이)와 견준다 — 그때만 비교용 출력을 만든다.
        String plainTable = newKeyedOutput(c[0], null);
        String plain =
            mergeOutcome(plainTable, List.of(MysqlPipelineSql.MergeKeyRule.plain("k")), source);
        if (!cast.equals(plain)) {
          // 달라져도 되는 것은 값 그대로면 한 행으로 합쳐지던(조용히 사라지던) 쌍을 중복으로 실패시키는 것뿐이다.
          String plainLabel = label + " (값 그대로: " + plain + ")";
          assertThat(cast).as(plainLabel).isEqualTo("duplicate");
          assertThat(plain).as(plainLabel).doesNotContain(",");
        }
      }
    }
  }

  /**
   * 원본이 실제 표의 열일 때(파생 표가 materialize 되지 않고 합쳐지는 경로)도 열 저장과 같은 반올림으로 묶는다 — UNION ALL 쌍은 임시 표라 이 경로를
   * 타지 않는다. DOUBLE 열과 JSON 열(실수 값)은 짝수 반올림이라 2.5·3 은 2·3 으로 달라 두 행이 들어가고 2.5·2 는 겹친다. 문자열·DECIMAL
   * 열은 반올림이라 2.5·3 이 겹치고 2.5·2 는 3·2 로 다르다(WD-1631 리뷰 — JSON 열은 COERCIBILITY 로는 문자열과 같아 어긋났다).
   */
  @Test
  void mergeSelect_integerKey_tableColumnSources_roundLikeColumnStore() throws Exception {
    // {원본 열 형, 첫 행 키, 둘째 행 키, 기대(ok: 두 행 / duplicate)}
    List<String[]> cases =
        List.of(
            new String[] {"DOUBLE", "2.5", "3", "ok"},
            new String[] {"DOUBLE", "2.5", "2", "duplicate"},
            new String[] {"JSON", "'2.5'", "'3'", "ok"},
            new String[] {"JSON", "'2.5'", "'2'", "duplicate"},
            new String[] {"VARCHAR(10)", "'2.5'", "'3'", "duplicate"},
            new String[] {"VARCHAR(10)", "'2.5'", "'2'", "ok"},
            new String[] {"DECIMAL(10,1)", "2.5", "3", "duplicate"},
            new String[] {"DECIMAL(10,1)", "2.5", "2", "ok"});
    for (String[] c : cases) {
      String src = "st_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12);
      created.add(src);
      env.dba("CREATE TABLE " + env.qualified(src) + " (k " + c[0] + ", v INT)");
      env.dba("INSERT INTO " + env.qualified(src) + " VALUES (" + c[1] + ", 1), (" + c[2] + ", 2)");
      String out = newKeyedOutput("INTEGER", null);
      String outcome =
          mergeOutcome(
              out,
              rowStore.mergeKeyRules(out, List.of("k")),
              "SELECT k, v FROM " + env.qualified(src));
      String label = c[0] + " " + c[1] + "," + c[2];
      if ("ok".equals(c[3])) {
        assertThat(outcome).as(label).startsWith("ok").contains(",");
      } else {
        assertThat(outcome).as(label).isEqualTo("duplicate");
      }
    }
  }

  /**
   * 한 연결에서 SET 한 DOUBLE 사용자 변수를 원본으로 읽어도 실수로 갈라 열 저장처럼 짝수 반올림한다 — 2.5(→2)·3 은 두 행이 들어가고, 2.5·2 는 둘
   * 다 2 라 중복으로 실패한다(최종 리뷰).
   */
  @Test
  void userVariableDoubleRead_roundsLikeColumnStore() throws Exception {
    String okTable = newKeyedOutput("INTEGER", null);
    String dupTable = newKeyedOutput("INTEGER", null);
    try (Connection c = MysqlTestContainer.openDba();
        Statement st = c.createStatement()) {
      st.execute("SET @wd1631 = 2.5e0");
      st.executeUpdate(
          MysqlPipelineSql.mergeSelect(
              env.schema,
              okTable,
              List.of("k", "v"),
              rowStore.mergeKeyRules(okTable, List.of("k")),
              "SELECT @wd1631 AS k, 1 AS v UNION ALL SELECT 3, 2"));
      assertThat(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(okTable)))
          .containsExactly("2");
      assertThatThrownBy(
              () ->
                  st.executeUpdate(
                      MysqlPipelineSql.mergeSelect(
                          env.schema,
                          dupTable,
                          List.of("k", "v"),
                          rowStore.mergeKeyRules(dupTable, List.of("k")),
                          "SELECT @wd1631 AS k, 1 AS v UNION ALL SELECT 2, 2")))
          .isInstanceOfSatisfying(
              SQLException.class,
              e ->
                  assertThat(MysqlPipelineSql.isMergeDuplicateKey(e.getErrorCode(), e.getMessage()))
                      .isTrue());
    }
  }

  /** MERGE 를 돌려 결과를 한 줄로 — 성공이면 출력 행(키=값), 중복 표식 실패면 duplicate, 그 밖 실패면 오류 코드. */
  private String mergeOutcome(String t, List<MysqlPipelineSql.MergeKeyRule> keys, String source) {
    try {
      runInTransaction(
          MysqlPipelineSql.mergeSelect(env.schema, t, List.of("k", "v"), keys, source));
      return "ok " + env.dbaQuery("SELECT CONCAT(`k`, '=', `v`) FROM " + env.qualified(t));
    } catch (SQLException e) {
      return MysqlPipelineSql.isMergeDuplicateKey(e.getErrorCode(), e.getMessage())
          ? "duplicate"
          : "error " + e.getErrorCode();
    }
  }

  /** 원본이 이미 숫자형으로 같은 정수 키(1, 1)면 기존처럼 중복으로 실패한다. */
  @Test
  void mergeSelect_integerKey_numericDuplicate_stillFails() throws Exception {
    String t = newKeyedOutput("INTEGER", null);
    assertMergeFailsAsDuplicate(t, "9", "SELECT 1 AS k, 5 AS v UNION ALL SELECT 1, 6");
  }

  /**
   * REPLACE 의 선행 DELETE + insertSelect 는 한 트랜잭션이다 — 본문이 실패하면 비우기도 함께 되돌아가 기존 행이 그대로다. 정상이면 {@code
   * id}·{@code created_at}·{@code _updated_at} 은 컬럼 기본값이 채운다.
   */
  @Test
  void deleteAllPlusInsertSelect_isOneTransaction_defaultsFillSystemColumns() throws Exception {
    String t = newOutput();
    env.dba("INSERT INTO " + env.qualified(t) + " (`name`, `qty`) VALUES ('old', 0)");

    assertThatThrownBy(
            () ->
                runInTransaction(
                    MysqlPipelineSql.deleteAll(env.schema, t),
                    MysqlPipelineSql.insertSelect(
                        env.schema,
                        t,
                        List.of("name", "qty"),
                        List.of("name", "qty"),
                        "SELECT 'x' AS name, 1 AS qty, 2 AS nonexistent FROM no_such_table")))
        .isInstanceOf(SQLException.class);
    assertThat(names(t)).containsExactly("old");

    runInTransaction(
        MysqlPipelineSql.deleteAll(env.schema, t),
        MysqlPipelineSql.insertSelect(
            env.schema,
            t,
            List.of("name", "qty"),
            List.of("n", "q"),
            "SELECT 'fresh' AS n, 4 AS q"));
    assertThat(names(t)).containsExactly("fresh");
    assertThat(
            env.dbaQuery(
                "SELECT COUNT(*) FROM "
                    + env.qualified(t)
                    + " WHERE `id` IS NOT NULL AND `created_at` IS NOT NULL AND `_updated_at` IS"
                    + " NOT NULL"))
        .containsExactly("1");
  }

  // ---------- 잠금 충돌 ----------

  /**
   * 다른 실행이 출력 행을 쥐고 있으면 DELETE 가 기다리다 잠금 대기 초과(1205)로 끝난다 — 롤백이라 출력은 그대로이고 문구는 {@link
   * MysqlPipelineSql#OUTPUT_BUSY} 다. 서버 기본 대기(50초)를 기다리지 않도록 이 시험이 연 새 세션이 받을 전역값을 2초로 줄였다가 되돌린다.
   */
  @Test
  @Timeout(value = 60, unit = TimeUnit.SECONDS)
  void swapTable_lockWait_showsOutputBusy() throws Exception {
    String t = newOutput();
    env.dba("INSERT INTO " + env.qualified(t) + " (`name`, `qty`) VALUES ('held', 1)");
    String stg = stagingWith(t, "new");
    String previous = env.dbaQuery("SELECT @@GLOBAL.innodb_lock_wait_timeout").get(0);
    env.dba("SET GLOBAL innodb_lock_wait_timeout = 2");
    // 이미 열린 풀 커넥션은 옛 값(50)을 쥐고 있다 — 풀을 비워 다음 사용 때 새 세션이 전역값 2 를 받게 한다.
    connections.closeAll();
    try (Connection holder = MysqlTestContainer.openDba()) {
      // 이 풀 커넥션이 전역값 변경 뒤에 열렸는지 확인한다 — 아니면 50초를 기다려 시험이 의미를 잃는다.
      String sessionTimeout =
          connections.withDml(
              env.tenantId,
              conn -> {
                try (Statement st = conn.createStatement();
                    var rs = st.executeQuery("SELECT @@SESSION.innodb_lock_wait_timeout")) {
                  rs.next();
                  return rs.getString(1);
                }
              });
      assertThat(sessionTimeout).isEqualTo("2");
      holder.setAutoCommit(false);
      try (Statement st = holder.createStatement()) {
        st.execute("SELECT `id` FROM " + env.qualified(t) + " FOR UPDATE");
        assertThatThrownBy(() -> tableStore.swapTable(t, stg))
            .isInstanceOf(ScriptExecutionException.class)
            .hasMessage(MysqlPipelineSql.OUTPUT_BUSY);
      } finally {
        holder.rollback();
      }
    } finally {
      env.dba("SET GLOBAL innodb_lock_wait_timeout = " + previous);
      // 2초 세션을 쥔 풀을 버려 뒤따르는 시험이 서버 기본 대기를 받게 한다.
      connections.closeAll();
    }

    // 롤백이라 출력은 온전하다(비우기도 되돌아간다).
    assertThat(names(t)).containsExactly("held");
    assertThat(env.tableExists(stg)).isTrue();
  }

  /**
   * 빈 출력에서 겹친 두 REPLACE 는 두 DELETE 가 각자 gap 잠금만 잡고 통과한 뒤 INSERT … SELECT 의 삽입 의도 잠금이 서로의 gap 과 부딪쳐
   * 교착(1213)이 난다 — 한쪽만 {@link MysqlPipelineSql#OUTPUT_BUSY} 로 실패하고 다른 쪽의 결과만 남는다.
   *
   * <p>결정적으로 만들기 위해 각 스테이징 행을 DBA 세션이 {@code FOR UPDATE} 로 쥐어 두 실행이 모두 DELETE 를 끝낸 뒤 INSERT …
   * SELECT 에서 멈추게 하고(둘 다 잠금 대기 중임을 {@code data_lock_waits} 로 확인), 그 잠금을 풀어 두 INSERT 를 동시에 풀어 준다.
   */
  @Test
  @Timeout(value = 90, unit = TimeUnit.SECONDS)
  void swapTable_deadlockOnEmptyOutput_showsOutputBusy() throws Exception {
    String t = newOutput();
    String stgA = stagingWith(t, "a1", "a2");
    String stgB = stagingWith(t, "b1", "b2");
    ExecutorService pool = Executors.newFixedThreadPool(2);
    List<Connection> holders = new ArrayList<>();
    try {
      for (String stg : List.of(stgA, stgB)) {
        Connection holder = MysqlTestContainer.openDba();
        holders.add(holder);
        holder.setAutoCommit(false);
        try (Statement st = holder.createStatement()) {
          st.execute("SELECT `_seq` FROM " + env.qualified(stg) + " FOR UPDATE");
        }
      }
      Future<Throwable> a = pool.submit(swapInOwnTransaction(t, stgA));
      Future<Throwable> b = pool.submit(swapInOwnTransaction(t, stgB));
      // 둘 다 DELETE 를 끝내고 INSERT … SELECT 에서 스테이징 행 잠금을 기다릴 때까지 기다린다.
      long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30);
      while (!lockWaits(2)) {
        assertThat(System.nanoTime()).as("두 실행이 스테이징 잠금 대기에 들어가야 한다").isLessThan(deadline);
        Thread.sleep(50);
      }
      for (Connection holder : holders) {
        holder.rollback();
      }
      Throwable failA = a.get(40, TimeUnit.SECONDS);
      Throwable failB = b.get(40, TimeUnit.SECONDS);

      // 정확히 한쪽만 교착으로 실패하고, 실패한 쪽은 안내 문구를 받는다.
      List<Throwable> failures = new ArrayList<>();
      if (failA != null) {
        failures.add(failA);
      }
      if (failB != null) {
        failures.add(failB);
      }
      assertThat(failures).hasSize(1);
      assertThat(failures.get(0))
          .isInstanceOf(ScriptExecutionException.class)
          .hasMessage(MysqlPipelineSql.OUTPUT_BUSY);
      // 출력은 살아남은 실행의 행만 온전히 갖는다(두 실행이 섞이지 않는다).
      List<String> rows = names(t);
      String winner = failA == null ? "a" : "b";
      assertThat(rows).containsExactly(winner + "1", winner + "2");
    } finally {
      for (Connection holder : holders) {
        try {
          holder.rollback();
          holder.close();
        } catch (SQLException e) {
          // 이미 닫힌 접속이다.
        }
      }
      pool.shutdownNow();
    }
  }

  /** 새 스레드에서 자기 트랜잭션으로 swapTable 을 돌리고, 실패 예외(성공이면 null)를 돌려준다. */
  private Callable<Throwable> swapInOwnTransaction(String output, String staging) {
    return () -> {
      TenantContext.set(env.tenantId);
      try {
        fixtureTransactionTemplate.execute(
            status -> {
              tableStore.swapTable(output, staging);
              return null;
            });
        return null;
      } catch (RuntimeException e) {
        return rootOf(e);
      } finally {
        TenantContext.clear();
      }
    };
  }

  /** 트랜잭션 템플릿이 감싼 예외를 벗겨 api 가 던진 예외를 돌려준다. */
  private static Throwable rootOf(Throwable e) {
    Throwable t = e;
    for (int depth = 0; depth < 10; depth++) {
      if (t instanceof ScriptExecutionException || t.getCause() == null) {
        return t;
      }
      t = t.getCause();
    }
    return t;
  }

  /** 잠금 대기가 n 개 이상인가(InnoDB 가 실제로 기다리게 한 요청 수). */
  private boolean lockWaits(int n) {
    return Integer.parseInt(
            env.dbaQuery("SELECT COUNT(*) FROM performance_schema.data_lock_waits").get(0))
        >= n;
  }

  /**
   * 키 CAST 가 낸 값 변환 오류(열 이름 없음)만 키 형 오류로 알아보고, 같은 원본을 CAST 없이 돌린 INSERT 의 오류(키 열 이름을 실음)는 고르지
   * 않는다(WD-1623 리뷰 후속).
   */
  @Test
  void mergeSelect_castKey_unconvertibleValue_isRecognizedAsKeyCastError() throws Exception {
    String[][] cases = {
      {"INTEGER", "'abc'"}, {"INTEGER", "''"}, {"INTEGER", "'1e40'"},
      {"DECIMAL", "'abc'"}, {"DATE", "'2024-02-30'"}, {"TIMESTAMP", "'x'"}
    };
    for (String[] c : cases) {
      String source = "SELECT " + c[1] + " AS k, 1 AS v UNION ALL SELECT '1', 2";
      String t = newKeyedOutput(c[0], null);
      List<MysqlPipelineSql.MergeKeyRule> castKeys = rowStore.mergeKeyRules(t, List.of("k"));
      assertThat(MysqlPipelineSql.keysWithCastError(castKeys, mergeError(t, castKeys, source)))
          .as("CAST 실행 %s %s", c[0], c[1])
          .extracting(MysqlPipelineSql.MergeKeyRule::column)
          .containsExactly("k");
      String plainOut = newKeyedOutput(c[0], null);
      List<MysqlPipelineSql.MergeKeyRule> plainKeys =
          List.of(MysqlPipelineSql.MergeKeyRule.plain("k"));
      assertThat(
              MysqlPipelineSql.keysWithCastError(castKeys, mergeError(plainOut, plainKeys, source)))
          .as("CAST 없는 실행 %s %s", c[0], c[1])
          .isEmpty();
    }
  }

  /** MERGE 를 돌려 실패 오류를 실행기 db_error 모양으로 — 성공하면 시험 실패. */
  private ExecutorClient.DbError mergeError(
      String t, List<MysqlPipelineSql.MergeKeyRule> keys, String source) {
    try {
      runInTransaction(
          MysqlPipelineSql.mergeSelect(env.schema, t, List.of("k", "v"), keys, source));
    } catch (SQLException e) {
      return new ExecutorClient.DbError(e.getErrorCode(), e.getMessage(), e.getSQLState(), null);
    }
    throw new AssertionError("MERGE 가 실패해야 한다: " + source);
  }
}
