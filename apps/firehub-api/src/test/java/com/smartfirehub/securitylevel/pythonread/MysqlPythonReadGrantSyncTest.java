package com.smartfirehub.securitylevel.pythonread;

import static com.smartfirehub.dataset.storage.mysql.MysqlTestEnvironment.col;
import static com.smartfirehub.jooq.Tables.DATASET;
import static com.smartfirehub.jooq.Tables.SECURITY_LEVEL;
import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.dataset.dto.DatasetColumnResponse;
import com.smartfirehub.dataset.storage.DataStoreAccountRole;
import com.smartfirehub.dataset.storage.StoredAccount;
import com.smartfirehub.dataset.storage.mysql.MysqlDataTableStore;
import com.smartfirehub.dataset.storage.mysql.MysqlTenantIntegrationTestBase;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.support.MysqlTestContainer;
import com.smartfirehub.support.TenantRlsTestSupport;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * MySQL 슬롯 권한 동기화(WD-1516 Task 6) — Testcontainers MySQL 8.4 에서 실제 GRANT/REVOKE 를 돌리고, 슬롯 계정으로 직접
 * 접속해 읽힘·거부를 확인한다. Docker 가 없으면 클래스째 건너뛴다.
 *
 * <p>등급은 테넌트 기본 1개(내부, rank 2)에 공개(rank 1)·민감(rank 3)을 더해 위치 1·2·3 으로 쓴다 — 위치 p 인 등급의 표는 슬롯 p..10 이
 * 읽는다. 표는 DBA 로 직접 만들거나 {@link MysqlDataTableStore} 로 만들고, 데이터셋 행은 메타 DB 에 직접 넣는다.
 */
class MysqlPythonReadGrantSyncTest extends MysqlTenantIntegrationTestBase {

  /** MySQL 의 「표 SELECT 명령 거부」 오류 번호. */
  private static final int SELECT_DENIED = 1142;

  @Autowired private MysqlPythonReadGrantSync sync;
  @Autowired private MysqlDataTableStore store;

  private Long userId;
  private long publicLevel;
  private long internalLevel;
  private long sensitiveLevel;

