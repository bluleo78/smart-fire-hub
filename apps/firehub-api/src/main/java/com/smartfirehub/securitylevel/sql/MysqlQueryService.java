package com.smartfirehub.securitylevel.sql;

import com.smartfirehub.dataset.storage.external.ExternalStoreConnections;
import com.smartfirehub.dataset.storage.mysql.MysqlValues;
import com.smartfirehub.global.exception.CryptoException;
import com.smartfirehub.global.tenant.TenantContext;
import com.smartfirehub.global.util.AdhocSqlErrorMessages;
import com.smartfirehub.global.util.AdhocSqlStatements;
import com.smartfirehub.global.util.ResultColumnNames;
import com.smartfirehub.pipeline.exception.UnsafeSqlException;
import com.smartfirehub.pipeline.service.PipelineDataSchema;
import com.smartfirehub.pipeline.service.validator.SqlValidator.StatementKind;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.SQLTimeoutException;
import java.sql.SQLTransientConnectionException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import lombok.extern.slf4j.Slf4j;
import org.springframework.dao.DataAccessException;
import org.springframework.stereotype.Service;

/**
 * MySQL 테넌트의 분석 SQL 실행 창구(WD-1513). {@link TiberoQueryService} 와 같은 모양 — 검증(조회 전용·스키마 한정·위치 파라미터 거부)을 거친
 * 뒤 테넌트 <b>RO 계정</b>의 읽기 전용 커넥션({@link ExternalStoreConnections#withReadOnlyQuery})으로 실행하고, 오류를 한국어 문구로
 * 바꾼다.
 *
 * <p><b>왜 한 서비스인가.</b> 분석 실행·지표 수집·관문이 모두 같은 검증과 같은 오류 문구를 써야 한다. 호출자는 {@code SqlGateArchitectureTest}
 * 가 분석 실행 서비스와 관문으로 고정한다. PG 폴백은 없다 — 실패하면 실패로 돌려준다.
 *
 * <p><b>실행한 문자열 = 판정한 문자열.</b> 검증기가 본 SQL 을 그대로 서버에 보낸다. 드라이버가 {@code {fn ...}}·{@code {d ...}} 같은 JDBC
 * 이스케이프를 서버로 보내기 전에 다시 써 버리면 판정과 실행이 갈리므로 {@link Statement#setEscapeProcessing} 을 꺼 둔다. 다중 문장은
 * 드라이버가 막는다({@code allowMultiQueries} 기본 off — 시험이 고정).
 */
@Slf4j
@Service
public class MysqlQueryService {

  /** 조회 외 문장 거부 문구. */
  static final String QUERY_ONLY_MESSAGE = "MySQL 저장소의 분석 SQL 은 조회(SELECT·WITH)만 실행합니다.";

  /** 권한 없는 객체 접근(1142·1044)과 읽기 전용 연결이 거절한 쓰기에 쓰는 문구. */
  static final String ACCESS_DENIED_MESSAGE =
      "접근할 수 없는 테이블이거나 조회 권한이 없습니다. 이 저장소에서는 데이터셋 테이블 조회만 할 수 있습니다.";

  /** 저장소에 연결하지 못했을 때의 문구(연결 풀·계정 오류 등 질의 자체가 아닌 실패). */
  static final String CONNECTION_FAILED_MESSAGE = "MySQL 저장소에 연결하지 못했습니다.";

  /**
   * 읽기 전용 풀이 가득 차 커넥션 대기 시간(Hikari connectionTimeout)을 넘겼을 때의 문구. 장애가 아니라 일시적 혼잡이므로 {@link
   * #CONNECTION_FAILED_MESSAGE} 와 구분해 다시 시도하라고 알린다(PG 의 동시 실행 상한 안내와 같은 결).
   */
  static final String POOL_BUSY_MESSAGE =
      "MySQL 저장소에 동시에 실행 중인 조회가 많아 연결을 얻지 못했습니다. 잠시 후 다시 시도하세요.";

  /**
   * 읽기 전용 계정의 비밀번호를 복호화하지 못했을 때의 문구(암호문 손상·키 교체). Tibero 의 「읽기 전용 계정이 준비되지 않았습니다」와 같은 결로, 500 이
   * 아니라 다른 실행 오류와 같은 오류 결과로 돌려준다.
   */
  static final String READ_ONLY_ACCOUNT_NOT_READY_MESSAGE =
      "MySQL 읽기 전용 계정이 준비되지 않았습니다. 운영자에게 문의하세요.";

  /** 한 번에 가져올 수 있는 행 상한의 최댓값 — Tibero 와 같다. */
  static final int MAX_ROWS_LIMIT = 10_000;

  /** 구문 오류(You have an error in your SQL syntax). */
  private static final int ER_PARSE_ERROR = 1064;

  /** 없는 컬럼(Unknown column). */
  private static final int ER_BAD_FIELD_ERROR = 1054;

