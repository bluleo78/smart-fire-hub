package com.smartfirehub.dbexecutor.store;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dbexecutor.support.MysqlLiveAccount;
import com.smartfirehub.dbexecutor.support.MysqlTestContainer;
import com.zaxxer.hikari.HikariDataSource;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import org.junit.jupiter.api.Test;

/**
 * MySQL 컨테이너에 실제로 붙어 풀 구성을 확인한다 — 소유 풀의 세션 시간대 고정, RO 풀의 쓰기 거부와 고정 {@code sql_mode}, 슬롯 풀의 테이블 단위
 * 읽기. Docker 가 없으면 건너뛴다.
 */
class MysqlPoolLiveTest {

  private static String scalar(Connection c, String sql) throws SQLException {
    try (Statement st = c.createStatement();
        ResultSet rs = st.executeQuery(sql)) {
      assertThat(rs.next()).isTrue();
      return rs.getString(1);
    }
  }

  /** 서버는 sql_mode 를 정해 둔 순서로 돌려주므로 순서와 무관하게 같은 모드 집합인지 본다. */
  private static void assertSqlModeIsReadOnlyConstant(String actual) {
    assertThat(actual.split(","))
        .containsExactlyInAnyOrder(MysqlBackend.READ_ONLY_SQL_MODE.split(","));
  }

  @Test
  void ownerPool_pinsUtcAndStrictMode() throws Exception {
    try (MysqlLiveAccount acct = MysqlLiveAccount.open();
        HikariDataSource owner =
            (HikariDataSource)
                new HikariPoolFactory(2, StoreDescriptor::owner, PoolKind.OWNER)
                    .apply(acct.descriptor())) {
      try (Connection c = owner.getConnection()) {
        assertThat(scalar(c, "SELECT @@session.time_zone")).isEqualTo("+00:00");
        assertThat(scalar(c, "SELECT @@session.sql_mode")).contains("STRICT_ALL_TABLES");
        assertThat(scalar(c, "SELECT DATABASE()")).isEqualTo(acct.schema());
        assertThat(c.getAutoCommit()).isFalse();
      }
      assertThat(owner.getPoolName()).startsWith("mysql-tenant-");
      assertThat(owner.getJdbcUrl()).doesNotContain("useCursorFetch");
    }
  }

  /**
   * 소유 풀 연결은 서버 기본 격리가 READ COMMITTED 로 바뀐 상황에서도 REPEATABLE READ 다 — 빈 출력에 겹친 REPLACE 의 안전(두 INSERT
   * 가 gap 잠금으로 교착해 한쪽이 롤백)이 REPEATABLE READ 에 기대므로 서버 설정이 아니라 연결에서 고정한다. 공유 컨테이너의 전역 값은 끝에 반드시
   * 되돌린다.
   */
  @Test
  void ownerPool_pinsRepeatableReadEvenWhenServerDefaultIsReadCommitted() throws Exception {
    try (MysqlLiveAccount acct = MysqlLiveAccount.open()) {
      String original;
      try (Connection dba = MysqlTestContainer.openDba()) {
        original = scalar(dba, "SELECT @@global.transaction_isolation");
      }
      acct.dba("SET GLOBAL transaction_isolation = 'READ-COMMITTED'");
      try {
        // 전제 확인 — 서버 기본을 그대로 받는 새 연결은 READ COMMITTED 다(고정이 없으면 풀 연결도 이렇다).
        try (Connection plain = MysqlTestContainer.openDba()) {
          assertThat(scalar(plain, "SELECT @@session.transaction_isolation"))
              .isEqualTo("READ-COMMITTED");
        }
        try (HikariDataSource owner =
                (HikariDataSource)
                    new HikariPoolFactory(2, StoreDescriptor::owner, PoolKind.OWNER)
                        .apply(acct.descriptor());
            Connection c = owner.getConnection()) {
          assertThat(scalar(c, "SELECT @@session.transaction_isolation"))
              .isEqualTo("REPEATABLE-READ");
        }
      } finally {
        acct.dba("SET GLOBAL transaction_isolation = '" + original + "'");
      }
    }
  }

  @Test
  void readOnlyPool_rejectsWritesAndPinsSqlMode() throws Exception {
    try (MysqlLiveAccount acct = MysqlLiveAccount.open()) {
      acct.dba("CREATE TABLE `" + acct.schema() + "`.t (a INT)");
      HikariDataSource ro =
          (HikariDataSource)
              new HikariPoolFactory(2, StoreDescriptor::ro, PoolKind.READ_ONLY)
                  .apply(acct.descriptor());
      acct.closeBeforeDrop(ro);
      assertThat(ro.isReadOnly()).isTrue();
      assertThat(ro.getJdbcUrl()).contains("useCursorFetch=true");
      try (Connection c = ro.getConnection()) {
        assertSqlModeIsReadOnlyConstant(scalar(c, "SELECT @@session.sql_mode"));
        assertThat(scalar(c, "SELECT @@session.time_zone")).isEqualTo("+00:00");
        // 읽기 풀은 SELECT 실행 시간 60초 안전망을 둔다.
        assertThat(scalar(c, "SELECT @@session.max_execution_time")).isEqualTo("60000");
        try (Statement st = c.createStatement()) {
          assertThatThrownBy(() -> st.executeUpdate("INSERT INTO t VALUES (1)"))
              .isInstanceOf(SQLException.class);
        }
      }
    }
  }

  @Test
  void slotPool_readsOnlyGrantedTable() throws Exception {
    try (MysqlLiveAccount acct = MysqlLiveAccount.open()) {
      acct.dba(
          "CREATE TABLE `" + acct.schema() + "`.pub (a INT)",
          "CREATE TABLE `" + acct.schema() + "`.secret (a INT)",
          "INSERT INTO `" + acct.schema() + "`.pub VALUES (7)");
      acct.createSlot(2);
      acct.grantSlot(2, "pub");
      HikariDataSource slot =
          (HikariDataSource) HikariPoolFactory.forSlots(2).apply(acct.descriptorWithSlots(), 2);
      acct.closeBeforeDrop(slot);
      assertThat(slot.getJdbcUrl()).contains("useCursorFetch=true");
      try (Connection c = slot.getConnection()) {
        assertThat(scalar(c, "SELECT a FROM pub")).isEqualTo("7");
        assertSqlModeIsReadOnlyConstant(scalar(c, "SELECT @@session.sql_mode"));
        assertThat(scalar(c, "SELECT @@session.time_zone")).isEqualTo("+00:00");
        // 슬롯 연결은 서버 쪽 실행 시간 상한이 없다(0 = 무제한) — 기한은 클라이언트 Deadline 이 건다.
        assertThat(scalar(c, "SELECT @@session.max_execution_time")).isEqualTo("0");
        try (Statement st = c.createStatement()) {
          assertThatThrownBy(() -> st.executeQuery("SELECT a FROM secret"))
              .isInstanceOf(SQLException.class);
        }
      }
      assertThat(slot.getPoolName()).startsWith("mysql-tenant-");
    }
  }
}
