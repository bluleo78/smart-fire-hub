package com.smartfirehub.dataset.service;

import com.smartfirehub.dataset.storage.tibero.TiberoDialect;
import java.sql.SQLException;
import java.util.Map;
import java.util.function.Predicate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.postgresql.util.PSQLException;
import org.postgresql.util.ServerErrorMessage;

/**
 * 데이터셋 테이블에 값을 쓰다 난 DB 데이터 오류(SQLState 클래스 22 — data exception)를 사용자가 이해할 수 있는 한국어 사유 문장으로 바꾼다.
 *
 * <p>DB 메시지 원문은 SQL 문·내부 테이블명·바인딩된 사용자 값을 담고 있어 노출하지 않는다 — SQLState 로 사유를 고르고, 서버 구조화 오류({@link
 * ServerErrorMessage})에서만 컬럼명·길이 상한을 읽는다. 앞뒤 문구(어떤 작업이 실패했는지)는 호출부가 붙인다.
 *
 * <p><b>Tibero(WD-266).</b> Tibero 데이터 오류는 SQLState 가 아니라 벤더 코드를 {@link TiberoDialect#sqlState} 로
 * 옮겨 PG 와 같은 사유 문장을 고른다(근거는 {@code isTiberoDataError}).
 *
 * <p><b>MySQL(WD-1512).</b> MySQL 은 벤더 코드(1406·1264·1366·1292)를 PG 22xxx 에 대응시켜 같은 사유 문장을 고른다. NOT
 * NULL 위반 (1048·1364)은 PG 23502·Tibero 와 같이 데이터 오류가 아니라 무결성 위반(409)이라 여기서 다루지 않는다. 이 단계가 Tibero
 * 코드표보다 앞이라 MySQL 예외가 Tibero 표로 가지 않는다(근거는 {@code mysqlEquivalentState}).
 */
public final class DataExceptionTranslator {

  /** 원인 체인·연쇄 예외 탐색 깊이 상한 — 실제 래핑은 몇 단계뿐이고, 순환 체인에서도 끝나게 한다. */
  private static final int MAX_DEPTH = 16;

  /** PG 의 "value too long for type character varying(N)" 에서 길이 N 만 뽑는다. */
  private static final Pattern VARCHAR_LIMIT = Pattern.compile("character varying\\((\\d+)\\)");

  private DataExceptionTranslator() {}

  /**
   * 데이터 오류면 사유 문장(예: "'code' 컬럼에 글자 수 제한(최대 10자)을 넘는 값이 있습니다"), 아니면 null.
   *
   * <p>다중 행 INSERT 오류에는 행 번호가 없어 행은 특정하지 않는다.
   */
  public static String describe(Throwable e) {
    // 탐색 순서(WD-266): ① 서버 구조화 오류가 있는 PG 22xxx → ② Tibero 벤더 코드 → ③ 일반 22xxx(오류 경로라 여러 번 걸어도 된다).
    // ①이 먼저인 이유: 바깥 BatchUpdateException 도 같은 SQLState 를 달고 오지만 컬럼·원문 메시지가 없다.
    // ②가 ③보다 먼저인 이유: Tibero 의 SQLState 는 PG 와 달라 ③이 먼저면 사유가 어긋난다(실측은 isTiberoDataError 참고).
    SQLException structured = findSqlException(e, x -> isDataError(x) && hasServerError(x));
    if (structured != null) {
      return describeSqlStateError(structured);
    }
    // MySQL(WD-1512): Tibero 표보다 먼저 — MySQL 벤더 코드가 Tibero 표의 양수(Oracle 호환) 코드와 겹쳐도 MySQL 로 읽는다.
    SQLException mysql = findSqlException(e, x -> mysqlEquivalentState(x) != null);
    if (mysql != null) {
      return describeDataError(mysqlEquivalentState(mysql), null, null);
    }
    SQLException tibero = findSqlException(e, DataExceptionTranslator::isTiberoDataError);
    if (tibero != null) {
      // 드라이버 원문(사용자 값이 섞일 수 있다)은 쓰지 않고 코드로만 사유를 고른다.
      return describeDataError(TiberoDialect.sqlState(tibero.getErrorCode()), null, null);
    }
    SQLException plain = findSqlException(e, DataExceptionTranslator::isDataError);
    return plain != null ? describeSqlStateError(plain) : null;
  }

