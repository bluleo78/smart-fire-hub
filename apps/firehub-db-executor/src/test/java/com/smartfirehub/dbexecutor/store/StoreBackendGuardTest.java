package com.smartfirehub.dbexecutor.store;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.smartfirehub.dbexecutor.sql.MysqlSqlGuard;
import com.smartfirehub.dbexecutor.sql.TiberoSqlGuard;
import org.junit.jupiter.api.Test;

/** 전략이 관문·렉서를 백엔드별로 올바르게 가르는지 — Tibero 는 기존 TiberoSql*, MySQL 은 복사한 MysqlSql* 로 간다. */
class StoreBackendGuardTest {

  private static final StoreBackend TIBERO = StoreBackends.of("TIBERO");
  private static final StoreBackend MYSQL = StoreBackends.of("MYSQL");

  @Test
  void tiberoDelegatesToTiberoGuard() {
    assertThatCode(() -> TIBERO.requireAllowedStatement("MERGE INTO t USING s ON (1=1)"))
        .doesNotThrowAnyException();
    assertThatThrownBy(() -> TIBERO.requireAllowedStatement("SELECT 1; SELECT 2"))
        .isInstanceOf(TiberoSqlGuard.Rejected.class);
    assertThat(TIBERO.stripTrailingSemicolon("SELECT 1 ;  ")).isEqualTo("SELECT 1");
    assertThat(TIBERO.firstKeyword("/* c */ ( select 1 )")).isEqualTo("SELECT");
    assertThat(TIBERO.hasForUpdate("SELECT * FROM t FOR UPDATE")).isTrue();
    assertThat(TIBERO.hasForUpdate("SELECT 'for update' FROM t")).isFalse();
  }

  @Test
  void mysqlDelegatesToMysqlGuard() {
    assertThatCode(() -> MYSQL.requireAllowedStatement("SELECT 1")).doesNotThrowAnyException();
    // MERGE 는 Tibero 만 허용, 큰따옴표는 MySQL 관문만 거부(렉서 모호성), FOR UPDATE 도 MySQL 관문이 거부한다.
    assertThatThrownBy(() -> MYSQL.requireAllowedStatement("MERGE INTO t USING s ON (1=1)"))
        .isInstanceOf(MysqlSqlGuard.Rejected.class);
    assertThatThrownBy(() -> MYSQL.requireAllowedStatement("SELECT \"a\" FROM t"))
        .isInstanceOf(MysqlSqlGuard.Rejected.class);
    assertThatThrownBy(() -> MYSQL.requireAllowedStatement("SELECT 'a\\'b'"))
        .isInstanceOf(MysqlSqlGuard.Rejected.class);
    assertThatThrownBy(() -> MYSQL.requireAllowedStatement("SELECT * FROM t FOR UPDATE"))
        .isInstanceOf(MysqlSqlGuard.Rejected.class);
    assertThatCode(() -> MYSQL.requireAllowedStatement("SELECT 1 FROM t;"))
        .doesNotThrowAnyException();
    assertThat(MYSQL.stripTrailingSemicolon("SELECT 1 ;  ")).isEqualTo("SELECT 1");
    assertThat(MYSQL.firstKeyword("# c\nwith x")).isEqualTo("WITH");
    assertThat(MYSQL.hasForUpdate("SELECT * FROM t FOR UPDATE")).isTrue();
    assertThat(MYSQL.hasForUpdate("SELECT * FROM t FOR /* c */ SHARE")).isTrue();
    assertThat(MYSQL.hasForUpdate("SELECT * FROM t LOCK IN SHARE MODE")).isTrue();
    assertThat(MYSQL.hasForUpdate("SELECT 'for update', `for` FROM t")).isFalse();
    assertThat(MYSQL.hasForUpdate("SELECT 1")).isFalse();
  }
}
