package com.smartfirehub.dataset.storage.mysql;

import com.smartfirehub.dataset.storage.DataStoreBackend;
import com.smartfirehub.dataset.storage.external.ExternalBackendDialect;
import com.smartfirehub.dataset.storage.external.ExternalBackendDialects;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.dao.DataAccessException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.support.SQLErrorCodeSQLExceptionTranslator;
import org.springframework.jdbc.support.SQLExceptionTranslator;

/**
 * MySQL 의 외부 저장소 방언(WD-1510). Tibero 방언과 같은 인터페이스로 드라이버·URL·세션 초기화·권한 조회·계정 존재 확인·오류 번역을 돌려준다.
 *
 * <p>MySQL 은 「스키마 = database」라 계정 존재 확인은 {@code mysql.user} 와 {@code information_schema.SCHEMATA} 를
 * 함께 본다. DBA 계정은 {@code mysql.user} 에 SELECT 권한이 있어야 하며, 없으면 조회 실패로 처리돼 계정을 만들지 않고 멈춘다(확인하지 못한 채
 * 진행하지 않는다).
 */
public final class MysqlBackendDialect implements ExternalBackendDialect {

  public static final MysqlBackendDialect INSTANCE = new MysqlBackendDialect();

  /**
   * 세션 초기화 문장 — {@link #sessionInitSql} 설명 참고. 끝의 {@code lock_wait_timeout = 30} 이 걸리는 오류(1205)는
   * {@link MysqlErrors#LOCK_WAIT_TIMEOUT} 가 409 안내로 바꾼다.
   */
  private static final String SESSION_INIT_SQL =
      "SET SESSION time_zone = '+00:00', sql_mode ="
          + " TRIM(BOTH ',' FROM CONCAT_WS(',', @@SESSION.sql_mode, 'STRICT_ALL_TABLES')),"
          + " lock_wait_timeout = 30";

  /**
   * 읽기 전용 질의 세션의 {@code sql_mode} 고정값(WD-1513). 서버 기본값을 이어받지 않고 값을 못 박는다 — SQL 관문(렉서)이 큰따옴표 =
   * 문자열·백슬래시 이스케이프·{@code ||} = OR 라는 해석을 전제로 판정하므로 {@code ANSI_QUOTES}·{@code
   * NO_BACKSLASH_ESCAPES}·{@code PIPES_AS_CONCAT} 가 서버 설정으로 켜져 있으면 판정과 실행이 어긋난다. 고정값에는 그 셋이 없다.
   */
  static final String READ_ONLY_SQL_MODE =
      "STRICT_ALL_TABLES,ONLY_FULL_GROUP_BY,NO_ENGINE_SUBSTITUTION";

  /**
   * RO 질의 세션 초기화 문장 — 시간대 UTC(행 값 변환이 소유 커넥션과 같게), {@link #READ_ONLY_SQL_MODE}, 잠금 대기 상한, SELECT 실행
   * 시간 안전망({@code max_execution_time} 60초 — 호출자의 문장 제한 시간이 먼저 걸리는 것이 정상이고 이 값은 그것이 새는 경우의 마지막 방어다).
   */
  private static final String READ_ONLY_SESSION_INIT_SQL =
      "SET SESSION time_zone = '+00:00', sql_mode = '"
          + READ_ONLY_SQL_MODE
          + "', lock_wait_timeout = 30, max_execution_time = 60000";

  /** JDBC 접속 제한 시간(밀리초). 커넥터의 호출자 쪽 제한(10초)과 같다. */
  private static final int CONNECT_TIMEOUT_MILLIS = 10_000;

  /**
   * JDBC 접속 보안 옵션. {@code sslMode=PREFERRED} 는 서버가 TLS 를 주면 TLS 로 붙는다(공식 mysql:8.x 이미지는 인증서를 자동으로
   * 만들어 TLS 가 켜져 있다). 공개키 조회({@code allowPublicKeyRetrieval})는 켜지 않는다 — TLS 를 벗겨 낸 망에서 가짜 RSA 공개키를
   * 받아 비밀번호를 넘기게 되는 중간자 공격을 막기 위해서다. 그래서 TLS 가 꺼진 MySQL 8.4 에 {@code caching_sha2_password} 계정으로 처음
   * 붙으면 「Public Key Retrieval is not allowed」로 실패한다 — 운영 MySQL 에 TLS 를 켜는 것을 전제로 하고, 그 오류는 연결 테스트가
   * 안내 문구로 바꿔 보여 준다.
   */
  private static final String SECURITY_OPTIONS = "sslMode=PREFERRED";

