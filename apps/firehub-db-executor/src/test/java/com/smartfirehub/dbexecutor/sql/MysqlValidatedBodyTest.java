package com.smartfirehub.dbexecutor.sql;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dbexecutor.store.StoreBackend;
import com.smartfirehub.dbexecutor.store.StoreBackends;
import org.junit.jupiter.api.Test;

/**
 * MySQL 본문 검증이 실행기 전체가 잡는 한 타입({@link TiberoSqlGuard.Rejected})으로 거부를 돌려주는지, 거부·안내 문구에 「Tibero」가 새지
 * 않는지(스펙 Ruling 11) 확인한다. 실행 전 검증이라 DB 가 필요 없다.
 */
class MysqlValidatedBodyTest {

  /** Tibero 안내 문구의 저장소 이름 부분(문구 = 이름 + 꼬리). */
  private static final String TIBERO = StoreBackends.of("TIBERO").displayName();

  private static final StoreBackend MYSQL = StoreBackends.of("MYSQL");
  private static final String SCHEMA = "GENIA_T5";

  @Test
  void rejections_surfaceAsTheCommonRejectedType() {
    for (String sql :
        new String[] {
          "CREATE TABLE x (a INT)", "SELECT SLEEP(1)", "SELECT 1; SELECT 2", "DROP TABLE t", "  "
        }) {
      assertThatThrownBy(() -> SqlRunner.validatedBody(MYSQL, sql, SCHEMA))
          .as(sql)
          .isInstanceOf(TiberoSqlGuard.Rejected.class)
          .hasMessageNotContaining("Tibero");
    }
  }

  /** 시스템·남의 스키마 한정자는 같은 거부 타입으로 돌려준다(500 이 아니라 success=false 응답이 된다). */
  @Test
  void foreignSchemaQualifier_surfacesAsCommonRejectedType() {
    for (String sql :
        new String[] {
          "SELECT * FROM performance_schema.global_variables",
          "SELECT * FROM `mysql`.user",
          "SELECT * FROM GENIA_T999.orders"
        }) {
      assertThatThrownBy(() -> SqlRunner.validatedBody(MYSQL, sql, SCHEMA))
          .as(sql)
          .isInstanceOf(TiberoSqlGuard.Rejected.class)
          .hasMessageNotContaining("Tibero");
      assertThatThrownBy(() -> QueryRunner.validatedQuery(MYSQL, sql, SCHEMA))
          .as(sql)
          .isInstanceOf(TiberoSqlGuard.Rejected.class);
    }
    assertThat(SqlRunner.validatedBody(MYSQL, "SELECT * FROM GENIA_T5.orders;", SCHEMA))
        .isEqualTo("SELECT * FROM GENIA_T5.orders");
  }

  @Test
  void acceptedBody_hasTrailingSemicolonStripped() {
    assertThat(SqlRunner.validatedBody(MYSQL, "SELECT 1 AS a ;", SCHEMA))
        .isEqualTo("SELECT 1 AS a");
    assertThat(SqlRunner.validatedBody(MYSQL, "INSERT INTO t (a) VALUES (1)", SCHEMA))
        .isEqualTo("INSERT INTO t (a) VALUES (1)");
  }

  @Test
  void validatedQuery_mysqlMessagesNameMysqlNotTibero() {
    assertThatThrownBy(() -> QueryRunner.validatedQuery(MYSQL, "DELETE FROM t", SCHEMA))
        .isInstanceOf(TiberoSqlGuard.Rejected.class)
        .hasMessage("MySQL 저장소의 분석 SQL 은 조회(SELECT·WITH)만 실행합니다.");
    // 관문이 FOR UPDATE 를 먼저 거부한다 — 어느 쪽이든 Tibero 가 보이지 않는다.
    assertThatThrownBy(
            () -> QueryRunner.validatedQuery(MYSQL, "SELECT * FROM t FOR UPDATE", SCHEMA))
        .isInstanceOf(TiberoSqlGuard.Rejected.class)
        .hasMessageNotContaining("Tibero");
    assertThat(QueryRunner.validatedQuery(MYSQL, "SELECT 1", SCHEMA)).isEqualTo("SELECT 1");
  }

  /** Tibero 안내 문구는 그대로다. */
  @Test
  void validatedQuery_tiberoMessagesUnchanged() {
    assertThatThrownBy(
            () -> QueryRunner.validatedQuery(StoreBackends.of("TIBERO"), "DELETE FROM t", SCHEMA))
        .hasMessage(TIBERO + QueryRunner.QUERY_ONLY_TAIL)
        .hasMessage("Tibero 저장소의 분석 SQL 은 조회(SELECT·WITH)만 실행합니다.");
    assertThat(TIBERO + QueryRunner.FOR_UPDATE_TAIL)
        .isEqualTo("Tibero 저장소의 분석 SQL 에서는 FOR UPDATE 를 쓸 수 없습니다.");
  }
}
