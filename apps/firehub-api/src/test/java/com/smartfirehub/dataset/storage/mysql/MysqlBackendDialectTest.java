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

/** MySQL 외부 저장소 방언의 값·문장·권한 파싱·오류 번역 검증(DB 접속 없음). */
class MysqlBackendDialectTest {

  private final MysqlBackendDialect dialect = MysqlBackendDialect.INSTANCE;

  @Test
  void of_MYSQL은_MySQL_방언을_돌려준다() {
    assertThat(ExternalBackendDialects.of(DataStoreBackend.MYSQL)).isSameAs(dialect);
    assertThat(dialect.backend()).isEqualTo(DataStoreBackend.MYSQL);
  }

  @Test
  void jdbcUrl_database가_비면_슬래시만_붙는다() {
    assertThat(dialect.jdbcUrl("h", 3306, ""))
        .isEqualTo("jdbc:mysql://h:3306/?connectTimeout=10000");
    assertThat(dialect.jdbcUrl("h", 3306, "GENIA_T7"))
        .isEqualTo("jdbc:mysql://h:3306/GENIA_T7?connectTimeout=10000");
  }

  @Test
  void 접속_관련_상수() {
    assertThat(dialect.driverClassName()).isEqualTo("com.mysql.cj.jdbc.Driver");
    assertThat(dialect.driverMissingMessage()).contains("MySQL");
    assertThat(dialect.validationQuery()).isEqualTo("SELECT 1");
    assertThat(dialect.connectivitySql()).isEqualTo("SELECT 1");
    assertThat(dialect.sessionInitSql()).isEqualTo("SET SESSION time_zone = '+00:00'");
    assertThat(dialect.poolNamePrefix()).isEqualTo("mysql");
    assertThat(dialect.displayName()).isEqualTo("MySQL");
    assertThat(dialect.requiredDbaPrivileges())
        .containsExactly("CREATE USER", "CREATE", "DROP", "GRANT OPTION");
    assertThat(dialect.useSchemaSql("x")).isEqualTo(Optional.empty());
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
    assertThat(granted).containsExactlyInAnyOrder("CREATE USER", "CREATE", "DROP");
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
    Connection c = mock(Connection.class);
    java.sql.Statement st = mock(java.sql.Statement.class);
    ResultSet rs = mock(ResultSet.class);
    when(c.createStatement()).thenReturn(st);
    when(st.executeQuery("SHOW GRANTS FOR CURRENT_USER()")).thenReturn(rs);
    when(rs.next()).thenReturn(true, true, false);
    when(rs.getString(1))
        .thenReturn(
            "GRANT CREATE USER, DROP ON *.* TO `u`@`%`", "GRANT SELECT ON `db`.* TO `u`@`%`");

    assertThat(dialect.readDbaPrivileges(c)).containsExactlyInAnyOrder("CREATE USER", "DROP");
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