  /** TLS 없는 서버에 공개키 조회 없이 붙을 때 Connector/J 가 내는 오류 문구(접속 실패 안내로 바꾼다). */
  private static final String PUBLIC_KEY_RETRIEVAL_ERROR = "Public Key Retrieval is not allowed";

  /** TLS 가 꺼진 MySQL 에 공개키 조회 없이 붙을 때 보여 줄 안내(WD-1510 리뷰 후속). */
  private static final String TLS_REQUIRED_MESSAGE =
      "MySQL 서버에 TLS 가 꺼져 있어 접속할 수 없습니다 — 서버에서 TLS 를 켜 주세요"
          + "(TLS 없는 공개키 조회는 비밀번호가 노출될 수 있어 허용하지 않습니다)";

  /** 백틱으로 인용된 역할 한 항목 {@code `role`@`host`} (식별자 안의 백틱은 두 번). */
  private static final String ROLE_ITEM = "`(?:[^`]|``)+`@`(?:[^`]|``)*`";

  /** {@code CURRENT_ROLE()} 결과 형식: {@link #ROLE_ITEM} 을 쉼표로 이은 목록. */
  private static final Pattern ROLE_LIST =
      Pattern.compile(ROLE_ITEM + "(?:\\s*,\\s*" + ROLE_ITEM + ")*");

  /** {@code SHOW GRANTS} 한 행에서 서버 전역({@code ON *.*}) 권한 목록을 뽑는 정규식. 특정 DB·테이블 대상 권한은 세지 않는다. */
  private static final Pattern GLOBAL_GRANT =
      Pattern.compile(
          "^\\s*GRANT\\s+(.+?)\\s+ON\\s+\\*\\.\\*\\s+TO\\s",
          Pattern.CASE_INSENSITIVE | Pattern.DOTALL);

  private static final Pattern WITH_GRANT_OPTION =
      Pattern.compile("\\sWITH\\s+GRANT\\s+OPTION\\s*$", Pattern.CASE_INSENSITIVE);

  /**
   * MySQL 오류 번역기. Spring 기본 {@code sql-error-codes.xml} 의 MySQL 항목을 바탕으로, 이 저장소가 쓰는 코드를 먼저 명시 매핑한다
   * — 1062(중복 키)는 {@link DuplicateKeyException}, NOT NULL(1048·1364)·길이 초과(1406)·범위(1264)·값·날짜
   * 형식(1292·1366)·참조 무결성(1451·1452)은 {@link DataIntegrityViolationException}. 분류하지 못하면 Spring 기본
   * 번역이 이어받는다.
   */
  private static final SQLErrorCodeSQLExceptionTranslator TRANSLATOR =
      new SQLErrorCodeSQLExceptionTranslator("MySQL") {
        @Override
        protected DataAccessException customTranslate(String task, String sql, SQLException ex) {
          String message = buildMessage(task, sql, ex);
          if (hasAnyCode(ex, Set.of(1062))) {
            return new DuplicateKeyException(message, ex);
          }
          if (hasAnyCode(ex, Set.of(1048, 1364, 1406, 1264, 1292, 1366, 1451, 1452))) {
            return new DataIntegrityViolationException(message, ex);
          }
          return null;
        }
      };

  private MysqlBackendDialect() {}

  @Override
  public DataStoreBackend backend() {
    return DataStoreBackend.MYSQL;
  }

  @Override
  public String displayName() {
    return "MySQL";
  }

  @Override
  public String driverClassName() {
    return "com.mysql.cj.jdbc.Driver";
  }

  @Override
  public String driverMissingMessage() {
    return "MySQL JDBC 드라이버가 설치되지 않았습니다";
  }

  /** MySQL 은 요청 database 를 접속에 쓰지 않는다(DBA 는 서버에만, 소유 계정은 스키마 이름으로 붙는다) — 입력을 요구하지 않는다. */
  @Override
  public boolean requiresDatabaseInput() {
    return false;
  }

