package com.smartfirehub.dataset.storage.external;

import com.smartfirehub.dataset.service.ColumnPhysicalType;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.math.RoundingMode;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeParseException;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * 외부 저장소(Tibero·MySQL) 행 저장소가 upsert 에서 쓰는 PK 키 처리 — 백엔드와 무관한 순수 함수 모음(WD-1512).
 *
 * <p>두 저장소 모두 {@code upsertBatch} 가 삽입/갱신을 영향 행 수로 알 수 없어, 청크마다 ① 청크 안 PK 중복을 마지막 행 우선으로 정리하고 ② 대상에
 * 이미 있는 키를 먼저 조회해 ③ 「정리된 행 수 − 기존 키 수」를 삽입 수로 센다. 이 계산이 맞으려면 배치 값(Integer·Long·BigDecimal·문자열 날짜
 * …)과 DB 에서 읽은 값(Long·BigDecimal·LocalDate …)이 같은 키로 비교돼야 하므로, 정규화 규칙을 한곳에 두어 두 저장소가 서로 어긋나지 않게 한다.
 * SQL·커넥션은 각 저장소가 맡는다.
 */
public final class UpsertKeys {

  private UpsertKeys() {}

  /**
   * 키 컬럼의 비교 종류. {@link #PLAIN} 은 타입을 모르거나 날짜가 아닌 컬럼(숫자·불리언 정규화만), {@link #DATE}·{@link #DATETIME}
   * 은 날짜·시각 컬럼이라 문자열·JDBC 날짜 값도 같은 {@code LocalDate}·{@code LocalDateTime} 으로 맞춘다. 문자열 컬럼에 날짜 모양 값이
   * 우연히 같은 값으로 접히지 않도록, 날짜 정규화는 저장소가 컬럼 타입을 알 때만 켠다.
   *
   * <p>아래 셋은 <b>MySQL 처럼 값을 컬럼 타입으로 바꿔 저장하는</b> 저장소가 쓴다(Tibero 는 쓰지 않아 {@link #PLAIN} 그대로):
   *
   * <ul>
   *   <li>{@link #STRING} — 문자열 컬럼(VARCHAR·TEXT). 들어온 숫자·불리언을 DB 가 저장하는 문자열 모양으로 맞춘다(100 → "100").
   *   <li>{@link #DECIMAL} — 고정 소수 컬럼(스케일 {@link ColumnPhysicalType#DECIMAL_SCALE}). 숫자뿐 아니라 "1.50"
   *       같은 문자열도 같은 {@code BigDecimal} 로 맞추고 컬럼 스케일로 반올림한다.
   *   <li>{@link #DATETIME_MICROS} — 마이크로초 정밀 시각 컬럼(DATETIME(6)). {@link #DATETIME} 에 더해 DB 가 하듯
   *       나노초를 마이크로초로 반올림한다.
   * </ul>
   */
  public enum KeyKind {
    PLAIN,
    DATE,
    DATETIME,
    STRING,
    DECIMAL,
    DATETIME_MICROS
  }

  /** 모든 키 컬럼이 {@link KeyKind#PLAIN} 인 {@link #dedupeLastWins(List, List, List)}. */
  public static List<Map<String, Object>> dedupeLastWins(
      List<Map<String, Object>> chunk, List<String> pkColumns) {
    return dedupeLastWins(chunk, pkColumns, plain(pkColumns));
  }

  /**
   * 같은 PK 의 행을 마지막 것만 남긴다(입력 순서 유지). PK 에 null 이 있으면 유일 색인·MERGE 가 NULL 을 서로 다른 값으로 보아 매번 새 행이 되므로
   * 서로 다른 행으로 둔다.
   *
   * @param kinds {@code pkColumns} 와 같은 순서의 비교 종류
   */
  public static List<Map<String, Object>> dedupeLastWins(
      List<Map<String, Object>> chunk, List<String> pkColumns, List<KeyKind> kinds) {
    Map<Object, Map<String, Object>> byKey = new LinkedHashMap<>();
    for (Map<String, Object> row : chunk) {
      List<Object> key = keyOf(row, pkColumns, kinds);
      byKey.put(key.contains(null) ? new Object() : key, row);
    }
    return new ArrayList<>(byKey.values());
  }

