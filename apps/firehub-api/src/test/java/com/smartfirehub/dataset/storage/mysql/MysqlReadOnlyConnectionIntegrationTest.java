package com.smartfirehub.dataset.storage.mysql;

import static com.smartfirehub.dataset.storage.mysql.MysqlTestEnvironment.col;
import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.dataset.storage.DataStoreAccountRole;
import com.smartfirehub.dataset.storage.StoredAccount;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.support.MysqlTestContainer;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * MySQL RO 계정의 database 수준 SELECT 와 읽기 전용 질의 연결({@code withReadOnlyQuery}) 시험(WD-1513) — 실제 Spring
 * 컨텍스트와 Testcontainers MySQL 8.4 위에서 돈다. 검토 초점: RO 는 읽기만 되고 쓰기·DDL·다른 database·시스템 테이블은 권한 오류인 것,
 * REPLACE 교체 뒤에도 읽히는 것, 세션 {@code sql_mode} 가 서버 설정과 무관하게 고정인 것, 계획 변경 전에 만든 테넌트도 첫 사용에 권한이 채워지는 것.
 * Docker 가 없으면 클래스째 건너뛴다.
 */
class MysqlReadOnlyConnectionIntegrationTest extends MysqlTenantIntegrationTestBase {

  private static final AtomicInteger SEQ = new AtomicInteger();

  /** 드라이버가 읽기 전용 연결 규칙으로 서버에 보내기 전에 거절한 경우의 표식(벤더 코드 0 대신). */
  private static final int CLIENT_REJECTED = -1;

  private static final Set<String> FIXED_SQL_MODE =
      Set.of("STRICT_ALL_TABLES", "ONLY_FULL_GROUP_BY", "NO_ENGINE_SUBSTITUTION");

  @Autowired private MysqlDataTableStore tableStore;

  /** 시험이 만든 테이블 — 각 시험이 끝나면 DBA 접속으로 지운다. */
  private final List<String> created = new ArrayList<>();

  /** 시험이 만든 다른 database — 각 시험이 끝나면 지운다. */
  private final List<String> createdDatabases = new ArrayList<>();

  @BeforeEach
  void useMysqlTenant() {
    TenantContext.set(env.tenantId);
  }

  @AfterEach
  void cleanUp() {
    for (String t : created) {
      env.dba("DROP TABLE IF EXISTS " + env.qualified(t));
    }
    created.clear();
    for (String d : createdDatabases) {
      env.dba("DROP DATABASE IF EXISTS `" + d + "`");
    }
    createdDatabases.clear();
  }

  /** 새 테이블(id·name)을 만들고 정리 대상에 올린다. */
  private String table() {
    String t = "mysql_ro_" + SEQ.incrementAndGet();
    created.add(t);
    tableStore.createTable(t, List.of(col("name", "TEXT")));
    return t;
  }

  /** RO 세션의 {@code sql_mode} — MySQL 이 항목 순서를 정규화해 돌려주므로 집합으로 비교한다. */
  private Set<String> sqlMode() {
    return Set.of(scalar("SELECT @@SESSION.sql_mode").split(","));
  }

  /** RO 연결에서 첫 행 첫 열을 문자열로 읽는다. */
  private String scalar(String sql) {
    return connections.withReadOnlyQuery(
        env.tenantId,
        c -> {
          try (Statement st = c.createStatement();
              ResultSet rs = st.executeQuery(sql)) {
            return rs.next() ? rs.getString(1) : null;
          }
        });
  }

  /**
   * RO 연결에서 문장을 실행해 오류 코드를 돌려준다(성공하면 0). 예외를 번역하지 않고 드라이버가 낸 코드를 그대로 본다. 드라이버가 서버에 보내기 전에 읽기 전용 연결
   * 규칙으로 거절한 오류는 벤더 코드가 0 이라 {@link #CLIENT_REJECTED} 로 돌려준다.
   */
  private int errorCodeOnReadOnlyConnection(String sql) {
    return connections.withReadOnlyQuery(
        env.tenantId,
        c -> {
          try (Statement st = c.createStatement()) {
            st.execute(sql);
            return 0;
          } catch (SQLException e) {
            return e.getErrorCode() != 0 ? e.getErrorCode() : CLIENT_REJECTED;
          }
        });
  }

