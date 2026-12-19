package com.smartfirehub.dbexecutor.sql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dbexecutor.store.StoreBackend;
import com.smartfirehub.dbexecutor.store.StoreBackends;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** 선행 문장 규칙: api 가 만드는 정확한 {@code DELETE FROM "S"."T"} 만, 그 테넌트 스키마일 때만 허용한다. */
class PreStatementRuleTest {

  private static final String SCHEMA = "GENIA_T5";

  @Test
  void exactDelete_returnsExclusiveLock() {
    assertThat(PreStatementRule.lockFor("DELETE FROM \"GENIA_T5\".\"ORDERS\"", SCHEMA))
        .isEqualTo("LOCK TABLE \"GENIA_T5\".\"ORDERS\" IN EXCLUSIVE MODE");
    assertThat(PreStatementRule.lockFor("DELETE FROM \"GENIA_T5\".\"A_1$#\"", SCHEMA))
        .isEqualTo("LOCK TABLE \"GENIA_T5\".\"A_1$#\" IN EXCLUSIVE MODE");
  }

  @Test
  void rejectsLowercaseOtherSchemaWhereSemicolonAndVariants() {
    String[] bad = {
      "delete from \"GENIA_T5\".\"ORDERS\"",
      "DELETE FROM \"GENIA_T5\".\"orders\"",
      "DELETE FROM \"GENIA_T6\".\"ORDERS\"",
      "DELETE FROM \"genia_t5\".\"ORDERS\"",
      "DELETE FROM \"GENIA_T5\".\"ORDERS\" WHERE 1 = 1",
      "DELETE FROM \"GENIA_T5\".\"ORDERS\";",
      "DELETE FROM \"GENIA_T5\".\"ORDERS\"\n",
      " DELETE FROM \"GENIA_T5\".\"ORDERS\"",
      "DELETE FROM GENIA_T5.ORDERS",
      "DELETE FROM \"GENIA_T5\".\"ORDERS\"; DROP TABLE \"GENIA_T5\".\"X\"",
      "DELETE  FROM \"GENIA_T5\".\"ORDERS\"",
      "TRUNCATE TABLE \"GENIA_T5\".\"ORDERS\"",
      "",
    };
    for (String sql : bad) {
      assertThatThrownBy(() -> PreStatementRule.lockFor(sql, SCHEMA))
          .as(sql)
          .isInstanceOf(TiberoSqlGuard.Rejected.class)
          .hasMessage("허용되지 않은 선행 문장입니다.");
    }
  }

  @Test
  void rejectsNull() {
    assertThatThrownBy(() -> PreStatementRule.lockFor(null, SCHEMA))
        .isInstanceOf(TiberoSqlGuard.Rejected.class)
        .hasMessage("허용되지 않은 선행 문장입니다.");
  }

  private static final StoreBackend MYSQL = StoreBackends.of("MYSQL");
  private static final StoreBackend TIBERO = StoreBackends.of("TIBERO");

  /** MySQL — 정확한 백틱 DELETE 는 통과하고 잠금 문장은 없다(MySQL 의 LOCK TABLES 는 암묵 커밋이라 쓰지 않는다). */
  @Test
  void mysql_exactBacktickDelete_passes_noLock() {
    assertThat(MYSQL.preStatementLock("DELETE FROM `GENIA_T5`.`orders`", SCHEMA)).isEmpty();
    assertThat(MYSQL.preStatementLock("DELETE FROM `GENIA_T5`.`a_1`", SCHEMA)).isEmpty();
  }

  /** MySQL — 다른 스키마·WHERE·세미콜론·개행·대문자 테이블·두 번째 문장은 모두 같은 문구로 거부된다. */
  @ParameterizedTest
  @ValueSource(
      strings = {
        "DELETE FROM `GENIA_T6`.`orders`",
        "DELETE FROM `GENIA_T5`.`orders` WHERE 1=1",
        "DELETE FROM `GENIA_T5`.`orders`;",
        "DELETE FROM `GENIA_T5`.`orders`\n",
        "DELETE FROM `GENIA_T5`.`Orders`",
        "DELETE FROM `GENIA_T5`.`orders`; DROP TABLE x",
        "DELETE FROM \"GENIA_T5\".\"ORDERS\"",
        "delete from `GENIA_T5`.`orders`",
        "DELETE FROM `GENIA_T5`.orders",
        " DELETE FROM `GENIA_T5`.`orders`",
        "DELETE FROM `GENIA_T5`.`orders```",
        "TRUNCATE TABLE `GENIA_T5`.`orders`",
        "LOCK TABLE `GENIA_T5`.`orders` IN EXCLUSIVE MODE",
        ""
      })
  void mysql_otherShapes_rejected(String pre) {
    assertThatThrownBy(() -> MYSQL.preStatementLock(pre, SCHEMA))
        .as(pre)
        .isInstanceOf(TiberoSqlGuard.Rejected.class)
        .hasMessage(PreStatementRule.REJECTED);
  }

  @Test
  void mysql_null_rejected() {
    assertThatThrownBy(() -> MYSQL.preStatementLock(null, SCHEMA))
        .isInstanceOf(TiberoSqlGuard.Rejected.class)
        .hasMessage(PreStatementRule.REJECTED);
    assertThatThrownBy(() -> MYSQL.preStatementLock("DELETE FROM `GENIA_T5`.`orders`", null))
        .isInstanceOf(TiberoSqlGuard.Rejected.class)
        .hasMessage(PreStatementRule.REJECTED);
  }

  /** Tibero — 백엔드 경로로 불러도 기존 잠금 문장 그대로이고, MySQL 모양 DELETE 는 거부된다. */
  @Test
  void tibero_lockFor_unchanged() {
    assertThat(TIBERO.preStatementLock("DELETE FROM \"GENIA_T5\".\"ORDERS\"", SCHEMA))
        .contains("LOCK TABLE \"GENIA_T5\".\"ORDERS\" IN EXCLUSIVE MODE");
    assertThatThrownBy(() -> TIBERO.preStatementLock("DELETE FROM `GENIA_T5`.`orders`", SCHEMA))
        .isInstanceOf(TiberoSqlGuard.Rejected.class)
        .hasMessage(PreStatementRule.REJECTED);
  }

  /** MySQL 선행 DELETE 의 테이블 이름 — 받는 모양·같은 스키마일 때만 값이 있고, 그 밖에는 예외 없이 빈 값이다. */
  @Test
  void mysqlDeleteAllTable_extractsOnlyAcceptedShape() {
    assertThat(PreStatementRule.mysqlDeleteAllTable("DELETE FROM `GENIA_T5`.`out_t`", SCHEMA))
        .isEqualTo(Optional.of("out_t"));
    assertThat(PreStatementRule.mysqlDeleteAllTable("DELETE FROM `GENIA_T6`.`out_t`", SCHEMA))
        .isEmpty();
    assertThat(
            PreStatementRule.mysqlDeleteAllTable("DELETE FROM `GENIA_T5`.`out_t` WHERE 1", SCHEMA))
        .isEmpty();
    assertThat(PreStatementRule.mysqlDeleteAllTable("DELETE FROM \"GENIA_T5\".\"ORDERS\"", SCHEMA))
        .isEmpty();
    assertThat(PreStatementRule.mysqlDeleteAllTable(null, SCHEMA)).isEmpty();
    assertThat(PreStatementRule.mysqlDeleteAllTable("DELETE FROM `GENIA_T5`.`out_t`", null))
        .isEmpty();
  }
}