  @BeforeAll
  void prepareLevelsAndUser() {
    userId = TenantRlsTestSupport.insertUser(dsl, "mysql-grant-");
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        env.tenantId,
        () -> {
          dsl.execute(
              "insert into security_level (tenant_id, rank, name) values (?, 1, '공개')",
              env.tenantId);
          dsl.execute(
              "insert into security_level (tenant_id, rank, name) values (?, 3, '민감')",
              env.tenantId);
        });
    publicLevel = levelId("공개");
    internalLevel = levelId("내부");
    sensitiveLevel = levelId("민감");
  }

  @Override
  protected void cleanUpFixtures() {
    deleteDatasetFixtures(userId);
  }

  @BeforeEach
  void useMysqlTenant() {
    TenantContext.set(env.tenantId);
  }

  private long levelId(String name) {
    return TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        env.tenantId,
        () ->
            dsl.select(SECURITY_LEVEL.ID)
                .from(SECURITY_LEVEL)
                .where(SECURITY_LEVEL.NAME.eq(name))
                .fetchSingle(SECURITY_LEVEL.ID));
  }

  private String slot(int k) {
    return DataStoreAccountRole.forSlot(k).usernameFor(env.tenantId);
  }

  /** 데이터셋 메타 행만 넣는다(물리 표는 따로). */
  private long datasetRow(String table, long levelId) {
    return TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        env.tenantId,
        () ->
            dsl.insertInto(DATASET)
                .set(DATASET.NAME, "mg_" + table)
                .set(DATASET.TABLE_NAME, table)
                .set(DATASET.CREATED_BY, userId)
                .set(DATASET.STORAGE_TYPE, "TABLE")
                .set(DATASET.ORIGIN_TYPE, "SOURCE")
                .set(DATASET.SECURITY_LEVEL_ID, levelId)
                .returning(DATASET.ID)
                .fetchSingle(DATASET.ID));
  }

  private void setLevel(long datasetId, long levelId) {
    TenantRlsTestSupport.runInTenantTransaction(
        fixtureTransactionTemplate,
        env.tenantId,
        () ->
            dsl.update(DATASET)
                .set(DATASET.SECURITY_LEVEL_ID, levelId)
                .where(DATASET.ID.eq(datasetId))
                .execute());
  }

  /** DBA 로 만든 물리 표(컬럼 하나). */
  private void physicalTable(String table) {
    env.dba("CREATE TABLE " + env.qualified(table) + " (id BIGINT)");
  }

  /** 슬롯 계정으로 직접 접속해 그 표를 읽는다. 읽히면 null, 거부되면 MySQL 오류 번호. */
  private Integer readAs(int slot, String table) {
    String password =
        encryption.decrypt(
            storeRepository.findAccounts(env.tenantId).stream()
                .filter(a -> a.username().equals(slot(slot)))
                .map(StoredAccount::encryptedPassword)
                .findFirst()
                .orElseThrow());
    String url =
        "jdbc:mysql://"
            + MysqlTestContainer.INSTANCE.getHost()
            + ":"
            + MysqlTestContainer.INSTANCE.getMappedPort(3306)
            + "/"
            + env.schema;
    try (Connection c = DriverManager.getConnection(url, slot(slot), password);
        Statement st = c.createStatement()) {
      st.executeQuery("SELECT COUNT(*) FROM " + env.qualified(table)).close();
      return null;
    } catch (SQLException e) {
      return e.getErrorCode();
    }
  }

  /** DBA 가 본 이 표의 슬롯 SELECT 권한 계정들(표 이름으로 거른다). */
  private List<String> grantees(String table) {
    return env.dbaQuery(
        "SELECT GRANTEE FROM information_schema.TABLE_PRIVILEGES"
            + " WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND PRIVILEGE_TYPE = 'SELECT'"
            + " ORDER BY GRANTEE",
        env.schema,
        table);
  }

  private static String grantee(String user) {
    return "'" + user + "'@'%'";
  }

  /**
   * 설계 §5.6 의 미확인 사항 — OWNER 계정이 information_schema 로 슬롯 계정의 표 GRANT 를 읽을 수 있는가. 확인 결과 <b>읽을 수
   * 없다</b>(DBA 에게는 보이는 같은 질의가 OWNER 에게는 비어 있다). 그래서 동기화는 「읽고 비교」 대신 멱등 GRANT/REVOKE 로 간다 — 이 시험은 그
   * 전제가 깨지면(읽을 수 있게 되면) 실패해 방식을 다시 고르게 한다.
   */
  @Test
  void slotSelectGrants_ownerCannotSeeSlotRows() {
    physicalTable("probe_visible");
    env.dba("GRANT SELECT ON " + env.qualified("probe_visible") + " TO `" + slot(1) + "`@'%'");
    String sql =
        "SELECT GRANTEE FROM information_schema.TABLE_PRIVILEGES"
            + " WHERE TABLE_SCHEMA = '"
            + env.schema
            + "' AND TABLE_NAME = 'probe_visible'";

    List<String> byOwner =
        connections.withDdl(
            env.tenantId,
            conn -> {
              List<String> rows = new ArrayList<>();
              try (Statement st = conn.createStatement();
                  var rs = st.executeQuery(sql)) {
                while (rs.next()) {
                  rows.add(rs.getString(1));
                }
              }
              return rows;
            });

    assertThat(grantees("probe_visible")).containsExactly(grantee(slot(1)));
    assertThat(byOwner).isEmpty();
  }

  @Test
  void syncTenant_lowLevelReadable_highLevel1142() {
    physicalTable("sg_low");
    physicalTable("sg_high");
    datasetRow("sg_low", publicLevel); // 위치 1 → 슬롯 1..10
    datasetRow("sg_high", sensitiveLevel); // 위치 3 → 슬롯 3..10

    sync.syncTenant();

    assertThat(readAs(1, "sg_low")).isNull();
    assertThat(readAs(1, "sg_high")).isEqualTo(SELECT_DENIED);
    assertThat(readAs(2, "sg_high")).isEqualTo(SELECT_DENIED);
    assertThat(readAs(3, "sg_high")).isNull();
    assertThat(readAs(10, "sg_high")).isNull();
  }

  @Test
  void raiseLevel_revokes_andBumpsEpochBeforeGrant() {
    physicalTable("sg_raise");
    long dataset = datasetRow("sg_raise", publicLevel);
    sync.syncTenant();
    assertThat(readAs(1, "sg_raise")).isNull();
    long epochBefore = storeRepository.findScriptTokenEpoch(env.tenantId).orElseThrow();

    // 등급을 올리고(공개 → 민감) 정의 변경 동기화 — 슬롯 1·2 의 권한이 회수되고, 세대 번호는 GRANT 보다 먼저(별도 커밋으로) 올라 있다.
    setLevel(dataset, sensitiveLevel);
    sync.syncTenantForLevelsChange();

    assertThat(storeRepository.findScriptTokenEpoch(env.tenantId).orElseThrow())
        .isGreaterThan(epochBefore);
    assertThat(readAs(1, "sg_raise")).isEqualTo(SELECT_DENIED);
    assertThat(readAs(2, "sg_raise")).isEqualTo(SELECT_DENIED);
    assertThat(readAs(3, "sg_raise")).isNull();
  }

  @Test
  void createAndClone_hook_newTableReadableImmediately() {
    datasetRow("sg_created", publicLevel);
    datasetRow("sg_cloned", sensitiveLevel);

    // 트랜잭션 밖이라 훅이 즉시 동기화한다.
    store.createTable("sg_created", List.of(col("title", "TEXT")));
    assertThat(readAs(1, "sg_created")).isNull();

    DatasetColumnResponse def =
        new DatasetColumnResponse(1L, "title", "title", "TEXT", null, true, false, null, 1, false);
    store.cloneTable("sg_created", "sg_cloned", List.of("title"), List.of(def));
    assertThat(readAs(2, "sg_cloned")).isEqualTo(SELECT_DENIED);
    assertThat(readAs(3, "sg_cloned")).isNull();
  }

  @Test
  void dropThenRecreateSameNameHigherLevel_oldGrantRevoked() {
    long dataset = datasetRow("sg_recreate", publicLevel);
    store.createTable("sg_recreate", List.of(col("title", "TEXT")));
    assertThat(readAs(1, "sg_recreate")).isNull();

    // 훅을 거치지 않는 DBA DROP — MySQL 은 표 GRANT 를 지우지 않아 이름에 권한이 남는다(이 전제가 이름 결합 문제의 뿌리다).
    env.dba("DROP TABLE " + env.qualified("sg_recreate"));
    assertThat(grantees("sg_recreate")).contains(grantee(slot(1)));

    // 같은 이름으로 더 높은 등급 데이터셋을 다시 만든다 — 생성 훅이 옛 슬롯 1 권한을 회수해야 한다.
    setLevel(dataset, sensitiveLevel);
    store.createTable("sg_recreate", List.of(col("title", "TEXT")));

    assertThat(readAs(1, "sg_recreate")).isEqualTo(SELECT_DENIED);
    assertThat(readAs(3, "sg_recreate")).isNull();
  }

  @Test
  void dropTable_revokesAllSlotGrants() {
    datasetRow("sg_dropped", publicLevel);
    store.createTable("sg_dropped", List.of(col("title", "TEXT")));
    assertThat(grantees("sg_dropped")).hasSize(10);

    store.dropTable("sg_dropped");

    assertThat(env.tableExists("sg_dropped")).isFalse();
    assertThat(grantees("sg_dropped")).isEmpty();
  }

  @Test
  void syncTenant_revokesOrphanGrants() {
    // (a) 데이터셋 행이 없는 표에 슬롯 권한이 남아 있다.
    physicalTable("sg_no_dataset");
    env.dba("GRANT SELECT ON " + env.qualified("sg_no_dataset") + " TO `" + slot(1) + "`@'%'");
    // (b) 데이터셋 행은 있으나 표가 이미 없다(고아 이름) — 권한이 이름에 남아 있다.
    physicalTable("sg_gone");
    datasetRow("sg_gone", publicLevel);
    env.dba("GRANT SELECT ON " + env.qualified("sg_gone") + " TO `" + slot(2) + "`@'%'");
    env.dba("DROP TABLE " + env.qualified("sg_gone"));
    assertThat(grantees("sg_no_dataset")).containsExactly(grantee(slot(1)));
    assertThat(grantees("sg_gone")).containsExactly(grantee(slot(2)));

    sync.syncTenant();

    assertThat(grantees("sg_no_dataset")).isEmpty();
    assertThat(grantees("sg_gone")).isEmpty();
  }
}
