package com.smartfirehub.dataimport.service.export;

import com.smartfirehub.global.util.JsSafeNumbers;
import java.math.BigDecimal;
import java.math.BigInteger;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.Base64;
import java.util.List;
import java.util.Map;

/**
 * 내보내기 셀 값의 문자열 모양과 숫자 안전 범위를 한곳에서 정한다(WD-159).
 *
 * <p>왜: 예전에는 모든 값을 {@code toString()} 으로 썼다. 그래서 NUMERIC(18,6) 은 scale 대로 {@code 1234567.891000},
 * {@code java.sql.Timestamp} 는 끝에 {@code .0} 이 붙어 화면(WD-101 직렬화)과 모양이 달랐다. CSV·GeoJSON 의 문자열 값과
 * Excel 의 문자열 대체 셀이 모두 같은 규칙을 쓰도록 여기에 모은다.
 *
 * <ul>
 *   <li>숫자({@link BigDecimal}·Double·Float·정수) → 끝자리 0 을 지운 평문({@link JsSafeNumbers#plainNumber},
 *       지수 표기 없음) — 1e21 이상처럼 화면이 지수로 쓰는 값만 빼고 화면과 같다. NaN·Infinity 는 그 이름 그대로.
 *   <li>시각({@code java.sql.Timestamp}·{@link LocalDateTime}) → {@code yyyy-MM-dd HH:mm:ss}, 소수 초는 0
 *       이 아닐 때만 끝자리 0 을 지워 붙인다. PG 텍스트 원문({@code 2024-01-01 10:00:00.123})과 같은 모양이라, 범위 밖 값을 원문으로
 *       읽는 #769 경로와도 한 열 안에서 모양이 맞는다. JDBC 가 만든 벽시계 값을 그대로 쓰고 시간대는 바꾸지 않는다.
 *   <li>날짜({@code java.sql.Date}·{@link LocalDate}) → {@code yyyy-MM-dd}.
 *   <li>참거짓 → {@code true}/{@code false}(CSV 를 다시 임포트할 때 그대로 읽힌다).
 *   <li>바이너리({@code byte[]}) → base64(표준 알파벳, 패딩 있음) — 화면 응답 JSON 의 글자와 같다. CSV 는 {@code +} 로 시작하면
 *       다른 문자열처럼 {@link CsvFormulaGuard} 가 앞에 따옴표를 붙인다(WD-1993).
 *   <li>배열({@code Object[]}·{@link List})·객체(executor 가 준 jsonb 의 {@link Map}) → 화면 표의 {@code
 *       JSON.stringify} 와 같은 JSON({@link JsSafeNumbers#jsonText}). 숫자는 원문 자릿수, 그 밖의
 *       원소(문자열·날짜·시각·UUID 등)는 앱 JSON 매퍼 규칙을 따른다 — 그래서 배열 안 시각은 스칼라 시각과 모양이 다르다. 아주 크거나 작은 숫자(1e21
 *       이상 등)는 화면의 지수 표기 대신 평문으로 쓴다(값은 같다, WD-1993).
 * </ul>
 */
public final class ExportValues {

  /** Excel 이 숫자를 정확히 보여 주고 편집해도 바뀌지 않는 유효 숫자 자릿수(Excel 사양의 15자리). */
  static final int EXCEL_MAX_DIGITS = 15;

  /** Excel 이 숫자 셀에 담을 수 있는 가장 큰 절댓값(Excel 사양의 최대 양수) — 넘으면 파일에서 오류 셀이 된다(WD-2026). */
  private static final BigDecimal EXCEL_MAX_MAGNITUDE = new BigDecimal("9.99999999999999E307");

  /** 0 이 아닌 값의 가장 작은 절댓값(가장 작은 정규 double) — 더 작으면 Excel 이 0 으로 읽는다(WD-2026). */
  private static final BigDecimal EXCEL_MIN_MAGNITUDE = BigDecimal.valueOf(Double.MIN_NORMAL);

  private static final DateTimeFormatter DATE_TIME =
      DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");

  private ExportValues() {}

