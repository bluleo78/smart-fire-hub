package com.smartfirehub.dataset.storage.mysql;

import com.smartfirehub.dataset.storage.mysql.MysqlDdlSql.PkPart;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * MySQL {@code information_schema} 조회 모음(WD-1511). Tibero 의 {@code TiberoCatalog} 에 해당한다.
 *
 * <p>스키마(database) 이름은 호출자가 준 값 그대로(대문자) 바인딩한다 — 대소문자를 구분하는 서버(Linux 기본)에서 {@code TABLE_SCHEMA} 비교가
 * 정확해야 한다. 호출자가 연 커넥션 위에서 실행하므로 DDL 과 같은 세션에서 결과를 읽는다.
 */
final class MysqlCatalog {

  /** 함수 키 부분 {@code sha2(`col`,256)} 에서 원래 열 이름을 뽑는다(EXPRESSION 은 서버가 소문자·백틱 인용으로 정규화해 돌려준다). */
  private static final Pattern SHA2_EXPRESSION =
      Pattern.compile("sha2\\(\\s*`((?:[^`]|``)+)`\\s*,\\s*256\\s*\\)", Pattern.CASE_INSENSITIVE);

  private MysqlCatalog() {}

  /**
   * 카탈로그의 컬럼 하나를 논리 타입으로 되돌린 정보.
   *
   * @param logicalType TEXT·VARCHAR·INTEGER·DECIMAL·BOOLEAN·DATE·TIMESTAMP 중 하나(그 밖의 물리 타입은 대문자
   *     그대로)
   * @param maxLength VARCHAR 길이(그 밖은 null)
   * @param nullable NULL 허용 여부
   * @param scale DECIMAL 컬럼의 소수 자릿수(그 밖은 null) — upsert 키를 DB 가 저장하는 자릿수로 맞출 때 쓴다
   */
  record ColumnInfo(String logicalType, Integer maxLength, boolean nullable, Integer scale) {}

  /** 카탈로그 컬럼 한 행 — 어느 테이블의 어느 컬럼인지와 그 정보. */
  private record ColumnRow(String table, String column, ColumnInfo info) {}

  /** 컬럼 이름(소문자) → 정보, 컬럼 순서대로. 테이블이 없으면 빈 맵. */
  static Map<String, ColumnInfo> columns(Connection c, String schema, String table)
      throws SQLException {
    Map<String, ColumnInfo> out = new LinkedHashMap<>();
    for (ColumnRow row : queryColumns(c, schema, "TABLE_NAME = ?", table)) {
      out.put(row.column().toLowerCase(Locale.ROOT), row.info());
    }
    return out;
  }

  /** 같은 스키마의 여러 테이블 컬럼을 한 번의 조회로 읽는다: 테이블 이름(소문자) → 컬럼 이름(소문자) → 정보, 컬럼 순서대로. 없는 테이블은 키가 없다. */
  static Map<String, Map<String, ColumnInfo>> columnsOfTables(
      Connection c, String schema, String first, String second) throws SQLException {
    Map<String, Map<String, ColumnInfo>> out = new LinkedHashMap<>();
    for (ColumnRow row : queryColumns(c, schema, "TABLE_NAME IN (?, ?)", first, second)) {
      out.computeIfAbsent(row.table().toLowerCase(Locale.ROOT), k -> new LinkedHashMap<>())
          .put(row.column().toLowerCase(Locale.ROOT), row.info());
    }
    return out;
  }

  /** 컬럼 하나의 정보. 없으면 null. */
  static ColumnInfo column(Connection c, String schema, String table, String column)
      throws SQLException {
    List<ColumnRow> rows =
        queryColumns(c, schema, "TABLE_NAME = ? AND COLUMN_NAME = ?", table, column);
    return rows.isEmpty() ? null : rows.get(0).info();
  }

