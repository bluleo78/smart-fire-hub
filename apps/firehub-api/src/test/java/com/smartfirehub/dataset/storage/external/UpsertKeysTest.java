package com.smartfirehub.dataset.storage.external;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;

import com.smartfirehub.dataset.storage.external.UpsertKeys.KeyKind;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** upsert 키 정규화·중복 정리 단위 시험(WD-1512) — DB 없이 순수 함수만 본다. */
class UpsertKeysTest {

  private static Map<String, Object> row(Object... kv) {
    Map<String, Object> m = new LinkedHashMap<>();
    for (int i = 0; i < kv.length; i += 2) {
      m.put((String) kv[i], kv[i + 1]);
    }
    return m;
  }

  @Test
  void 같은_키는_마지막_행만_남기고_키가_처음_나온_순서를_지킨다() {
    List<Map<String, Object>> out =
        UpsertKeys.dedupeLastWins(
            List.of(
                row("k", "a", "v", 1),
                row("k", "b", "v", 2),
                row("k", "a", "v", 3),
                row("k", "c", "v", 4)),
            List.of("k"));

    assertThat(out).extracting(r -> r.get("v")).containsExactly(3, 2, 4);
  }

  @Test
  void NULL_이_낀_키는_서로_다른_행으로_둔다() {
    List<Map<String, Object>> out =
        UpsertKeys.dedupeLastWins(
            List.of(row("k", null, "v", 1), row("k", null, "v", 2)), List.of("k"));

    assertThat(out).hasSize(2);
  }

  @Test
  void 숫자_1_과_1_0_과_Long_1_은_같은_키다() {
    Object a = UpsertKeys.normalize(1);
    Object b = UpsertKeys.normalize(new BigDecimal("1.00"));
    Object c = UpsertKeys.normalize(1L);

    assertThat(a).isEqualTo(b).isEqualTo(c);
    assertThat(UpsertKeys.normalize(new BigDecimal("0.000"))).isEqualTo(BigDecimal.ZERO);
    List<String> pk = List.of("k");
    List<UpsertKeys.KeyKind> plain = UpsertKeys.plain(pk);
    List<Integer> scales = UpsertKeys.defaultScales(pk);
    assertThat(UpsertKeys.keyOf(row("k", 1), pk, plain, scales))
        .isEqualTo(UpsertKeys.keyOf(row("k", 1.0d), pk, plain, scales));
  }

  @Test
  void Boolean_은_숫자_1_0_과_같게_본다() {
    assertThat(UpsertKeys.normalize(true)).isEqualTo(UpsertKeys.normalize(1));
    assertThat(UpsertKeys.normalize(false)).isEqualTo(UpsertKeys.normalize(0L));
  }

  @Test
  void 문자열은_그대로_두어_날짜_모양_문자열_키가_접히지_않는다() {
    assertThat(UpsertKeys.normalize("2026-01-01T00:00"))
        .isNotEqualTo(UpsertKeys.normalize("2026-01-01T00:00:00"));
  }

  @Test
  void 날짜_컬럼은_문자열과_JDBC_값을_LocalDate_로_맞춘다() {
    LocalDate d = LocalDate.of(2026, 1, 2);

    assertThat(UpsertKeys.normalize("2026-01-02", KeyKind.DATE)).isEqualTo(d);
    assertThat(UpsertKeys.normalize(java.sql.Date.valueOf(d), KeyKind.DATE)).isEqualTo(d);
    assertThat(UpsertKeys.normalize(LocalDateTime.of(2026, 1, 2, 9, 0), KeyKind.DATE)).isEqualTo(d);
    assertThat(UpsertKeys.normalize("not-a-date", KeyKind.DATE)).isEqualTo("not-a-date");
  }

  @Test
  void 시각_컬럼은_문자열과_JDBC_값을_LocalDateTime_으로_맞춘다() {
    LocalDateTime dt = LocalDateTime.of(2026, 1, 2, 3, 4, 5, 123456000);

    assertThat(UpsertKeys.normalize("2026-01-02 03:04:05.123456", KeyKind.DATETIME)).isEqualTo(dt);
    assertThat(UpsertKeys.normalize("2026-01-02T03:04:05.123456", KeyKind.DATETIME)).isEqualTo(dt);
    assertThat(UpsertKeys.normalize(Timestamp.valueOf(dt), KeyKind.DATETIME)).isEqualTo(dt);
    assertThat(UpsertKeys.normalize(LocalDate.of(2026, 1, 2), KeyKind.DATETIME))
        .isEqualTo(LocalDate.of(2026, 1, 2).atStartOfDay());
    assertThat(UpsertKeys.normalize("2026-01-02", KeyKind.DATETIME))
        .isEqualTo(LocalDate.of(2026, 1, 2).atStartOfDay());
  }

