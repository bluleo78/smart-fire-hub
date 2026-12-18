package com.smartfirehub.dbexecutor.sql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.smartfirehub.dbexecutor.config.ExecutionTimeouts;
import com.smartfirehub.dbexecutor.store.StoreBackends;
import com.smartfirehub.dbexecutor.store.StoreDescriptor;
import com.smartfirehub.dbexecutor.store.StoreDescriptorClient;
import com.smartfirehub.dbexecutor.web.dto.DbError;
import com.smartfirehub.dbexecutor.web.dto.ProbeResponse;
import com.smartfirehub.dbexecutor.web.dto.QueryResponse;
import com.smartfirehub.dbexecutor.web.dto.SqlExecuteResponse;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.SQLTransientConnectionException;
import java.sql.Types;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * MySQL 테넌트의 분석 조회·슬롯 스트림 단위 시험(WD-1515 Task 6, Docker 불필요) — 가짜 JDBC 로 갈래 선택만 본다: 값 읽기가 백엔드를 따르는지,
 * MySQL 이 보는 문구에 「Tibero」가 없는지(Ruling 11), 1044 가 로그인 실패가 아니라서 기술자 캐시를 지우지 않는지(Ruling 10).
 */
class MysqlQueryRunnersTest {

  /** Tibero 안내 문구의 저장소 이름 부분(문구 = 이름 + 꼬리). */
  private static final String TIBERO = StoreBackends.of("TIBERO").displayName();

  /** 테넌트 5 의 MySQL 기술자 — database = 스키마, RO·슬롯 2 포함. */
  private static final StoreDescriptor MYSQL =
      new StoreDescriptor(
          5L,
          "MYSQL",
          "10.0.0.1",
          3306,
          "GENIA_T5",
          "GENIA_T5",
          new StoreDescriptor.Account("GENIA_T5", "pw-secret"),
          new StoreDescriptor.Account("GENIA_T5_RO", "ro-secret"),
          List.of(new StoreDescriptor.SlotAccount(2, "GENIA_T5_S2", "slot-secret")),
          3L);

  private static final StoreDescriptor MYSQL_NO_RO_NO_SLOT =
      new StoreDescriptor(
          5L,
          "MYSQL",
          "10.0.0.1",
          3306,
          "GENIA_T5",
          "GENIA_T5",
          new StoreDescriptor.Account("GENIA_T5", "pw-secret"),
          null,
          List.of(),
          3L);

  private final FakeJdbc db = new FakeJdbc();
  private final StoreDescriptorClient descriptors = mock(StoreDescriptorClient.class);
  private final ObjectMapper mapper = new ObjectMapper();

  MysqlQueryRunnersTest() throws SQLException {}

  private QueryResponse query(StoreDescriptor d, String sql, int maxRows) {
    QueryRunner runner = new QueryRunner(db.roPools, timeouts(), descriptors);
    try (Deadline deadline = new Deadline(30)) {
      return runner.run(d, sql, maxRows, deadline);
    }
  }

  private List<JsonNode> stream(StoreDescriptor d, String sql) throws IOException {
    SlotQueryRunner runner = new SlotQueryRunner(db.slotPools, descriptors, mapper);
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    try (Deadline deadline = new Deadline(30)) {
      runner.stream(d, 2, sql, deadline, out);
    }
    List<JsonNode> lines = new ArrayList<>();
    for (String l : out.toString(StandardCharsets.UTF_8).split("\n")) {
      lines.add(mapper.readTree(l));
    }
    return lines;
  }

  /** DECIMAL 컬럼 하나(별칭 {@code AMOUNT}) 한 행. */
  private ResultSet amountRow() throws SQLException {
    ResultSet rs = mock(ResultSet.class);
    ResultSetMetaData md = mock(ResultSetMetaData.class);
    when(rs.getMetaData()).thenReturn(md);
    when(md.getColumnCount()).thenReturn(1);
    when(md.getColumnLabel(1)).thenReturn("AMOUNT");
    when(md.getColumnType(1)).thenReturn(Types.DECIMAL);
    when(md.getColumnTypeName(1)).thenReturn("DECIMAL");
    when(md.getPrecision(1)).thenReturn(18);
    when(md.getScale(1)).thenReturn(2);
    when(rs.next()).thenReturn(true, false);
    when(rs.getBigDecimal(1)).thenReturn(new BigDecimal("1.50"));
    return rs;
  }