  /** MySQL 은 서버에만 붙는다 — 아직 만들지 않은 database 에 붙으면 접속이 실패하고, 권한이 없는 database 를 지정하면 거절되기 때문이다. */
  @Override
  public String adminDatabase(String requestedDatabase) {
    return "";
  }

  /** MySQL 은 「스키마 = database」라 접속 database 가 소유 database(스키마 이름)다 — 요청 값은 입력일 뿐이다. */
  @Override
  public String ownerConnectDatabase(String requestedDatabase, String ownerSchema) {
    return ownerSchema;
  }

  /**
   * database 가 비면 서버에만 붙는다({@code jdbc:mysql://host:port/?connectTimeout=10000&sslMode=…}) — DBA
   * 연결이 이 형태다. 드라이버 자체의 접속 제한 시간을 URL 로 건다: 호출자 쪽 {@code Future} 시간 초과만으로는 응답 없는 서버에 붙은 소켓 스레드가 남기
   * 때문이다.
   */
  @Override
  public String jdbcUrl(String host, int port, String database) {
    return "jdbc:mysql://"
        + host
        + ":"
        + port
        + "/"
        + database
        + "?connectTimeout="
        + CONNECT_TIMEOUT_MILLIS
        + "&"
        + SECURITY_OPTIONS;
  }

  @Override
  public String validationQuery() {
    return "SELECT 1";
  }

  /**
   * 세션 초기화: 시간대를 UTC 로 고정하고(서버·클라이언트 기본 시간대에 따라 TIMESTAMP 변환이 달라지지 않게) 엄격 모드({@code
   * STRICT_ALL_TABLES})를 켠다. 서버 기본 모드는 그대로 두고 덧붙이므로 이미 엄격한 서버에서는 달라지는 것이 없고, 비엄격 외부 서버에서는 {@code
   * MODIFY ... NOT NULL} 이 NULL 을 조용히 0·빈 문자열로 바꾸는 대신 1138 로 실패한다. 서버 모드가 빈 문자열이면 앞쪽 쉼표가 남지 않도록
   * 다듬는다.
   *
   * <p>메타데이터 잠금 대기 상한({@code lock_wait_timeout})도 30초로 줄인다(안전망, 최종 리뷰 C1). MySQL 의 DDL 은 테이블의 배타
   * 메타데이터 잠금이 필요한데, 다른 세션의 열린 트랜잭션이 그 테이블을 읽기만 했어도 잠금을 쥐고 있으면 서버 기본값(1년) 동안 기다리고, 그 트랜잭션이 같은 요청의
   * 것이면 영원히 멈춘다. 상한을 두면 멈추는 대신 1205 로 끝난다. 풀(DML) 커넥션과 DDL 직결 커넥션이 이 한 문장을 함께 쓴다.
   *
   * <p>DML 커넥션도 같은 상한을 쓴다(WD-1511 리뷰 후속) — 행 쓰기도 DDL 의 메타데이터 잠금을 기다리기 때문이다. DML 의 1205 는 Spring 기본
   * MySQL 번역이 잠금 획득 실패로 바꿔 GlobalExceptionHandler 가 409 로 응답한다.
   */
  @Override
  public String sessionInitSql() {
    return SESSION_INIT_SQL;
  }

  /**
   * MySQL 쓰기 연결은 REPEATABLE READ 로 고정한다 — 빈 출력에 겹친 REPLACE 의 안전 근거(gap 잠금 교착)라 서버 기본 격리 수준에 맡기지
   * 않는다. 세션 초기화 문장이 아니라 JDBC 격리 설정으로 고정하는 이유: 초기화 문장은 db-executor 와 글자까지 같아야 해({@code
   * MysqlSessionParityTest}) 한쪽만 바꿀 수 없다.
   */
  @Override
  public boolean requiresRepeatableRead() {
    return true;
  }

  /** RO 질의 세션 초기화 — {@link #READ_ONLY_SESSION_INIT_SQL}. */
  @Override
  public String readOnlySessionInitSql() {
    return READ_ONLY_SESSION_INIT_SQL;
  }