  /**
   * 셀 값을 내보내기 문자열로 바꾼다(null 이면 빈 문자열).
   *
   * @param value 행 조회가 돌려준 값(Long·BigDecimal·Boolean·java.sql.Date/Timestamp·String 등)
   */
  public static String text(Object value) {
    if (value == null) {
      return "";
    }
    // double·real 의 toString 은 1.0·1.23456789E7 이라 화면(1·12345678.9)과 다르다 — 소수와 같은 평문으로 쓴다(WD-1993).
    if (value instanceof Number number && JsSafeNumbers.isFinite(number)) {
      return JsSafeNumbers.plainNumber(number);
    }
    if (value instanceof java.sql.Timestamp ts) {
      return dateTimeText(ts.toLocalDateTime());
    }
    if (value instanceof LocalDateTime ldt) {
      return dateTimeText(ldt);
    }
    // 배열·바이너리의 toString 은 객체 주소(`[B@…`)라 파일에서 원래 값을 알 수 없다(WD-1993).
    if (value instanceof byte[] bytes) {
      return Base64.getEncoder().encodeToString(bytes);
    }
    if (value instanceof Object[] || value instanceof List<?> || value instanceof Map<?, ?>) {
      return JsSafeNumbers.jsonText(value);
    }
    // java.sql.Date·LocalDate·참거짓·문자열은 toString 이 이미 원하는 모양이다(yyyy-MM-dd, true/false).
    return value.toString();
  }

  /** {@code yyyy-MM-dd HH:mm:ss} + 0 이 아닌 소수 초(끝자리 0 제거). */
  static String dateTimeText(LocalDateTime ldt) {
    String base = DATE_TIME.format(ldt);
    int nanos = ldt.getNano();
    if (nanos == 0) {
      return base;
    }
    String fraction = String.format("%09d", nanos).replaceFirst("0+$", "");
    return base + "." + fraction;
  }

  /**
   * Excel 숫자 셀로 써도 값이 그대로인지 — 그렇지 않으면 문자열 셀로 써야 한다.
   *
   * <ul>
   *   <li>정수·소수는 유효 숫자 15자리 이하만 — 넘는 값(NUMERIC(18,6) 의 큰 값, 2^50 같은 BIGINT)은 double 로 깎여 다른 값으로
   *       보인다.
   *   <li>소수·double·real 은 Excel 수 범위({@link #inExcelRange}) 안만(WD-2026). NaN·Infinity 는 수가 아니라
   *       제외한다.
   *   <li>double 은 15자리를 넘어도 숫자 셀로 둔다 — 셀에 같은 double 이 저장돼 값이 바뀌지 않고, 계산 결과(평균 등)의 합계·정렬이 된다.
   * </ul>
   */
  static boolean fitsExcelNumber(Number number) {
    if (number instanceof Integer || number instanceof Short || number instanceof Byte) {
      return true;
    }
    if (number instanceof Long l) {
      return BigDecimal.valueOf(l).precision() <= EXCEL_MAX_DIGITS;
    }
    if (number instanceof BigInteger bi) {
      return new BigDecimal(bi).precision() <= EXCEL_MAX_DIGITS;
    }
    if (number instanceof BigDecimal decimal) {
      return decimal.signum() == 0
          || (decimal.stripTrailingZeros().precision() <= EXCEL_MAX_DIGITS
              && inExcelRange(decimal));
    }
    if (number instanceof Double || number instanceof Float) {
      // 유한 여부를 먼저 본다 — NaN·Infinity 는 BigDecimal 로 바꿀 수 없다
      return JsSafeNumbers.isFinite(number)
          && inExcelRange(BigDecimal.valueOf(excelNumber(number)));
    }
    return false;
  }

  /**
   * 숫자 셀에 쓸 double 값(WD-2026).
   *
   * <p>왜: real(Float)을 {@code doubleValue()} 로 넓히면 1.1 이 1.100000023841858 로 드러나 화면·CSV 와 달라진다.
   * Float 는 가장 짧은 10진 표기({@code toString()})를 다시 읽어 화면과 같은 값을 쓴다.
   */
  static double excelNumber(Number number) {
    return number instanceof Float ? Double.parseDouble(number.toString()) : number.doubleValue();
  }

  /**
   * Excel 수 범위 안인지 — 0 이거나 절댓값이 {@link #EXCEL_MIN_MAGNITUDE} 이상 {@link #EXCEL_MAX_MAGNITUDE} 이하.
   * double 로 바꾸면 범위 밖 값이 Infinity·0 이 되므로 BigDecimal 로 비교한다.
   */
  private static boolean inExcelRange(BigDecimal value) {
    if (value.signum() == 0) {
      return true;
    }
    BigDecimal magnitude = value.abs();
    return magnitude.compareTo(EXCEL_MIN_MAGNITUDE) >= 0
        && magnitude.compareTo(EXCEL_MAX_MAGNITUDE) <= 0;
  }
}