  /** 없는 테이블(Table doesn't exist). */
  private static final int ER_NO_SUCH_TABLE = 1146;

  /** 테이블 수준 권한 없음(command denied). */
  private static final int ER_TABLEACCESS_DENIED_ERROR = 1142;

  /** database 수준 권한 없음(Access denied for user to database). */
  private static final int ER_DBACCESS_DENIED_ERROR = 1044;

  /** 서버 쪽 실행 시간 상한 초과(max_execution_time). */
  private static final int ER_QUERY_TIMEOUT = 3024;

  /** 질의 중단(KILL QUERY) — 드라이버의 {@code setQueryTimeout} 이 시간 초과 시 이 코드를 낸다. */
  private static final int ER_QUERY_INTERRUPTED = 1317;

  private final PipelineDataSchema pipelineDataSchema;
  private final ExternalStoreConnections connections;

  public MysqlQueryService(
      PipelineDataSchema pipelineDataSchema, ExternalStoreConnections connections) {
    this.pipelineDataSchema = pipelineDataSchema;
    this.connections = connections;
  }

  /** 현재 테넌트의 데이터 스키마 이름(테넌트 database {@code GENIA_T{id}}). 스키마 정보 응답의 {@code schema} 를 만들 때 쓴다. */
  public String schemaName() {
    return pipelineDataSchema.queryDataSchema();
  }

  /** 현재 테넌트의 저장소가 MySQL 인가. */
  public boolean isMysql() {
    return pipelineDataSchema.isMysql();
  }

  /**
   * 분석 SQL 한 문장을 검증하고 실행한다. 검증 순서: 검증기(스키마·가드) → 조회 여부 → 위치 파라미터. 앞 단계에서 걸리면 연결을 열지 않는다.
   *
   * @param maxRows 가져올 행 상한(1..10000 으로 보정)
   */
  public ExternalQueryOutcome run(String sql, int maxRows) {
    return run(sql, maxRows, AdhocSqlErrorMessages.ADHOC_STATEMENT_TIMEOUT_SECONDS);
  }

  /** {@link #run(String, int)} 와 같되 문장 제한 시간(초)을 받는다 — 시간 초과 경로를 짧은 시간으로 시험하려는 용도라 패키지 안에서만 쓴다. */
  ExternalQueryOutcome run(String sql, int maxRows, int timeoutSeconds) {
    StatementKind kind;
    try {
      kind = pipelineDataSchema.queryValidator().validate(sql);
    } catch (UnsafeSqlException e) {
      return failure(e.getMessage(), 0);
    }
    if (kind != StatementKind.QUERY) {
      return failure(QUERY_ONLY_MESSAGE, 0);
    }
    String paramMessage = AdhocSqlStatements.positionalParameterMessage(sql);
    if (paramMessage != null) {
      return failure(paramMessage, 0);
    }

    // 호출자(저장 쿼리 실행 등)가 검증 없이 0·50000 을 넘겨도 PG 경로는 돌아가므로, 같은 범위(1..10000)로 보정한다.
    int clampedMaxRows = Math.max(1, Math.min(MAX_ROWS_LIMIT, maxRows));
    long tenantId = TenantContext.require("MySQL 분석 쿼리 실행");

    long start = System.nanoTime();
    try {
      // 작업 안에서 SQLException 을 직접 문구로 바꾼다 — withReadOnlyQuery 는 밖으로 나온 SQLException 을 Spring 예외로 감싸 벤더
      // 코드를 읽기 어렵게 만든다.
      return connections.withReadOnlyQuery(
          tenantId, c -> execute(c, sql, clampedMaxRows, timeoutSeconds, start));
    } catch (CryptoException e) {
      // RO 비밀번호 복호화 실패(암호문 손상·키 교체) — 500 으로 새지 않게 같은 오류 결과 경로로 돌려준다. 예외 메시지는 남기지 않는다.
      log.warn("MySQL 읽기 전용 계정 비밀번호를 복호화하지 못했습니다: {}", e.getClass().getSimpleName());
      return failure(READ_ONLY_ACCOUNT_NOT_READY_MESSAGE, elapsedMs(start));
    } catch (DataAccessException | IllegalStateException e) {
      // 연결·풀·RO 계정 오류 — 원인은 로그에만 남기고(SQL·비밀번호 없음) 사용자에게는 고정 문구를 준다.
      log.warn("MySQL 읽기 전용 연결을 쓰지 못했습니다: {}", e.getClass().getSimpleName());
      // 풀이 가득 차 대기 시간을 넘긴 경우는 장애가 아니라 혼잡이므로 다시 시도하라는 문구로 구분한다.
      return failure(
          isPoolWaitTimeout(e) ? POOL_BUSY_MESSAGE : CONNECTION_FAILED_MESSAGE, elapsedMs(start));
    }
  }

