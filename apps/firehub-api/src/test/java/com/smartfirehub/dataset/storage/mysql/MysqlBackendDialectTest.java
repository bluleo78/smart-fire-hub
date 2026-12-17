package com.smartfirehub.dataset.storage.mysql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.external.ExternalBackendDialects;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.dao.PessimisticLockingFailureException;

/** MySQL 외부 저장소 방언의 값·문장·권한 파싱·오류 번역 검증(DB 접속 없음). */
class MysqlBackendDialectTest {

  private final MysqlBackendDialect dialect = MysqlBackendDialect.INSTANCE;

  /**
   * TLS 가 꺼진 MySQL 의 「Public Key Retrieval is not allowed」는 무엇을 할지 알려 주는 안내로 바뀌고, 그 밖의 문구는 그대로다.
   */
  @Test
  void describeConnectFailure_공개키_조회_거부는_TLS_안내로_바꾼다() {
    assertThat(dialect.describeConnectFailure("Public Key Retrieval is not allowed"))
        .isEqualTo(
            "MySQL 서버에 TLS 가 꺼져 있어 접속할 수 없습니다 — 서버에서 TLS 를 켜 주세요"
                + "(TLS 없는 공개키 조회는 비밀번호가 노출될 수 있어 허용하지 않습니다)");
    assertThat(dialect.describeConnectFailure("Access denied for user"))
        .isEqualTo("Access denied for user");
    assertThat(dialect.describeConnectFailure(null)).isNull();
  }

  @Test
  void of_MYSQL은_MySQL_방언을_돌려준다() {
    assertThat(ExternalBackendDialects.of(DataStoreBackend.MYSQL)).isSameAs(dialect);
    assertThat(dialect.backend()).isEqualTo(DataStoreBackend.MYSQL);
  }

  @Test
  void jdbcUrl_database가_비면_슬래시만_붙는다() {
    assertThat(dialect.jdbcUrl("h", 3306, ""))
        .isEqualTo("jdbc:mysql://h:3306/?connectTimeout=10000&sslMode=PREFERRED");
    assertThat(dialect.jdbcUrl("h", 3306, "GENIA_T7"))
        .isEqualTo("jdbc:mysql://h:3306/GENIA_T7?connectTimeout=10000&sslMode=PREFERRED");
  }

  @Test
  void 접속_관련_상수() {
    assertThat(dialect.driverClassName()).isEqualTo("com.mysql.cj.jdbc.Driver");
    assertThat(dialect.driverMissingMessage()).contains("MySQL");
    assertThat(dialect.validationQuery()).isEqualTo("SELECT 1");
    assertThat(dialect.connectivitySql()).isEqualTo("SELECT 1");
    assertThat(dialect.sessionInitSql())
        .isEqualTo(
            "SET SESSION time_zone = '+00:00', sql_mode ="
                + " TRIM(BOTH ',' FROM CONCAT_WS(',', @@SESSION.sql_mode, 'STRICT_ALL_TABLES')),"
                + " lock_wait_timeout = 30");
    assertThat(dialect.poolNamePrefix()).isEqualTo("mysql");
    assertThat(dialect.displayName()).isEqualTo("MySQL");
    // 연결 테스트의 필수 권한은 프로비저닝 계획(MysqlAccountPlan)과 같은 근원이다.
    assertThat(dialect.requiredDbaPrivileges()).isSameAs(MysqlAccountPlan.REQUIRED_DBA_PRIVILEGES);
    assertThat(dialect.useSchemaSql("x")).isEqualTo(Optional.empty());
  }