  /**
   * 테이블의 DECIMAL 컬럼만 실제 자릿수로 돌려준다: 컬럼 이름(소문자) → {@code DECIMAL(<정밀도>,<소수 자릿수>)}. 스테이징을 대상과 같은 자릿수로
   * 만들 때 쓴다 — {@link ColumnInfo} 는 소수 자릿수만 담고 정밀도는 없다. 테이블이 없거나 DECIMAL 이 없으면 빈 맵.
   */
  static Map<String, String> decimalTypes(Connection c, String schema, String table)
      throws SQLException {
    Map<String, String> out = new LinkedHashMap<>();
    try (PreparedStatement ps =
        c.prepareStatement(
            "SELECT COLUMN_NAME, NUMERIC_PRECISION, NUMERIC_SCALE"
                + " FROM information_schema.COLUMNS"
                + " WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND DATA_TYPE = 'decimal'"
                + " ORDER BY ORDINAL_POSITION")) {
      ps.setString(1, schema);
      ps.setString(2, table);
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.put(
              rs.getString(1).toLowerCase(Locale.ROOT),
              "DECIMAL(" + rs.getInt(2) + "," + rs.getInt(3) + ")");
        }
      }
    }
    return out;
  }

  /**
   * MERGE 키 비교에 쓰는 열 형 정보 — 출력 유일 색인이 그 열을 어떻게 비교하는지 정하는 값들.
   *
   * @param charset 문자열 열의 {@code CHARACTER_SET_NAME}(문자열이 아니면 null)
   * @param collation 문자열 열의 {@code COLLATION_NAME}(문자열이 아니면 null)
   * @param castType 문자열이 아닌 열의 CAST 대상({@link #castTypeFor} — 없으면 null, WD-1623)
   */
  record KeyColumnType(String charset, String collation, String castType) {}

  /**
   * 테이블 열마다 MERGE 키 비교 정보를 한 번의 {@code information_schema.COLUMNS} 읽기로 돌려준다: 컬럼 이름(소문자) → {@link
   * KeyColumnType}. 문자셋·콜레이션은 둘 다 있을 때만 채우고, CAST 대상은 {@link #castTypeFor} 로 정한다. MERGE 원본 키 중복 검사가
   * 출력 열과 같은 비교를 하게 할 때 쓴다 — 문자셋과 CAST 대상을 따로 읽으면 MERGE 마다 카탈로그를 두 번 읽게 되어 한 질의로 묶었다.
   */
  static Map<String, KeyColumnType> keyColumnTypes(Connection c, String schema, String table)
      throws SQLException {
    Map<String, KeyColumnType> out = new LinkedHashMap<>();
    try (PreparedStatement ps =
        c.prepareStatement(
            "SELECT COLUMN_NAME, CHARACTER_SET_NAME, COLLATION_NAME, DATA_TYPE,"
                + " NUMERIC_PRECISION, NUMERIC_SCALE, DATETIME_PRECISION"
                + " FROM information_schema.COLUMNS"
                + " WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION")) {
      ps.setString(1, schema);
      ps.setString(2, table);
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          String charset = rs.getString(2);
          String collation = rs.getString(3);
          boolean stringColumn = charset != null && collation != null;
          out.put(
              rs.getString(1).toLowerCase(Locale.ROOT),
              new KeyColumnType(
                  stringColumn ? charset : null,
                  stringColumn ? collation : null,
                  castTypeFor(
                      rs.getString(4),
                      nullableInt(rs, 5),
                      nullableInt(rs, 6),
                      nullableInt(rs, 7))));
        }
      }
    }
    return out;
  }

  /** NULL 을 보존해 정수를 읽는다(JDBC {@code getInt} 는 NULL 을 0 으로 돌려준다). */
  private static Integer nullableInt(ResultSet rs, int index) throws SQLException {
    int v = rs.getInt(index);
    return rs.wasNull() ? null : v;
  }

  /**
   * {@code information_schema.COLUMNS} 를 {@code where}(바인딩 {@code ?} 만 쓰는 조건) 로 읽어 컬럼 순서대로 돌려준다.
   */
  private static List<ColumnRow> queryColumns(
      Connection c, String schema, String where, String... params) throws SQLException {
    List<ColumnRow> out = new ArrayList<>();
    try (PreparedStatement ps =
        c.prepareStatement(
            "SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE, CHARACTER_MAXIMUM_LENGTH, IS_NULLABLE,"
                + " NUMERIC_SCALE"
                + " FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND "
                + where
                + " ORDER BY ORDINAL_POSITION")) {
      ps.setString(1, schema);
      for (int i = 0; i < params.length; i++) {
        ps.setString(i + 2, params[i]);
      }
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          String dataType = rs.getString(3).toLowerCase(Locale.ROOT);
          long length = rs.getLong(4);
          Integer maxLength = rs.wasNull() ? null : (int) Math.min(length, Integer.MAX_VALUE);
          int scaleValue = rs.getInt(6);
          Integer scale = rs.wasNull() || !"decimal".equals(dataType) ? null : scaleValue;
          out.add(
              new ColumnRow(
                  rs.getString(1),
                  rs.getString(2),
                  new ColumnInfo(
                      logicalType(dataType),
                      "varchar".equals(dataType) ? maxLength : null,
                      "YES".equalsIgnoreCase(rs.getString(5)),
                      scale)));
        }
      }
    }
    return out;
  }

  /**
   * 출력 열 형을 MERGE 원본 키 중복 검사의 CAST 대상 문자열로 바꾼다(순수 함수, WD-1623) — 문자열이 아닌 키를 출력 색인과 같은 값으로 묶으려면 출력 열
   * 형으로 바꿔야 해서다. 정수는 수 값 그대로 {@code DECIMAL(65,30)}, DECIMAL 은 {@code DECIMAL(p,s)}, 날짜·시각은 소수
   * 자릿수까지 맞춘다. 문자열·JSON 등 CAST 가 필요 없거나 알 수 없는 형, 자릿수 정보가 없는 DECIMAL 은 null(열 그대로 비교).
   */
  static String castTypeFor(
      String dataType, Integer numericPrecision, Integer numericScale, Integer datetimePrecision) {
    if (dataType == null) {
      return null;
    }
    int fsp = datetimePrecision == null ? 0 : datetimePrecision;
    return switch (dataType.toLowerCase(Locale.ROOT)) {
      // 정수는 반올림하지 않고 수 값 그대로(DECIMAL(65,30)) 묶는다(리뷰 반려 두 번). SIGNED CAST 는 문자열의 앞 숫자만 읽고 경고(1292)를
      // 내 엄격 모드에서 '1.5'·'1e3' 원본을 오류로 만들었고, DECIMAL(65,0) 은 반올림이 열 저장과 어긋났다 — 열은 DOUBLE 원본을
      // 짝수 반올림(2.5e0 → 2), 문자열·DECIMAL 원본을 반올림(2.5 → 3)으로 저장해 CAST 하나로는 둘을 맞출 수 없다. 수 값이 같은 원본만
      // 중복으로 잡으면 정상 실행을 잘못 거부하지 않는다('1'·'01'·'1e3'·'1000' 은 잡고, 소수 원본이 반올림돼 겹치는 경우는 예전과 같다).
      case "tinyint", "smallint", "mediumint", "int", "bigint" -> "DECIMAL(65,30)";
      case "decimal" ->
          numericPrecision == null || numericScale == null
              ? null
              : "DECIMAL(" + numericPrecision + "," + numericScale + ")";
      case "date" -> "DATE";
      case "datetime", "timestamp" -> "DATETIME(" + fsp + ")";
      case "time" -> "TIME(" + fsp + ")";
      case "double" -> "DOUBLE";
      case "float" -> "FLOAT";
      default -> null;
    };
  }

  /**
   * 물리 {@code DATA_TYPE} 을 논리 타입으로 되돌린다 — {@link MysqlTypes#columnDdl} 의 역방향. {@code MODIFY COLUMN}
   * 은 정의를 통째로 다시 적어야 해서(NULL 여부만 바꿔도) 현재 타입을 이 값으로 되살려 쓴다.
   */
  static String logicalType(String dataType) {
    return switch (dataType) {
      case "longtext", "mediumtext", "text" -> "TEXT";
      case "varchar" -> "VARCHAR";
      case "bigint" -> "INTEGER";
      case "decimal" -> "DECIMAL";
      case "tinyint" -> "BOOLEAN";
      case "date" -> "DATE";
      case "datetime" -> "TIMESTAMP";
      default -> dataType.toUpperCase(Locale.ROOT);
    };
  }

  /**
   * 이 스키마에 실제로 있는 테이블·뷰 이름들(소문자, WD-1516). 슬롯 권한 동기화가 「표가 없어진 이름」(고아)을 가려 GRANT 대신 REVOKE 만 내는 데
   * 쓴다.
   *
   * <p><b>권한 읽기는 하지 않는다.</b> OWNER 계정으로 {@code information_schema.TABLE_PRIVILEGES} 를 읽으면 슬롯 계정의 행이
   * 보이지 않고 {@code SHOW GRANTS FOR} 도 거부된다(Testcontainers MySQL 8.4 로 확인 — {@code
   * MysqlPythonReadGrantSyncTest#slotSelectGrants_ownerCannotSeeSlotRows}). 그래서 현재 권한을 읽어 비교하는 대신
   * 멱등 GRANT/REVOKE 를 낸다.
   *
   * @param onlyTable null 이면 전부, 아니면 그 이름의 테이블만
   */
  static Set<String> tableNames(Connection c, String schema, String onlyTable) throws SQLException {
    Set<String> out = new TreeSet<>();
    String where = onlyTable == null ? "" : " AND TABLE_NAME = ?";
    try (PreparedStatement ps =
        c.prepareStatement(
            "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?" + where)) {
      ps.setString(1, schema);
      if (onlyTable != null) {
        ps.setString(2, onlyTable);
      }
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(rs.getString(1).toLowerCase(Locale.ROOT));
        }
      }
    }
    return out;
  }

  /**
   * 색인의 키 부분을 순서대로 돌려준다(없는 색인이면 빈 목록). 일반 열은 {@code longString=false}, 함수 키 부분은 {@code EXPRESSION}
   * 에서 원래 열 이름을 읽어 {@code longString=true} 로 되돌린다 — PK 색인을 다시 만들 때 같은 모양으로 복구하기 위해서다.
   *
   * @throws IllegalStateException 해석할 수 없는 함수 키 표현식일 때(조용히 건너뛰면 색인이 다른 모양으로 복구된다)
   */
  static List<PkPart> indexColumns(Connection c, String schema, String table, String indexName)
      throws SQLException {
    List<PkPart> out = new ArrayList<>();
    try (PreparedStatement ps =
        c.prepareStatement(
            "SELECT COLUMN_NAME, EXPRESSION FROM information_schema.STATISTICS"
                + " WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND INDEX_NAME = ?"
                + " ORDER BY SEQ_IN_INDEX")) {
      ps.setString(1, schema);
      ps.setString(2, table);
      ps.setString(3, indexName);
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          String column = rs.getString(1);
          if (column != null) {
            out.add(new PkPart(column, false));
            continue;
          }
          String expression = rs.getString(2);
          Matcher m = expression == null ? null : SHA2_EXPRESSION.matcher(expression);
          if (m == null || !m.find()) {
            throw new IllegalStateException("색인 " + indexName + " 의 키 표현식을 해석할 수 없습니다");
          }
          out.add(new PkPart(m.group(1).replace("``", "`"), true));
        }
      }
    }
    return out;
  }

  /**
   * 테이블의 유일 색인 이름(기본 키 {@code PRIMARY} 제외). 우리가 만드는 유일 색인은 PK 유일 색인뿐이라 이것이 곧 PK 색인이다 — 이름이 아니라
   * 카탈로그로 찾는다(테이블 맞바꿈 뒤 이름이 달라져 있어도 잔존분을 놓치지 않게).
   */
  static List<String> uniqueIndexNames(Connection c, String schema, String table)
      throws SQLException {
    List<String> out = new ArrayList<>();
    try (PreparedStatement ps =
        c.prepareStatement(
            "SELECT DISTINCT INDEX_NAME FROM information_schema.STATISTICS"
                + " WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND NON_UNIQUE = 0"
                + " AND INDEX_NAME <> 'PRIMARY' ORDER BY INDEX_NAME")) {
      ps.setString(1, schema);
      ps.setString(2, table);
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          out.add(rs.getString(1));
        }
      }
    }
    return out;
  }
}
