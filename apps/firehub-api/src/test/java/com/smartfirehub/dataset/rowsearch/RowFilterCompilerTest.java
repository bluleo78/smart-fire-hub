package com.smartfirehub.dataset.rowsearch;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** 필터 → SQL 조각: 화이트리스트·타입 변환·바인딩을 검증한다(SQL 주입 방어의 핵심). */
class RowFilterCompilerTest {

  private final Map<String, String> types =
      Map.of(
          "status",
          "VARCHAR",
          "cnt",
          "INTEGER",
          "amount",
          "DECIMAL",
          "created",
          "DATE",
          "done",
          "BOOLEAN",
          "geom",
          "GEOMETRY",
          "ts",
          "TIMESTAMP");

  @Test
  void compilesAllOperators_withBoundParams() {
    var f =
        new RowFilter(
            List.of(
                new RowFilter.Condition("status", "eq", "미처리"),
                new RowFilter.Condition("cnt", "gte", 3),
                new RowFilter.Condition("amount", "lt", "10.5"),
                new RowFilter.Condition("created", "gte", "2025-12-01"),
                new RowFilter.Condition("status", "in", List.of("a", "b")),
                new RowFilter.Condition("done", "is_null", null)));

    CompiledFilter c = RowFilterCompiler.compile(f, types);

    assertThat(c.sql())
        .isEqualTo(
            "t.\"status\" = ? AND t.\"cnt\" >= ? AND t.\"amount\" < ? AND t.\"created\" >= ?"
                + " AND t.\"status\" = ANY(?) AND t.\"done\" IS NULL");
    assertThat(c.params()).hasSize(5);
    assertThat(c.params().get(1)).isEqualTo(3L);
    assertThat(c.params().get(2)).isEqualTo(new BigDecimal("10.5"));
    assertThat(c.params().get(3)).isEqualTo(LocalDate.parse("2025-12-01"));
    assertThat(c.params().get(4)).isInstanceOf(String[].class);
    assertThat((String[]) c.params().get(4)).containsExactly("a", "b");
    var ints =
        RowFilterCompiler.compile(
            new RowFilter(List.of(new RowFilter.Condition("cnt", "in", List.of(1, "2")))), types);
    assertThat(ints.params().get(0)).isInstanceOf(Long[].class);
  }

  @Test
  void emptyFilter_compilesToNone() {
    assertThat(RowFilterCompiler.compile(RowFilter.none(), types).isEmpty()).isTrue();
  }