  /**
   * 필수 권한 집합이 프로비저닝이 실제로 실행하는 SQL(GRANT ALL … WITH GRANT OPTION·CREATE/DROP·CREATE USER·mysql.user
   * 조회)을 덮는다.
   */
  @Test
  void requiredDbaPrivileges는_프로비저닝_SQL이_쓰는_권한을_모두_담는다() {
    assertThat(dialect.requiredDbaPrivileges())
        .contains(
            "CREATE USER",
            "CREATE",
            "DROP",
            "SELECT",
            "INSERT",
            "UPDATE",
            "DELETE",
            "ALTER",
            "INDEX",
            "TRIGGER",
            "EVENT",
            "EXECUTE",
            "REFERENCES",
            "LOCK TABLES",
            "SHOW VIEW",
            "CREATE VIEW",
            "CREATE ROUTINE",
            "ALTER ROUTINE",
            "CREATE TEMPORARY TABLES",
            "GRANT OPTION")
        .doesNotHaveDuplicates();
  }

  @Test
  void adminDatabase는_비고_ownerConnectDatabase는_소유_스키마다() {
    assertThat(dialect.adminDatabase("mysql")).isEmpty();
    assertThat(dialect.adminDatabase("")).isEmpty();
    assertThat(dialect.ownerConnectDatabase("requested", "GENIA_T7")).isEqualTo("GENIA_T7");
  }

  @Test
  void errorTranslator_중복키와_무결성_위반을_번역한다() {
    assertThat(
            dialect
                .errorTranslator()
                .translate("MySQL", null, new SQLException("dup", "23000", 1062)))
        .isInstanceOf(DuplicateKeyException.class);
    for (int code : new int[] {1048, 1364, 1406, 1264, 1451, 1452}) {
      DataAccessException e =
          dialect.errorTranslator().translate("MySQL", null, new SQLException("x", "23000", code));
      assertThat(e)
          .as("code %d", code)
          .isInstanceOf(DataIntegrityViolationException.class)
          .isNotInstanceOf(DuplicateKeyException.class);
    }
  }

  /** DML 경로의 1205 가 500 이 아니라 409(잠금 실패)로 응답됨을 고정한다(WD-1511 리뷰 후속). */
  @Test
  void errorTranslator_잠금_대기_상한_초과는_잠금_실패로_번역한다() {
    assertThat(
            dialect
                .errorTranslator()
                .translate("MySQL", null, new SQLException("lock wait", "HY000", 1205)))
        .isInstanceOf(PessimisticLockingFailureException.class);
  }

  @Test
  void errorTranslator_원인_체인의_코드도_본다() {
    SQLException wrapped = new SQLException("wrapper", new SQLException("dup", "23000", 1062));
    assertThat(dialect.errorTranslator().translate("MySQL", null, wrapped))
        .isInstanceOf(DuplicateKeyException.class);
  }

  @Test
  void privilegesFromGrants_ALL_PRIVILEGES는_GRANT_OPTION을_뺀_필요_권한_전부() {
    Set<String> granted =
        MysqlBackendDialect.privilegesFromGrants(
            List.of("GRANT ALL PRIVILEGES ON *.* TO `u`@`%`"), dialect.requiredDbaPrivileges());
    // MySQL 의 ALL 은 GRANT OPTION 을 포함하지 않는다.
    assertThat(granted)
        .containsExactlyInAnyOrderElementsOf(
            dialect.requiredDbaPrivileges().stream()
                .filter(p -> !p.equals("GRANT OPTION"))
                .toList());
  }

  @Test
  void privilegesFromGrants_ALL_PRIVILEGES_WITH_GRANT_OPTION이면_전부() {
    Set<String> granted =
        MysqlBackendDialect.privilegesFromGrants(
            List.of("GRANT ALL PRIVILEGES ON *.* TO `root`@`%` WITH GRANT OPTION"),
            dialect.requiredDbaPrivileges());
    assertThat(granted).containsAll(dialect.requiredDbaPrivileges());
  }