  @Test
  void 문자열_컬럼은_숫자와_불리언을_저장되는_문자열_모양으로_맞춘다() {
    assertThat(UpsertKeys.normalize(100, KeyKind.STRING)).isEqualTo("100");
    assertThat(UpsertKeys.normalize(100L, KeyKind.STRING)).isEqualTo("100");
    assertThat(UpsertKeys.normalize(new BigDecimal("1E+2"), KeyKind.STRING)).isEqualTo("100");
    assertThat(UpsertKeys.normalize(new BigDecimal("100.0"), KeyKind.STRING)).isEqualTo("100.0");
    assertThat(UpsertKeys.normalize(100.5d, KeyKind.STRING)).isEqualTo("100.5");
    assertThat(UpsertKeys.normalize(1.0E10d, KeyKind.STRING)).isEqualTo("10000000000");
    assertThat(UpsertKeys.normalize(true, KeyKind.STRING)).isEqualTo("1");
    assertThat(UpsertKeys.normalize(false, KeyKind.STRING)).isEqualTo("0");
    assertThat(UpsertKeys.normalize("abc", KeyKind.STRING)).isEqualTo("abc");
    assertThat(UpsertKeys.normalize(null, KeyKind.STRING)).isNull();
  }

  @Test
  void DECIMAL_컬럼은_문자열과_숫자를_컬럼_스케일의_BigDecimal_로_맞춘다() {
    BigDecimal expected = new BigDecimal("1.500000");

    assertThat(UpsertKeys.normalize("1.50", KeyKind.DECIMAL)).isEqualTo(expected);
    assertThat(UpsertKeys.normalize(1.5d, KeyKind.DECIMAL)).isEqualTo(expected);
    assertThat(UpsertKeys.normalize(new BigDecimal("1.5"), KeyKind.DECIMAL)).isEqualTo(expected);
    assertThat(UpsertKeys.normalize("1.2345675", KeyKind.DECIMAL))
        .isEqualTo(new BigDecimal("1.234568"));
    assertThat(UpsertKeys.normalize("abc", KeyKind.DECIMAL)).isEqualTo("abc");
  }

  @Test
  void DECIMAL_컬럼은_주어진_스케일로_HALF_UP_반올림한다() {
    // decimal(10,2) 컬럼은 1.005 를 1.01 로 저장한다(실제 MySQL 8.4 확인) — 스케일 6 으로 맞추면 읽은 키 1.01 과 어긋난다.
    assertThat(UpsertKeys.normalize("1.005", KeyKind.DECIMAL, 2)).isEqualTo(new BigDecimal("1.01"));
    assertThat(UpsertKeys.normalize(1.005d, KeyKind.DECIMAL, 2)).isEqualTo(new BigDecimal("1.01"));
    assertThat(UpsertKeys.normalize("1.0049996", KeyKind.DECIMAL, 2))
        .isEqualTo(new BigDecimal("1.00"));
    assertThat(UpsertKeys.normalize("-1.005", KeyKind.DECIMAL, 2))
        .isEqualTo(new BigDecimal("-1.01"));
    assertThat(UpsertKeys.normalize("2.5", KeyKind.DECIMAL, 0)).isEqualTo(new BigDecimal("3"));
    // 스케일을 안 주면 플랫폼이 만드는 DECIMAL(19,6) 과 같다.
    assertThat(UpsertKeys.normalize("1.005", KeyKind.DECIMAL))
        .isEqualTo(new BigDecimal("1.005000"));
  }

  @Test
  void 키_목록은_컬럼마다_스케일을_따로_쓴다() {
    List<String> pk = List.of("a", "b");
    List<KeyKind> kinds = List.of(KeyKind.DECIMAL, KeyKind.DECIMAL);
    List<Integer> scales = List.of(2, 4);

    assertThat(UpsertKeys.keyOf(row("a", "1.005", "b", "1.00005"), pk, kinds, scales))
        .containsExactly(new BigDecimal("1.01"), new BigDecimal("1.0001"));
    assertThat(
            UpsertKeys.dedupeLastWins(
                List.of(row("a", "1.005", "b", 1), row("a", "1.0049996", "b", 1)),
                pk,
                kinds,
                scales))
        .hasSize(2);
    assertThat(
            UpsertKeys.probe(
                    List.of(row("a", "1.005", "b", 1), row("a", "1.01", "b", 1)), pk, kinds, scales)
                .wanted())
        .containsExactly(List.of(new BigDecimal("1.01"), new BigDecimal("1.0000")));
  }

