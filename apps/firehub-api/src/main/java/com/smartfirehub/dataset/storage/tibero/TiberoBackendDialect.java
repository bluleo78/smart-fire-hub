package com.smartfirehub.dataset.storage.tibero;

import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.external.ExternalBackendDialect;
import com.smartfirehub.dataset.storage.external.ExternalBackendDialects;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.Collection;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import org.springframework.dao.DataAccessException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.support.SQLErrorCodeSQLExceptionTranslator;
import org.springframework.jdbc.support.SQLExceptionTranslator;

/**
 * Tibero 의 외부 저장소 방언(WD-1510). 예전에 접속기·풀 생성기·커넥션 래퍼·계정 생성기·연결 테스트에 흩어져 있던 Tibero 하드코딩을 한곳에 모았다 — 값과
 * 문장은 그대로다.
 *
 * <p>권한 조회·계정 존재 확인은 Oracle 호환({@code SESSION_PRIVS}, {@code ALL_USERS})을 가정한 것이며 실서버 확인은 WD-71 에서
 * 한다.
 */
public final class TiberoBackendDialect implements ExternalBackendDialect {

  public static final TiberoBackendDialect INSTANCE = new TiberoBackendDialect();

  /** 계정 자동 생성에 필요한 DBA 권한(Oracle 권한명). */
  private static final List<String> REQUIRED_DBA_PRIVILEGES =
      List.of("CREATE USER", "ALTER USER", "DROP USER", "GRANT ANY PRIVILEGE");

  /**
   * Tibero 오류 번역기. 먼저 {@link TiberoDialect} 의 명시 매핑(중복 키·NOT NULL 삽입·NOT NULL 켜기 실패·길이 초과·숫자·날짜 데이터
   * 오류 — 코드 또는 메시지 표기)을 보고, 없으면 Spring 기본 {@code sql-error-codes.xml} 의 Oracle 항목(코드 표)을 쓴다. 그것도 못
   * 하면 Spring 기본 대체 번역(SQLException 하위 타입 → SQLState) 을 탄다. 실서버의 Tibero 코드는 ORA 와 다른 음수 자체
   * 코드라(-10007 등) Oracle 표로는 잡히지 않으므로 명시 매핑을 Oracle 표보다 앞에 둔다.
   */
  private static final SQLErrorCodeSQLExceptionTranslator TRANSLATOR =
      new SQLErrorCodeSQLExceptionTranslator("Oracle") {
        @Override
        protected DataAccessException customTranslate(String task, String sql, SQLException ex) {
          String message = buildMessage(task, sql, ex);
          if (TiberoErrors.hasAnyCode(ex, TiberoDialect.UNIQUE_VIOLATION)) {
            return new DuplicateKeyException(message, ex);
          }
          // 숫자·날짜 데이터 오류(WD-266)도 이 집합에 있다 — PG 의 SQLState 22 처럼 전역 처리기가 400 + 사유로 응답하게 한다.
          if (TiberoErrors.hasAnyCode(ex, TiberoDialect.INTEGRITY_VIOLATIONS)) {
            return new DataIntegrityViolationException(message, ex);
          }
          return null;
        }
      };

  private TiberoBackendDialect() {}

  @Override
  public DataStoreBackend backend() {
    return DataStoreBackend.TIBERO;
  }

  @Override
  public String displayName() {
    return "Tibero";
  }

  @Override
  public String driverClassName() {
    return TiberoDialect.DRIVER_CLASS;
  }

  @Override
  public String driverMissingMessage() {
    return "Tibero JDBC 드라이버가 설치되지 않았습니다";
  }

  /** Tibero 는 database(SID)가 접속 식별자라 요청에 반드시 있어야 한다. */
  @Override
  public boolean requiresDatabaseInput() {
    return true;
  }

  /** Tibero 는 접속 식별자(SID)가 필요해 요청 값을 그대로 쓴다. */
  @Override
  public String adminDatabase(String requestedDatabase) {
    return requestedDatabase;
  }

  /** Tibero 는 SID 로 접속하고 스키마는 접속 뒤 계정 이름으로 정해지므로 요청 값(SID)을 그대로 쓴다. */
  @Override
  public String ownerConnectDatabase(String requestedDatabase, String ownerSchema) {
    return requestedDatabase;
  }

  @Override
  public String jdbcUrl(String host, int port, String database) {
    return "jdbc:tibero:thin:@" + host + ":" + port + ":" + database;
  }

  @Override
  public String validationQuery() {
    return TiberoDialect.VALIDATION_QUERY;
  }

  @Override
  public String sessionInitSql() {
    return TiberoDialect.SESSION_INIT_SQL;
  }

  @Override
  public String poolNamePrefix() {
    return "tibero";
  }

  @Override
  public List<String> requiredDbaPrivileges() {
    return REQUIRED_DBA_PRIVILEGES;
  }

  /** {@code SESSION_PRIVS} 의 권한 이름을 대문자 집합으로 읽는다. */
  @Override
  public Set<String> readDbaPrivileges(Connection c) throws SQLException {
    Set<String> granted = new HashSet<>();
    try (Statement st = c.createStatement()) {
      st.setQueryTimeout(ExternalBackendDialects.QUERY_TIMEOUT_SECONDS);
      try (ResultSet rs = st.executeQuery("SELECT PRIVILEGE FROM SESSION_PRIVS")) {
        while (rs.next()) {
          String p = rs.getString(1);
          if (p != null) {
            granted.add(p.trim().toUpperCase(Locale.ROOT));
          }
        }
      }
    }
    return granted;
  }

  /** {@code ALL_USERS} 에서 이미 있는 계정 이름을 찾는다. */
  @Override
  public Set<String> findExistingAccounts(Connection c, Collection<String> usernames)
      throws SQLException {
    List<String> planned = List.copyOf(usernames);
    String sql =
        "SELECT USERNAME FROM ALL_USERS WHERE USERNAME IN ("
            + String.join(", ", Collections.nCopies(planned.size(), "?"))
            + ")";
    Set<String> existing = new HashSet<>();
    try (PreparedStatement ps = c.prepareStatement(sql)) {
      ps.setQueryTimeout(ExternalBackendDialects.QUERY_TIMEOUT_SECONDS);
      for (int i = 0; i < planned.size(); i++) {
        ps.setString(i + 1, planned.get(i));
      }
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          existing.add(rs.getString(1));
        }
      }
    }
    return existing;
  }

  @Override
  public String connectivitySql() {
    return "SELECT 1 FROM DUAL";
  }

  @Override
  public Optional<String> useSchemaSql(String schemaName) {
    return Optional.of("ALTER SESSION SET CURRENT_SCHEMA = \"" + schemaName + "\"");
  }

  @Override
  public SQLExceptionTranslator errorTranslator() {
    return TRANSLATOR;
  }
}