  @Test
  void privilegesFromGrants_개별_권한은_대문자로_쪼갠다() {
    Set<String> granted =
        MysqlBackendDialect.privilegesFromGrants(
            List.of(
                "GRANT USAGE ON *.* TO `u`@`%`",
                "GRANT create user, Create ON *.* TO `u`@`%`",
                "GRANT SELECT, DROP ON `db`.* TO `u`@`%`"),
            dialect.requiredDbaPrivileges());
    // 특정 DB 대상 권한(DROP ON `db`.*)은 서버 전역 권한이 아니라 세지 않는다.
    assertThat(granted).containsExactlyInAnyOrder("USAGE", "CREATE USER", "CREATE");
  }

  @Test
  void privilegesFromGrants_WITH_GRANT_OPTION이면_GRANT_OPTION_포함() {
    Set<String> granted =
        MysqlBackendDialect.privilegesFromGrants(
            List.of("GRANT CREATE USER, CREATE, DROP ON *.* TO `u`@`%` WITH GRANT OPTION"),
            dialect.requiredDbaPrivileges());
    assertThat(granted).containsExactlyInAnyOrder("CREATE USER", "CREATE", "DROP", "GRANT OPTION");
  }

  @Test
  void privilegesFromGrants_역할_부여_같은_ON_없는_행은_무시한다() {
    Set<String> granted =
        MysqlBackendDialect.privilegesFromGrants(
            List.of("GRANT `app_role`@`%` TO `u`@`%`"), dialect.requiredDbaPrivileges());
    assertThat(granted).isEmpty();
  }

  @Test
  void readDbaPrivileges_SHOW_GRANTS_행을_파싱한다() throws Exception {
    Connection c = connectionWithGrants("NONE", "SHOW GRANTS FOR CURRENT_USER()");

    assertThat(dialect.readDbaPrivileges(c)).containsExactlyInAnyOrder("CREATE USER", "DROP");
  }

  /** 활성 역할이 있으면 USING 으로 역할 경유 권한까지 펼쳐 읽는다 — 관리형 MySQL 의 거짓 「부족한 권한」을 막는다. */
  @Test
  void readDbaPrivileges_활성_역할이_있으면_USING으로_펼쳐_읽는다() throws Exception {
    Connection c =
        connectionWithGrants(
            "`dba_role`@`%`,`other`@`localhost`",
            "SHOW GRANTS FOR CURRENT_USER() USING `dba_role`@`%`,`other`@`localhost`");

    assertThat(dialect.readDbaPrivileges(c)).containsExactlyInAnyOrder("CREATE USER", "DROP");
  }

  @Test
  void readDbaPrivileges_CURRENT_ROLE이_NULL이면_역할_없음으로_본다() throws Exception {
    Connection c = connectionWithGrants(null, "SHOW GRANTS FOR CURRENT_USER()");

    assertThat(dialect.readDbaPrivileges(c)).containsExactlyInAnyOrder("CREATE USER", "DROP");
  }

  /** 역할 목록이 예상 형식이 아니면(MariaDB 의 인용 없는 이름·주입 시도) SQL 에 붙이지 않고 역할 없이 읽는다. */
  @Test
  void readDbaPrivileges_역할_목록을_해석할_수_없으면_역할_없이_읽는다() throws Exception {
    for (String bad : new String[] {"r1, DROP USER x", "`r`@`%`; DROP USER x", "plainrole"}) {
      Connection c = connectionWithGrants(bad, "SHOW GRANTS FOR CURRENT_USER()");

      assertThat(dialect.readDbaPrivileges(c))
          .as(bad)
          .containsExactlyInAnyOrder("CREATE USER", "DROP");
    }
  }

