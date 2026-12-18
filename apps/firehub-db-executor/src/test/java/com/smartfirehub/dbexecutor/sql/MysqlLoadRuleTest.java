package com.smartfirehub.dbexecutor.sql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;

import com.smartfirehub.dbexecutor.store.StoreBackend;
import com.smartfirehub.dbexecutor.store.StoreBackends;
import java.sql.PreparedStatement;
import java.sql.Types;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.Test;

/** MySQL 적재 규칙(WD-1515 Task 5) — Docker 없이 도는 단위 시험. 컨테이너 끝-끝은 {@code MysqlLoadHttpTest}. */
class MysqlLoadRuleTest {

  private static final String STG = "stg_0123456789abcdef01234567";
  private final StoreBackend mysql = StoreBackends.of("MYSQL");
  private final StoreBackend tibero = StoreBackends.of("TIBERO");

  @Test
  void 대상은_백틱_한정이름() {
    assertThat(mysql.loadTable("GENIA_T5", STG)).isEqualTo("`GENIA_T5`.`" + STG + "`");
  }

  @Test
  void 스테이징아닌_이름은_Tibero와_같은_예외_문구로_거부() {
    String[] bad = {
      "orders",
      "STG_0123456789ABCDEF01234567", // Tibero 모양(대문자)은 MySQL 에서 다른 테이블
      "stg_0123456789ABCDEF01234567", // 대문자 16진
      "stg_0123456789abcdef0123456",
      "stg_0123456789abcdef012345678",
      "`" + STG + "`",
      "GENIA_T5." + STG,
      STG + "\n",
      "",
    };
    for (String t : bad) {
      assertThatThrownBy(() -> mysql.loadTable("GENIA_T5", t))
          .as(t)
          .isInstanceOf(TiberoSqlGuard.Rejected.class)
          .hasMessage(LoadTableRule.REJECTED);
    }
    for (String s : new String[] {null, "", "genia_t5", "GENIA_T", "GENIA_T5`", "OTHER"}) {
      assertThatThrownBy(() -> mysql.loadTable(s, STG))
          .as(String.valueOf(s))
          .isInstanceOf(TiberoSqlGuard.Rejected.class)
          .hasMessage(LoadTableRule.REJECTED);
    }
    // Tibero 의 소문자 스테이징은 여전히 거부된다.
    assertThatThrownBy(() -> tibero.loadTable("GENIA_T5", STG))
        .isInstanceOf(TiberoSqlGuard.Rejected.class);
  }

  @Test
  void insert는_seq없이_소문자_백틱_컬럼() {
    assertThat(mysql.insertSql("`GENIA_T5`.`" + STG + "`", List.of("a", "b_1")))
        .isEqualTo("INSERT INTO `GENIA_T5`.`" + STG + "` (`a`, `b_1`) VALUES (?, ?)");
    assertThat(mysql.needsSeq()).isFalse();
  }

  @Test
  void Tibero_insert는_그대로_seq를_앞에() {
    assertThat(tibero.insertSql("\"GENIA_T5\".\"STG_X\"", List.of("a", "b")))
        .isEqualTo("INSERT INTO \"GENIA_T5\".\"STG_X\" (\"_SEQ\", \"A\", \"B\") VALUES (?, ?, ?)");
    assertThat(tibero.needsSeq()).isTrue();
  }

  @Test
  void 컬럼규칙은_MySQL_64자_Tibero_30자() {
    String c30 = "a".repeat(30);
    String c64 = "a".repeat(64);
    assertThat(tibero.loadColumnPattern().matcher(c30).matches()).isTrue();
    assertThat(tibero.loadColumnPattern().matcher(c30 + "a").matches()).isFalse();
    assertThat(mysql.loadColumnPattern().matcher(c64).matches()).isTrue();
    assertThat(mysql.loadColumnPattern().matcher(c64 + "a").matches()).isFalse();
    for (String bad : new String[] {"A", "_a", "a`b", "a-b", "a b", "1a", ""}) {
      assertThat(mysql.loadColumnPattern().matcher(bad).matches()).as(bad).isFalse();
    }
  }

  @Test
  void 바인딩은_setObject_시간대_변환_없음() throws Exception {
    PreparedStatement ps = mock(PreparedStatement.class);
    LocalDate d = LocalDate.of(2024, 3, 5);
    LocalDateTime t = LocalDateTime.of(2024, 3, 5, 1, 2, 3);

    mysql.bind(ps, 1, null);
    mysql.bind(ps, 2, Boolean.TRUE);
    mysql.bind(ps, 3, d);
    mysql.bind(ps, 4, t);

    verify(ps).setNull(1, Types.NULL);
    verify(ps).setObject(2, Boolean.TRUE);
    verify(ps).setObject(3, d);
    verify(ps).setObject(4, t);
    verifyNoMoreInteractions(ps);
  }
}