  /**
   * 예외 원인 사슬에 Hikari 의 커넥션 대기 초과({@link SQLTransientConnectionException})가 있는가. Hikari 는 풀이 가득 차 {@code
   * connectionTimeout} 안에 커넥션을 못 주면 이 예외를 던지고, 연결 계층이 {@link DataAccessException} 으로 감싸므로 사슬을 따라 찾는다.
   * 순환 원인에 갇히지 않게 깊이를 제한한다.
   */
  private static boolean isPoolWaitTimeout(Throwable e) {
    Throwable t = e;
    for (int depth = 0; t != null && depth < 10; depth++) {
      if (t instanceof SQLTransientConnectionException) {
        return true;
      }
      t = t.getCause();
    }
    return false;
  }

  /** RO 커넥션에서 한 문장을 실행해 결과를 읽는다. SQL 오류는 던지지 않고 실패 결과로 돌려준다. */
  private ExternalQueryOutcome execute(
      Connection c, String sql, int maxRows, int timeoutSeconds, long startNanos)
      throws SQLException {
    try (Statement st = c.createStatement()) {
      // 드라이버가 {fn ...}·{d ...} 를 다시 쓰지 않게 한다 — 실행하는 문자열이 검증한 문자열과 같아야 한다.
      st.setEscapeProcessing(false);
      // 상한+1 행까지 받아 잘림을 판정한다(정확히 상한 행이면 잘린 것이 아니다).
      st.setMaxRows(maxRows + 1);
      st.setQueryTimeout(timeoutSeconds);
      try (ResultSet rs = st.executeQuery(sql)) {
        ResultSetMetaData md = rs.getMetaData();
        int count = md.getColumnCount();
        List<String> labels = new ArrayList<>(count);
        for (int i = 1; i <= count; i++) {
          labels.add(md.getColumnLabel(i));
        }
        // 같은 이름 컬럼(JOIN 의 id 등)이 서로 덮이지 않게 이름을 고유하게 만든다(PG·Tibero 경로와 같은 규칙).
        List<String> columns = ResultColumnNames.unique(labels);
        List<Map<String, Object>> rows = new ArrayList<>();
        boolean truncated = false;
        while (rs.next()) {
          if (rows.size() >= maxRows) {
            truncated = true;
            break;
          }
          Map<String, Object> row = new LinkedHashMap<>();
          for (int i = 1; i <= count; i++) {
            row.put(columns.get(i - 1), MysqlValues.read(rs, i));
          }
          rows.add(row);
        }
        return new ExternalQueryOutcome(columns, rows, truncated, elapsedMs(startNanos), null);
      }
    } catch (SQLException e) {
      return failure(describeError(e, timeoutSeconds), elapsedMs(startNanos));
    }
  }

  /**
   * MySQL 오류를 사용자 문구로 바꾼다. 구문(1064)·컬럼(1054)·테이블(1146)은 원인 줄을 붙이고, 시간 초과(3024·1317 또는 {@link
   * SQLTimeoutException})는 제한 시간을 알리며, 권한 오류(1142·1044)와 읽기 전용 연결이 서버에 보내기 전에 거절한 쓰기(벤더 코드 0)는 접근 거부
   * 문구로 통일한다.
   */
  static String describeError(SQLException e, int timeoutSeconds) {
    int code = e.getErrorCode();
    String raw = e.getMessage() == null ? "" : e.getMessage();
    if (code == ER_QUERY_TIMEOUT
        || code == ER_QUERY_INTERRUPTED
        || e instanceof SQLTimeoutException) {
      return "실행 시간 제한(" + timeoutSeconds + "초)을 넘어 중단했습니다.";
    }
    if (code == ER_TABLEACCESS_DENIED_ERROR || code == ER_DBACCESS_DENIED_ERROR) {
      return ACCESS_DENIED_MESSAGE;
    }
    if (code == 0 && raw.toLowerCase(Locale.ROOT).contains("read-only")) {
      // Connector/J 가 읽기 전용 연결에서 쓰기를 서버로 보내기 전에 거절한 경우 — 벤더 코드가 0 이다.
      return ACCESS_DENIED_MESSAGE;
    }
    return switch (code) {
      case ER_PARSE_ERROR -> "SQL 구문 오류입니다. 문법을 확인하세요.\n원인: " + raw;
      case ER_BAD_FIELD_ERROR -> "SQL 에 없는 컬럼 이름이 있습니다. 컬럼 이름 철자를 확인하세요.\n원인: " + raw;
      case ER_NO_SUCH_TABLE -> AdhocSqlErrorMessages.UNDEFINED_TABLE_GUIDE + "\n원인: " + raw;
      default -> "MySQL 오류: " + raw;
    };
  }

  private static long elapsedMs(long startNanos) {
    return (System.nanoTime() - startNanos) / 1_000_000;
  }

  private static ExternalQueryOutcome failure(String message, long elapsedMs) {
    return new ExternalQueryOutcome(List.of(), List.of(), false, elapsedMs, message);
  }
}