  /** SQLState 22xxx 예외 하나의 사유 문장 — 컬럼·길이 상한은 서버 구조화 오류에서만 읽는다. */
  private static String describeSqlStateError(SQLException dataError) {
    // 바깥 예외 메시지에는 SQL 문과 사용자 값(예: 값 자체가 "character varying(10)")이 섞여 있어 서버 구조화 오류만 신뢰한다.
    ServerErrorMessage sem =
        dataError instanceof PSQLException pe ? pe.getServerErrorMessage() : null;
    return describeDataError(
        dataError.getSQLState(),
        sem != null ? sem.getColumn() : null,
        sem != null ? sem.getMessage() : null);
  }

  /**
   * SQLState 22xxx 하나를 사유 문장으로 바꾼다 — {@link #describe} 와 파이프라인 스텝 오류 안내(WD-111, {@code
   * PipelineSqlErrorMessages})가 같은 문구를 쓰도록 한곳에 둔다. 파이프라인 실행기(firehub-executor)는 예외 객체가 아니라
   * SQLState·컬럼·서버 메시지 필드만 돌려주므로 예외가 아닌 필드로 받는다.
   *
   * @param sqlState 22 로 시작하는 SQLState
   * @param column 서버 구조화 오류의 컬럼명(없으면 null)
   * @param serverMessage 서버 구조화 오류의 주 메시지(길이 상한을 읽는 데만 쓴다, 없으면 null)
   */
  public static String describeDataError(String sqlState, String column, String serverMessage) {
    String columnPart = column != null && !column.isBlank() ? "'" + column + "' 컬럼에 " : "";
    return switch (sqlState) {
      case "22001" -> {
        // string_data_right_truncation — VARCHAR(N) 초과. 길이 N 만 안내한다.
        Matcher m = VARCHAR_LIMIT.matcher(serverMessage != null ? serverMessage : "");
        String limit = m.find() ? "(최대 " + m.group(1) + "자)" : "";
        yield columnPart + "글자 수 제한" + limit + "을 넘는 값이 있습니다";
      }
      case "22003" ->
          // numeric_value_out_of_range — NUMERIC(18,6) 정수부 초과 또는 BIGINT 범위 초과
          columnPart
              + "숫자 범위를 넘는 값이 있습니다(소수 컬럼은 정수부 최대 "
              + ColumnPhysicalType.DECIMAL_INTEGER_DIGITS
              + "자리)";
      case "22P02" ->
          // invalid_text_representation — 컬럼 타입으로 해석할 수 없는 값
          columnPart + "컬럼 타입에 맞지 않는 형식의 값이 있습니다";
      case "22007", "22008" ->
          // invalid_datetime_format / datetime_field_overflow
          columnPart + "올바르지 않거나 허용 범위를 벗어난 날짜·시간 값이 있습니다";
      case "22021", "22P05" ->
          // 22021 character_not_in_repertoire — 텍스트 열의 NUL(0x00) 문자.
          // 22P05 untranslatable_character — JSONB 안 문자열의 NUL(U+0000)(PG jsonb 는 NUL 을 담지 못한다,
          // WD-609).
          // 둘 다 원인이 NUL 이라 같은 문구로 안내한다.
          columnPart + "저장할 수 없는 문자(NUL 문자 등)가 포함된 값이 있습니다";
      default -> columnPart + "저장할 수 없는 값이 있습니다";
    };
  }

  /** PostgreSQL undefined_table — 「relation ... does not exist」. */
  private static final String UNDEFINED_TABLE = "42P01";

