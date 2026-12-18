package com.smartfirehub.dbexecutor.store;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dbexecutor.sql.MysqlSqlGuard;
import org.junit.jupiter.api.Test;

/**
 * MySQL 의 시스템·남의 스키마 한정자 거부 단위 시험(WD-1515 최종 리뷰). 읽기 계정이 표 단위 권한만 가져도 {@code performance_schema} 의
 * 변수·상태 표는 읽혀 관문의 {@code @@} 금지를 우회하므로, 실행기가 직접 막는지 본다.
 */
class MysqlForeignSchemaTest {

  private static final StoreBackend MYSQL = StoreBackends.of("MYSQL");
  private static final String OWN = "GENIA_T5";

  private static void rejects(String sql) {
    assertThatThrownBy(() -> MYSQL.requireNoForeignSchemaCalls(sql, OWN))
        .as(sql)
        .isInstanceOf(MysqlSqlGuard.Rejected.class)
        .message()
        .doesNotContain("Tibero");
  }

  private static void accepts(String sql) {
    assertThatCode(() -> MYSQL.requireNoForeignSchemaCalls(sql, OWN))
        .as(sql)
        .doesNotThrowAnyException();
  }

  @Test
  void 시스템스키마_한정자_거부() {
    rejects("SELECT * FROM performance_schema.global_variables");
    rejects("SELECT * FROM `performance_schema`.global_variables");
    rejects("SELECT * FROM `performance_schema` . `global_variables`");
    rejects("SELECT * FROM performance_schema . global_status");
    rejects("SELECT * FROM PERFORMANCE_SCHEMA.global_variables");
    rejects("SELECT * FROM Performance_Schema.session_variables");
    rejects("SELECT * FROM information_schema.tables");
    rejects("SELECT * FROM mysql.user");
    rejects("SELECT * FROM sys.version");
    // 주석을 사이에 끼워도(마스킹으로 공백이 된다) 같다.
    rejects("SELECT * FROM performance_schema/**/.global_variables");
  }

  @Test
  void 남의_테넌트_스키마_거부() {
    rejects("SELECT * FROM GENIA_T999.orders");
    rejects("SELECT * FROM `genia_t6`.orders");
    rejects("SELECT * FROM orders o JOIN GENIA_T7.items i ON i.id = o.id");
  }

  @Test
  void 자기_스키마와_평범한_질의_통과() {
    accepts("SELECT t.id FROM orders t");
    accepts("SELECT * FROM GENIA_T5.orders");
    accepts("SELECT * FROM `GENIA_T5`.orders");
    accepts("SELECT * FROM genia_t5.orders");
    accepts("SELECT 1.5 + 2");
    accepts("SELECT t.mysql_col FROM orders t");
    // 이름 일부만 같은 것은 한정자가 아니다.
    accepts("SELECT * FROM GENIA_T5_X");
  }

  @Test
  void 문자열과_주석_속은_통과() {
    accepts("SELECT 'performance_schema.x' AS s FROM orders");
    accepts("SELECT \"mysql.user\" AS s FROM orders");
    accepts("SELECT 1 /* mysql.user */");
    accepts("SELECT 1 -- mysql.user\n");
    accepts("SELECT 1 # sys.version\n");
    // 백틱 이름 속의 점은 한정자가 아니다.
    accepts("SELECT `mysql.user` FROM orders");
  }
}