  /** RO 계정으로 읽기 전용 설정 없이 직접 붙어 문장을 실행한다 — 쓰기 거부가 서버 세션이 아니라 계정 권한 때문임을 가리는 용도. */
  private int errorCodeWithRoAccountDirect(String sql) throws SQLException {
    StoredAccount ro =
        storeRepository.findAccounts(env.tenantId).stream()
            .filter(a -> a.role() == DataStoreAccountRole.RO)
            .findFirst()
            .orElseThrow();
    String url = MysqlTestContainer.INSTANCE.getJdbcUrl().replaceFirst("/[^/?]*(\\?|$)", "/$1");
    try (Connection c =
            DriverManager.getConnection(
                url + (url.contains("?") ? "&" : "?") + "useSSL=false&allowPublicKeyRetrieval=true",
                ro.username(),
                encryption.decrypt(ro.encryptedPassword()));
        Statement st = c.createStatement()) {
      st.execute(sql);
      return 0;
    } catch (SQLException e) {
      return e.getErrorCode();
    }
  }

  @Test
  void RO로_테넌트_테이블을_SELECT_할_수_있다() {
    String t = table();
    env.dba("INSERT INTO " + env.qualified(t) + " (name) VALUES ('a'), ('b')");

    assertThat(scalar("SELECT COUNT(*) FROM " + env.qualified(t))).isEqualTo("2");
    // 기본 database 가 테넌트 database 라 미한정 이름도 풀린다.
    assertThat(scalar("SELECT COUNT(*) FROM `" + t + "`")).isEqualTo("2");
    assertThat(scalar("SELECT DATABASE()")).isEqualTo(env.schema);
  }

  @Test
  void RO로_INSERT와_CREATE_TABLE은_권한_오류() throws SQLException {
    String t = table();
    String insert = "INSERT INTO " + env.qualified(t) + " (name) VALUES ('x')";
    String create = "CREATE TABLE " + env.qualified("ro_should_not_exist") + " (id INT)";
    String drop = "DROP TABLE " + env.qualified(t);

    // 1) 계정 권한만으로 막힌다 — 읽기 전용 세션이 아닌 직접 접속에서도 1142(명령 거부).
    assertThat(errorCodeWithRoAccountDirect(insert)).isEqualTo(1142);
    assertThat(errorCodeWithRoAccountDirect(create)).isEqualTo(1142);
    assertThat(errorCodeWithRoAccountDirect(drop)).isEqualTo(1142);

    // 2) RO 질의 연결에서도 막힌다(권한 또는 읽기 전용 트랜잭션 — 어느 쪽이든 실행되지 않는다).
    assertThat(errorCodeOnReadOnlyConnection(insert)).isNotZero();
    assertThat(errorCodeOnReadOnlyConnection(create)).isNotZero();
    assertThat(env.tableExists("ro_should_not_exist")).isFalse();
    assertThat(env.dbaQuery("SELECT COUNT(*) FROM " + env.qualified(t))).containsExactly("0");
  }

  @Test
  void REPLACE_교체_뒤에도_RO_SELECT가_된다() {
    String t = table();
    env.dba("INSERT INTO " + env.qualified(t) + " (name) VALUES ('old')");
    assertThat(scalar("SELECT name FROM " + env.qualified(t))).isEqualTo("old");

    String temp = tableStore.createTempTable(t);
    env.dba("INSERT INTO " + env.qualified(temp) + " (name) VALUES ('new1'), ('new2')");
    tableStore.swapTable(t, temp);

    // 교체는 같은 표의 DELETE + INSERT … SELECT 라(WD-1516) database 수준 권한으로 그대로 읽힌다.
    assertThat(scalar("SELECT COUNT(*) FROM " + env.qualified(t))).isEqualTo("2");
    assertThat(scalar("SELECT MIN(name) FROM " + env.qualified(t))).isEqualTo("new1");
  }