  /**
   * 예외 체인에 「테이블 없음」 DB 오류가 있는가(WD-601) — PG 는 SQLState 42P01, Tibero 는 벤더 코드가 대응표에서 42P01 로 옮겨지는
   * 코드({@link TiberoDialect.NotFound#TABLE} — ORA-00942·JDBC-8033), MySQL 은 1146(ER_NO_SUCH_TABLE,
   * SQLState 42S02).
   *
   * <p>데이터셋 화면 API 가 존재 확인(findById) 뒤 데이터 테이블에 SQL 을 보내는 사이 삭제가 DROP 을 커밋하면 이 오류가 난다. 전역 처리기가 이를
   * 「데이터셋 없음」(404)으로 바꿀지 판정하는 데 쓴다 — 어느 엔드포인트에서 번역할지는 호출자({@code TranslatesMissingDatasetTable})가
   * 정한다. 원인 체인·연쇄 예외를 함께 보는 이유는 {@link #findSqlException} 참고.
   *
   * <p>Tibero 판정이 PG 예외를 빼는 이유는 {@link #isTiberoDataError} 와 같다(pgjdbc 는 벤더 코드를 늘 0 으로 둔다).
   */
  public static boolean isUndefinedTable(Throwable e) {
    return findSqlException(
            e,
            x ->
                x instanceof PSQLException
                    ? UNDEFINED_TABLE.equals(x.getSQLState())
                    : isMysqlError(x, MYSQL_NO_SUCH_TABLE, MYSQL_NO_SUCH_TABLE_STATE)
                        || UNDEFINED_TABLE.equals(TiberoDialect.sqlState(x.getErrorCode())))
        != null;
  }

  /**
   * 원인 체인(getCause)과 각 SQLException 의 연쇄 예외(getNextException)에서 PostgreSQL 서버 구조화 오류(SQLState·제약
   * 이름·세부)를 찾는다(없으면 null). 배치 실행은 바깥 BatchUpdateException 이 제약 이름 없이 오고 실제 오류는 연쇄 예외에 있어 둘 다 본다.
   *
   * <p>제약 이름으로 도메인 오류를 고르는 쓰기 지점(필드명·보안 등급 이름 중복)과 전역 무결성 처리기(외래 키 방향)가 함께 쓴다.
   */
  public static ServerErrorMessage findServerError(Throwable e) {
    SQLException found = findSqlException(e, DataExceptionTranslator::hasServerError);
    return found != null ? ((PSQLException) found).getServerErrorMessage() : null;
  }

  /**
   * 원인 체인·연쇄 예외 어딘가에 SQLState 가 정확히 {@code sqlState} 인 SQLException 이 있는지(WD-603). DDL 실패 중 특정
   * 원인(컬럼 한도 54011 등)만 골라 도메인 400 으로 바꾸고 나머지는 그대로 전파하려는 호출부가 쓴다.
   */
  public static boolean hasSqlState(Throwable e, String sqlState) {
    return findSqlException(e, x -> sqlState.equals(x.getSQLState())) != null;
  }

  /**
   * 원인 체인(getCause)과 각 SQLException 의 연쇄 예외(getNextException)를 걸으며 {@code matches} 를 만족하는 첫
   * SQLException 을 찾는다(없으면 null). 두 방향 모두 {@link #MAX_DEPTH} 까지만 걷는다 — 순환 체인에서도 끝난다.
   */
  private static SQLException findSqlException(Throwable e, Predicate<SQLException> matches) {
    Throwable t = e;
    for (int i = 0; t != null && i < MAX_DEPTH; i++, t = t.getCause()) {
      if (!(t instanceof SQLException se)) {
        continue;
      }
      SQLException cur = se;
      for (int j = 0; cur != null && j < MAX_DEPTH; j++, cur = cur.getNextException()) {
        if (matches.test(cur)) {
          return cur;
        }
      }
    }
    return null;
  }

  /** 서버 구조화 오류를 가진 PostgreSQL 예외인가. */
  private static boolean hasServerError(SQLException e) {
    return e instanceof PSQLException pe && pe.getServerErrorMessage() != null;
  }

  /** SQLState 클래스 22(data exception)인가. */
  private static boolean isDataError(SQLException e) {
    String state = e.getSQLState();
    return state != null && state.startsWith("22");
  }

