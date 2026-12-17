package com.smartfirehub.dataset.storage.mysql;

import com.smartfirehub.global.exception.CodedApiException;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;

/**
 * MySQL DDL 오류 번역(WD-1511). Tibero 의 {@code TiberoErrors} 에 해당한다.
 *
 * <p>번역하는 코드: 1050(테이블 있음) → 409 {@code DATA_STORE_TABLE_EXISTS}(Tibero 와 같은 예외), 1118(행 크기
 * 초과)·1117(열 수 초과)·1071(색인 키 길이 초과)·1059(식별자 길이 초과) → 한국어 안내의 {@link
 * IllegalArgumentException}(400), 1138(NOT NULL 로 바꾸려는데 NULL 값이 있음) → {@link
 * DataIntegrityViolationException}, 1205(잠금 대기 상한 초과) → 409 {@code DATA_STORE_TABLE_BUSY}. 1062(유일
 * 색인 만들기 중 중복)는 여기서 다루지 않는다 — {@code ExternalStoreConnections} 의 방언 번역기가 이미 {@code
 * DuplicateKeyException} 으로 바꾸므로 {@link SQLException} 을 그대로 올리면 된다.
 *
 * <p>번역은 {@code withDdl} 람다 <b>안</b>에서 한다 — {@code withDdl} 은 {@link SQLException} 만 감싸므로 여기서 던지는
 * 런타임 예외는 그대로 호출자에게 전달된다.
 */
final class MysqlErrors {

  /** 이미 있는 테이블(Table already exists). */
  private static final int TABLE_EXISTS = 1050;

  /** 행 크기 한도 초과(Row size too large). */
  private static final int ROW_TOO_BIG = 1118;

  /** 열 수 한도 초과(Too many columns). */
  private static final int TOO_MANY_COLUMNS = 1117;

  /** 색인 키 길이 초과(Specified key was too long). */
  private static final int KEY_TOO_LONG = 1071;

  /** 식별자 길이 초과(Identifier name is too long). */
  private static final int NAME_TOO_LONG = 1059;

  /** NOT NULL 로 바꾸려는데 NULL 이 있음(Invalid use of NULL value). */
  private static final int INVALID_NULL = 1138;

  /** 그 이름의 색인 없음(Can't DROP; check that column/key exists). */
  static final int CANT_DROP_KEY = 1091;

  /** 같은 이름의 색인이 이미 있음(Duplicate key name). */
  static final int DUP_KEYNAME = 1061;

  /** 테이블에 그 이름의 색인이 없음(Key doesn't exist in table) — 색인 이름 변경에서 쓴다. */
  static final int KEY_DOESNT_EXIST = 1176;

  /**
   * 잠금 대기 상한 초과(Lock wait timeout exceeded). 세션 초기화가 메타데이터 잠금 대기를 30초로 줄여 두므로({@link
   * MysqlBackendDialect#sessionInitSql}) 다른 트랜잭션이 테이블을 쥐고 있으면 이 오류로 끝난다.
   */
  static final int LOCK_WAIT_TIMEOUT = 1205;

  private MysqlErrors() {}

  /**
   * 예외 체인(최대 10단계)에 벤더 코드가 있는지. 원본 {@link SQLException} 도, {@code withDdl} 이 Spring 예외로 감싼 것도 같은
   * 규칙으로 본다.
   */
  static boolean hasCode(Throwable error, int code) {
    Throwable t = error;
    for (int depth = 0; t != null && depth < 10; depth++, t = t.getCause()) {
      if (t instanceof SQLException se && se.getErrorCode() == code) {
        return true;
      }
    }
    return false;
  }

  /**
   * 이 저장소가 번역하는 오류면 도메인 예외를, 아니면 null 을 돌려준다.
   *
   * @param tableName 1050 의 409 메시지에 실을 테이블 이름
   */
  static RuntimeException translate(SQLException e, String tableName) {
    if (hasCode(e, TABLE_EXISTS)) {
      return tableExists(tableName, e);
    }
    if (hasCode(e, ROW_TOO_BIG)) {
      return withCause(
          new IllegalArgumentException(
              "한 행의 컬럼 크기 합이 MySQL 한도(65,535바이트)를 넘습니다 — VARCHAR 길이를 줄이거나 TEXT 로 바꿔 주세요"),
          e);
    }
    if (hasCode(e, KEY_TOO_LONG)) {
      return withCause(
          new IllegalArgumentException(
              "색인 키 길이가 MySQL 한도(3,072바이트)를 넘습니다 — 기본 키·색인 컬럼 수나 VARCHAR 길이를 줄여 주세요"),
          e);
    }
    if (hasCode(e, TOO_MANY_COLUMNS)) {
      return withCause(new IllegalArgumentException("컬럼 수가 MySQL 한도를 넘습니다 — 컬럼을 줄여 주세요"), e);
    }
    if (hasCode(e, NAME_TOO_LONG)) {
      return withCause(
          new IllegalArgumentException(
              "이름이 MySQL 식별자 한도(" + MysqlNames.MAX_IDENTIFIER_LENGTH + "자)를 넘습니다 — 이름을 줄여 주세요"),
          e);
    }
    if (hasCode(e, LOCK_WAIT_TIMEOUT)) {
      // 멈추는 대신 끝난 잠금 충돌 — 재시도할 수 있으므로 500 이 아닌 409 안내로 돌려준다.
      CodedApiException busy =
          new CodedApiException(
              HttpStatus.CONFLICT,
              "DATA_STORE_TABLE_BUSY",
              "다른 작업이 테이블을 사용 중이라 구조를 바꾸지 못했습니다 — 잠시 뒤 다시 시도해 주세요: " + tableName);
      return withCause(busy, e);
    }
    if (hasCode(e, INVALID_NULL)) {
      return new DataIntegrityViolationException("NULL 값이 있어 NOT NULL 로 바꿀 수 없습니다", e);
    }
    return null;
  }

  /**
   * DDL 한 문장을 실행한다. 번역 대상 오류는 도메인 예외로, 그 밖의 오류는 {@link SQLException} 그대로 던진다(바깥 {@code withDdl} 이
   * Spring 예외로 바꾼다). SQL 문장은 로그에 남기지 않는다.
   */
  static void execute(Connection c, String sql, String tableName) throws SQLException {
    try (Statement st = c.createStatement()) {
      st.execute(sql);
    } catch (SQLException e) {
      RuntimeException translated = translate(e, tableName);
      if (translated != null) {
        throw translated;
      }
      throw e;
    }
  }

  /** {@link #execute} 에 더해 지정한 벤더 코드는 「이미 그 상태」로 보고 무시한다. 실행했으면 true. */
  static boolean executeIgnoring(Connection c, String sql, String tableName, int... ignorable)
      throws SQLException {
    try {
      execute(c, sql, tableName);
      return true;
    } catch (SQLException e) {
      for (int code : ignorable) {
        if (hasCode(e, code)) {
          return false;
        }
      }
      throw e;
    }
  }

  /** 같은 이름의 테이블이 저장소에 이미 있음(409). 원인은 보존하되 메시지에는 테이블 이름만 싣는다. */
  static CodedApiException tableExists(String tableName, Throwable cause) {
    CodedApiException ex =
        new CodedApiException(
            HttpStatus.CONFLICT,
            "DATA_STORE_TABLE_EXISTS",
            "저장소에 같은 이름의 테이블이 이미 있습니다: " + tableName);
    ex.initCause(cause);
    return ex;
  }

  private static RuntimeException withCause(RuntimeException ex, Throwable cause) {
    ex.initCause(cause);
    return ex;
  }
}