  /** RO 계정에 테넌트 database 수준 {@code SELECT} 를 주는 문장 — 계정 계획과 같은 근원이다. */
  @Override
  public Optional<String> readOnlyGrantSql(String schemaName, String roUsername) {
    return Optional.of(MysqlAccountPlan.readOnlyGrantSql(schemaName, roUsername));
  }

  @Override
  public String poolNamePrefix() {
    return "mysql";
  }

  @Override
  public List<String> requiredDbaPrivileges() {
    return MysqlAccountPlan.REQUIRED_DBA_PRIVILEGES;
  }

  /**
   * DBA 세션의 서버 전역 권한을 {@code SHOW GRANTS} 로 읽는다. 활성 역할이 있으면 {@code USING <역할들>} 로 역할 경유 권한까지 펼쳐 읽는다
   * — 관리형 MySQL(Cloud SQL 등)은 권한을 역할로 주는 일이 많아, 펼치지 않으면 실제로는 충분한데도 「부족」으로 보고하기 때문이다. 역할 조회·해석이 실패하면
   * (역할이 없는 MySQL 5.7·형식이 다른 MariaDB 등) 역할 없이 읽는다 — 그런 서버에서 권한 점검 자체를 잃지 않게. {@code SHOW GRANTS} 가
   * 실패하면 예외를 던지고, 호출자(연결 테스트)가 「권한을 확인하지 못함」으로 다룬다.
   */
  @Override
  public Set<String> readDbaPrivileges(Connection c) throws SQLException {
    String showGrants = "SHOW GRANTS FOR CURRENT_USER()";
    String roles = activeRoles(c);
    if (roles != null) {
      showGrants += " USING " + roles;
    }
    List<String> grantLines = new ArrayList<>();
    try (Statement st = c.createStatement()) {
      st.setQueryTimeout(ExternalBackendDialects.QUERY_TIMEOUT_SECONDS);
      try (ResultSet rs = st.executeQuery(showGrants)) {
        while (rs.next()) {
          String line = rs.getString(1);
          if (line != null) {
            grantLines.add(line);
          }
        }
      }
    }
    return privilegesFromGrants(grantLines, MysqlAccountPlan.REQUIRED_DBA_PRIVILEGES);
  }

  /**
   * 세션의 활성 역할을 {@code SHOW GRANTS … USING} 에 붙일 목록 문자열로 돌려준다. 활성 역할이 없거나 알 수 없으면 null.
   *
   * <p>{@code CURRENT_ROLE()} 은 서버가 이미 인용한 {@code `role`@`host`,…} 형식으로 돌려주므로 그대로 쓰되, SQL 에 이어 붙이기
   * 전에 그 형식이 맞는지 확인한다. 조회가 실패하거나(MySQL 5.7 은 함수가 없어 1305, DB 를 고르지 않은 세션은 1046 등) 형식이 다르면(MariaDB 는
   * 인용 없는 이름) 역할 없음으로 본다 — 호출자는 역할 없이 {@code SHOW GRANTS} 를 읽는다.
   */
  private static String activeRoles(Connection c) {
    String value;
    try (Statement st = c.createStatement()) {
      st.setQueryTimeout(ExternalBackendDialects.QUERY_TIMEOUT_SECONDS);
      try (ResultSet rs = st.executeQuery("SELECT CURRENT_ROLE()")) {
        value = rs.next() ? rs.getString(1) : null;
      }
    } catch (SQLException e) {
      return null;
    }
    if (value == null) {
      return null;
    }
    String trimmed = value.trim();
    if (trimmed.isEmpty() || trimmed.equalsIgnoreCase("NONE")) {
      return null;
    }
    // 형식이 맞지 않는 값은 SQL 에 붙이지 않는다(주입 방지) — 역할 없이 읽는다.
    return ROLE_LIST.matcher(trimmed).matches() ? trimmed : null;
  }

