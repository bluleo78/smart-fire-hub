package com.smartfirehub.pipeline.service.step;

import java.sql.Types;
import java.util.Locale;

/**
 * MySQL 컬럼 탐침(db-executor probe) 결과의 타입을 앱 데이터셋 타입 어휘로 되돌린다(WD-1516). {@code TiberoProbeTypes} 의
 * MySQL 판이다.
 *
 * <p>같은 뜻의 물리 타입은 저장소 카탈로그의 역방향 매핑({@code MysqlCatalog.logicalType} — bigint→INTEGER,
 * decimal→DECIMAL, tinyint→BOOLEAN, date→DATE, datetime→TIMESTAMP)과 같은 결과를 낸다. 같은 SQL 이면 항상 같은 결과가
 * 나와야 임시 데이터셋 컬럼 구성이 바뀌었는지 판정({@code TempDatasetService#hasSchemaChanged})이 흔들리지 않는다. 문자는 길이와 무관하게
 * TEXT 다 — 앱 타입에 길이 있는 VARCHAR(n) 이 없고, 길이 없이 VARCHAR 로 만들면 기본 길이로 잘릴 수 있다.
 */
public final class MysqlProbeTypes {

  private MysqlProbeTypes() {}

  /**
   * MySQL 타입 이름({@code type_name})과 JDBC 타입({@code jdbc_type})을 앱
   * 타입(TEXT·INTEGER·DECIMAL·BOOLEAN·DATE·TIMESTAMP) 으로 바꾼다. 이름이 먼저고, 이름을 모르면 JDBC 타입으로 본다. 어디에도
   * 해당하지 않으면 TEXT.
   *
   * <p>{@code BIT} 는 BOOLEAN 이다. {@code TINYINT} 는 JDBC 타입이 BIT·BOOLEAN(= {@code TINYINT(1)})일 때만
   * BOOLEAN 이고 그 밖은 INTEGER 다 — 카탈로그 규칙(tinyint→BOOLEAN)과 일부러 다르다. 폭이 넓은 값이 앱 읽기({@code
   * getBoolean})에서 true 로 바뀌기 때문이다. {@code BIGINT UNSIGNED} 는 64비트 부호 정수에 담기지 않을 수 있어 DECIMAL 이다.
   */
  public static String appType(String typeName, int jdbcType) {
    String type = typeName == null ? "" : typeName.trim().toUpperCase(Locale.ROOT);
    // "BIGINT UNSIGNED" 처럼 수식어가 붙은 이름도 첫 낱말로 가른다.
    boolean unsigned = type.contains("UNSIGNED");
    String base = type.contains(" ") ? type.substring(0, type.indexOf(' ')) : type;
    return switch (base) {
      case "BIT", "BOOL", "BOOLEAN" -> "BOOLEAN";
      // TINYINT(1) 만 불리언이다 — 드라이버(tinyInt1isBit 기본)가 TINYINT(1) 을 BIT/BOOLEAN 으로 알리고 TINYINT(4)
      // 등은 TINYINT 로 알린다
      // (db-executor MysqlHttpTest#probe_TINYINT_폭별_jdbc타입 으로 고정). 앱 읽기는 BOOLEAN 컬럼을 getBoolean
      // 으로 읽어 2·127 이 true 로 뭉개지므로
      // 폭이 넓은 TINYINT 는 정수로 둔다.
      case "TINYINT" -> jdbcType == Types.BIT || jdbcType == Types.BOOLEAN ? "BOOLEAN" : "INTEGER";
      case "SMALLINT", "MEDIUMINT", "INT", "INTEGER" -> "INTEGER";
      case "BIGINT" -> unsigned ? "DECIMAL" : "INTEGER";
      case "DECIMAL", "NUMERIC", "DEC", "FIXED", "FLOAT", "DOUBLE", "REAL" -> "DECIMAL";
      case "DATE" -> "DATE";
      case "DATETIME", "TIMESTAMP" -> "TIMESTAMP";
      // 시각만·연도만은 앱에 맞는 타입이 없고 드라이버가 YEAR 를 DATE 로 알리기도 해 JDBC 타입으로 보면 틀린다 — 글자로 둔다.
      case "TIME", "YEAR" -> "TEXT";
      default -> fromJdbcType(jdbcType);
    };
  }

  /** 이름을 모를 때의 JDBC 타입 폴백 — 알려진 숫자·날짜 계열만 옮기고 나머지는 TEXT. */
  private static String fromJdbcType(int jdbcType) {
    return switch (jdbcType) {
      case Types.BIT, Types.BOOLEAN -> "BOOLEAN";
      case Types.TINYINT, Types.SMALLINT, Types.INTEGER, Types.BIGINT -> "INTEGER";
      case Types.DECIMAL, Types.NUMERIC, Types.FLOAT, Types.REAL, Types.DOUBLE -> "DECIMAL";
      case Types.DATE -> "DATE";
      case Types.TIMESTAMP, Types.TIMESTAMP_WITH_TIMEZONE -> "TIMESTAMP";
      default -> "TEXT";
    };
  }
}
