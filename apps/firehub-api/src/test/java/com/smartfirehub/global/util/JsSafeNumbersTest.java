package com.smartfirehub.global.util;

import static org.assertj.core.api.Assertions.assertThat;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/**
 * WD-105 — 정밀도 판정 공용 헬퍼 단위 테스트. 직접 경로(jOOQ: BigDecimal·Long·BigInteger)와 executor 경로(Jackson 이 파싱한
 * Integer·Long·BigInteger·Double, pydantic 이 문자열로 준 NUMERIC)의 값 모양을 모두 넣어 본다.
 */
class JsSafeNumbersTest {

  @Test
  void integerBoundary_isPlusMinus2Pow53Minus1() {
    assertThat(JsSafeNumbers.isUnsafeInteger(9_007_199_254_740_991L)).isFalse();
    assertThat(JsSafeNumbers.isUnsafeInteger(-9_007_199_254_740_991L)).isFalse();
    assertThat(JsSafeNumbers.isUnsafeInteger(9_007_199_254_740_992L)).isTrue();
    assertThat(JsSafeNumbers.isUnsafeInteger(-9_007_199_254_740_992L)).isTrue();
    assertThat(JsSafeNumbers.isUnsafeInteger(Long.MIN_VALUE)).isTrue();
    assertThat(JsSafeNumbers.isUnsafeInteger(BigInteger.valueOf(9_007_199_254_740_991L))).isFalse();
    assertThat(JsSafeNumbers.isUnsafeInteger(new BigInteger("-9007199254740992"))).isTrue();
    assertThat(JsSafeNumbers.isUnsafeInteger(new BigInteger("123456789012345678901234567890")))
        .isTrue();
    // Integer·문자열은 정수 판정 대상이 아니다
    assertThat(JsSafeNumbers.isUnsafeInteger(Integer.MAX_VALUE)).isFalse();
    assertThat(JsSafeNumbers.isUnsafeInteger("9007199254740993")).isFalse();
  }

  @Test
  void decimal_lossyOnlyWhenDoubleRoundTripDiffers() {
    assertThat(JsSafeNumbers.isLossyDecimal(new BigDecimal("123456789012.123456"))).isTrue();
    assertThat(JsSafeNumbers.isLossyDecimal(new BigDecimal("-987654321098.000001"))).isTrue();
    // 끝자리 0 만 다른 값·짧은 소수·0E-6 은 double 로 같은 값이 나온다
    assertThat(JsSafeNumbers.isLossyDecimal(new BigDecimal("1.500000"))).isFalse();
    assertThat(JsSafeNumbers.isLossyDecimal(new BigDecimal("100.000000"))).isFalse();
    assertThat(JsSafeNumbers.isLossyDecimal(new BigDecimal("0.1"))).isFalse();
    assertThat(JsSafeNumbers.isLossyDecimal(new BigDecimal("0E-6"))).isFalse();
    // double 범위 밖(Infinity)은 예외 없이 깎임으로 본다
    assertThat(JsSafeNumbers.isLossyDecimal(new BigDecimal("1E+400"))).isTrue();
  }

  @Test
  void decimal_fastPathBoundaryAt15SignificantDigits() {
    // 15자리(DBL_DIG) 이하는 빠른 통과로 안 깎임 — 실제 왕복도 같은 결과여야 한다
    assertThat(JsSafeNumbers.isLossyDecimal(new BigDecimal("123456789012.345"))).isFalse();
    assertThat(JsSafeNumbers.isLossyDecimal(new BigDecimal("999999999999999"))).isFalse();
    // 16·17자리는 실제 왕복 비교를 탄다 — 깎이는 값은 깎임으로(빠른 통과를 17자리로 넓히면 여기서 잡힌다)
    assertThat(JsSafeNumbers.isLossyDecimal(new BigDecimal("99999999999999.99"))).isTrue();
    assertThat(JsSafeNumbers.isLossyDecimal(new BigDecimal("12345678901234.567"))).isTrue();
    assertThat(JsSafeNumbers.isLossyDecimal(new BigDecimal("9007199254740993"))).isTrue();
    // 16자리라도 double 왕복이 정확한 값은 안 깎임(16자리 = 무조건 깎임이 아니다)
    assertThat(JsSafeNumbers.isLossyDecimal(new BigDecimal("123456789012.3456"))).isFalse();
    // 큰 지수는 빠른 통과 밖 — 정상 범위면 실제 왕복으로 안 깎임, 범위 밖이면 Infinity 로 깎임
    assertThat(JsSafeNumbers.isLossyDecimal(new BigDecimal("1E+305"))).isFalse();
    assertThat(JsSafeNumbers.isLossyDecimal(new BigDecimal("1E-305"))).isFalse();
    assertThat(JsSafeNumbers.isLossyDecimal(new BigDecimal("1E+400"))).isTrue();
  }

