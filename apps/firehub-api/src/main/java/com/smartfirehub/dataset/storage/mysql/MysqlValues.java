package com.smartfirehub.dataset.storage.mysql;

import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Types;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;

/**
 * MySQL JDBC 값 바인딩·읽기 변환(WD-1512). Tibero 의 {@code TiberoValues} 에 해당한다.
 *
 * <p><b>바인드.</b> Java 값 타입 기준이다(호출자가 넘기는 columnTypes 힌트에는 null·PG DDL 문자열이 섞여 믿을 수 없다). 날짜·시각은
 * {@code setObject(LocalDate|LocalDateTime)} 로 보낸다 — {@code setDate}/{@code setTimestamp} 는 JVM 기본
 * 시간대로 해석되어 하루·몇 시간 밀릴 수 있다. 세션 시간대는 UTC 로 고정되어 있지만 DATE·DATETIME 은 시간대 변환 없는 「벽시계 값」이라 자바 쪽에서 그대로
 * 넘기는 것이 가장 안전하다.
 *
 * <p><b>읽기.</b> 결과 자바 타입은 {@code TiberoValues.read} 와 같다 — BOOLEAN(TINYINT(1))→{@link Boolean},
 * BIGINT→{@link Long}, DECIMAL→{@link java.math.BigDecimal}, DATE→{@link LocalDate},
 * DATETIME→{@link LocalDateTime}, 문자열→{@link String}. 그래야 내보내기·직렬화가 백엔드와 무관하게 같은 코드로 돈다. 날짜·시각은
 * {@code getDate}/{@code getTimestamp} 가 아니라 {@code getObject(col, LocalDate.class)} 로 읽는다(JVM 시간대
 * 밀림 방지).
 */
public final class MysqlValues {

  private MysqlValues() {}

  /**
   * Java 값 타입에 맞춰 PreparedStatement 파라미터를 바인딩한다. null 은 {@code Types.NULL} 로 보낸다. 불리언은 그대로 {@code
   * setObject} 하면 드라이버가 TINYINT(1) 의 1/0 으로 바꾼다.
   */
  public static void bind(PreparedStatement ps, int index, Object value) throws SQLException {
    if (value == null) {
      ps.setNull(index, Types.NULL);
    } else {
      // LocalDate·LocalDateTime 도 setObject 로 그대로 — setDate/setTimestamp 계열 금지(JVM 시간대 밀림).
      ps.setObject(index, value);
    }
  }

  /** 메타데이터 기준으로 한 컬럼 값을 읽는다. NULL 은 항상 null. */
  public static Object read(ResultSet rs, int column) throws SQLException {
    return read(rs, column, rs.getMetaData().getColumnType(column));
  }

  /** 컬럼 JDBC 타입을 이미 알 때의 읽기 — 행마다 메타데이터를 다시 묻지 않으려고 {@link #readRow} 가 쓴다. */
  private static Object read(ResultSet rs, int column, int type) throws SQLException {
    switch (type) {
      case Types.BIT, Types.BOOLEAN -> {
        // TINYINT(1) 은 드라이버(tinyInt1isBit 기본)가 BIT 로 알린다.
        boolean v = rs.getBoolean(column);
        return rs.wasNull() ? null : v;
      }
      case Types.BIGINT -> {
        long v = rs.getLong(column);
        return rs.wasNull() ? null : (Object) v;
      }
      case Types.DECIMAL, Types.NUMERIC -> {
        return rs.getBigDecimal(column);
      }
      case Types.DATE -> {
        return rs.getObject(column, LocalDate.class);
      }
      case Types.TIMESTAMP, Types.TIMESTAMP_WITH_TIMEZONE -> {
        return rs.getObject(column, LocalDateTime.class);
      }
      case Types.CHAR,
          Types.VARCHAR,
          Types.NVARCHAR,
          Types.LONGVARCHAR,
          Types.LONGNVARCHAR,
          Types.CLOB -> {
        return rs.getString(column);
      }
      default -> {
        return rs.getObject(column);
      }
    }
  }

  /** 현재 행을 {컬럼 라벨 소문자 → 값} 맵으로 읽는다(메타데이터 이름과 맞추기 위해 소문자). */
  public static Map<String, Object> readRow(ResultSet rs) throws SQLException {
    ResultSetMetaData md = rs.getMetaData();
    int count = md.getColumnCount();
    Map<String, Object> row = new LinkedHashMap<>();
    for (int i = 1; i <= count; i++) {
      row.put(md.getColumnLabel(i).toLowerCase(Locale.ROOT), read(rs, i, md.getColumnType(i)));
    }
    return row;
  }
}