  @Test
  void 불리언_컬럼의_0_1_밖_값은_MySQL_저장값처럼_정수로_반올림한다() {
    // TINYINT(1) 에 2·-1 은 그대로 저장되고 0.4 는 0, 0.5 는 1, -0.5 는 -1 로 저장된다(실제 MySQL 8.4 확인).
    assertThat(UpsertKeys.normalize(2, KeyKind.BOOLEAN))
        .isEqualTo(UpsertKeys.normalize(2L, KeyKind.INTEGER))
        .isEqualTo(UpsertKeys.normalize("2", KeyKind.BOOLEAN))
        .isEqualTo(UpsertKeys.normalize(2.0d, KeyKind.BOOLEAN));
    assertThat(UpsertKeys.normalize(-1, KeyKind.BOOLEAN))
        .isEqualTo(UpsertKeys.normalize(-1L, KeyKind.INTEGER));
    assertThat(UpsertKeys.normalize(0.4d, KeyKind.BOOLEAN)).isEqualTo(BigDecimal.ZERO);
    assertThat(UpsertKeys.normalize("0.5", KeyKind.BOOLEAN)).isEqualTo(BigDecimal.ONE);
    assertThat(UpsertKeys.normalize(-0.5d, KeyKind.BOOLEAN)).isEqualTo(new BigDecimal("-1"));
    assertThat(UpsertKeys.normalize(2, KeyKind.BOOLEAN)).isNotEqualTo(BigDecimal.ONE);
  }

  @Test
  void 정수_컬럼은_숫자_모양_문자열과_숫자를_같은_키로_맞춘다() {
    Object expected = UpsertKeys.normalize(100L, KeyKind.INTEGER);
    assertThat(UpsertKeys.normalize("100", KeyKind.INTEGER)).isEqualTo(expected);
    assertThat(UpsertKeys.normalize(" 100 ", KeyKind.INTEGER)).isEqualTo(expected);
    assertThat(UpsertKeys.normalize(100, KeyKind.INTEGER)).isEqualTo(expected);
    assertThat(UpsertKeys.normalize(new BigDecimal("100.00"), KeyKind.INTEGER)).isEqualTo(expected);
    assertThat(UpsertKeys.normalize(100.0d, KeyKind.INTEGER)).isEqualTo(expected);
    assertThat(UpsertKeys.normalize("1E+2", KeyKind.INTEGER)).isEqualTo(expected);
    assertThat(UpsertKeys.normalize("0", KeyKind.INTEGER)).isEqualTo(BigDecimal.ZERO);
    // DB 가 소수를 정수 컬럼에 넣을 때처럼 0 에서 먼 쪽으로 반올림한다.
    assertThat(UpsertKeys.normalize("100.5", KeyKind.INTEGER))
        .isEqualTo(UpsertKeys.normalize(101L, KeyKind.INTEGER));
    assertThat(UpsertKeys.normalize("-100.5", KeyKind.INTEGER))
        .isEqualTo(UpsertKeys.normalize(-101L, KeyKind.INTEGER));
    assertThat(UpsertKeys.normalize("abc", KeyKind.INTEGER)).isEqualTo("abc");
    assertThat(UpsertKeys.normalize(null, KeyKind.INTEGER)).isNull();
  }

  @Test
  void 불리언_컬럼은_true_false_와_문자열_숫자를_1_0_으로_맞춘다() {
    Object one = UpsertKeys.normalize(1, KeyKind.BOOLEAN);
    Object zero = UpsertKeys.normalize(0, KeyKind.BOOLEAN);
    assertThat(UpsertKeys.normalize(true, KeyKind.BOOLEAN)).isEqualTo(one);
    assertThat(UpsertKeys.normalize("true", KeyKind.BOOLEAN)).isEqualTo(one);
    assertThat(UpsertKeys.normalize(" TRUE ", KeyKind.BOOLEAN)).isEqualTo(one);
    assertThat(UpsertKeys.normalize("1", KeyKind.BOOLEAN)).isEqualTo(one);
    assertThat(UpsertKeys.normalize(1L, KeyKind.BOOLEAN)).isEqualTo(one);
    assertThat(UpsertKeys.normalize(false, KeyKind.BOOLEAN)).isEqualTo(zero);
    assertThat(UpsertKeys.normalize("False", KeyKind.BOOLEAN)).isEqualTo(zero);
    assertThat(UpsertKeys.normalize("0", KeyKind.BOOLEAN)).isEqualTo(zero);
    assertThat(UpsertKeys.normalize("maybe", KeyKind.BOOLEAN)).isEqualTo("maybe");
    assertThat(UpsertKeys.normalize(null, KeyKind.BOOLEAN)).isNull();
  }