  /**
   * {@code SHOW GRANTS} 행들에서 전역 권한 집합을 뽑는다(순수 함수).
   *
   * <p>{@code ALL PRIVILEGES} 면 {@code GRANT OPTION} 을 뺀 필요 권한 전부를 충족한 것으로 본다 — MySQL 의 {@code ALL}
   * 은 {@code GRANT OPTION} 을 포함하지 않는다. {@code GRANT OPTION} 은 같은 행 끝에 {@code WITH GRANT OPTION} 이
   * 있을 때만 담는다. 개별 권한은 대문자로 쪼개 담는다. {@code ON *.*} 이 아닌 행(특정 DB 권한·역할 부여)은 무시한다.
   */
  static Set<String> privilegesFromGrants(List<String> grantLines, List<String> required) {
    Set<String> granted = new HashSet<>();
    for (String line : grantLines) {
      Matcher m = GLOBAL_GRANT.matcher(line);
      if (!m.find()) {
        continue;
      }
      for (String p : m.group(1).split(",")) {
        String name = p.trim().toUpperCase(Locale.ROOT);
        if (name.equals("ALL PRIVILEGES") || name.equals("ALL")) {
          for (String privilege : required) {
            // ALL 은 GRANT OPTION 을 주지 않는다 — 아래 WITH GRANT OPTION 꼬리로만 인정한다.
            if (!privilege.equals(MysqlAccountPlan.GRANT_OPTION)) {
              granted.add(privilege);
            }
          }
        } else if (!name.isEmpty()) {
          granted.add(name);
        }
      }
      if (WITH_GRANT_OPTION.matcher(line).find()) {
        granted.add(MysqlAccountPlan.GRANT_OPTION);
      }
    }
    return granted;
  }

  /**
   * 이미 있는 계정·database 를 찾는다. 계정은 {@code mysql.user}, database 는 {@code information_schema.SCHEMATA}
   * 에서 같은 이름 목록으로 찾아 합친다 — 소유 계정과 같은 이름의 database 가 이미 있으면(남의 데이터) 보상 DROP 이 지우지 않도록 시작 전에 거절하게 하기
   * 위해서다.
   */
  @Override
  public Set<String> findExistingAccounts(Connection c, Collection<String> usernames)
      throws SQLException {
    List<String> planned = List.copyOf(usernames);
    String in = String.join(", ", Collections.nCopies(planned.size(), "?"));
    Set<String> existing = new HashSet<>();
    queryNames(c, "SELECT User FROM mysql.user WHERE User IN (" + in + ")", planned, existing);
    queryNames(
        c,
        "SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME IN (" + in + ")",
        planned,
        existing);
    return existing;
  }

  /** 이름 목록을 바인딩해 첫 열을 모은다. */
  private static void queryNames(Connection c, String sql, List<String> names, Set<String> out)
      throws SQLException {
    try (PreparedStatement ps = c.prepareStatement(sql)) {
      ps.setQueryTimeout(ExternalBackendDialects.QUERY_TIMEOUT_SECONDS);
      for (int i = 0; i < names.size(); i++) {
        ps.setString(i + 1, names.get(i));
      }
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(rs.getString(1));
        }
      }
    }
  }

  @Override
  public String connectivitySql() {
    return "SELECT 1";
  }

  /** MySQL 은 RO·슬롯 계정에 아직 database 권한이 없어 스키마 이동 확인을 하지 않는다. */
  @Override
  public Optional<String> useSchemaSql(String schemaName) {
    return Optional.empty();
  }

  /**
   * Connector/J 의 「Public Key Retrieval is not allowed」는 TLS 가 꺼진 서버에 공개키 조회 없이 붙었다는 뜻이다 — 무엇을 해야
   * 하는지 알 수 있는 안내로 바꾼다. 그 밖의 문구는 그대로 둔다.
   */
  @Override
  public String describeConnectFailure(String driverMessage) {
    return driverMessage != null && driverMessage.contains(PUBLIC_KEY_RETRIEVAL_ERROR)
        ? TLS_REQUIRED_MESSAGE
        : driverMessage;
  }

  @Override
  public SQLExceptionTranslator errorTranslator() {
    return TRANSLATOR;
  }

  /** 예외와 그 원인 체인 중 하나라도 주어진 벤더 코드를 가지면 참. */
  private static boolean hasAnyCode(SQLException ex, Set<Integer> codes) {
    Throwable t = ex;
    for (int depth = 0; t != null && depth < 8; depth++) {
      if (t instanceof SQLException sql && codes.contains(sql.getErrorCode())) {
        return true;
      }
      t = t.getCause();
    }
    return false;
  }
}