  /** 행의 PK 값 목록(비교용으로 정규화). */
  public static List<Object> keyOf(
      Map<String, Object> row, List<String> pkColumns, List<KeyKind> kinds) {
    List<Object> key = new ArrayList<>();
    for (int i = 0; i < pkColumns.size(); i++) {
      key.add(normalize(row.get(pkColumns.get(i)), kinds.get(i)));
    }
    return key;
  }

  /**
   * 대상에 이미 있는지 물어 볼 행들. 정리된 청크에서 키가 중복되거나 NULL 이 낀 행을 뺀다(NULL 이 낀 키는 유일 색인에 걸리지 않아 늘 새 행이다).
   *
   * @param rows 조회에 쓸 행(키 하나당 하나, 입력 순서)
   * @param wanted 그 행들의 정규화된 키 — DB 에서 읽은 키가 이 안에 있을 때만 「이미 있음」으로 센다
   */
  public record Probe(List<Map<String, Object>> rows, Set<List<Object>> wanted) {}

  /** {@link Probe} 를 만든다. */
  public static Probe probe(
      List<Map<String, Object>> chunk, List<String> pkColumns, List<KeyKind> kinds) {
    List<Map<String, Object>> rows = new ArrayList<>();
    Set<List<Object>> wanted = new HashSet<>();
    for (Map<String, Object> row : chunk) {
      List<Object> key = keyOf(row, pkColumns, kinds);
      if (!key.contains(null) && wanted.add(key)) {
        rows.add(row);
      }
    }
    return new Probe(rows, wanted);
  }

  /** {@link KeyKind#PLAIN} 으로 채운 목록. */
  public static List<KeyKind> plain(List<String> pkColumns) {
    return pkColumns.stream().map(c -> KeyKind.PLAIN).toList();
  }

  /** 모든 키 컬럼이 {@link KeyKind#PLAIN} 인 {@link #normalize(Object, KeyKind)}. */
  public static Object normalize(Object v) {
    return normalize(v, KeyKind.PLAIN);
  }

  /**
   * 키 비교용 정규화. 숫자는 Integer·Long·BigDecimal 등 제각각이라 {@code BigDecimal} 로 통일하고 {@code
   * stripTrailingZeros} 로 스케일 차이를 없앤다(0 은 {@link BigDecimal#ZERO}). Boolean 은 숫자 1/0 과 같게 본다.
   * {@link KeyKind#DATE}·{@link KeyKind#DATETIME} 컬럼이면 {@code LocalDate}·{@code
   * LocalDateTime}·{@code java.sql.Date}·{@code Timestamp}·ISO 문자열을 같은 {@code LocalDate}/{@code
   * LocalDateTime} 으로 맞춘다(해석하지 못하면 그대로 둔다).
   */
  public static Object normalize(Object v, KeyKind kind) {
    if (v == null) {
      return null;
    }
    if (kind == KeyKind.DATE) {
      return asDate(v);
    }
    if (kind == KeyKind.DATETIME) {
      return asDateTime(v);
    }
    if (kind == KeyKind.DATETIME_MICROS) {
      return roundToMicros(asDateTime(v));
    }
    if (kind == KeyKind.STRING) {
      return asStoredString(v);
    }
    if (kind == KeyKind.DECIMAL) {
      return asColumnDecimal(v);
    }
    if (v instanceof Boolean b) {
      return b ? BigDecimal.ONE : BigDecimal.ZERO;
    }
    if (v instanceof Number n) {
      try {
        BigDecimal bd = n instanceof BigDecimal b ? b : new BigDecimal(n.toString());
        return bd.signum() == 0 ? BigDecimal.ZERO : bd.stripTrailingZeros();
      } catch (NumberFormatException e) {
        return v;
      }
    }
    return v;
  }