  /** (a) 분석 조회 — MySQL 은 별칭을 쓴 그대로 둔다(Tibero 규칙이면 {@code amount} 로 소문자가 된다). */
  @Test
  void query_mysqlKeepsAliasCase() throws SQLException {
    db.resultSet = amountRow();

    QueryResponse res = query(MYSQL, "SELECT amount AS AMOUNT FROM t", 10);

    assertThat(res.success()).as(String.valueOf(res.error())).isTrue();
    assertThat(res.columns()).containsExactly("AMOUNT");
    assertThat(res.rows().get(0)).containsEntry("AMOUNT", new BigDecimal("1.50"));
  }

  /** (a) 슬롯 스트림 — 컬럼 줄·행 키 모두 쓴 그대로. */
  @Test
  void slotStream_mysqlKeepsAliasCase() throws Exception {
    db.resultSet = amountRow();

    List<JsonNode> lines = stream(MYSQL, "SELECT amount AS AMOUNT FROM t");

    assertThat(lines.get(0).toString()).isEqualTo("{\"columns\":[\"AMOUNT\"]}");
    assertThat(lines.get(1).get("row").has("AMOUNT")).isTrue();
    assertThat(lines.get(lines.size() - 1).get("success").asBoolean()).isTrue();
  }

  /** (b) RO 계정이 없으면(새로 받아도) MySQL 테넌트는 「MySQL」 문구를 본다. */
  @Test
  void noRoAccount_mysqlText_noTibero() {
    when(descriptors.refresh(eq(5L), any(Duration.class))).thenReturn(MYSQL_NO_RO_NO_SLOT);

    QueryResponse res = query(MYSQL_NO_RO_NO_SLOT, "SELECT 1", 10);

    assertThat(res.success()).isFalse();
    assertThat(res.error()).isEqualTo("MySQL 읽기 전용 계정이 준비되지 않았습니다.");
    assertThat(res.error()).doesNotContain("Tibero");
    assertThat(db.factoryCalls.get()).isZero();
  }

  /** (b) 슬롯 계정이 없으면 MySQL 테넌트는 「MySQL」 문구를 본다. */
  @Test
  void noSlotAccount_mysqlText_noTibero() throws Exception {
    when(descriptors.refresh(eq(5L), any(Duration.class))).thenReturn(MYSQL_NO_RO_NO_SLOT);

    List<JsonNode> lines = stream(MYSQL_NO_RO_NO_SLOT, "SELECT 1");

    assertThat(lines).hasSize(1);
    assertThat(lines.get(0).get("error").asText()).isEqualTo("MySQL 슬롯 계정이 준비되지 않았습니다.");
    assertThat(lines.get(0).get("error").asText()).doesNotContain("Tibero");
  }

  /** Tibero 문구는 그대로다(기존 시험이 고정). */
  @Test
  void tiberoTexts_unchanged() {
    assertThat(TIBERO + QueryRunner.NO_RO_ACCOUNT_TAIL).isEqualTo("Tibero 읽기 전용 계정이 준비되지 않았습니다.");
    assertThat(TIBERO + SlotQueryRunner.NO_SLOT_ACCOUNT_TAIL)
        .isEqualTo("Tibero 슬롯 계정이 준비되지 않았습니다.");
  }

