package com.smartfirehub.dataset.storage.external;

import static org.assertj.core.api.Assertions.assertThat;

import com.smartfirehub.dataset.storage.external.UpsertKeys.KeyKind;
import java.math.BigDecimal;
import java.sql.Timestamp;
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
    List<UpsertKeys.KeyKind> plain = UpsertKeys.plain(List.of("k"));
    assertThat(UpsertKeys.keyOf(row("k", 1), List.of("k"), plain))
        .isEqualTo(UpsertKeys.keyOf(row("k", 1.0d), List.of("k"), plain));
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
}