  @Test
  void PLAIN_은_숫자_모양_문자열을_접지_않는다() {
    // Tibero 는 PLAIN 만 쓴다 — 문자열 "100" 은 그대로 둔다(동작 불변).
    assertThat(UpsertKeys.normalize("100", KeyKind.PLAIN)).isEqualTo("100");
    assertThat(UpsertKeys.normalize("true", KeyKind.PLAIN)).isEqualTo("true");
  }

  @Test
  void 마이크로초_시각_컬럼은_나노초를_마이크로초로_반올림한다() {
    assertThat(
            UpsertKeys.normalize(
                LocalDateTime.of(2026, 1, 2, 3, 4, 5, 123_456_789), KeyKind.DATETIME_MICROS))
        .isEqualTo(LocalDateTime.of(2026, 1, 2, 3, 4, 5, 123_457_000));
    assertThat(
            UpsertKeys.normalize(
                LocalDateTime.of(2026, 1, 2, 3, 4, 5, 123_456_499), KeyKind.DATETIME_MICROS))
        .isEqualTo(LocalDateTime.of(2026, 1, 2, 3, 4, 5, 123_456_000));
    assertThat(UpsertKeys.normalize("2026-01-02 03:04:05.999999999", KeyKind.DATETIME_MICROS))
        .isEqualTo(LocalDateTime.of(2026, 1, 2, 3, 4, 6));
  }

  @Test
  void 조회_대상은_중복과_NULL_키를_뺀다() {
    UpsertKeys.Probe probe =
        UpsertKeys.probe(
            List.of(row("k", 1), row("k", 1.0d), row("k", null), row("k", 2)),
            List.of("k"),
            List.of(KeyKind.PLAIN));

    assertThat(probe.rows()).hasSize(2);
    assertThat(probe.wanted())
        .containsExactlyInAnyOrder(List.of(BigDecimal.ONE), List.of(new BigDecimal("2")));
  }

  /** 시험이 멈추면 전체 시험이 매달리므로 제한 시간 안에 끝나는지까지 본다(WD-1614). */
  private static Object normalizeFast(Object v, KeyKind kind) {
    return assertTimeoutPreemptively(Duration.ofSeconds(2), () -> UpsertKeys.normalize(v, kind, 6));
  }

  @Test
  void 지수가_매우_큰_숫자_문자열_키는_정규화하지_않고_원래_값을_돌려준다() {
    for (KeyKind kind : List.of(KeyKind.DECIMAL, KeyKind.INTEGER, KeyKind.BOOLEAN)) {
      assertThat(normalizeFast("1E+999999999", kind)).isEqualTo("1E+999999999");
      assertThat(normalizeFast("-1E+999999999", kind)).isEqualTo("-1E+999999999");
    }
    BigDecimal huge = new BigDecimal("1E+999999999");
    for (KeyKind kind : List.of(KeyKind.DECIMAL, KeyKind.INTEGER, KeyKind.BOOLEAN)) {
      assertThat(normalizeFast(huge, kind)).isSameAs(huge);
    }
  }

  @Test
  void 지수가_매우_작은_숫자_키는_0_으로_정규화한다() {
    for (String s : List.of("1E-999999999", "0E+999999999", "0E-999999999")) {
      assertThat(normalizeFast(s, KeyKind.DECIMAL)).isEqualTo(new BigDecimal("0.000000"));
      assertThat(normalizeFast(s, KeyKind.INTEGER)).isEqualTo(BigDecimal.ZERO);
      assertThat(normalizeFast(s, KeyKind.BOOLEAN)).isEqualTo(BigDecimal.ZERO);
    }
  }

  @Test
  void 자릿수_경계_65_자리는_정규화하고_66_자리는_그대로_둔다() {
    assertThat(normalizeFast("9".repeat(65), KeyKind.INTEGER))
        .isEqualTo(new BigDecimal("9".repeat(65)));
    assertThat(normalizeFast("9".repeat(66), KeyKind.INTEGER)).isEqualTo("9".repeat(66));
  }

  @Test
  void 반올림_경계는_지름길과_상관없이_DB_와_같다() {
    assertThat(normalizeFast("4E-7", KeyKind.DECIMAL)).isEqualTo(new BigDecimal("0.000000"));
    assertThat(normalizeFast("5E-7", KeyKind.DECIMAL)).isEqualTo(new BigDecimal("0.000001"));
    assertThat(normalizeFast("4.9E-7", KeyKind.DECIMAL)).isEqualTo(new BigDecimal("0.000000"));
  }
}