  /** 역할 조회가 실패하면(DB 를 고르지 않은 세션의 1046, 권한 1142 등) 역할 없이 읽는다 — 권한 점검을 잃지 않는다. */
  @Test
  void readDbaPrivileges_역할_조회가_실패하면_역할_없이_읽는다() throws Exception {
    for (int code : new int[] {1046, 1142}) {
      Connection c = mock(Connection.class);
      java.sql.Statement st = mock(java.sql.Statement.class);
      ResultSet rs = mock(ResultSet.class);
      when(c.createStatement()).thenReturn(st);
      when(st.executeQuery("SELECT CURRENT_ROLE()"))
          .thenThrow(new SQLException("fail", "3D000", code));
      when(st.executeQuery("SHOW GRANTS FOR CURRENT_USER()")).thenReturn(rs);
      when(rs.next()).thenReturn(true, false);
      when(rs.getString(1)).thenReturn("GRANT CREATE USER ON *.* TO `u`@`%`");

      assertThat(dialect.readDbaPrivileges(c)).as("code " + code).containsExactly("CREATE USER");
    }
  }

  /** 역할이 없는 옛 서버는 CURRENT_ROLE() 함수가 없다(오류 1305) — 역할 없음으로 보고 계속한다. */
  @Test
  void readDbaPrivileges_CURRENT_ROLE_함수가_없는_서버는_역할_없음() throws Exception {
    Connection c = mock(Connection.class);
    java.sql.Statement st = mock(java.sql.Statement.class);
    ResultSet rs = mock(ResultSet.class);
    when(c.createStatement()).thenReturn(st);
    when(st.executeQuery("SELECT CURRENT_ROLE()"))
        .thenThrow(new SQLException("no function", "42000", 1305));
    when(st.executeQuery("SHOW GRANTS FOR CURRENT_USER()")).thenReturn(rs);
    when(rs.next()).thenReturn(true, false);
    when(rs.getString(1)).thenReturn("GRANT CREATE USER ON *.* TO `u`@`%`");

    assertThat(dialect.readDbaPrivileges(c)).containsExactly("CREATE USER");
  }

  /** {@code SELECT CURRENT_ROLE()} 가 role 을 돌려주고, 주어진 SHOW GRANTS 문장이 두 행을 돌려주는 가짜 연결. */
  private static Connection connectionWithGrants(String role, String showGrantsSql)
      throws SQLException {
    Connection c = mock(Connection.class);
    java.sql.Statement st = mock(java.sql.Statement.class);
    ResultSet roles = mock(ResultSet.class);
    ResultSet rs = mock(ResultSet.class);
    when(c.createStatement()).thenReturn(st);
    when(st.executeQuery("SELECT CURRENT_ROLE()")).thenReturn(roles);
    when(roles.next()).thenReturn(true);
    when(roles.getString(1)).thenReturn(role);
    when(st.executeQuery(showGrantsSql)).thenReturn(rs);
    when(rs.next()).thenReturn(true, true, false);
    when(rs.getString(1))
        .thenReturn(
            "GRANT CREATE USER, DROP ON *.* TO `u`@`%`", "GRANT SELECT ON `db`.* TO `u`@`%`");
    return c;
  }

  @Test
  void findExistingAccounts_mysql_user와_SCHEMATA_결과를_합친다() throws Exception {
    Connection c = mock(Connection.class);
    PreparedStatement users = mock(PreparedStatement.class);
    PreparedStatement schemas = mock(PreparedStatement.class);
    ResultSet userRs = mock(ResultSet.class);
    ResultSet schemaRs = mock(ResultSet.class);
    when(c.prepareStatement(anyString()))
        .thenAnswer(inv -> ((String) inv.getArgument(0)).contains("mysql.user") ? users : schemas);
    when(users.executeQuery()).thenReturn(userRs);
    when(schemas.executeQuery()).thenReturn(schemaRs);
    when(userRs.next()).thenReturn(true, false);
    when(userRs.getString(1)).thenReturn("GENIA_T7_RO");
    when(schemaRs.next()).thenReturn(true, false);
    when(schemaRs.getString(1)).thenReturn("GENIA_T7");

    assertThat(dialect.findExistingAccounts(c, List.of("GENIA_T7", "GENIA_T7_RO", "GENIA_T7_S1")))
        .containsExactlyInAnyOrder("GENIA_T7", "GENIA_T7_RO");
  }
}