  /** 1146(테이블 없음)과 1142(권한 없음)는 같은 문구·같은 db_error — 원문이 달라도 존재 여부가 드러나지 않는다. */
  @Test
  void mysqlMissingAndDeniedTable_sameMessageAndDbError() {
    var mysql = StoreBackends.of("MYSQL");
    String rawMissing = "Table 'GENIA_T5.secret' doesn't exist";
    String rawDenied =
        "SELECT command denied to user 'GENIA_T5_S2'@'h' for table 'GENIA_T5'.'secret'";
    DbError missing = new DbError(1146, "42S02", rawMissing);
    DbError denied = new DbError(1142, "42000", rawDenied);

    var s1 = mysql.scriptError(missing, rawMissing, "GENIA_T5");
    var s2 = mysql.scriptError(denied, rawDenied, "GENIA_T5");
    String m1 = s1.message();
    String m2 = s2.message();

    assertThat(m1).isEqualTo(m2).contains("테이블이 없거나 읽을 수 없습니다").doesNotContain("Tibero");
    assertThat(m1).doesNotContain("doesn't exist").doesNotContain("denied");
    assertThat(s1.dbError()).isEqualTo(s2.dbError());
  }

  /** 1044 는 접근 거부 문구로 분류하고, 그 밖의 코드는 원문 그대로다. */
  @Test
  void mysqlAccessDenied1044_ownMessage_otherCodesRaw() {
    var mysql = StoreBackends.of("MYSQL");
    String raw = "Access denied for user 'GENIA_T5_S2'@'h' to database 'GENIA_T5'";

    String msg = mysql.scriptError(new DbError(1044, "42000", raw), raw, "GENIA_T5").message();

    assertThat(msg).startsWith("접근이 거부되었습니다").doesNotContain("GENIA_T5_S2");
    assertThat(mysql.scriptError(new DbError(1064, "42000", "syntax"), "syntax", "G").message())
        .isEqualTo("syntax");
  }

  /** 접속 오류 판정: Tibero 는 전부 로그인 실패, MySQL 은 1044 만 아니다. */
  @Test
  void isLoginFailure_perBackend() {
    SQLException denied = new SQLException("Access denied", "42000", 1044);
    SQLException login = new SQLException("Access denied for user", "28000", 1045);

    assertThat(StoreBackends.of("MYSQL").isLoginFailure(denied)).isFalse();
    assertThat(StoreBackends.of("MYSQL").isLoginFailure(login)).isTrue();
    assertThat(StoreBackends.of("TIBERO").isLoginFailure(denied)).isTrue();
  }

  /** Hikari 가 드라이버 오류를 원인으로 붙인 대여 실패 — MySQL 1044 는 기술자 캐시를 지우지 않고 접근 거부로 답한다. */
  @Test
  void slotBorrow1044_mysql_keepsDescriptor_accessDeniedLine() throws Exception {
    db.connectFailure =
        new SQLTransientConnectionException(
            "pool - Connection is not available",
            new SQLException(
                "Access denied for user 'GENIA_T5_S2'@'h' to database 'GENIA_T5'", "42000", 1044));

    List<JsonNode> lines = stream(MYSQL, "SELECT 1");

    assertThat(lines).hasSize(1);
    JsonNode last = lines.get(0);
    assertThat(last.get("success").asBoolean()).isFalse();
    assertThat(last.get("error").asText()).startsWith("접근이 거부되었습니다").doesNotContain("Tibero");
    assertThat(last.get("db_error").get("code").asInt()).isEqualTo(1044);
    verify(descriptors, never()).invalidate(anyLong());
  }

  /**
   * RO 경로의 1044 — 드라이버 원문에는 계정·실행기 호스트·database 가 들어 있어 응답({@code error}·{@code db_error.message})에
   * 싣지 않고 중립 문구로 답한다. 기술자 캐시는 지우지 않는다.
   */
  @Test
  void roBorrow1044_mysql_neutralText_noAccountHostDb() {
    db.connectFailure =
        new SQLTransientConnectionException(
            "pool - Connection is not available",
            new SQLException(
                "Access denied for user 'GENIA_T5_RO'@'10.9.8.7' to database 'GENIA_T5'",
                "42000",
                1044));

    QueryResponse res = query(MYSQL, "SELECT 1", 10);

    assertThat(res.success()).isFalse();
    assertNeutralDenied(res.error());
    assertThat(res.dbError().code()).isEqualTo(1044);
    assertNeutralDenied(res.dbError().message());
    verify(descriptors, never()).invalidate(anyLong());
  }

