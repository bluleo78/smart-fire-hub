package com.smartfirehub.dataset.storage.external;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.DataStorePasswordGenerator;
import com.smartfirehub.dataset.storage.mysql.MysqlAccountPlan;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * MySQL 대상의 DBA·계정 확인 접속과 보상 DROP 의 단위 검증(Mockito 가짜 JDBC, WD-1510).
 *
 * <p>MySQL 은 요청의 database 값을 쓰지 않고 서버에만 붙어야 하므로, 실행기·테스터가 접속기에 넘기는 대상의 database 가 비어 있는지 확인한다.
 */
class MysqlDbaTargetTest {

  /** 요청에 실린 database("mysql") — 접속에는 쓰이지 않아야 한다. */
  private static final ExternalDbTarget REQUESTED =
      new ExternalDbTarget(DataStoreBackend.MYSQL, "h", 3306, "mysql");

  private static final ExternalDbTarget SERVER_ONLY = REQUESTED.forDba();

  private final ExternalDbConnector connector = mock(ExternalDbConnector.class);
  private final MysqlAccountPlan plan =
      MysqlAccountPlan.generate(5, new DataStorePasswordGenerator());

  @Test
  void provision_connectsToServerWithoutDatabase() throws Exception {
    Connection conn = mock(Connection.class);
    Statement stmt = mock(Statement.class);
    PreparedStatement precheck = mock(PreparedStatement.class);
    ResultSet empty = mock(ResultSet.class);
    when(connector.open(SERVER_ONLY, "root", "pw")).thenReturn(conn);
    when(conn.createStatement()).thenReturn(stmt);
    when(conn.prepareStatement(anyString())).thenReturn(precheck);
    when(precheck.executeQuery()).thenReturn(empty);

    List<String> created =
        new ExternalAccountProvisioner(connector).provision(REQUESTED, "root", "pw", plan);

    assertThat(created).hasSize(12).startsWith("GENIA_T5", "GENIA_T5_RO");
    verify(connector).open(SERVER_ONLY, "root", "pw");
    verify(stmt).execute("CREATE DATABASE `GENIA_T5`");
  }

  /**
   * CREATE USER 가 서버에 거절돼도 앞서 만든 database 는 소유 계정 보상 대상에 들어 있어 지워진다. 계정 DROP 이 실패해도(만들어지지 않았으므로) 같은
   * 계정의 DROP DATABASE 는 이어서 실행한다(보상 문장은 IF EXISTS 라 실서버에선 실패하지 않지만, 한 문장이 실패해도 다음 문장을 잇는 흐름을 고정한다).
   */
  @Test
  void provision_createUserRejected_dropsDatabaseEvenThoughDropUserFails() throws Exception {
    Connection conn = mock(Connection.class);
    Statement stmt = mock(Statement.class);
    PreparedStatement precheck = mock(PreparedStatement.class);
    when(connector.open(SERVER_ONLY, "root", "pw")).thenReturn(conn);
    when(conn.createStatement()).thenReturn(stmt);
    when(conn.prepareStatement(anyString())).thenReturn(precheck);
    when(precheck.executeQuery()).thenReturn(mock(ResultSet.class));
    doThrow(new SQLException("rejected", "HY000", 1396))
        .when(stmt)
        .execute(org.mockito.ArgumentMatchers.startsWith("CREATE USER"));
    doThrow(new SQLException("no such user", "HY000", 1396))
        .when(stmt)
        .execute("DROP USER IF EXISTS 'GENIA_T5'@'%'");

    org.assertj.core.api.Assertions.assertThatThrownBy(
            () ->
                new ExternalAccountProvisioner(connector).provision(REQUESTED, "root", "pw", plan))
        .isInstanceOf(DataStoreProvisioningException.class);

    verify(stmt).execute("DROP DATABASE IF EXISTS `GENIA_T5`");
  }

  /** CREATE DATABASE 자체가 거절되면 만든 것이 없으므로 DROP 은 하나도 실행하지 않는다. */
  @Test
  void provision_createDatabaseRejected_dropsNothing() throws Exception {
    Connection conn = mock(Connection.class);
    Statement stmt = mock(Statement.class);
    PreparedStatement precheck = mock(PreparedStatement.class);
    when(connector.open(SERVER_ONLY, "root", "pw")).thenReturn(conn);
    when(conn.createStatement()).thenReturn(stmt);
    when(conn.prepareStatement(anyString())).thenReturn(precheck);
    when(precheck.executeQuery()).thenReturn(mock(ResultSet.class));
    doThrow(new SQLException("exists", "HY000", 1007))
        .when(stmt)
        .execute("CREATE DATABASE `GENIA_T5`");

    org.assertj.core.api.Assertions.assertThatThrownBy(
            () ->
                new ExternalAccountProvisioner(connector).provision(REQUESTED, "root", "pw", plan))
        .isInstanceOf(DataStoreProvisioningException.class);

    verify(stmt, never()).execute(org.mockito.ArgumentMatchers.startsWith("DROP"));
  }

  @Test
  void testDba_connectsToServerWithoutDatabase() throws Exception {
    Connection conn = mock(Connection.class);
    java.sql.DatabaseMetaData md = mock(java.sql.DatabaseMetaData.class);
    when(md.getDatabaseProductVersion()).thenReturn("8.4.0");
    when(conn.getMetaData()).thenReturn(md);
    Statement st = mock(Statement.class);
    ResultSet rs = mock(ResultSet.class);
    when(rs.next()).thenReturn(true, false);
    when(rs.getString(1)).thenReturn("GRANT ALL PRIVILEGES ON *.* TO `root`@`%` WITH GRANT OPTION");
    when(conn.createStatement()).thenReturn(st);
    when(st.executeQuery("SHOW GRANTS FOR CURRENT_USER()")).thenReturn(rs);
    when(connector.open(SERVER_ONLY, "root", "pw")).thenReturn(conn);

    ConnectionTestResult r =
        new DataStoreConnectionTester(connector).testDba(REQUESTED, "root", "pw");

    assertThat(r.ok()).isTrue();
    assertThat(r.serverVersion()).isEqualTo("8.4.0");
  }

  /** 계정 확인은 `SELECT 1` 만 하고 스키마 이동 문장은 없다(RO·슬롯에 아직 권한이 없다) — 그리고 database 없이 붙는다. */
  @Test
  void verifyAccounts_connectsWithoutDatabase_noSchemaMove() throws Exception {
    Connection conn = mock(Connection.class);
    Statement st = mock(Statement.class);
    when(conn.createStatement()).thenReturn(st);
    when(st.executeQuery("SELECT 1")).thenReturn(mock(ResultSet.class));
    when(connector.open(org.mockito.ArgumentMatchers.eq(SERVER_ONLY), anyString(), anyString()))
        .thenReturn(conn);

    List<AccountCheck> checks =
        new DataStoreConnectionTester(connector)
            .verifyAccounts(REQUESTED, plan.schemaName(), plan.accounts());

    assertThat(checks).hasSize(12).allMatch(AccountCheck::ok);
    verify(st, never()).execute(anyString());
  }
}