  @Test
  void losesPrecision_coversArraysAndIgnoresOtherTypes() {
    assertThat(JsSafeNumbers.losesPrecision(null)).isFalse();
    assertThat(JsSafeNumbers.losesPrecision("123456789012.123456"))
        .isFalse(); // executor 경로 NUMERIC
    assertThat(JsSafeNumbers.losesPrecision(1.2345678901234567e11)).isFalse(); // Double 은 이미 double
    assertThat(JsSafeNumbers.losesPrecision(42)).isFalse();
    assertThat(JsSafeNumbers.losesPrecision(List.of(1L, 2L))).isFalse();
    assertThat(JsSafeNumbers.losesPrecision(Arrays.asList(1, 9_007_199_254_740_993L))).isTrue();
    assertThat(
            JsSafeNumbers.losesPrecision(
                new Object[] {new Object[] {new BigDecimal("1.5")}, new Object[] {null}}))
        .isFalse();
    assertThat(
            JsSafeNumbers.losesPrecision(
                new Object[] {
                  new Object[] {new BigDecimal("1.5")},
                  new Object[] {new BigDecimal("123456789012.123456")}
                }))
        .isTrue();
  }

  @Test
  void exactText_matchesJsonStringifyShapeWithExactDigits() {
    assertThat(JsSafeNumbers.exactText(new BigDecimal("123456789012.123450")))
        .isEqualTo("123456789012.12345");
    assertThat(JsSafeNumbers.exactText(new BigDecimal("1E+21")))
        .isEqualTo("1000000000000000000000");
    assertThat(JsSafeNumbers.exactText(9_007_199_254_740_993L)).isEqualTo("9007199254740993");
    assertThat(
            JsSafeNumbers.exactText(
                new Object[] {
                  new Object[] {new BigDecimal("123456789012.123456"), null},
                  new Object[] {new BigDecimal("2.000")}
                }))
        .isEqualTo("[[123456789012.123456,null],[2]]");
  }

  /** WD-1993 리뷰 후속 — executor 의 jsonb 배열은 숫자와 문자열·객체가 섞인다. 원문도 올바른 JSON 이어야 한다. */
  @Test
  void exactText_mixedJsonArray_isValidJson() {
    assertThat(
            JsSafeNumbers.exactText(
                List.of(9_007_199_254_740_993L, "a\"b", true, 1.0, Map.of("k", 1))))
        .isEqualTo("[9007199254740993,\"a\\\"b\",true,1,{\"k\":1}]");
  }

  @Test
  void withLossyAsText_replacesOnlyLossyCells_withoutTouchingSource() {
    // WD-1972 — AI 응답용: 깎이는 칸만 원문 글자로 바꾼 사본. 원본(대시보드 공유 캐시일 수 있다)은 그대로여야 한다.
    Object small = 42L;
    Object dec = new BigDecimal("1.5");
    Map<String, Object> safe = new LinkedHashMap<>();
    safe.put("a", dec);
    safe.put("b", small);
    Map<String, Object> lossy = new LinkedHashMap<>();
    lossy.put("z_big", 9_007_199_254_740_993L);
    lossy.put("nul", null);
    lossy.put("dec", new BigDecimal("123456789012.123456"));
    lossy.put("small", small);
    lossy.put("arr", new Object[] {new BigDecimal("123456789012.123456"), null});
    List<Map<String, Object>> rows = List.of(safe, lossy);

    List<Map<String, Object>> result = JsSafeNumbers.withLossyAsText(rows);

    assertThat(result).hasSize(2);
    assertThat(result.get(0)).isSameAs(safe);
    Map<String, Object> changed = result.get(1);
    assertThat(changed.keySet()).containsExactly("z_big", "nul", "dec", "small", "arr");
    assertThat(changed.get("z_big")).isEqualTo("9007199254740993");
    assertThat(changed.get("nul")).isNull();
    assertThat(changed.get("dec")).isEqualTo("123456789012.123456");
    assertThat(changed.get("small")).isSameAs(small);
    assertThat(changed.get("arr")).isEqualTo("[123456789012.123456,null]");
    // 원본 행은 숫자 그대로
    assertThat(lossy.get("z_big")).isEqualTo(9_007_199_254_740_993L);
    assertThat(lossy.get("dec")).isInstanceOf(BigDecimal.class);
  }