  /**
   * 문자열 컬럼에 저장되는 모양으로 바꾼다(실제 MySQL 8.4 에 JDBC 로 넣어 읽은 결과 기준). 정수는 {@code toString}, {@code
   * BigDecimal} 은 {@code toPlainString}(지수 표기 없이, 스케일 그대로 — 100.0 은 "100.0"), 실수는 자바 표기를 {@code
   * BigDecimal} 로 풀어 {@code toPlainString}(1.0E10 → "10000000000", 100.0 → "100.0"), 불리언은 "1"/"0"
   * 이다. 문자열은 그대로, 그 밖의 타입은 해석하지 않고 둔다.
   */
  private static Object asStoredString(Object v) {
    if (v instanceof Boolean b) {
      return b ? "1" : "0";
    }
    if (v instanceof BigDecimal bd) {
      return bd.toPlainString();
    }
    if (v instanceof BigInteger
        || v instanceof Long
        || v instanceof Integer
        || v instanceof Short
        || v instanceof Byte) {
      return v.toString();
    }
    if (v instanceof Double || v instanceof Float) {
      try {
        return new BigDecimal(v.toString()).toPlainString();
      } catch (NumberFormatException e) {
        return v.toString(); // NaN·Infinity
      }
    }
    return v;
  }

  /**
   * DECIMAL 컬럼 키를 컬럼 스케일의 {@code BigDecimal} 로 맞춘다. 숫자·불리언·숫자 모양 문자열을 받고 DB 가 하듯 {@link
   * RoundingMode#HALF_UP} 로 반올림한다(1.2345675 → 1.234568). 해석하지 못하면 그대로 둔다.
   */
  private static Object asColumnDecimal(Object v) {
    BigDecimal bd;
    try {
      if (v instanceof Boolean b) {
        bd = b ? BigDecimal.ONE : BigDecimal.ZERO;
      } else if (v instanceof BigDecimal d) {
        bd = d;
      } else if (v instanceof Number n) {
        bd = new BigDecimal(n.toString());
      } else if (v instanceof String s) {
        bd = new BigDecimal(s.trim());
      } else {
        return v;
      }
    } catch (NumberFormatException e) {
      return v;
    }
    return bd.setScale(ColumnPhysicalType.DECIMAL_SCALE, RoundingMode.HALF_UP);
  }

  /** 시각을 마이크로초로 반올림한다(해석 못 한 값은 그대로). 500나노 이상이면 올림(DB 의 DATETIME(6) 저장과 같다). */
  private static Object roundToMicros(Object v) {
    if (v instanceof LocalDateTime dt) {
      LocalDateTime floor = dt.truncatedTo(ChronoUnit.MICROS);
      return dt.getNano() % 1000 >= 500 ? floor.plus(1, ChronoUnit.MICROS) : floor;
    }
    return v;
  }

  /** DATE 키 값을 {@code LocalDate} 로. 시각이 붙은 값은 날짜만 취한다(DATE 컬럼에 들어갈 때 시각이 잘리므로). */
  private static Object asDate(Object v) {
    Object dt = asDateTime(v);
    return dt instanceof LocalDateTime x ? x.toLocalDate() : v;
  }

  /** DATETIME 키 값을 {@code LocalDateTime} 으로. 날짜만 있는 값은 그날 0시로 본다. */
  private static Object asDateTime(Object v) {
    if (v instanceof LocalDateTime dt) {
      return dt;
    }
    if (v instanceof LocalDate d) {
      return d.atStartOfDay();
    }
    if (v instanceof java.sql.Timestamp ts) {
      return ts.toLocalDateTime();
    }
    if (v instanceof java.sql.Date d) {
      return d.toLocalDate().atStartOfDay();
    }
    if (v instanceof String s) {
      LocalDateTime dt = parseDateTime(s);
      if (dt != null) {
        return dt;
      }
      LocalDate d = parseDate(s);
      if (d != null) {
        return d.atStartOfDay();
      }
    }
    return v;
  }

  /** {@code 2026-01-01T10:00:00} 또는 {@code 2026-01-01 10:00:00(.ffffff)} 를 읽는다. 아니면 null. */
  private static LocalDateTime parseDateTime(String s) {
    try {
      return LocalDateTime.parse(s.trim().replace(' ', 'T'));
    } catch (DateTimeParseException e) {
      return null;
    }
  }

  /** {@code 2026-01-01} 을 읽는다. 아니면 null. */
  private static LocalDate parseDate(String s) {
    try {
      return LocalDate.parse(s.trim());
    } catch (DateTimeParseException e) {
      return null;
    }
  }
}
