package com.smartfirehub.dbexecutor.store;

import com.smartfirehub.dbexecutor.sql.LoadRunner;
import com.smartfirehub.dbexecutor.sql.LoadTableRule;
import com.smartfirehub.dbexecutor.sql.LoadValues;
import com.smartfirehub.dbexecutor.sql.PreStatementRule;
import com.smartfirehub.dbexecutor.sql.QueryRunner;
import com.smartfirehub.dbexecutor.sql.TiberoSqlGuard;
import com.smartfirehub.dbexecutor.sql.TiberoSqlLexer;
import com.smartfirehub.dbexecutor.sql.ValueConverter;
import com.smartfirehub.dbexecutor.web.dto.DbError;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.List;
import java.util.Optional;
import java.util.regex.Pattern;

/** Tibero 전략 — 기존 {@link TiberoSession} 고정값에 그대로 위임하는 얇은 어댑터. 동작·문장은 바꾸지 않는다. */
final class TiberoBackend implements StoreBackend {

  static final TiberoBackend INSTANCE = new TiberoBackend();

  private TiberoBackend() {}

  @Override
  public String name() {
    return "TIBERO";
  }

  @Override
  public String driverClass() {
    return TiberoSession.DRIVER_CLASS;
  }

  @Override
  public String jdbcUrl(StoreDescriptor d, PoolKind kind) {
    return TiberoSession.jdbcUrl(d.host(), d.port(), d.database());
  }

  @Override
  public String validationQuery() {
    return TiberoSession.VALIDATION_QUERY;
  }

  /** 슬롯 풀만 CURRENT_SCHEMA 까지 고정하고, 소유·읽기 전용 풀은 NLS 고정 하나를 같이 쓴다(기존 동작 그대로). */
  @Override
  public String sessionInitSql(StoreDescriptor d, PoolKind kind, int slot) {
    if (kind == PoolKind.SLOT) {
      return TiberoSession.slotSessionInitSql(d.tenantId(), d.schema());
    }
    return TiberoSession.SESSION_INIT_SQL;
  }

  /** Tibero 풀은 JDBC 읽기 전용을 켜지 않는다(기존 풀 설정 유지). */
  @Override
  public boolean readOnlyPool(PoolKind kind) {
    return false;
  }

  @Override
  public String poolNamePrefix() {
    return "tibero";
  }

  /** 기존 {@link TiberoSqlGuard} 에 그대로 위임한다. */
  @Override
  public void requireAllowedStatement(String sql) {
    TiberoSqlGuard.requireAllowedStatement(sql);
  }

  /** 기존 {@link TiberoSqlLexer} 에 그대로 위임한다. */
  @Override
  public String stripTrailingSemicolon(String sql) {
    return TiberoSqlLexer.stripTrailingSemicolon(sql);
  }

  /** 기존 {@link TiberoSqlLexer} 에 그대로 위임한다. */
  @Override
  public String firstKeyword(String sql) {
    return TiberoSqlLexer.firstKeyword(sql);
  }

  /** 기존 {@link QueryRunner#hasForUpdate} 에 그대로 위임한다. */
  @Override
  public boolean hasForUpdate(String sql) {
    return QueryRunner.hasForUpdate(sql);
  }

  @Override
  public String displayName() {
    return "Tibero";
  }

  /** 기존 {@link TiberoSqlGuard#requireNoForeignSchemaCalls} 에 그대로 위임한다. */
  @Override
  public void requireNoForeignSchemaCalls(String sql, String schema) {
    TiberoSqlGuard.requireNoForeignSchemaCalls(sql, schema);
  }

  /** Tibero 는 출력 테이블 {@code LOCK TABLE … IN EXCLUSIVE MODE} + 비우기 DELETE 를 받는다(기존 동작). */
  @Override
  public boolean supportsPreStatements() {
    return true;
  }

  /**
   * 기존 {@link PreStatementRule#lockFor} 그대로 — 검증한 DELETE 의 테이블을 {@code IN EXCLUSIVE MODE} 로 잠그는 문장.
   */
  @Override
  public Optional<String> preStatementLock(String pre, String schema) {
    return Optional.of(PreStatementRule.lockFor(pre, schema));
  }