  @Test
  void rejectsUnknownColumn_systemColumn_geometry_badOp_badValue() {
    assertThatThrownBy(() -> one("nope", "eq", "x"))
        .hasMessageContaining("filters[0]")
        .hasMessageContaining("nope");
    assertThatThrownBy(() -> one("id", "eq", 1)).hasMessageContaining("filters[0]");
    assertThatThrownBy(() -> one("geom", "is_null", null)).hasMessageContaining("GEOMETRY");
    assertThatThrownBy(() -> one("status", "like", "x")).hasMessageContaining("연산자");
    assertThatThrownBy(() -> one("cnt", "eq", "abc")).hasMessageContaining("INTEGER");
    assertThatThrownBy(() -> one("status", "in", List.of())).hasMessageContaining("in");
    // 따옴표로 식별자를 탈출하려는 입력은 화이트리스트에서 막힌다
    assertThatThrownBy(() -> one("status\" OR 1=1 --", "eq", "x"))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void timestamp_acceptsDateOnly_isoLocal_spaceSeparated() {
    assertThat(one("ts", "gte", "2025-12-01").params().get(0))
        .isEqualTo(LocalDateTime.of(2025, 12, 1, 0, 0));
    assertThat(one("ts", "gte", "2025-12-01T09:30:15").params().get(0))
        .isEqualTo(LocalDateTime.of(2025, 12, 1, 9, 30, 15));
    assertThat(one("ts", "gte", "2025-12-01 09:30").params().get(0))
        .isEqualTo(LocalDateTime.of(2025, 12, 1, 9, 30));
    assertThat(one("ts", "gte", "2025-12-01 09:30:15").params().get(0))
        .isEqualTo(LocalDateTime.of(2025, 12, 1, 9, 30, 15));
  }

  @Test
  void timestamp_zonedValues_areNormalizedToSeoulWallClock() {
    // 오프셋·Z 가 붙은 값은 같은 순간의 Asia/Seoul 벽시계 시각으로, 없는 값은 그대로 비교한다(JVM 기본 시간대와 무관).
    assertThat(one("ts", "gte", "2026-12-26T09:00:00+09:00").params().get(0))
        .isEqualTo(LocalDateTime.of(2026, 12, 26, 9, 0));
    assertThat(one("ts", "gte", "2026-12-26T00:00:00Z").params().get(0))
        .isEqualTo(LocalDateTime.of(2026, 12, 26, 9, 0));
    assertThat(one("ts", "gte", "2026-12-26T09:00:00").params().get(0))
        .isEqualTo(LocalDateTime.of(2026, 12, 26, 9, 0));
    assertThat(one("ts", "gte", "2026-12-25T15:30:00Z").params().get(0))
        .isEqualTo(LocalDateTime.of(2026, 12, 26, 0, 30));
    var in =
        RowFilterCompiler.compile(
            new RowFilter(
                List.of(
                    new RowFilter.Condition(
                        "ts", "in", List.of("2025-12-01", "2025-11-30T16:00:00+01:00")))),
            types);
    assertThat((LocalDateTime[]) in.params().get(0))
        .containsExactly(LocalDateTime.of(2025, 12, 1, 0, 0), LocalDateTime.of(2025, 12, 1, 0, 0));
    assertThatThrownBy(() -> one("ts", "gte", "2025-13-01")).hasMessageContaining("TIMESTAMP");
    assertThatThrownBy(() -> one("ts", "gte", "어제")).hasMessageContaining("TIMESTAMP");
  }

  @Test
  void integer_acceptsWholeNumberDecimals_rejectsFractions() {
    // 에이전트 JSON 의 5.0 은 Jackson 이 Double 로 읽어 "5.0" 이 된다 — 정수값이면 받아야 한다.
    assertThat(one("cnt", "eq", 5.0).params().get(0)).isEqualTo(5L);
    assertThat(one("cnt", "eq", "5.00").params().get(0)).isEqualTo(5L);
    assertThat(one("cnt", "eq", "-3").params().get(0)).isEqualTo(-3L);
    assertThatThrownBy(() -> one("cnt", "eq", 5.5)).hasMessageContaining("INTEGER");
    assertThatThrownBy(() -> one("cnt", "eq", "1e400")).hasMessageContaining("INTEGER");
  }

  @Test
  void nullCondition_isRejectedWithIndex_notNpe() {
    // #719: "filters":[null] 은 NPE(500)가 아니라 몇 번째 조건인지 알려주는 IllegalArgumentException(400)이어야 한다.
    List<RowFilter.Condition> conds = new java.util.ArrayList<>();
    conds.add(new RowFilter.Condition("status", "eq", "a"));
    conds.add(null);
    assertThatThrownBy(() -> RowFilterCompiler.compile(new RowFilter(conds), types))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("filters[1]: 조건이 비어 있습니다");
  }

  @Test
  void nulCharacterInValue_isRejected_withoutEchoingIt() {
    // #719: NUL 은 PostgreSQL text 바인딩에서 거부돼 409 로 새어 나간다 — 컴파일 단계에서 막는다(스칼라·in 목록 모두).
    assertThatThrownBy(() -> one("status", "eq", "a\u0000b"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessage("filters[0]: 값에 사용할 수 없는 문자(NUL)가 있습니다");
    assertThatThrownBy(() -> one("status", "in", List.of("ok", "a\u0000b")))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("NUL");
    // 숫자 컬럼도 타입 오류 메시지에 NUL 을 그대로 싣지 않는다.
    assertThatThrownBy(() -> one("cnt", "eq", "1\u0000"))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("NUL")
        .hasMessageNotContaining("\u0000");
  }

  private CompiledFilter one(String col, String op, Object v) {
    return RowFilterCompiler.compile(
        new RowFilter(List.of(new RowFilter.Condition(col, op, v))), types);
  }

  /**
   * Tibero 방언(WD-723): 컬럼은 대문자 물리 이름으로 인용하고, 배열 바인딩이 없으므로 in 은 값마다 자리표시자를 둔다. 값 변환(타입·순서)은 PG 와 같다
   * — 바인딩은 저장소({@code TiberoValues.bind})가 한다.
   */
  @Test
  void tiberoDialect_upperCaseColumns_andExpandedIn() {
    var f =
        new RowFilter(
            List.of(
                new RowFilter.Condition("status", "eq", "미처리"),
                new RowFilter.Condition("cnt", "in", List.of(1, "2", 3.0)),
                new RowFilter.Condition("done", "eq", "true"),
                new RowFilter.Condition("ts", "lt", "2025-12-01 10:00"),
                new RowFilter.Condition("amount", "is_not_null", null)));

    CompiledFilter c = RowFilterCompiler.compile(f, types, RowFilterCompiler.Dialect.TIBERO);

    assertThat(c.sql())
        .isEqualTo(
            "t.\"STATUS\" = ? AND t.\"CNT\" IN (?, ?, ?) AND t.\"DONE\" = ? AND t.\"TS\" < ?"
                + " AND t.\"AMOUNT\" IS NOT NULL");
    assertThat(c.params())
        .containsExactly("미처리", 1L, 2L, 3L, true, LocalDateTime.parse("2025-12-01T10:00"));
  }

  /**
   * MySQL 방언(WD-1512): 컬럼은 백틱으로 인용하고(소문자 그대로), in 은 Tibero 처럼 값마다 자리표시자를 둔다. BOOLEAN 은 Java Boolean
   * 그대로 둔다 — Connector/J 가 TINYINT(1) 로 바인딩한다.
   */
  @Test
  void mysqlDialect_backtickColumns_andExpandedIn() {
    var f =
        new RowFilter(
            List.of(
                new RowFilter.Condition("status", "eq", "미처리"),
                new RowFilter.Condition("cnt", "in", List.of(1, "2")),
                new RowFilter.Condition("done", "eq", "true"),
                new RowFilter.Condition("amount", "is_not_null", null)));

    CompiledFilter c = RowFilterCompiler.compile(f, types, RowFilterCompiler.Dialect.MYSQL);

    assertThat(c.sql())
        .isEqualTo(
            "t.`status` = ? AND t.`cnt` IN (?, ?) AND t.`done` = ? AND t.`amount` IS NOT NULL");
    assertThat(c.params()).containsExactly("미처리", 1L, 2L, true);
  }

  /** 검증은 방언과 무관하다 — MySQL 로 컴파일해도 같은 오류로 거부한다. */
  @Test
  void mysqlDialect_rejectsLikePostgres() {
    var geom = new RowFilter(List.of(new RowFilter.Condition("geom", "is_null", null)));
    assertThatThrownBy(
            () -> RowFilterCompiler.compile(geom, types, RowFilterCompiler.Dialect.MYSQL))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("GEOMETRY");
  }

  /** 검증은 방언과 무관하다 — Tibero 로 컴파일해도 같은 오류로 거부한다. */
  @Test
  void tiberoDialect_rejectsLikePostgres() {
    var unknown = new RowFilter(List.of(new RowFilter.Condition("nope", "eq", "x")));
    assertThatThrownBy(
            () -> RowFilterCompiler.compile(unknown, types, RowFilterCompiler.Dialect.TIBERO))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("알 수 없는 컬럼");
    var geom = new RowFilter(List.of(new RowFilter.Condition("geom", "is_null", null)));
    assertThatThrownBy(
            () -> RowFilterCompiler.compile(geom, types, RowFilterCompiler.Dialect.TIBERO))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("GEOMETRY");
  }

  /** {@link RowQueryFilter#toTibero()} 는 Tibero 방언, 조건이 없으면 빈 조각. */
  @Test
  void rowQueryFilter_toTibero() {
    var q =
        RowQueryFilter.validated(
            new RowFilter(List.of(new RowFilter.Condition("status", "neq", "x"))), types);
    assertThat(q.toTibero().sql()).isEqualTo("t.\"STATUS\" <> ?");
    assertThat(RowQueryFilter.none().toTibero().isEmpty()).isTrue();
  }
}