  @Test
  void withLossyAsText_returnsSameListWhenNothingIsLossy() {
    Map<String, Object> safe = new HashMap<>();
    safe.put("a", 42L);
    safe.put("c", null);
    List<Map<String, Object>> rows = List.of(safe);

    assertThat(JsSafeNumbers.withLossyAsText(rows)).isSameAs(rows);
    assertThat(JsSafeNumbers.withLossyAsText(null)).isNull();
  }

  /** WD-2027 — executor 의 jsonb 객체는 Map 으로 온다. 안쪽 값이 깎이면 그 칸도 깎인다(배열과 같은 규칙). */
  @Test
  void losesPrecision_looksInsideJsonObjects() {
    Map<String, Object> nullOnly = new HashMap<>();
    nullOnly.put("id", null);

    assertThat(JsSafeNumbers.losesPrecision(Map.of("id", 9_007_199_254_740_993L))).isTrue();
    assertThat(
            JsSafeNumbers.losesPrecision(
                Map.of("id", new BigInteger("123456789012345678901234567890"))))
        .isTrue();
    assertThat(JsSafeNumbers.losesPrecision(List.of(Map.of("id", 9_007_199_254_740_993L))))
        .isTrue();
    assertThat(
            JsSafeNumbers.losesPrecision(
                Map.of("a", List.of(Map.of("id", 9_007_199_254_740_993L)))))
        .isTrue();
    assertThat(
            JsSafeNumbers.losesPrecision(
                Map.of("id", 9_007_199_254_740_991L, "s", "9007199254740993")))
        .isFalse();
    assertThat(JsSafeNumbers.losesPrecision(Map.of())).isFalse();
    assertThat(JsSafeNumbers.losesPrecision(nullOnly)).isFalse();
  }

  /** WD-2027 — 객체 칸은 화면 원문(exactValues)과 AI 대행 rows 모두 자릿수를 지키고, 안전한 객체는 그대로 둔다. */
  @Test
  void exactValues_andAiText_keepDigitsInsideJsonObjects() {
    Map<String, Object> safeObject = Map.of("id", 1);
    Map<String, Object> row = new LinkedHashMap<>();
    row.put("obj", Map.of("id", 9_007_199_254_740_993L));
    row.put("arr", List.of(Map.of("id", 9_007_199_254_740_993L)));
    row.put("safe", safeObject);
    List<Map<String, Object>> rows = List.of(row);

    assertThat(JsSafeNumbers.exactValues(rows))
        .isEqualTo(
            Map.of(
                0,
                Map.of("obj", "{\"id\":9007199254740993}", "arr", "[{\"id\":9007199254740993}]")));

    Map<String, Object> changed = JsSafeNumbers.withLossyAsText(rows).get(0);
    assertThat(changed.get("obj")).isEqualTo("{\"id\":9007199254740993}");
    assertThat(changed.get("safe")).isSameAs(safeObject);
  }

  @Test
  void exactValues_isSparseAndEmptyWhenNothingIsLossy() {
    Map<String, Object> safe = new HashMap<>();
    safe.put("a", new BigDecimal("1.5"));
    safe.put("b", 42L);
    safe.put("c", null);
    Map<String, Object> lossy = new HashMap<>();
    lossy.put("a", new BigDecimal("123456789012.123456"));
    lossy.put("b", 42L);
    lossy.put("c", "text");

    assertThat(JsSafeNumbers.exactValues(List.of(safe, safe))).isEmpty();
    assertThat(JsSafeNumbers.exactValues(null)).isEmpty();
    assertThat(JsSafeNumbers.exactValues(List.of(safe, lossy)))
        .isEqualTo(Map.of(1, Map.of("a", "123456789012.123456")));
  }
}