  /**
   * Tibero 데이터 오류인가 — PG 드라이버 예외가 아니고, 벤더 코드가 대응표에서 SQLState 22 로 옮겨지는 SQLException. Tibero 드라이버는
   * 자체 예외 클래스 없이 {@code java.sql.SQLException} 계열을 던지므로 "PG 예외가 아님" 을 신호로 쓴다. wrap 표지에 기대지 않는 이유:
   * 커넥션 래퍼를 거치지 않은 예외(Python 적재 경로 등)에도 같은 판정이 필요하다.
   *
   * <p>왜 SQLState 가 아니라 벤더 코드인가: Tibero 의 SQLState 는 PG 와 다르다(실측 2026-10-28: -5111 은 22003 으로 같지만
   * -5074 는 22 계열이 아닌 {@code ERRDT}, -5113·-5114 는 둘 다 22007 이라 PG 의 22008 과 갈린다). PG 드라이버
   * 예외({@link PSQLException})는 제외한다 — pgjdbc 는 벤더 코드를 늘 0 으로 두고 0 은 분류 밖({@code XX000})이라 PG 결과는
   * 바뀌지 않는다.
   *
   * <p>{@code getErrorCode()} 만 읽는다 — 메시지 태그({@code JDBC-5111:})만 달고 코드가 없는 예외는 사유가 없어(409) 된다. 실제
   * 드라이버가 코드를 채워 주는 것은 실서버 탐침으로 확인했다.
   */
  private static boolean isTiberoDataError(SQLException e) {
    return !(e instanceof PSQLException)
        && TiberoDialect.sqlState(e.getErrorCode()).startsWith("22");
  }

  /** MySQL ER_NO_SUCH_TABLE — 「Table 'x.t' doesn't exist」. */
  private static final int MYSQL_NO_SUCH_TABLE = 1146;

  /** {@link #MYSQL_NO_SUCH_TABLE} 가 오는 SQLState. */
  private static final String MYSQL_NO_SUCH_TABLE_STATE = "42S02";

  /**
   * MySQL 데이터 오류 벤더 코드 → 같은 사유의 PG SQLState(문구는 {@link #describeDataError} 가 고른다). 값은 MySQL 이 실제로
   * 보내는 SQLState 와 짝이다(1406=22001 너무 긴 값, 1264=22003 범위 초과, 1366=HY000 잘못된 값 — 22 계열이 아니라 SQLState
   * 로는 못 고른다, 1292=22007 잘못된 날짜·숫자 변환). NOT NULL 위반(1048=23000)은 일부러 뺐다 — PG 23502·Tibero
   * NOT_NULL_INSERT 가 409 이므로 MySQL 도 같은 409 를 타야 한다(1364 와도 일치).
   */
  private static final Map<Integer, String[]> MYSQL_DATA_ERRORS =
      Map.of(
          1406, new String[] {"22001", "22001"},
          1264, new String[] {"22003", "22003"},
          1366, new String[] {"HY000", "22P02"},
          1292, new String[] {"22007", "22P02"});

  /**
   * MySQL 데이터 오류면 대응하는 PG SQLState, 아니면 null. {@link #isMysqlError} 로 MySQL 임을 확인한 코드만 옮기고, 22001 의
   * 최대 길이 표기는 드라이버 원문(사용자 값이 섞일 수 있다)에서 읽지 않아 생략한다(Tibero 와 같다).
   */
  private static String mysqlEquivalentState(SQLException e) {
    String[] entry = MYSQL_DATA_ERRORS.get(e.getErrorCode());
    return entry != null && isMysqlError(e, e.getErrorCode(), entry[0]) ? entry[1] : null;
  }

  /**
   * 이 예외가 MySQL 의 {@code code} 오류인가 — PG 예외가 아니고, 벤더 코드가 같으며, MySQL 로 볼 근거가 있다: 드라이버 예외 클래스({@code
   * com.mysql.} 패키지, 드라이버가 컴파일 클래스패스에 없어 이름으로 본다) 또는 그 코드와 짝인 MySQL 고유 SQLState. 벤더 코드만으로 판정하지 않는
   * 이유: Tibero 는 Oracle 호환 양수 코드를 함께 써 숫자가 겹칠 수 있다.
   */
  private static boolean isMysqlError(SQLException e, int code, String sqlState) {
    if (e instanceof PSQLException || e.getErrorCode() != code) {
      return false;
    }
    return e.getClass().getName().startsWith("com.mysql.") || sqlState.equals(e.getSQLState());
  }
}