  /** 기존 문장 그대로 — 파생 테이블 별칭이 없다. */
  @Override
  public String probeSql(String body) {
    return "SELECT * FROM (\n" + body + "\n) WHERE 1 = 0";
  }

  /** 기존 {@link ValueConverter#read} 에 그대로 위임한다. */
  @Override
  public Object readValue(ResultSet rs, int column, ValueConverter.ColumnMeta meta)
      throws SQLException {
    return ValueConverter.read(rs, column, meta);
  }

  /** 기존 {@link ValueConverter#columnName} 에 그대로 위임한다. */
  @Override
  public String columnName(String label) {
    return ValueConverter.columnName(label);
  }

  /** 기존 {@link LoadTableRule#requireStaging} 에 그대로 위임한다({@code "SCHEMA"."STG_…"}). */
  @Override
  public String loadTable(String schema, String table) {
    return LoadTableRule.requireStaging(table, schema);
  }

  /** 기존 규칙 그대로 — Tibero 식별자 30자 제한. */
  @Override
  public Pattern loadColumnPattern() {
    return LoadRunner.COLUMN;
  }

  /** 기존 문장 그대로 — {@code _SEQ} 를 앞에 두고 컬럼은 대문자로 인용한다. */
  @Override
  public String insertSql(String qualifiedTable, List<String> columns) {
    return LoadRunner.tiberoInsertSql(qualifiedTable, columns);
  }

  /** Tibero 스테이징의 {@code _SEQ} 는 적재가 {@code NVL(MAX)} 기준으로 직접 매긴다. */
  @Override
  public boolean needsSeq() {
    return true;
  }

  /** 기존 {@link LoadValues} 바인딩에 그대로 위임한다. */
  @Override
  public void bind(PreparedStatement ps, int index, Object value) throws SQLException {
    LoadValues.bind(ps, index, value);
  }

  /**
   * 드라이버가 위치 표기 뒤에 붙이는 {@code " of null"}(소스 이름이 없을 때) — 위치 접미사 자리에 있을 때만 지운다. 문구 아무 데나 지우면 사용자 SQL
   * 의 따옴표 리터럴처럼 원문에 들어 있는 같은 글자까지 사라진다.
   */
  private static final Pattern POSITION_OF_NULL =
      Pattern.compile("(at line \\d+, column \\d+) of null");

  /** 테이블 없음 안내 뒤에 정리한 원문을 붙일 때의 구분 머리말. */
  private static final String CAUSE_LABEL = "\n원인: ";

  /**
   * Tibero 의 슬롯 조회 실패 줄 {@code error} 문구(WD-410) — Python {@code genia_db} 가 이 문구를 그대로 사용자에게 올린다.
   *
   * <p>드라이버가 붙이는 {@code " of null"} 을 지우고, 테이블 없음 코드(Tibero {@code -8033}, Oracle 호환 {@code 942})면
   * 안내를 앞에 둔다. 「권한 없음」으로 단정하지 않는다 — 단정하면 다른 테넌트에 그 표가 있다는 사실이 드러난다. 그 밖의 코드는 정리한 원문만 쓴다. {@code
   * db_error} 는 api 가 번역하므로 원문 그대로 둔다(바꾸면 안내가 두 번 붙는다).
   */
  @Override
  public ScriptError scriptError(DbError error, String rawMessage, String ownerSchema) {
    String cleaned =
        rawMessage == null ? "" : POSITION_OF_NULL.matcher(rawMessage).replaceAll("$1");
    if (error.code() == -8033 || error.code() == 942) {
      return new ScriptError(
          "SQL 에서 참조한 테이블이 없거나, 이 워크스페이스 스키마("
              + ownerSchema
              + ") 밖의 테이블이라 읽을 수 없습니다. 테이블 이름과 스키마 한정자를 확인하세요."
              + CAUSE_LABEL
              + cleaned,
          error);
    }
    return new ScriptError(cleaned, error);
  }

  /** Tibero 는 접속 오류를 모두 로그인 실패로 본다(기존 동작 — 풀 고갈 대기 시간 초과만 따로 가린다). */
  @Override
  public boolean isLoginFailure(SQLException e) {
    return true;
  }
}
