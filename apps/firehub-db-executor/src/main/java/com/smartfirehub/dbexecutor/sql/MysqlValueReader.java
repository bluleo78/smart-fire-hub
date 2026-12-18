package com.smartfirehub.dbexecutor.sql;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Types;
import java.time.LocalDate;
import java.time.LocalDateTime;

/**
 * MySQL 결과 값 읽기(스펙 Ruling 8). 자바 타입은 api {@code MysqlValues.read} 와 같다 — BIT·BOOLEAN→{@link
 * Boolean}, BIGINT→{@link Long}, DECIMAL→{@link java.math.BigDecimal}, 문자열·TEXT→{@link String}.
 * 날짜·시각은 {@code getDate}/{@code getTimestamp} 가 아니라 {@code getObject(col,
 * LocalDate|LocalDateTime.class)} 로 읽는다 — 앞의 getter 는 JVM 기본 시간대로 해석되어 하루·몇 시간 밀릴 수 있다. 응답 JSON 에는
 * 문자열로 싣는다(DATE 는 {@code yyyy-MM-dd}, DATETIME·TIMESTAMP 는 Tibero 응답과 같은 시간대 없는 ISO-8601 {@link
 * ValueConverter#timestamp}).
 */
public final class MysqlValueReader {

  private MysqlValueReader() {}

  /**
   * 한 칸을 JDBC 타입에 맞는 getter 로 읽는다. NULL 은 항상 null.
   *
   * @param column 1 부터 시작하는 컬럼 번호
   * @param jdbcType 컬럼의 {@link Types} 값
   */
  public static Object read(ResultSet rs, int column, int jdbcType) throws SQLException {
    switch (jdbcType) {
      case Types.BIT, Types.BOOLEAN -> {
        // TINYINT(1) 은 드라이버(tinyInt1isBit 기본)가 BIT 로 알린다.
        boolean v = rs.getBoolean(column);
        return rs.wasNull() ? null : v;
      }
      case Types.DATE -> {
        LocalDate v = rs.getObject(column, LocalDate.class);
        return v == null ? null : v.toString();
      }
      case Types.TIMESTAMP, Types.TIMESTAMP_WITH_TIMEZONE -> {
        return ValueConverter.timestamp(rs.getObject(column, LocalDateTime.class));
      }
      case Types.DECIMAL, Types.NUMERIC -> {
        return rs.getBigDecimal(column);
      }
      case Types.CHAR,
          Types.VARCHAR,
          Types.NCHAR,
          Types.NVARCHAR,
          Types.LONGVARCHAR,
          Types.LONGNVARCHAR,
          Types.CLOB -> {
        return rs.getString(column);
      }
      default -> {
        // BIGINT(UNSIGNED 는 BigInteger)·INT·DOUBLE 등. JSON 으로 그대로 실을 수 있는 값만 두고, 그 밖의 드라이버 객체는
        // 문자열로.
        return ValueConverter.jsonSafe(rs.getObject(column));
      }
    }
  }
}