  @Test
  void 세션_sql_mode가_고정값이고_큰따옴표는_문자열() {
    assertThat(sqlMode()).isEqualTo(FIXED_SQL_MODE);
    // ANSI_QUOTES 가 없으므로 "x" 는 식별자가 아니라 문자열이다.
    assertThat(scalar("SELECT \"x\"")).isEqualTo("x");
    // PIPES_AS_CONCAT 이 없으므로 || 는 OR 이다.
    assertThat(scalar("SELECT 'a' || 'b'")).isEqualTo("0");
    assertThat(scalar("SELECT @@SESSION.transaction_read_only")).isEqualTo("1");
    assertThat(scalar("SELECT @@SESSION.time_zone")).isEqualTo("+00:00");
  }

  @Test
  void 서버_sql_mode가_달라도_세션_값은_고정이다() {
    // 서버 전역 모드를 ANSI_QUOTES 등으로 바꿔도(새 커넥션이 이어받을 값) RO 세션은 고정값을 쓴다.
    String original = env.dbaQuery("SELECT @@GLOBAL.sql_mode").get(0);
    try {
      env.dba("SET GLOBAL sql_mode = 'ANSI_QUOTES,PIPES_AS_CONCAT,NO_BACKSLASH_ESCAPES'");
      connections.closeAll();
      assertThat(sqlMode()).isEqualTo(FIXED_SQL_MODE);
      assertThat(scalar("SELECT \"x\"")).isEqualTo("x");
    } finally {
      env.dba("SET GLOBAL sql_mode = '" + original.replace("'", "''") + "'");
      connections.closeAll();
    }
  }

  @Test
  void RO로_시스템_테이블과_다른_database는_권한_오류() {
    String other = "wd1513_other_" + SEQ.incrementAndGet();
    createdDatabases.add(other);
    env.dba("CREATE DATABASE `" + other + "`");
    env.dba("CREATE TABLE `" + other + "`.t (id INT)");

    assertThat(errorCodeOnReadOnlyConnection("SELECT * FROM mysql.user")).isEqualTo(1142);
    assertThat(errorCodeOnReadOnlyConnection("SELECT * FROM `" + other + "`.t")).isEqualTo(1142);

    // information_schema 는 계정이 볼 수 있는 database 만 보여 준다 — 다른 database 가 새지 않는다.
    String visible =
        connections.withReadOnlyQuery(
            env.tenantId,
            c -> {
              List<String> names = new ArrayList<>();
              try (Statement st = c.createStatement();
                  ResultSet rs =
                      st.executeQuery(
                          "SELECT SCHEMA_NAME FROM information_schema.SCHEMATA ORDER BY 1")) {
                while (rs.next()) {
                  names.add(rs.getString(1));
                }
              }
              return String.join(",", names);
            });
    assertThat(visible).doesNotContain(other).doesNotContain("mysql");
    assertThat(visible).contains(env.schema);
  }

  /** 계획 변경 전에 프로비저닝된 테넌트처럼 권한이 없는 상태에서도, 첫 사용 때 OWNER 가 GRANT 로 채운다. */
  @Test
  void 권한이_없는_기존_테넌트도_첫_사용에_채워진다() {
    String t = table();
    env.dba("INSERT INTO " + env.qualified(t) + " (name) VALUES ('a')");
    String ro = DataStoreAccountRole.RO.usernameFor(env.tenantId);
    env.dba("REVOKE SELECT ON `" + env.schema + "`.* FROM `" + ro + "`@'%'");
    // 부여 기록과 풀을 비워 「이 프로세스에서 처음 연다」 상황을 만든다.
    connections.closeAll();

    assertThat(scalar("SELECT COUNT(*) FROM " + env.qualified(t))).isEqualTo("1");
    // 두 번째 호출은 이미 부여했으므로 다시 부여하지 않아도 된다(멱등) — 같은 풀로 읽힌다.
    assertThat(scalar("SELECT COUNT(*) FROM " + env.qualified(t))).isEqualTo("1");
  }
}