  /** 소유 계정 경로({@code /execute/sql})의 1044 도 같다. 실패 로그에 「오류로 롤백함」(롤백할 것이 없다)이 남지 않는다. */
  @Test
  void ownerBorrow1044_mysql_neutralText_noRollbackLine() {
    db.connectFailure =
        new SQLTransientConnectionException(
            "pool - Connection is not available",
            new SQLException(
                "Access denied for user 'GENIA_T5'@'10.9.8.7' to database 'GENIA_T5'",
                "42000",
                1044));
    SqlRunner runner = new SqlRunner(db.pools, timeouts(), descriptors);

    SqlExecuteResponse res;
    try (Deadline deadline = new Deadline(30)) {
      res = runner.run(MYSQL, "SELECT 1", null, deadline);
    }

    assertThat(res.success()).isFalse();
    assertNeutralDenied(res.error());
    assertThat(res.dbError().code()).isEqualTo(1044);
    assertNeutralDenied(res.dbError().message());
    assertThat(res.executionLog()).doesNotContain("롤백");
    verify(descriptors, never()).invalidate(anyLong());
  }

  /** 컬럼 탐지 경로({@code /execute/probe})의 1044 도 같다. */
  @Test
  void probeBorrow1044_mysql_neutralText() {
    db.connectFailure =
        new SQLException(
            "Access denied for user 'GENIA_T5'@'10.9.8.7' to database 'GENIA_T5'", "42000", 1044);
    ProbeRunner runner = new ProbeRunner(db.pools, timeouts(), descriptors);

    ProbeResponse res;
    try (Deadline deadline = new Deadline(30)) {
      res = runner.probe(MYSQL, "SELECT 1", deadline);
    }

    assertThat(res.success()).isFalse();
    assertNeutralDenied(res.error());
    assertNeutralDenied(res.dbError().message());
  }

  private static ExecutionTimeouts timeouts() {
    return new ExecutionTimeouts(
        new ExecutionTimeouts.Sql(50, 55, 1800),
        new ExecutionTimeouts.Probe(30),
        new ExecutionTimeouts.Query(30));
  }

  /** 접근 거부 문구에 계정·호스트·database 이름과 「Tibero」가 없다. */
  private static void assertNeutralDenied(String text) {
    assertThat(text)
        .isEqualTo(LeasedExecution.ACCESS_DENIED)
        .doesNotContain("GENIA_T5")
        .doesNotContain("10.9.8.7")
        .doesNotContain("@")
        .doesNotContain("Tibero");
  }

  /** 대조: MySQL 1045(로그인 실패)는 기술자를 지우고 고정 문구로 답한다. */
  @Test
  void slotBorrow1045_mysql_invalidatesDescriptor() throws Exception {
    db.connectFailure =
        new SQLTransientConnectionException(
            "pool - Connection is not available",
            new SQLException("Access denied for user", "28000", 1045));

    List<JsonNode> lines = stream(MYSQL, "SELECT 1");

    assertThat(lines.get(0).get("error").asText()).isEqualTo(LeasedExecution.CONNECT_FAILED);
    verify(descriptors, times(1)).invalidate(5L);
  }

  /** 대조: Tibero 는 어떤 접속 오류든(코드 1044 여도) 지금처럼 로그인 실패 — 동작이 바뀌지 않는다. */
  @Test
  void slotBorrowSameCode_tibero_stillInvalidates() throws Exception {
    db.connectFailure = new SQLException("login denied", "42000", 1044);

    List<JsonNode> lines = stream(SlotQueryRunnerTest.SLOT_DESCRIPTOR, "SELECT 1 FROM DUAL");

    assertThat(lines.get(0).get("error").asText()).isEqualTo(LeasedExecution.CONNECT_FAILED);
    verify(descriptors, times(1)).invalidate(5L);
  }
}
